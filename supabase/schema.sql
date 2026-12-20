-- أجيال: قاعدة البيانات
-- يُنفَّذ هذا الملف مرة واحدة في Supabase: SQL Editor ثم Run.
-- المبدأ: الحساب لولي الأمر فقط، والأطفال ملفات تحته باسم مستعار، ولا يرى أحد إلا بيانات عائلته.

create extension if not exists pgcrypto;

-- العائلة: سطر واحد لكل ولي أمر
create table if not exists public.families (
  parent_id   uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  pin_hash    text,                          -- رمز لوحة الأهل، مشفّر في المتصفح قبل الإرسال
  consent_at  timestamptz not null default now(),
  created_at  timestamptz not null default now()
);

-- الأطفال: ملف لكل طفل تحت ولي الأمر
create table if not exists public.children (
  id          uuid primary key default gen_random_uuid(),
  parent_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nick        text not null check (char_length(nick) between 1 and 20),
  age_band    text not null check (age_band in ('7','11','14')),
  gender      text not null check (gender in ('m','f')),
  consent_at  timestamptz not null default now(),
  state       jsonb not null default '{}'::jsonb check (pg_column_size(state) < 200000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists children_parent_idx on public.children(parent_id);

-- صلاحيات المستخدمين المسجّلين فقط (المشاريع الجديدة في Supabase لا تعطيها تلقائياً)
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.families to authenticated;
grant select, insert, update, delete on public.children to authenticated;

-- كل عائلة ترى بياناتها فقط
alter table public.families enable row level security;
alter table public.children enable row level security;

drop policy if exists "own family" on public.families;
create policy "own family" on public.families
  for all to authenticated
  using (parent_id = (select auth.uid())) with check (parent_id = (select auth.uid()));

drop policy if exists "own children" on public.children;
create policy "own children" on public.children
  for all to authenticated
  using (parent_id = (select auth.uid())) with check (parent_id = (select auth.uid()));

-- تحديث وقت التعديل، وحد أقصى 8 أطفال للعائلة
create or replace function public.children_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  if tg_op = 'INSERT' and (select count(*) from public.children where parent_id = new.parent_id) >= 8 then
    raise exception 'too many children';
  end if;
  return new;
end $$;
drop trigger if exists children_guard on public.children;
create trigger children_guard before insert or update on public.children
  for each row execute function public.children_guard();

-- حذف الحساب كله وكل بيانات الأطفال، بطلب ولي الأمر من داخل التطبيق
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public, auth as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
