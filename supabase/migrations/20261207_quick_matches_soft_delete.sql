-- Add reversible soft deletion for standalone Quick Score matches.
-- Existing anonymous DELETE privileges remain revoked. The app marks rows as
-- deleted through the existing public UPDATE policy; match data remains in DB
-- for administrative recovery, while lists and share links hide deleted rows.

alter table public.quick_matches
  add column if not exists is_deleted boolean not null default false;

create index if not exists quick_matches_visible_idx
  on public.quick_matches (match_number desc)
  where is_deleted = false;

notify pgrst, 'reload schema';
