-- 06: الفئات العمرية الجديدة: 5 (5–7 سنوات) و8 (8–12 سنة)
-- نفّذه قبل نشر index.html الجديد (النسخة الجديدة تكتب 5 أو 8 فقط).
-- يُبقي القيم القديمة 7 و11 و14 مقبولة حتى لا ينكسر أي صف قديم، ثم يحوّل الصفوف القديمة إلى 8.

alter table public.children drop constraint if exists children_age_band_check;
alter table public.children
  add constraint children_age_band_check check (age_band in ('5','8','7','11','14'));

update public.children set age_band = '8' where age_band in ('7','11','14');

-- نفس دالة 04_parent_gate.sql حرفياً، والفرق الوحيد: فحص صريح لقيمة age_band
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
  if p_patch ? 'age_band' and (p_patch->>'age_band') not in ('5','8','7','11','14') then
    raise exception 'bad patch value: age_band';
  end if;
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
