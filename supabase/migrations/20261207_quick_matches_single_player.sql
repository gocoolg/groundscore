-- Allow one-player Quick Score matches.
-- Run once for an existing Supabase project after the Quick Matches table migration.
-- This preserves all saved matches and changes only the allowed player count.

alter table public.quick_matches
  drop constraint if exists quick_matches_players_per_side_check;

alter table public.quick_matches
  add constraint quick_matches_players_per_side_check
  check (players_per_side between 1 and 15);

notify pgrst, 'reload schema';
