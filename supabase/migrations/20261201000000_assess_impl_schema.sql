-- DKS Technologies Software Implementation Specialist assessment: private storage.
--
-- A separate schema from the QA assessment (`assess`), so invitations,
-- sessions, submissions and scores never mix. Reviewers are the same people
-- for every assessment: their accounts and sign-in sessions stay in `assess`.
--
-- Like `assess`, this schema is NOT in the API's exposed schemas and every
-- privilege is revoked from anon and authenticated: the only way in is the
-- assess-impl-api edge function, connecting as the database owner.
-- Additive only. Remove it all with: drop schema assess_impl cascade;

create schema if not exists assess_impl;
revoke all on schema assess_impl from public, anon, authenticated;

create table if not exists assess_impl.rubric_versions (
  version            text primary key,
  assessment_version text not null,
  definition         jsonb not null,
  created_at         timestamptz not null default now()
);

create table if not exists assess_impl.invites (
  id          uuid primary key default gen_random_uuid(),
  email       text not null unique check (email = lower(email)),
  name        text not null,
  is_test     boolean not null default false,
  disabled    boolean not null default false,
  created_by  text not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- One session per invitation. Entering the same name and email again, on any
-- browser, continues it with its original start time.
create table if not exists assess_impl.sessions (
  id                 uuid primary key default gen_random_uuid(),
  invite_id          uuid not null unique references assess_impl.invites(id),
  token_hash         text not null unique,
  candidate_label    text not null,
  role               text not null,
  assessment_version text not null,
  is_test            boolean not null default false,
  started_at         timestamptz not null default now(),
  last_seen_at       timestamptz,
  draft              jsonb not null default '{}'::jsonb,
  draft_seq          bigint not null default 0,
  draft_saved_at     timestamptz,
  integrity          jsonb not null default '{}'::jsonb,
  user_agent         text
);

create table if not exists assess_impl.session_keys (
  token_hash  text primary key,
  session_id  uuid not null references assess_impl.sessions(id) on delete cascade,
  created_at  timestamptz not null default now()
);
create index if not exists impl_session_keys_session on assess_impl.session_keys (session_id);

-- One row per press of "Run checks". The unique key makes a retried request
-- land on the row it already created.
create table if not exists assess_impl.run_events (
  id               bigserial primary key,
  session_id       uuid not null references assess_impl.sessions(id),
  part             text not null check (part in ('1a', '2a', '2b')),
  client_run_id    text not null,
  status           text not null default 'running' check (status in ('running', 'done', 'error')),
  files            jsonb not null,
  files_sha256     text not null,
  is_starter       boolean not null default false,
  checks           jsonb,
  tests            jsonb,
  supplied_passed  boolean,
  passed           int,
  total            int,
  failed_check_ids text[] not null default '{}',
  error            text,
  requested_at     timestamptz not null default now(),
  completed_at     timestamptz,
  unique (session_id, client_run_id)
);
create index if not exists impl_run_events_session_idx on assess_impl.run_events (session_id, requested_at);

-- Each use of the offline simulator: what was tried, not the result. Evidence
-- for the reviewer that the outage, restart and reconnect paths were exercised.
create table if not exists assess_impl.sim_events (
  id          bigserial primary key,
  session_id  uuid not null references assess_impl.sessions(id),
  steps       int not null,
  actions     jsonb not null,
  files_sha256 text not null,
  at          timestamptz not null default now()
);
create index if not exists impl_sim_events_session_idx on assess_impl.sim_events (session_id, at);

-- The final submission. Immutable: the trigger below refuses UPDATE and DELETE.
create table if not exists assess_impl.submissions (
  id                 uuid primary key default gen_random_uuid(),
  session_id         uuid not null unique references assess_impl.sessions(id),
  receipt_code       text not null unique,
  client_submit_id   text,
  role               text not null,
  assessment_version text not null,
  rubric_version     text not null references assess_impl.rubric_versions(version),
  files              jsonb not null,
  triage             jsonb not null,
  handoff            text not null,
  technical          jsonb not null,
  technical_points   numeric(5,1) not null,
  started_at         timestamptz not null,
  submitted_at       timestamptz not null default now(),
  timing             jsonb not null,
  integrity          jsonb
);

create table if not exists assess_impl.submission_meta (
  submission_id    uuid primary key references assess_impl.submissions(id),
  excluded         boolean not null default false,
  exclusion_reason text,
  updated_at       timestamptz not null default now(),
  updated_by       text
);

-- Written grades, append-only: the newest row per (submission, response) is current.
create table if not exists assess_impl.written_reviews (
  id             bigserial primary key,
  submission_id  uuid not null references assess_impl.submissions(id),
  response       text not null check (response in ('triage', 'handoff')),
  source         text not null check (source in ('model', 'reviewer')),
  status         text not null check (status in ('pending', 'complete', 'failed')),
  rubric_version text not null references assess_impl.rubric_versions(version),
  criteria       jsonb,
  points         numeric(5,1),
  model          text,
  error          text,
  reviewer       text,
  reason         text,
  created_at     timestamptz not null default now()
);
create index if not exists impl_written_reviews_sub_idx on assess_impl.written_reviews (submission_id, response, id desc);

-- Reviewer credit for reasoning the checks could not see. Append-only: the
-- newest row per (submission, area) is current. Each needs a reason.
create table if not exists assess_impl.adjustments (
  id            bigserial primary key,
  submission_id uuid not null references assess_impl.submissions(id),
  area          text not null check (area in ('setup', 'incident', 'continuity', 'handoff')),
  points        numeric(4,1) not null,
  reason        text not null check (length(reason) >= 10),
  reviewer      text not null,
  created_at    timestamptz not null default now()
);
create index if not exists impl_adjustments_sub_idx on assess_impl.adjustments (submission_id, area, id desc);

create table if not exists assess_impl.audit_log (
  id     bigserial primary key,
  actor  text not null,
  action text not null,
  target text,
  before jsonb,
  after  jsonb,
  reason text,
  at     timestamptz not null default now()
);

create or replace function assess_impl.refuse_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'assess_impl.% is append-only', tg_table_name;
end;
$$;

drop trigger if exists submissions_immutable on assess_impl.submissions;
create trigger submissions_immutable before update or delete on assess_impl.submissions
  for each row execute function assess_impl.refuse_change();
drop trigger if exists written_reviews_append_only on assess_impl.written_reviews;
create trigger written_reviews_append_only before update or delete on assess_impl.written_reviews
  for each row execute function assess_impl.refuse_change();
drop trigger if exists adjustments_append_only on assess_impl.adjustments;
create trigger adjustments_append_only before update or delete on assess_impl.adjustments
  for each row execute function assess_impl.refuse_change();
drop trigger if exists audit_append_only on assess_impl.audit_log;
create trigger audit_append_only before update or delete on assess_impl.audit_log
  for each row execute function assess_impl.refuse_change();

do $$
declare t text;
begin
  foreach t in array array['rubric_versions', 'invites', 'sessions', 'session_keys', 'run_events', 'sim_events',
                           'submissions', 'submission_meta', 'written_reviews', 'adjustments', 'audit_log'] loop
    execute format('alter table assess_impl.%I enable row level security', t);
    execute format('revoke all on assess_impl.%I from public, anon, authenticated', t);
  end loop;
end $$;
revoke all on function assess_impl.refuse_change() from public, anon, authenticated;
