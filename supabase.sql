-- Run in your Supabase SQL editor. Never use a service-role key in the browser.
create table if not exists public.collections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  payload jsonb not null,
  revision uuid not null
);
alter table public.collections enable row level security;
drop policy if exists "Read own collection" on public.collections;
drop policy if exists "Insert own collection" on public.collections;
drop policy if exists "Update own collection" on public.collections;
create policy "Read own collection" on public.collections for select to authenticated using (auth.uid() = user_id);
create policy "Insert own collection" on public.collections for insert to authenticated with check (auth.uid() = user_id);
create policy "Update own collection" on public.collections for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
