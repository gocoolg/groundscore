-- Enable collaborative Quick Score updates with conflict-safe writes.
-- Anyone who has the UUID share link may add deliveries. The DB-generated
-- updated_at value is used as an optimistic-concurrency token by the scorer.

alter table public.quick_matches
  add column if not exists is_deleted boolean not null default false;

create or replace function public.quick_matches_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists quick_matches_touch_updated_at on public.quick_matches;
create trigger quick_matches_touch_updated_at
before update on public.quick_matches
for each row
execute function public.quick_matches_touch_updated_at();

drop policy if exists quick_matches_public_update on public.quick_matches;
create policy quick_matches_public_update
  on public.quick_matches for update to anon
  using (is_deleted = false)
  with check (is_deleted = false);

grant update on public.quick_matches to anon;

notify pgrst, 'reload schema';
