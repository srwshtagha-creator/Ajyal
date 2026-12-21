-- أجيال: بوابة الأهل من السيرفر
-- يُنفَّذ بعد schema.sql و02_rafiq.sql و03_friends_challenges.sql. آمن للتكرار.
--
-- المشكلة: الطفل يعمل داخل جلسة ولي الأمر نفسها، والرمز السرّي كان يُفحص في المتصفح فقط،
-- وصفّ families كان يحمل الهاش (يمكن كسره بالتجربة على الجهاز)، وسياسة children كانت for all،
-- ونقاط الموسم تُكتب مباشرة من المتصفح. هذا الملف ينقل كل ذلك إلى السيرفر:
--   1) الهاش في جدول لا يقرؤه المتصفح، بـ bcrypt، مع قفل 15 دقيقة بعد 5 محاولات خاطئة.
--   2) الإعدادات التي يملكها الأهل (الاسم، العمر، الجنس، رفيق، رمز الصداقة، إخفاء التربية الإسلامية)
--      لا تتغيّر إلا عبر دوال تطلب رمز فتح قصير العمر يُعطى بعد الرمز الصحيح.
--   3) الطفل (جلسة الأهل) يكتب عمود state فقط.
--   4) نقاط الموسم عبر submit_stage_score مع تحقق وحد للمعدّل.
--   5) حد لمحاولات تخمين رمز الصداقة.
--
-- ملاحظة نشر: بعد هذا الملف يُحذف العمود families.pin_hash، فيجب نشر نسخة index.html الجديدة
-- في الوقت نفسه (النسخة القديمة لا تعمل بعده).

create extension if not exists pgcrypto;

-- ───────────────────────── جداول داخلية (لا يصل إليها المتصفح أبداً) ─────────────────────────

create table if not exists public.parent_pins (
  parent_id    uuid primary key references auth.users(id) on delete cascade,
  pin_hash     text not null,                      -- bcrypt، أو SHA-256 قديم يُرقّى عند أول فحص صحيح
  fail_count   int  not null default 0,
  locked_until timestamptz,
  updated_at   timestamptz not null default now()
);
-- تصعيد القفل: total_fails لا يُصفَّر إلا بنجاح أو بإعادة تعيين بكلمة السر، وlock_level يضاعف مدة القفل
alter table public.parent_pins add column if not exists total_fails int not null default 0;
alter table public.parent_pins add column if not exists lock_level int not null default 0;

create table if not exists public.parent_unlocks (
  token_hash text primary key,                     -- SHA-256 للرمز؛ الرمز نفسه لا يُخزَّن
  parent_id  uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists parent_unlocks_parent_idx on public.parent_unlocks(parent_id);

create table if not exists public.friend_lookups (   -- محاولات رمز صداقة فاشلة
  parent_id uuid not null references auth.users(id) on delete cascade,
  at        timestamptz not null default now()
);
create index if not exists friend_lookups_idx on public.friend_lookups(parent_id, at);

-- مواسم تحدّي المواد كما يعرفها السيرفر. يجب أن تطابق window.AJ_CH.seasons في challenges.js
create table if not exists public.seasons (
  id     text primary key check (char_length(id) <= 20),
  starts date not null,
  ends   date not null,
  stages int  not null check (stages between 1 and 40)
);
insert into public.seasons(id, starts, ends, stages)
values ('2026-w', '2026-12-01', '2027-02-28', 3)
on conflict (id) do nothing;

-- أفضل نتيجة لكل مرحلة (0 إلى 5 نجوم)
create table if not exists public.stage_scores (
  child_id   uuid not null references public.children(id) on delete cascade,
  season     text not null references public.seasons(id) on delete cascade,
  subject    text not null check (subject in ('math','sci','hist','ar','rel')),
  stage      int  not null check (stage between 1 and 40),
  best       smallint not null check (best between 0 and 5),
  updated_at timestamptz not null default now(),
  primary key (child_id, season, subject, stage)
);

create table if not exists public.score_submits (   -- لتحديد المعدّل
  child_id uuid not null references public.children(id) on delete cascade,
  at       timestamptz not null default now()
);
create index if not exists score_submits_idx on public.score_submits(child_id, at);

alter table public.parent_pins    enable row level security;
alter table public.parent_unlocks enable row level security;
alter table public.friend_lookups enable row level security;
alter table public.seasons        enable row level security;
alter table public.stage_scores   enable row level security;
alter table public.score_submits  enable row level security;
-- بلا سياسات، وبلا صلاحيات: الدوال أدناه (security definer) وحدها تلمسها.
revoke all on public.parent_pins, public.parent_unlocks, public.friend_lookups,
              public.seasons, public.stage_scores, public.score_submits from anon, authenticated;

-- ───────────────────────── families: الهاش يرحل، وتبقى علامة has_pin ─────────────────────────

alter table public.families add column if not exists has_pin boolean not null default false;

do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'families' and column_name = 'pin_hash') then
    insert into public.parent_pins(parent_id, pin_hash)
      select parent_id, pin_hash from public.families where pin_hash is not null
      on conflict (parent_id) do nothing;
    update public.families set has_pin = true where pin_hash is not null;
    alter table public.families drop column pin_hash;
  end if;
