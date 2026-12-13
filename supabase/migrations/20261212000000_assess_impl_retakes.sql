-- Software Implementation Specialist assessment: one reviewer-granted retake.
--
-- A reviewer can give a candidate who has submitted one more attempt. The
-- grant records who gave it, when, why and which submitted attempt it follows,
-- and never changes. The candidate's next sign-in with the same name and email
-- opens attempt 2: a new session with its own start time, autosave, check runs,
-- submission, grade and receipt. Attempt 1 and everything hanging off it stay
-- exactly as they were.
--
-- The database holds the limits itself: one grant per invitation, at most two
-- attempts per invitation, and an attempt 2 only through a grant for the same
-- invitation. Additive: every existing session becomes attempt 1.

alter table assess_impl.sessions add column if not exists attempt int not null default 1;
alter table assess_impl.sessions add column if not exists retake_grant_id uuid unique;

create unique index if not exists impl_sessions_id_invite on assess_impl.sessions (id, invite_id);
create unique index if not exists impl_submissions_id_session on assess_impl.submissions (id, session_id);

create table if not exists assess_impl.retake_grants (
  id                     uuid primary key default gen_random_uuid(),
  invite_id              uuid not null unique references assess_impl.invites(id),
  original_session_id    uuid not null unique,
  original_submission_id uuid not null unique,
  granted_by             text not null,
  reason                 text not null check (length(btrim(reason)) >= 10),
  granted_at             timestamptz not null default now(),
  unique (id, invite_id),
  foreign key (original_session_id, invite_id) references assess_impl.sessions (id, invite_id),
  foreign key (original_submission_id, original_session_id) references assess_impl.submissions (id, session_id)
);

-- One session per (invitation, attempt) in place of one per invitation. Until
-- a grant exists every insert is attempt 1, so a second sign-in still meets the
-- same conflict it always did.
alter table assess_impl.sessions drop constraint if exists sessions_invite_id_key;
create unique index if not exists impl_sessions_invite_attempt on assess_impl.sessions (invite_id, attempt);

alter table assess_impl.sessions drop constraint if exists impl_sessions_attempt_shape;
alter table assess_impl.sessions add constraint impl_sessions_attempt_shape
  check (attempt in (1, 2) and (attempt = 1) = (retake_grant_id is null));

-- Deferrable so the synthetic clean-up can remove a test grant and its sessions in one transaction.
alter table assess_impl.sessions drop constraint if exists impl_sessions_retake_grant_fk;
alter table assess_impl.sessions add constraint impl_sessions_retake_grant_fk
  foreign key (retake_grant_id, invite_id) references assess_impl.retake_grants (id, invite_id)
  deferrable initially immediate;

drop trigger if exists retake_grants_append_only on assess_impl.retake_grants;
create trigger retake_grants_append_only before update or delete on assess_impl.retake_grants
  for each row execute function assess_impl.refuse_change();

alter table assess_impl.retake_grants enable row level security;
revoke all on assess_impl.retake_grants from public, anon, authenticated;
