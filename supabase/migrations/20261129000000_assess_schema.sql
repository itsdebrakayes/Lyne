-- DKS Technologies hiring assessment: private storage.
--
-- Lives in its own schema, which is NOT in the API's exposed schemas, and every
-- privilege is revoked from anon and authenticated: the only way in is the
-- assess-api edge function, connecting as the database owner. Nothing here
-- touches Lyne's own tables. Remove it all with: drop schema assess cascade;
--
-- Additive only: every statement is "if not exists", so re-applying it never
-- overwrites records.

create schema if not exists assess;
revoke all on schema assess from public, anon, authenticated;

create table if not exists assess.rubric_versions (
  version            text primary key,
  assessment_version text not null,
  definition         jsonb not null,
  created_at         timestamptz not null default now()
);

create table if not exists assess.sessions (
  id                 uuid primary key default gen_random_uuid(),
  token_hash         text not null unique,
  client_start_id    text unique,
  candidate_label    text not null,
  role               text not null,
  assessment_version text not null,
  round              text not null default 'round-1',
  is_test            boolean not null default false,
  started_at         timestamptz not null default now(),
  last_seen_at       timestamptz,
  draft              jsonb not null default '{}'::jsonb,
  draft_seq          bigint not null default 0,
  draft_saved_at     timestamptz,
  user_agent         text
);

-- One row per press of "Run tests". The unique key makes a retried request
-- (double-click, lost response) land on the row it already created.
create table if not exists assess.run_events (
  id               bigserial primary key,
  session_id       uuid not null references assess.sessions(id),
  level            smallint not null check (level in (1, 2)),
  client_run_id    text not null,
  status           text not null default 'running' check (status in ('running', 'done', 'error')),
  code             text not null,
  code_sha256      text not null,
  is_starter       boolean not null default false,
  checks           jsonb,
  passed           int,
  total            int,
  failed_check_ids text[] not null default '{}',
  error            text,
  requested_at     timestamptz not null default now(),
  completed_at     timestamptz,
  unique (session_id, client_run_id)
);
create index if not exists run_events_session_idx on assess.run_events (session_id, requested_at);

-- The final submission. Immutable: the trigger below refuses UPDATE and DELETE.
create table if not exists assess.submissions (
  id                uuid primary key default gen_random_uuid(),
  session_id        uuid not null unique references assess.sessions(id),
  receipt_code      text not null unique,
  client_submit_id  text,
  role              text not null,
  assessment_version text not null,
  rubric_version    text not null references assess.rubric_versions(version),
  code_level1       text not null,
  code_level2       text not null,
  qa_notes          text not null,
  runbook           text not null,
  technical         jsonb not null,
  technical_points  numeric(5,1) not null,
  started_at        timestamptz not null,
  submitted_at      timestamptz not null default now(),
  timing            jsonb not null
);

-- Mutable reviewer-owned facts about a submission, kept apart from the record itself.
create table if not exists assess.submission_meta (
  submission_id    uuid primary key references assess.submissions(id),
  excluded         boolean not null default false,
  exclusion_reason text,
  round            text,
  updated_at       timestamptz not null default now(),
  updated_by       text
);

-- Written grades, append-only: the newest row per (submission, response) is current.
create table if not exists assess.written_reviews (
  id             bigserial primary key,
  submission_id  uuid not null references assess.submissions(id),
  response       text not null check (response in ('qa_notes', 'runbook')),
  source         text not null check (source in ('model', 'reviewer')),
  status         text not null check (status in ('pending', 'complete', 'failed')),
  rubric_version text not null references assess.rubric_versions(version),
  criteria       jsonb,
  points         numeric(5,1),
  model          text,
  error          text,
  reviewer       text,
  reason         text,
  created_at     timestamptz not null default now()
);
create index if not exists written_reviews_sub_idx on assess.written_reviews (submission_id, response, id desc);

create table if not exists assess.cohorts (
  cohort_key         text primary key,
  role               text not null,
  assessment_version text not null,
  round              text not null,
  finalized_at       timestamptz,
  finalized_by       text,
  updated_at         timestamptz not null default now()
);

create table if not exists assess.reviewers (
  id               uuid primary key default gen_random_uuid(),
  email            text not null unique,
  display_name     text not null,
  password_hash    text,
  setup_token_hash text unique,
  setup_expires_at timestamptz,
  disabled         boolean not null default false,
  created_at       timestamptz not null default now()
);

create table if not exists assess.reviewer_sessions (
  token_hash  text primary key,
  reviewer_id uuid not null references assess.reviewers(id),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);

-- Who changed what. Append-only.
create table if not exists assess.audit_log (
  id     bigserial primary key,
  actor  text not null,
  action text not null,
  target text,
  before jsonb,
  after  jsonb,
  reason text,
  at     timestamptz not null default now()
);

create or replace function assess.refuse_change() returns trigger
language plpgsql as $$
begin
  raise exception 'assess.% is append-only', tg_table_name;
end $$;

drop trigger if exists submissions_immutable on assess.submissions;
create trigger submissions_immutable before update or delete on assess.submissions
  for each row execute function assess.refuse_change();
drop trigger if exists written_reviews_append_only on assess.written_reviews;
create trigger written_reviews_append_only before update or delete on assess.written_reviews
  for each row execute function assess.refuse_change();
drop trigger if exists audit_log_append_only on assess.audit_log;
create trigger audit_log_append_only before update or delete on assess.audit_log
  for each row execute function assess.refuse_change();

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'assess' loop
    execute format('alter table assess.%I enable row level security', t);
    execute format('revoke all on assess.%I from public, anon, authenticated', t);
  end loop;
end $$;
revoke all on all sequences in schema assess from public, anon, authenticated;
revoke execute on all functions in schema assess from public, anon, authenticated;