end $$;

-- المتصفح يقرأ فقط. الإنشاء والتعديل عبر parent_pin_set.
drop policy if exists "own family" on public.families;
drop policy if exists "own family read" on public.families;
create policy "own family read" on public.families
  for select to authenticated using (parent_id = (select auth.uid()));
revoke all on public.families from anon, authenticated;
grant select on public.families to authenticated;

-- ───────────────────────── children: الطفل يكتب state فقط ─────────────────────────

do $$
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'children' and column_name = 'no_rel') then
    alter table public.children add column no_rel boolean not null default false;  -- إخفاء مادة التربية الإسلامية
    update public.children set no_rel = true where state->>'noRel' = 'true';
  end if;
end $$;

drop policy if exists "own children" on public.children;
drop policy if exists "own children read" on public.children;
drop policy if exists "own children insert" on public.children;
drop policy if exists "own children update" on public.children;
create policy "own children read" on public.children
  for select to authenticated using (parent_id = (select auth.uid()));
create policy "own children insert" on public.children
  for insert to authenticated with check (parent_id = (select auth.uid()));
create policy "own children update" on public.children
  for update to authenticated
  using (parent_id = (select auth.uid())) with check (parent_id = (select auth.uid()));
-- لا سياسة حذف: الحذف عبر child_delete أو delete_my_account.

revoke all on public.children from anon, authenticated;
grant select on public.children to authenticated;
grant insert (nick, age_band, gender, consent_at, state) on public.children to authenticated;
grant update (state) on public.children to authenticated;

-- ───────────────────────── دوال داخلية ─────────────────────────

create or replace function public._pin_legacy_hash(p_uid uuid, p_pin text) returns text
language sql immutable set search_path = public, extensions as $$
  select encode(digest(convert_to('ajyal:' || p_uid::text || ':' || p_pin, 'UTF8'), 'sha256'), 'hex')
$$;

