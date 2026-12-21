-- أجيال: الأصدقاء ونقاط «تحدّي المواد»
-- يُنفَّذ بعد schema.sql. آمن للتكرار.
-- تحذير: لا تُعد تنفيذ هذا الملف بعد 04_parent_gate.sql، فهو يعيد دوالاً وصلاحيات قديمة بلا بوابة الأهل.
do $$ begin
  if to_regclass('public.parent_pins') is not null then
    raise exception '03 لا يُعاد تنفيذه بعد 04_parent_gate.sql';
  end if;
end $$;
-- المبدأ: لا دردشة بين الأطفال. الصداقة لا تتم إلا بموافقة أهل الطفلين.
-- الصديق يرى فقط: الاسم المستعار ونجوم الموسم وعدد المراحل.

-- رمز الصداقة: 8 أحرف بلا حروف متشابهة (0/O، 1/I/L)
create or replace function public.gen_friend_code() returns text
language plpgsql volatile security definer set search_path = public, extensions as $$
declare
  abc constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  b bytea := extensions.gen_random_bytes(8);
  r text := '';
begin
  for i in 0..7 loop
    r := r || substr(abc, (get_byte(b, i) % length(abc)) + 1, 1);
  end loop;
  return r;
end $$;

alter table public.children add column if not exists friend_code text;
update public.children set friend_code = public.gen_friend_code() where friend_code is null;
alter table public.children alter column friend_code set default public.gen_friend_code();
alter table public.children alter column friend_code set not null;
create unique index if not exists children_friend_code_idx on public.children(friend_code);

-- روابط الصداقة: سطر لكل طلب. تصبح صداقة عندما يوافق الطرفان (from_ok و to_ok)
create table if not exists public.friend_links (
  id          uuid primary key default gen_random_uuid(),
  from_child  uuid not null references public.children(id) on delete cascade,
  to_child    uuid not null references public.children(id) on delete cascade,
  from_parent uuid not null references auth.users(id) on delete cascade,
  to_parent   uuid not null references auth.users(id) on delete cascade,
  from_ok     boolean not null default false,
  to_ok       boolean not null default false,
  created_at  timestamptz not null default now(),
  check (from_child <> to_child)
);
create unique index if not exists friend_links_pair_idx on public.friend_links
  (least(from_child, to_child), greatest(from_child, to_child));
create index if not exists friend_links_to_idx on public.friend_links(to_child);
create index if not exists friend_links_fp_idx on public.friend_links(from_parent);
create index if not exists friend_links_tp_idx on public.friend_links(to_parent);

alter table public.friend_links enable row level security;
drop policy if exists "parents of either child read" on public.friend_links;
create policy "parents of either child read" on public.friend_links
  for select to authenticated
  using ((select auth.uid()) in (from_parent, to_parent));
-- لا إضافة ولا تعديل مباشر: فقط عبر الدوال أدناه

-- نقاط الموسم لكل طفل (للوحة المنافسة بين الأصدقاء)
create table if not exists public.season_scores (
  child_id   uuid not null references public.children(id) on delete cascade,
  season     text not null check (char_length(season) <= 20),
  parent_id  uuid not null default auth.uid() references auth.users(id) on delete cascade,
  score      int  not null default 0 check (score between 0 and 1000),
  stages     int  not null default 0 check (stages between 0 and 200),
  updated_at timestamptz not null default now(),
  primary key (child_id, season)
);
create index if not exists season_scores_parent_idx on public.season_scores(parent_id);
alter table public.season_scores enable row level security;
drop policy if exists "own children scores" on public.season_scores;
create policy "own children scores" on public.season_scores
  for all to authenticated
  using (parent_id = (select auth.uid()))
  with check (parent_id = (select auth.uid())
    and exists (select 1 from public.children c where c.id = child_id and c.parent_id = (select auth.uid())));

grant usage on schema public to authenticated;
grant select on public.friend_links to authenticated;
grant select, insert, update, delete on public.season_scores to authenticated;
revoke all on public.friend_links, public.season_scores from anon;

-- إرسال طلب صداقة برمز الصديق
-- يرجع: sent | exists | not_found | self | limit
create or replace function public.friend_request(p_child uuid, p_code text) returns text
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  t public.children%rowtype;
begin
  if me is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from children where id = p_child and parent_id = me) then raise exception 'not your child'; end if;
  if char_length(code) <> 8 then return 'not_found'; end if;
  select * into t from children where friend_code = code;
  if not found then return 'not_found'; end if;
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

-- موافقة أو رفض ولي الأمر على طلب يخص طفله
create or replace function public.friend_answer(p_link uuid, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); l public.friend_links%rowtype;
begin
  select * into l from friend_links where id = p_link;
  if not found or me is null or me not in (l.from_parent, l.to_parent) then raise exception 'not allowed'; end if;
  if not p_ok then delete from friend_links where id = p_link; return; end if;
  update friend_links set
    from_ok = from_ok or me = l.from_parent,
    to_ok   = to_ok   or me = l.to_parent
  where id = p_link;
end $$;

-- قائمة أصدقاء طفل وطلباته، مع نقاط الموسم للأصدقاء المقبولين فقط
create or replace function public.friend_list(p_child uuid, p_season text)
returns table(link uuid, nick text, status text, need_me boolean, score int, stages int)
language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null or not exists (select 1 from children where id = p_child and parent_id = me) then
    raise exception 'not your child';
  end if;
  return query
  select l.id,
         o.nick,
         case when l.from_ok and l.to_ok then 'friend' else 'pending' end,
         case when l.from_child = p_child then not l.from_ok else not l.to_ok end,
         case when l.from_ok and l.to_ok then coalesce(s.score, 0) else null end,
         case when l.from_ok and l.to_ok then coalesce(s.stages, 0) else null end
  from friend_links l
  join children o on o.id = case when l.from_child = p_child then l.to_child else l.from_child end
  left join season_scores s on s.child_id = o.id and s.season = p_season
  where p_child in (l.from_child, l.to_child)
  order by (l.from_ok and l.to_ok) desc, s.score desc nulls last, l.created_at;
end $$;

revoke all on function public.friend_request(uuid, text) from public, anon;
revoke all on function public.friend_answer(uuid, boolean) from public, anon;
revoke all on function public.friend_list(uuid, text) from public, anon;
revoke all on function public.gen_friend_code() from public, anon;
grant execute on function public.friend_request(uuid, text) to authenticated;
grant execute on function public.friend_answer(uuid, boolean) to authenticated;
grant execute on function public.friend_list(uuid, text) to authenticated;
grant execute on function public.gen_friend_code() to authenticated;
