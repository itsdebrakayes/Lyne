-- Input-integrity evidence for the DKS Technologies assessment.
--
-- The candidate's browser counts blocked pastes, text that arrived without key
-- presses, script-generated events, typing rhythm and pointer movement. The
-- running copy lives on the session; the copy taken at submit is frozen on the
-- submission, which stays immutable. Reviewers see it as a prompt for the
-- interview. It never changes a score.

alter table assess.sessions add column if not exists integrity jsonb not null default '{}'::jsonb;
alter table assess.submissions add column if not exists integrity jsonb;