-- يفحص الرمز مع العدّ والقفل. لا يرمي خطأ بعد تحديث العدّاد حتى لا يُلغى التحديث.
create or replace function public._pin_try(p_uid uuid, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.parent_pins%rowtype; legacy boolean; ok boolean; n int; pin text := coalesce(p_pin, ''); lock_for interval;
begin
  select * into r from parent_pins where parent_id = p_uid for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'no_pin'); end if;
  if r.locked_until is not null and r.locked_until > now() then
    return jsonb_build_object('ok', false, 'reason', 'locked', 'locked_until', r.locked_until);
  end if;
  if pin !~ '^[0-9]{4}$' then return jsonb_build_object('ok', false, 'reason', 'format'); end if;
  -- بعد 20 محاولة خاطئة متراكمة لا يُسمح بالتخمين إلا بعد تسجيل دخول جديد بكلمة السر
  if r.total_fails >= 20 and p_uid = auth.uid() and not _fresh_password_auth() then
    return jsonb_build_object('ok', false, 'reason', 'reauth_required');
  end if;
  legacy := r.pin_hash ~ '^[0-9a-f]{64}$';
  ok := case when legacy then r.pin_hash = _pin_legacy_hash(p_uid, pin)
             else r.pin_hash = crypt(pin, r.pin_hash) end;
  if ok then
    update parent_pins set fail_count = 0, total_fails = 0, lock_level = 0, locked_until = null, updated_at = now(),
      pin_hash = case when legacy then crypt(pin, gen_salt('bf', 10)) else pin_hash end   -- ترقية هاش قديم
    where parent_id = p_uid;
    return jsonb_build_object('ok', true);
  end if;
  n := r.fail_count + 1;
  if n >= 5 then
    -- 15 دقيقة، ثم 30، 60، 120... حتى 24 ساعة
    lock_for := least(interval '15 minutes' * power(2, r.lock_level), interval '24 hours');
    update parent_pins set fail_count = 0, total_fails = r.total_fails + 1, lock_level = r.lock_level + 1,
      locked_until = now() + lock_for, updated_at = now()
    where parent_id = p_uid;
    return jsonb_build_object('ok', false, 'reason', 'locked', 'locked_until', now() + lock_for);
  end if;
  update parent_pins set fail_count = n, total_fails = r.total_fails + 1, updated_at = now() where parent_id = p_uid;
  return jsonb_build_object('ok', false, 'reason', 'wrong', 'left', 5 - n);
end $$;

-- هل سجّل المستخدم الدخول بكلمة السر قبل أقل من 5 دقائق؟ (حقل amr في JWT؛ يتجدّد فقط عند تسجيل دخول
-- حقيقي، لا عند تجديد الجلسة التلقائي). إن غاب الحقل نرفض (fail closed).
create or replace function public._fresh_password_auth() returns boolean
language sql stable set search_path = public as $$
  select coalesce((
    select bool_or(a->>'method' = 'password'
                   and (a->>'timestamp') ~ '^[0-9]+$'
                   and (a->>'timestamp')::bigint > extract(epoch from now())::bigint - 300)
    from jsonb_array_elements(case when jsonb_typeof(auth.jwt()->'amr') = 'array'
                                   then auth.jwt()->'amr' else '[]'::jsonb end) a
  ), false)
$$;

-- يتحقق من رمز الفتح ويجدّده. يرجع parent id أو يرمي unlock_expired.
create or replace function public._require_unlock(p_token text) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  update parent_unlocks set expires_at = now() + interval '30 minutes'
  where token_hash = encode(digest(convert_to(coalesce(p_token, ''), 'UTF8'), 'sha256'), 'hex')
    and parent_id = me and expires_at > now()
    and created_at > now() - interval '2 hours';     -- سقف مطلق للرمز مهما تجدد
  if not found then raise exception 'unlock_expired'; end if;
  return me;
end $$;

create or replace function public._new_unlock(p_uid uuid) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare tok text := encode(gen_random_bytes(24), 'hex');
begin
  delete from parent_unlocks where expires_at < now() or created_at < now() - interval '2 hours';
  insert into parent_unlocks(token_hash, parent_id, expires_at)
  values (encode(digest(convert_to(tok, 'UTF8'), 'sha256'), 'hex'), p_uid, now() + interval '30 minutes');
  return tok;
end $$;

-- ───────────────────────── الرمز السرّي ─────────────────────────

