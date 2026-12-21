-- أجيال: رفيق (المساعد الذكي)
-- يُنفَّذ مرة واحدة بعد schema.sql.
-- المبدأ: ولي الأمر يشغّل رفيق لكل طفل، ويرى المحادثات. الكتابة في هذه الجداول من السيرفر فقط،
-- حتى لا يستطيع أحد من المتصفح تجاوز الحد اليومي أو حذف ما يراه الأهل.

alter table public.children add column if not exists rafiq_on boolean not null default false;

-- المحادثات: يراها ولي الأمر، وتُحذف تلقائياً بعد 30 يوماً أو عند حذف الطفل
create table if not exists public.rafiq_messages (
  id          bigint generated always as identity primary key,
  child_id    uuid not null references public.children(id) on delete cascade,
  parent_id   uuid not null references auth.users(id) on delete cascade,
  role        text not null check (role in ('child','rafiq')),
  body        text not null check (char_length(body) between 1 and 4000),
  flag        text not null default 'none' check (flag in ('none','worry','personal_info')),
  created_at  timestamptz not null default now()
);
create index if not exists rafiq_messages_child_idx on public.rafiq_messages(child_id, created_at desc);
create index if not exists rafiq_messages_parent_idx on public.rafiq_messages(parent_id);

alter table public.rafiq_messages enable row level security;
drop policy if exists "own family reads" on public.rafiq_messages;
create policy "own family reads" on public.rafiq_messages
  for select to authenticated using (parent_id = (select auth.uid()));
-- لا سياسات إضافة أو تعديل أو حذف: السيرفر وحده يكتب.

-- العدّاد اليومي (بتوقيت بغداد)
create table if not exists public.rafiq_usage (
  child_id   uuid not null references public.children(id) on delete cascade,
  parent_id  uuid not null references auth.users(id) on delete cascade,
  day        date not null,
  n          int  not null default 0,
  primary key (child_id, day)
);
create index if not exists rafiq_usage_day_idx on public.rafiq_usage(day);
create index if not exists rafiq_usage_parent_idx on public.rafiq_usage(parent_id);
alter table public.rafiq_usage enable row level security;
-- بلا سياسات: لا يُقرأ ولا يُكتب من المتصفح.

-- يحجز رسالة واحدة إن بقي من الحدود شيء. يرجع عدد الرسائل الباقية للطفل اليوم،
-- أو -1 إذا انتهى حد الطفل، أو -2 حد العائلة، أو -3 الحد العام للموقع.
create or replace function public.rafiq_take(p_child uuid, p_parent uuid, p_child_max int, p_family_max int, p_global_max int)
returns int language plpgsql security definer set search_path = public as $$
declare d date := (now() at time zone 'Asia/Baghdad')::date; c int; f int; g int;
begin
  perform pg_advisory_xact_lock(hashtext('rafiq:' || p_parent::text));
  select coalesce(sum(n),0) into g from rafiq_usage where day = d;
  if g >= p_global_max then return -3; end if;
  select coalesce(sum(n),0) into f from rafiq_usage where day = d and parent_id = p_parent;
  if f >= p_family_max then return -2; end if;
  select coalesce(n,0) into c from rafiq_usage where day = d and child_id = p_child;
  if coalesce(c,0) >= p_child_max then return -1; end if;
  insert into rafiq_usage(child_id, parent_id, day, n) values (p_child, p_parent, d, 1)
    on conflict (child_id, day) do update set n = rafiq_usage.n + 1
    returning n into c;
  return p_child_max - c;
end $$;
revoke all on function public.rafiq_take(uuid, uuid, int, int, int) from public, anon, authenticated;
grant execute on function public.rafiq_take(uuid, uuid, int, int, int) to service_role;

-- يرجع الرسالة المحجوزة إذا فشل الرد
create or replace function public.rafiq_refund(p_child uuid)
returns void language sql security definer set search_path = public as $$
  update rafiq_usage set n = greatest(n - 1, 0)
  where child_id = p_child and day = (now() at time zone 'Asia/Baghdad')::date;
$$;
revoke all on function public.rafiq_refund(uuid) from public, anon, authenticated;
grant execute on function public.rafiq_refund(uuid) to service_role;
