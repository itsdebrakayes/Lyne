-- The append-only trigger function names no objects, so it runs with an empty
-- search_path (Supabase security advisor 0011).
alter function assess.refuse_change() set search_path = '';