-- فحص الرمز. ok=true يرجع معه token لاستعماله في الدوال الأخرى.
create or replace function public.parent_pin_check(p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare me uuid := auth.uid(); res jsonb;
begin
  if me is null then raise exception 'not signed in'; end if;
  res := _pin_try(me, p_pin);
  if (res->>'ok')::boolean then res := res || jsonb_build_object('token', _new_unlock(me)); end if;
  return res;
end $$;

-- تعيين رمز جديد:
--   لا رمز سابق (أول طفل)      → يُسمح.
--   رمز سابق + p_old_pin صحيح  → يُسمح (مع العدّ والقفل).
--   «نسيت الرمز»: لا p_old_pin → يُسمح فقط إن سجّل الأهل الدخول بكلمة السر قبل أقل من 5 دقائق
--                                (يفعل الواجهة signInWithPassword ثم تستدعي هذه الدالة فوراً).
-- المقايضة: طفل يحمل جهازاً سجّل عليه أحد الوالدين دخوله بكلمة السر قبل أقل من 5 دقائق يستطيع
-- إعادة التعيين في هذه النافذة. وهي ضيقة، ولا يمكن فتحها من جلسة قديمة أو بتجديد الجلسة.
create or replace function public.parent_pin_set(p_new_pin text, p_old_pin text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare me uuid := auth.uid(); has boolean; res jsonb;
begin
  if me is null then raise exception 'not signed in'; end if;
  if coalesce(p_new_pin, '') !~ '^[0-9]{4}$' then return jsonb_build_object('ok', false, 'reason', 'format'); end if;
  select exists (select 1 from parent_pins where parent_id = me) into has;
  if has then
    if p_old_pin is not null then
      res := _pin_try(me, p_old_pin);
      if not (res->>'ok')::boolean then return res; end if;
    elsif not _fresh_password_auth() then
      return jsonb_build_object('ok', false, 'reason', 'reauth_required');
    end if;
  end if;
  insert into parent_pins(parent_id, pin_hash) values (me, crypt(p_new_pin, gen_salt('bf', 10)))
  on conflict (parent_id) do update
    set pin_hash = excluded.pin_hash, fail_count = 0, total_fails = 0, lock_level = 0, locked_until = null, updated_at = now();
  insert into families(parent_id, has_pin) values (me, true)
  on conflict (parent_id) do update set has_pin = true;
  delete from parent_unlocks where parent_id = me;   -- كل الجلسات المفتوحة تُغلق
  return jsonb_build_object('ok', true, 'token', _new_unlock(me));
end $$;

create or replace function public.parent_lock(p_token text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from parent_unlocks
  where parent_id = auth.uid()
    and token_hash = encode(digest(convert_to(coalesce(p_token, ''), 'UTF8'), 'sha256'), 'hex');
end $$;

-- ───────────────────────── إعدادات الطفل (للأهل فقط) ─────────────────────────

-- patch يقبل المفاتيح: nick, age_band, gender, rafiq_on, no_rel, regen_friend_code (true)
create or replace function public.child_update_settings(p_child uuid, p_token text, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare me uuid := _require_unlock(p_token); k text; c public.children%rowtype;
begin
  if jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'bad patch'; end if;
  if not exists (select 1 from children where id = p_child and parent_id = me) then raise exception 'not your child'; end if;
  for k in select jsonb_object_keys(p_patch) loop
    if k not in ('nick', 'age_band', 'gender', 'rafiq_on', 'no_rel', 'regen_friend_code') then
      raise exception 'bad patch key: %', k;
    end if;
    if k in ('rafiq_on', 'no_rel', 'regen_friend_code') and jsonb_typeof(p_patch->k) <> 'boolean' then
      raise exception 'bad patch value: %', k;
    end if;
    if k in ('nick', 'age_band', 'gender') and jsonb_typeof(p_patch->k) <> 'string' then
      raise exception 'bad patch value: %', k;
    end if;
  end loop;
  update children set
    nick      = case when p_patch ? 'nick'      then btrim(p_patch->>'nick') else nick end,
    age_band  = case when p_patch ? 'age_band'  then p_patch->>'age_band'    else age_band end,
    gender    = case when p_patch ? 'gender'    then p_patch->>'gender'      else gender end,
    rafiq_on  = case when p_patch ? 'rafiq_on'  then (p_patch->>'rafiq_on')::boolean else rafiq_on end,
    no_rel    = case when p_patch ? 'no_rel'    then (p_patch->>'no_rel')::boolean   else no_rel end,
    friend_code = case when coalesce((p_patch->>'regen_friend_code')::boolean, false)
                       then gen_friend_code() else friend_code end
  where id = p_child and parent_id = me
  returning * into c;       -- قيود الجدول (طول الاسم، قيم العمر والجنس) تتحقق هنا
  return jsonb_build_object('nick', c.nick, 'age_band', c.age_band, 'gender', c.gender,
                            'rafiq_on', c.rafiq_on, 'no_rel', c.no_rel, 'friend_code', c.friend_code);
end $$;

create or replace function public.child_delete(p_child uuid, p_token text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare me uuid := _require_unlock(p_token);
begin
  delete from children where id = p_child and parent_id = me;
  if not found then raise exception 'not your child'; end if;
end $$;

-- حذف الحساب كله صار يتطلب فتح لوحة الأهل أيضاً (النسخة القديمة بلا وسيط تُحذف)
drop function if exists public.delete_my_account();
create or replace function public.delete_my_account(p_token text) returns void
language plpgsql security definer set search_path = public, auth, extensions as $$
declare me uuid := _require_unlock(p_token);
begin
  delete from auth.users where id = me;
end $$;

-- موافقة الأهل على الصداقة تتطلب فتح لوحة الأهل (حتى لا يوافق الطفل على طلبه)
drop function if exists public.friend_answer(uuid, boolean);
create or replace function public.friend_answer(p_link uuid, p_ok boolean, p_token text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare me uuid := _require_unlock(p_token); l public.friend_links%rowtype;
begin
  select * into l from friend_links where id = p_link;
  if not found or me not in (l.from_parent, l.to_parent) then raise exception 'not allowed'; end if;
  if not p_ok then delete from friend_links where id = p_link; return; end if;
  update friend_links set
    from_ok = from_ok or me = l.from_parent,
    to_ok   = to_ok   or me = l.to_parent
  where id = p_link;
end $$;

-- طلب صداقة: نفس السلوك السابق + حد 10 محاولات رمز فاشلة في الساعة لكل عائلة
create or replace function public.friend_request(p_child uuid, p_code text) returns text
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  t public.children%rowtype;
begin
  if me is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from children where id = p_child and parent_id = me) then raise exception 'not your child'; end if;
  delete from friend_lookups where at < now() - interval '1 day';
  if (select count(*) from friend_lookups where parent_id = me and at > now() - interval '1 hour') >= 10 then
    return 'limit';
  end if;
  if char_length(code) <> 8 then
    insert into friend_lookups(parent_id) values (me);
    return 'not_found';
  end if;
  select * into t from children where friend_code = code;
  if not found then
    insert into friend_lookups(parent_id) values (me);
    return 'not_found';
  end if;
  if t.id = p_child then return 'self'; end if;
  if exists (select 1 from friend_links where least(from_child, to_child) = least(p_child, t.id)
             and greatest(from_child, to_child) = greatest(p_child, t.id)) then return 'exists'; end if;
  if (select count(*) from friend_links where p_child in (from_child, to_child)) >= 40
     or (select count(*) from friend_links where from_child = p_child and created_at > now() - interval '1 day') >= 10
  then return 'limit'; end if;
  insert into friend_links(from_child, to_child, from_parent, to_parent, from_ok, to_ok)
  values (p_child, t.id, me, t.parent_id, false, me = t.parent_id);
  return 'sent';
end $$;

-- ───────────────────────── نقاط الموسم ─────────────────────────

-- يرجع: ok | bad_input | season_closed | limit
-- المتصفح هو من يصحّح الإجابات، فالسيرفر لا يستطيع إثبات أن النتيجة حقيقية، لكنه يضمن:
-- المرحلة والمادة والموسم موجودة وجارية، النتيجة 0..5، تُحفظ الأفضل فقط، والمعدّل محدود.
create or replace function public.submit_stage_score(p_child uuid, p_season text, p_subject text, p_stage int, p_score int)
returns text language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid(); se public.seasons%rowtype;
  today date := (now() at time zone 'Asia/Baghdad')::date; tot int; cnt int;
begin
  if me is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from children where id = p_child and parent_id = me) then raise exception 'not your child'; end if;
  select * into se from seasons where id = p_season;
  if not found then return 'bad_input'; end if;
  if p_subject is null or p_subject not in ('math', 'sci', 'hist', 'ar', 'rel')
     or p_stage is null or p_stage < 1 or p_stage > se.stages
     or p_score is null or p_score < 0 or p_score > 5 then return 'bad_input'; end if;
  if today < se.starts or today > se.ends then return 'season_closed'; end if;
  delete from score_submits where at < now() - interval '1 day';
  if exists (select 1 from score_submits where child_id = p_child and at > now() - interval '8 seconds')
     or (select count(*) from score_submits where child_id = p_child and at > now() - interval '1 hour') >= 40 then
    return 'limit';
  end if;
  insert into score_submits(child_id) values (p_child);
  insert into stage_scores(child_id, season, subject, stage, best) values (p_child, p_season, p_subject, p_stage, p_score)
  on conflict (child_id, season, subject, stage) do update
    set best = greatest(stage_scores.best, excluded.best), updated_at = now();
  select coalesce(sum(best), 0), count(*) filter (where best >= 3) into tot, cnt
    from stage_scores where child_id = p_child and season = p_season;
  -- greatest: يحفظ ما سُجّل قبل هذا التحديث في season_scores
  insert into season_scores(child_id, season, parent_id, score, stages, updated_at)
  values (p_child, p_season, me, least(tot, 1000), least(cnt, 200), now())
  on conflict (child_id, season) do update
    set score = greatest(season_scores.score, excluded.score),
        stages = greatest(season_scores.stages, excluded.stages),
        updated_at = now();
  return 'ok';
end $$;

-- نقاط الموسم: قراءة فقط من المتصفح
drop policy if exists "own children scores" on public.season_scores;
drop policy if exists "own children scores read" on public.season_scores;
create policy "own children scores read" on public.season_scores
  for select to authenticated using (parent_id = (select auth.uid()));
revoke all on public.season_scores from anon, authenticated;
grant select on public.season_scores to authenticated;

-- ───────────────────────── الصلاحيات ─────────────────────────

revoke all on function public._pin_legacy_hash(uuid, text), public._pin_try(uuid, text),
  public._fresh_password_auth(), public._require_unlock(text), public._new_unlock(uuid)
  from public, anon, authenticated;

revoke all on function public.parent_pin_check(text), public.parent_pin_set(text, text), public.parent_lock(text),
  public.child_update_settings(uuid, text, jsonb), public.child_delete(uuid, text),
  public.delete_my_account(text), public.friend_answer(uuid, boolean, text),
  public.friend_request(uuid, text), public.submit_stage_score(uuid, text, text, int, int)
  from public, anon;
grant execute on function public.parent_pin_check(text), public.parent_pin_set(text, text), public.parent_lock(text),
  public.child_update_settings(uuid, text, jsonb), public.child_delete(uuid, text),
  public.delete_my_account(text), public.friend_answer(uuid, boolean, text),
  public.friend_request(uuid, text), public.submit_stage_score(uuid, text, text, int, int)
  to authenticated;
