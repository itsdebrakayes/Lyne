-- Software Implementation Specialist assessment: does each submission hold what the server last saw?
--
-- Read-only. For every submission it compares, file by file, the submitted copy with
--   autosave  the session's latest saved draft (only the latest copy is kept), and
--   last run  the newest check run that carried that file,
-- and the triage and handoff notes with the latest draft. One row per submission and item;
-- "same" everywhere means the server never held a different version than was submitted.
-- It cannot see edits that never reached the server (typed after the last autosave and run).
--
-- Usage: psql "$DB_URL" -f supabase/tests/assess/impl-discrepancies.sql
--        psql "$DB_URL" -v receipt=DKS-XXXX-XXXX -f supabase/tests/assess/impl-discrepancies.sql

\if :{?receipt}
\else
  \set receipt ''
\endif

begin transaction read only;

with subs as (
  select sub.id, sub.receipt_code, sub.submitted_at, sub.files, sub.triage, sub.handoff,
         ses.id as session_id, ses.attempt, ses.draft, ses.draft_seq
  from assess_impl.submissions sub
  join assess_impl.sessions ses on ses.id = sub.session_id
  where :'receipt' = '' or sub.receipt_code = :'receipt'
),
file_rows as (
  select s.receipt_code, s.attempt, s.draft_seq, 'file ' || k as item,
         case when s.draft->'files' ? k
              then case when s.draft->'files'->>k = s.files->>k then 'same' else 'differs' end
              else 'not saved' end as autosave,
         coalesce((
           select case when r.files->>k = s.files->>k then 'same' else 'differs' end
           from assess_impl.run_events r
           where r.session_id = s.session_id and r.files ? k
           order by r.requested_at desc limit 1), 'never run') as last_run,
         s.submitted_at
  from subs s, jsonb_object_keys(s.files) k
),
note_rows as (
  select s.receipt_code, s.attempt, s.draft_seq, 'triage notes' as item,
         case when s.draft ? 'triage' then case when s.draft->'triage' = s.triage then 'same' else 'differs' end else 'not saved' end,
         'n/a', s.submitted_at
  from subs s
  union all
  select s.receipt_code, s.attempt, s.draft_seq, 'handoff notes',
         case when s.draft ? 'handoff' then case when s.draft->>'handoff' = s.handoff then 'same' else 'differs' end else 'not saved' end,
         'n/a', s.submitted_at
  from subs s
)
select receipt_code as receipt, attempt, draft_seq as last_autosave_seq, item, autosave, last_run
from (select * from file_rows union all select * from note_rows) x
order by submitted_at, receipt_code, item;

rollback;
