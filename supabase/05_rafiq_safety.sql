-- أجيال: سلامة رفيق
-- يُنفَّذ بعد 02_rafiq.sql و04_parent_gate.sql (يستعمل _require_unlock). آمن للتكرار.
--   1) تنبيه الأهل: عمود seen_by_parent ودالتان لعدّ الرسائل المقلقة غير المقروءة وتعليمها مقروءة.
--   2) حذف مجدول لمحادثات رفيق بعد 30 يوماً عبر pg_cron (إن كان متاحاً).

alter table public.rafiq_messages add column if not exists seen_by_parent boolean not null default false;

create index if not exists rafiq_messages_unseen_idx on public.rafiq_messages(parent_id)
  where role = 'child' and flag <> 'none' and not seen_by_parent;

-- عدد الرسائل المقلقة غير المقروءة لكل طفل في العائلة. يتطلب رمز فتح لوحة الأهل (من 04_parent_gate.sql)
-- حتى لا يقرأ الطفل ولا يخفي التنبيه.
drop function if exists public.rafiq_unseen_count();
drop function if exists public.rafiq_mark_seen(uuid);

create or replace function public.rafiq_unseen_count(p_token text) returns table(child_id uuid, n int)
language plpgsql security definer set search_path = public, extensions as $$
declare me uuid := _require_unlock(p_token);
begin
  return query
    select m.child_id, count(*)::int from rafiq_messages m
    where m.parent_id = me and m.role = 'child' and m.flag <> 'none' and not m.seen_by_parent
    group by m.child_id;
end $$;

-- تعليم رسائل طفل معيّن مقروءة (عند فتح قسم رفيق في «للأهل»)
create or replace function public.rafiq_mark_seen(p_child uuid, p_token text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare me uuid := _require_unlock(p_token);
begin
  update rafiq_messages set seen_by_parent = true
  where parent_id = me and child_id = p_child and role = 'child' and flag <> 'none' and not seen_by_parent;
end $$;

revoke all on function public.rafiq_unseen_count(text) from public, anon;
revoke all on function public.rafiq_mark_seen(uuid, text) from public, anon;
grant execute on function public.rafiq_unseen_count(text) to authenticated;
grant execute on function public.rafiq_mark_seen(uuid, text) to authenticated;

-- حذف مجدول (كل ساعة). pg_cron يجب تفعيله أولاً: Supabase Dashboard → Database → Extensions → pg_cron → Enable.
-- إن لم يكن متاحاً أو لا تملك الصلاحية يُكتفى بإشعار ولا يفشل الملف، ويبقى التنظيف داخل الدالة عند أول رسالة جديدة.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    if exists (select 1 from cron.job where jobname = 'rafiq-purge-30d') then
      perform cron.unschedule('rafiq-purge-30d');
    end if;
    perform cron.schedule('rafiq-purge-30d', '17 * * * *',
      $job$delete from public.rafiq_messages where created_at < now() - interval '30 days'$job$);
    raise notice 'pg_cron: scheduled rafiq-purge-30d';
  else
    raise notice 'pg_cron غير متاح: فعّله من Database → Extensions ثم أعد تنفيذ هذا الملف';
  end if;
exception when others then
  raise notice 'تعذّر جدولة الحذف (%): فعّل pg_cron ثم أعد تنفيذ هذا الملف', sqlerrm;
end $$;
