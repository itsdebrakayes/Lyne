-- Invitation-only entry for the DKS Technologies assessment.
--
-- A candidate starts by typing the name and email they were invited with. Each
-- invite has at most one session; entering the same name and email again, on
-- any browser, continues that session with its original start time. A session
-- can therefore be reached by several browser keys, kept in session_keys.

create table if not exists assess.invites (
  id          uuid primary key default gen_random_uuid(),
  email       text not null unique check (email = lower(email)),
  name        text not null,
  is_test     boolean not null default false,
  disabled    boolean not null default false,
  created_by  text not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table assess.sessions add column if not exists invite_id uuid references assess.invites(id);
create unique index if not exists sessions_one_per_invite on assess.sessions (invite_id) where invite_id is not null;

create table if not exists assess.session_keys (
  token_hash  text primary key,
  session_id  uuid not null references assess.sessions(id) on delete cascade,
  created_at  timestamptz not null default now()
);
create index if not exists session_keys_session on assess.session_keys (session_id);

insert into assess.session_keys (token_hash, session_id)
select token_hash, id from assess.sessions
on conflict (token_hash) do nothing;

alter table assess.invites enable row level security;
alter table assess.session_keys enable row level security;
revoke all on assess.invites from public, anon, authenticated;
revoke all on assess.session_keys from public, anon, authenticated;
