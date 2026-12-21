# Hosting and deployment

How Lyne gets onto a server: what to provision, what must be true before it is
public, and what the upgrade path looks like. Written 2026-08-31.

Companion to [PROVIDER_SETUP.md](PROVIDER_SETUP.md), which covers the Apple,
Google and Supabase accounts.

---

## Contents

- [What is being hosted](#what-is-being-hosted)
- [Data residency — an open question, not a constraint](#data-residency--an-open-question-not-a-constraint)
- [The demo and first-pilot footprint](#the-demo-and-first-pilot-footprint)
- [Hardening checklist](#hardening-checklist)
- [Backups](#backups)
- [Deploying](#deploying)
- [Court traffic: what the server can carry](#court-traffic-what-the-server-can-carry)
- [When to grow](#when-to-grow)

---

## What is being hosted

Four things run on the server; two do not.

| Component | Path | Runs where |
|---|---|---|
| Backend API | `apps/backend` | Node/Express container on the droplet |
| MySQL | `database/` | Managed database, not on the droplet |
| Model worker | `apps/model` | Python container on the droplet, runs on boot then every 2h |
| Admin desktop (PWA) | `apps/admin-desktop` | Static build served over HTTPS |
| Marketing website | `apps/website` | Static, separate host — touches no customer data |
| Mobile app | `apps/mobile` | App Store / Play, not hosted |

Supabase handles authentication only and is already hosted by Supabase. It needs
no infrastructure from us.

---

## Data residency — an open question, not a constraint

Lyne stores `national_id` and `trn`, which makes where the database physically
sits a question a government client may reasonably ask.

**It is not being treated as a hard constraint,** for a concrete reason: no major
cloud has a Caribbean region. DigitalOcean's nearest is New York or Toronto; AWS's
is Northern Virginia or São Paulo; Azure and Google Cloud have none closer. If
in-country storage were an absolute requirement, no mainstream cloud could satisfy
it, and the realistic options would narrow to a Jamaican colocation provider or
**eGov Jamaica Limited**, which runs the government data centre.

So the plan is:

1. **Host the demo and first pilot on DigitalOcean.** Demo data is invented
   people; there is no residency question to answer about it at all.
2. **Ask each agency directly, before contract:** *“Does your procurement or IT
   policy require citizen data to be stored on infrastructure physically located
   in Jamaica?”*
3. **Keep the database portable** so that a yes is a migration, not a rewrite.
   Nothing in the schema or the app assumes a provider.

> Jamaica's Data Protection Act (2020) restricts transfer of personal data outside
> Jamaica unless the destination offers adequate protection or another lawful
> basis applies — closer in shape to the GDPR's adequacy model than to a hard
> localisation mandate. **This is a starting point for a conversation with a
> Jamaican attorney and the Office of the Information Commissioner, not legal
> advice, and not a settled reading.**

---

## The demo and first-pilot footprint

Sized for one agency with a dozen branches. Deliberately not sized for a national
rollout — that capacity would be paid for and unused, and real traffic numbers
should decide it.

| Component | Size | Monthly (list) | Why |
|---|---|---|---|
| Droplet | 2 vCPU / 4 GB | $24 | API + model worker, comfortably |
| Managed MySQL | 1 vCPU / 2 GB | $30 | Automated backups, point-in-time restore, one-click resize. **Not the $15 tier — see below** |
| Spaces | 250 GB | $5 | Off-box backup destination |
| Domain + TLS | — | $0 | Domain already owned; Let's Encrypt is free |
| **Total** | | **~$59** | |

**Why the 2 GB database rather than the 1 GB one.** `wait_time_records` was
measured at **0.71 MB per branch per day** — 793 MB of an 806 MB database after
35 days across 32 branches. With `RETENTION_MEASUREMENTS_MONTHS` now capping it
at 12 months that growth is bounded, but the steady state for one agency with
five branches is still around **1.3 GB**, and a 1 GB node gives MySQL roughly a
700 MB buffer pool. The executive dashboard is what sells this product and its
aggregate queries were measured at **3.5–4.7 seconds** against a local database
with more memory than that; running them off disk on an undersized node is the
wrong place to save $15. Resize up on evidence — but not down into a node the
working set never fitted in.

**Take the managed database rather than MySQL on the droplet.** It is $15 against
roughly $6 of droplet capacity, and it buys automated backups, point-in-time
restore and in-place resizing. The repository has a backup script precisely
because losing this data is unrecoverable; managed hosting means the restore path
does not depend solely on that script.

---

## Hardening checklist

All of this must be true before anything is publicly reachable.

- [ ] **Firewall: only 80 and 443 inbound.** Nothing else, including MySQL.
- [ ] **Database on the private network only.** A managed database is reached over
      DigitalOcean's VPC, never the public internet. `docker-compose.yml` already
      binds local MySQL to `127.0.0.1` rather than every interface.
- [ ] **Run `database/security/harden_database.sql`** against the production
      database. It strips the app login down to `SELECT, INSERT, UPDATE, DELETE,
      CREATE TEMPORARY TABLES` and drops `root@%`. It is idempotent — written
      GRANT → REVOKE → GRANT so re-running cannot leave the app on `USAGE`.
- [ ] **SSH keys only.** Password authentication and root login disabled.
- [ ] **Fail2ban** installed.
- [ ] **Unattended security upgrades** enabled.
- [ ] **TLS via Let's Encrypt**, with auto-renewal verified — not just installed.
- [ ] **`PORTAL_HANDOFF_SECRET` generated fresh** for production
      (`openssl rand -base64 48`). Never reuse a development value.
- [ ] **`ALLOW_DEMO_DATA_REFRESH` unset.** It is double-gated, and it should still
      never be set here.
- [ ] **Secrets in the environment, not the image.** No `.env` baked into a
      container layer.

### Verify the hardening actually took

```bash
# The app user must NOT hold DROP, ALTER or GRANT
mysql -h <host> -P <port> -u lyne -p -e "SHOW GRANTS FOR CURRENT_USER();"

# The invariant suite connects as the app user, so a pass also proves
# the restricted grants are sufficient for real work
MYSQL_HOST=<host> MYSQL_PORT=<port> MYSQL_USER=lyne MYSQL_PASSWORD=<pw> \
  MYSQL_DATABASE=lyne node apps/backend/scripts/check-integrity.mjs
```

---

## Backups

`scripts/backup-database.sh` dumps with `--single-transaction`, then **verifies**:
it decompresses the dump, checks MySQL's own completion marker, and confirms the
tables the product cannot run without are present. A dump that has never been read
back is a file, not a backup.

```bash
./scripts/backup-database.sh                  # production
./scripts/backup-database.sh --demo           # demo database
./scripts/backup-database.sh --restore FILE   # restore, with confirmation
```

Retention defaults to 14 days (`RETAIN_DAYS`).

Two rules that matter more than the script:

1. **Keep at least one copy somewhere this machine cannot reach.** A backup on the
   same disk as the database is lost to the same disk failure, and a backup
   reachable from a compromised host is reachable by whoever compromised it.
2. **Rehearse a restore before real data exists.** A restore that has never been
   performed is a hope, not a recovery plan.

---

## Deploying

**The executable version of this document is [`deploy/`](../deploy/)** — the
provisioning script, the production compose file, the Caddy config, the managed
database initialiser, and a `verify.sh` that re-checks the hardening list above
on the box. Start at [deploy/README.md](../deploy/README.md); what follows is
the shape it implements.

Production runs `deploy/docker-compose.prod.yml`, which is **standalone rather
than an overlay** on `docker-compose.yml`: compose merges files but cannot delete
a service, and the one thing production must not inherit is the local `db`
container. The database is managed; two MySQLs, one of them empty and unnoticed,
is a failure worth designing out.

The API is a **built image** — backend source changes do not take effect until it
is rebuilt.

```bash
docker compose --project-directory . -f deploy/docker-compose.prod.yml build api
docker compose --project-directory . -f deploy/docker-compose.prod.yml up -d
```

> **A managed database refuses plaintext connections.** Both the API and the
> Python model worker take `MYSQL_SSL=true` and `MYSQL_SSL_CA`, pointing at the
> provider's CA certificate. Without them the first deploy fails at boot with
> *"Connections using insecure transport are prohibited"*, which reads like an
> outage and is a missing environment variable.

Migrations in `database/migrations/` run in order via `database/docker-init.sh` on
first volume creation — which is a mechanism that exists only inside the MySQL
image. On a managed database, `deploy/init-managed-db.sh` performs the same
steps in the same order over the network, once. For an existing database, apply new migrations explicitly;
they are numbered and each is idempotent.

Production runs `docker-compose.yml` alone. The demo overlay
(`-f docker-compose.yml -f docker-compose.demo.yml`) adds the seeded database and
exists only on the `demo` branch.

---

## Court traffic: what the server can carry

Measured on 21 December 2026 with `tools/loadtest/court-morning.mjs`, which
replays a court morning against a copy of the stack in Docker: phones on the
ticket screen, 16 clerks calling and recording, 3 managers, 4 kiosks and 6 lobby
screens. Nothing in it touches the real database or Supabase.

**Phones are the load.** 95–99% of requests are phones asking about their own
ticket. One phone with the ticket screen open makes 0.53 requests a second. The
phone app after 21 December makes 0.33: the ticket screen no longer asks
`/tickets/active` once it has its ticket. That is 38% fewer requests and about
30% less database work. It reaches people with the next app release.

### What was wrong, and what changed

| Found | Before | After |
|---|---|---|
| The general limit counted a whole address as one caller, so a courthouse Wi-Fi shared 1,000 requests per 15 minutes | 150 phones: 2,570 of 4,951 requests refused, every kiosk check-in among them | None refused, at any size tested |
| Every request asked Supabase who was calling (80–250 ms from the droplet; the test copies it at 110 ms) | Half of requests took 118 ms or more | 4 ms; the token's signature is checked in the API |
| Every request rewrote the caller's row in `user_sessions`: 64% of all database time | 2.6 ms of database CPU per request at 400 phones | 1.6 ms; the row is written once a minute |
| One Node process used one of the droplet's two CPUs | Limit: one CPU | `WEB_CONCURRENCY` workers, with limits and jobs shared correctly |
| Two people checked in at the same moment could deadlock on shared rows (`FOR UPDATE` over a join locked every table in it) | Check-ins failed under load | `FOR UPDATE OF` the one row; a repo check keeps it so |

### How fast is a production CPU?

A CPU cap in Docker limits how many CPUs, not how fast. The same fixed job takes
224 ms on the M1 Pro these runs used and 1,045 ms on the droplet, so one
production CPU does **about a fifth** of the work (4.7 times slower). A figure
read straight off a laptop would promise five times what production can carry.

### Capacity

**These are estimates, not proof.** They are worked out from the CPU each request
used in one-minute runs at the laptop's own speed (150 to 1,500 phones, two
requests failed in all), multiplied by 4.7, stopping at 70% busy. The database
runs out first at both sizes.

| Size | Comfortable | Phones on the ticket screen, today's app | With the next app release |
|---|---|---|---|
| Now: 2 vCPU / 4 GB, database 1 vCPU / 2 GB | 70–95 requests/s | 130–180 | about 180–250 |
| 4 vCPU / 8 GB with 4 workers, database 2 vCPU / 4 GB | 145–180 requests/s | 270–340 | about 370–480 |

Treat these as the hopeful end, because:

- **Slowing the containers to production's speed did not confirm them.** At the
  present size, 75 phones were served in both runs, but 95% of phone requests took
  under 0.16 s in one and up to 3.5 s in the other. 150 phones fell behind in
  both. Docker slows a container by freezing it, and the laptop was busy, so this
  says "less than the table", not how much less.
- **One run with 4 workers stalled for several seconds at 800 phones** and not at
  1,500. The cause was not found.
- The managed database's own CPU was not measured (assumed to be the droplet's
  class), nor the model worker and Caddy sharing the droplet, nor a database
  holding a year of history.

Against the expected traffic (estimates from the courts' published yearly figures;
no court has given a daily headcount):

| Day | Peak | Size |
|---|---|---|
| An ordinary day at the Supreme Court and the Traffic Court together | about 65 requests/s | 4 vCPU / 8 GB and a 2 vCPU / 4 GB database. The present size would be at its limit |
| A Traffic Court public day | about 150 requests/s | That size would be at its limit: go one size up for the day |
| Everyone waiting has the app open | 200–500 requests/s | Beyond both sizes. Replace polling with push first |

**Before a court goes live,** run the same test against a droplet and managed
database of the chosen size, rented for an hour. Only that settles the number.
Resizing production needs the owner's approval.

### Running it again

```bash
node tools/loadtest/court-morning.mjs --cpu-speed 1 --workers 2 --steps 150,400
```

That runs at this machine's own speed, which is the steady way to compare two
versions of the code; it prints requests, failures, waiting times and CPU for each
step. Without `--cpu-speed 1` it slows the containers to production's speed, which
is rougher (above). The other options are at the top of the file. Quit heavy
programs first: a busy or swapping laptop gives nonsense. After a droplet resize,
measure its CPU again (`tools/loadtest/lib/cpuSpeed.js` says how).

---

## When to grow

Resize on evidence, not on anticipation. The signals:

| Signal | Action |
|---|---|
| Sustained database CPU > 70% | Resize the managed database (in place, minimal downtime). It is the first thing to run out in a court morning |
| Droplet CPU > 70% in a morning rush | Resize the droplet and set `WEB_CONCURRENCY` to its vCPU count |
| A public day or other known rush | Size up the day before and back down after; it is billed by the hour |
| Connection pool saturation | Raise `DB_POOL_SIZE` (workers × pool must stay under the database's connection limit), then add a read replica for analytics |
| Model worker overrunning its 2h window | Move it to its own droplet |
| Second agency onboarded | Review whether tenants share a database or get their own |

That last one is a product decision as much as an infrastructure one: the README
describes per-company deployments, and the tenant checks in the API are a second
line of defence rather than the only one.

---

## Related

- [PROVIDER_SETUP.md](PROVIDER_SETUP.md) — Apple, Google, Supabase, code signing
- [pre-launch-security-checklist.md](pre-launch-security-checklist.md)
- [../README.md](../README.md) — architecture and the branch model
