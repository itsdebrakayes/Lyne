# Lyne

**Digital queue management and predictive analytics for multi-branch organisations, starting in Jamaica.**

Customers join a line from their phone, watch their place move, and arrive when it is nearly their turn. Organisations run their counters from a desktop app, and a predictive layer tells them when lines will form, why, and how many counters to open.

This README is the handbook for anyone working on the system. It explains what every part is, where it runs, how changes reach production, and where the deeper documents are. If something here disagrees with the code, the code wins: fix this file in the same change.

---

## Contents

1. [Status at a glance](#1-status-at-a-glance)
2. [Branches and how work flows](#2-branches-and-how-work-flows)
3. [Repository map](#3-repository-map)
4. [The surfaces](#4-the-surfaces)
5. [Architecture](#5-architecture)
6. [Production environment](#6-production-environment)
7. [Configuration (environment variables)](#7-configuration-environment-variables)
8. [Database](#8-database)
9. [Background jobs](#9-background-jobs)
10. [Notifications](#10-notifications)
11. [Security model](#11-security-model)
12. [Analytics and machine learning](#12-analytics-and-machine-learning)
13. [Local development](#13-local-development)
14. [Testing and CI](#14-testing-and-ci)
15. [Deploying a change to production](#15-deploying-a-change-to-production)
16. [Backups and restore](#16-backups-and-restore)
17. [Mobile releases (App Store and Google Play)](#17-mobile-releases-app-store-and-google-play)
18. [Desktop admin releases](#18-desktop-admin-releases)
19. [Website](#19-website)
20. [Monitoring](#20-monitoring)
21. [Product decisions and feature flags](#21-product-decisions-and-feature-flags)
22. [Onboarding a new organisation](#22-onboarding-a-new-organisation)
23. [Where the other documents are](#23-where-the-other-documents-are)
24. [What is still open](#24-what-is-still-open)

---

## 1. Status at a glance

As of October 2026:

| Part | Where | State |
|---|---|---|
| API | `https://api.uselyne.com` | Live on a DigitalOcean droplet |
| Web admin | `https://admin.uselyne.com` | Live, served by the same droplet |
| Database | DigitalOcean managed MySQL (private VPC host) | Live; nightly verified backups with an off-site copy |
| Auth | Supabase project **Lyne** | Live; email + password; auth email sent through Resend SMTP |
| Android app | Google Play, `com.lyne.mobile` | Live in production |
| iOS app | App Store, `com.lyne.mobile` | Live since 16 November 2026 (1.0.0); 1.0.1 carries the kiosk "Get My Ticket" fix |
| Website | `https://uselyne.com` (GoDaddy) | Live |
| Desktop admin | macOS / Windows / Linux installers | Builds; Windows signing certificate not yet bought |

Version 1 is **free for everyone**. Payments, subscriptions and in-app purchases are switched off (see [§21](#21-product-decisions-and-feature-flags)).

No real organisation is live yet. Production holds exactly one tenant: **Blue Harbour Civic Centre (Demonstration)**, a fictional organisation that exists so App Review can use the app (see [§17](#17-mobile-releases-app-store-and-google-play)).

---

## 2. Branches and how work flows

There are three long-lived branches. They hold the **same application code**; they differ in what data and tooling they carry.

| Branch | What it is | Deployed to |
|---|---|---|
| **`production`** | The shipped system with **no demo data and no demo tooling**. Starts empty for a new organisation. This is the GitHub default branch. | `api.uselyne.com`, `admin.uselyne.com` |
| **`staging`** | Where all work happens. Carries the demo seeds too, so changes can be tested against realistic data. | Developer machines |
| **`demo`** | `staging` plus the sales sandbox: three seeded agencies, staff logins for every role, a live day of queue activity. | `demo-api.uselyne.com` (sales demos) |

### The flow

```
feature work ──► staging ──(merge when tested)──► production   (no demo files)
                    └──────(merge when tested)──► demo         (keeps demo files)
```

1. Branch from `staging` (or commit straight to it for small fixes).
2. Test against local Docker, and on a phone for anything mobile.
3. Merge `staging` into `production`. Then deploy ([§15](#15-deploying-a-change-to-production)).
4. Merge `staging` into `demo` when the sales sandbox should get the change.

**Rules** (also in `CLAUDE.md`, which AI coding agents read before committing)

- Never commit to `production` or `demo` directly. If an emergency fix has to go to `production` first, merge it back into `staging` the same day.
- `production` must never contain `database/demo_*.sql`, `database/seed.sql`, `docker-compose.demo.yml`, `scripts/demo-*.sh`, `README.demo.md`, `apps/backend/scripts/sync-demo-test-accounts.js`, `apps/backend/scripts/demo-switch.js` or any `apps/backend/scripts/seed-demo-*.js` (healthcare, bank history, judiciary). These ship on `staging` and `demo` only. Because they are absent from `production` and untouched on `staging`, an ordinary merge keeps them out. If a merge ever brings one in, delete it in the merge commit.
- Do not create real-agency data anywhere public. The demo agencies are named after real Jamaican government bodies (TAJ, PICA, NHT) with whom there is no agreement. They live only on the private demo server and must never reach production or a store reviewer (App Store 5.2.1, Play impersonation policy).
- Old branches are not deleted outright. They are kept as tags named `archive/<branch>`. The tree as it was before the October 2026 clean-up is tagged `archive/pre-cleanup-2026-10-13`.

---

## 3. Repository map

```
apps/
  mobile/          Expo (React Native) customer app — iOS and Android
  admin-desktop/   React + Electron staff app; the same build is the web admin
  station/         Lyne Station: the Windows app that makes a PC a kiosk or a lobby TV (docs/STATION_INSTALL.md)
  backend/         Node/Express API over MySQL; background jobs live in src/jobs
  model/           Python analytics worker (six models) — runs in its own container
  website/         Marketing site (uselyne.com), built by godaddy-build.mjs
database/
  schema.sql       Base schema
  migrations/      Numbered, append-only migrations (001…068)
  security/        harden_database.sql — least-privilege grants for the app login
  checks/          Read-only health checks (review_readiness.sql)
  review_tenant_seed.sql / review_tenant_history.sql   The ONLY seeds allowed on production
  docker-init.sh   Local Docker bootstrap (schema → migrations → optional demo seeds)
deploy/            Everything for the droplet: compose file, Caddyfile, deploy/verify/backup scripts, env example
supabase/          Supabase config, edge functions, email templates, Supabase-side migrations
docs/              Design, operations and launch documents (index in §23)
tools/checks/      Lint rules and repo checks that turn corrections into failures (§14)
tools/loadtest/    The court-morning load test (docs/HOSTING.md, "Court traffic")
legal/             Privacy policy, terms, account deletion, cookie and refund policy (source text)
e2e/               Playwright end-to-end tests
store-assets/      App Store / Play screenshots and graphics
scripts/           Local helpers (backup-database.sh is for LOCAL Docker only)
design-specs/      Specs for shipped UI pieces (desktop chrome, queue notifications)
godaddy-build.mjs / godaddy-server.mjs   Build and serve the website on GoDaddy
docker-compose.yml Local development stack
```

Never committed: `.env` files, `secrets/`, `*.p8`, `*.p12`, keystores, `backups/`, build output. See `.gitignore`.

---

## 4. The surfaces

### Customer mobile app — `apps/mobile`

Expo / React Native. Bundle id and package are both **`com.lyne.mobile`**, URL scheme `lyne`. These are permanent once published.

- Browse participating organisations, branches and services; see the live wait before going.
- Home and Search (before anything is typed) recommend only places within reach, nearest first: the phone's country, and a distance sized to it (about 50 miles in Jamaica, 200 miles by default; `apps/mobile/src/lib/nearbyRule.ts`). Search before typing lists the whole country, nearest first; a typed name searches everywhere. With nothing in reach, Home falls back to the whole country, then to everything, and says so in the heading. A line or ticket uses its organisation's words (`lib/placeWords.ts`): a hospital patient is "being seen", not "at the counter".
- Join a line remotely, get a numbered ticket, watch position and estimated wait, get notified when called.
- **Lyne Helper**: recommends good times to visit, can join a line on the customer's behalf, or watch a recommended window and join automatically. "Let people pass if I'm late" gives the place to whoever is behind, up to three turns.
- Plan your visit, busy-times heatmap, week planner (driven by the model worker).
- A Line Helper can be cancelled before it joins: an X at the top of Helper scheduled, or "Cancel this helper" under it (both confirm, then `PATCH /api/line-helper/:id` with `release`); once it has joined the same controls release the place. The X on the Line Helper form leaves planning without scheduling and returns to where it began.
- **Every screen fills the phone.** A screen's scroll is `components/ScreenScroll.tsx` with `over="tabBar"`, `"nothing"` or a pinned bar's measured height (`useFooterRoom`): it ends the content at what floats over it, Android's navigation buttons included, and stretches short content so its main card (chart, week grid, plan) reaches the foot. A screen never pads the end of its own scroll; the lint rule in `tools/checks/eslint.config.mjs` refuses it.
- Live Activities on iOS (lock screen and Dynamic Island).
- Account deletion in Settings (type `DELETE` to confirm). Required by both stores.
- **Sign-up asks people to accept** the Terms of Use and Privacy Policy (a required checkbox; both open in the app before an account exists). The acceptance is kept on the Supabase account as `terms_accepted_at` and `terms_version` (`TERMS_VERSION` in `lib/legalContent.ts`; change it whenever the wording changes). Apple and Google sign-in carry a line saying continuing means agreeing.
- **Account** (tap the name card in Settings): a profile header, then Personal details, Sign-in and security (including Sign out of all devices) and Your data (Download my data). Settings, Account and Privacy share `components/SettingsGroup.tsx`. Name changes at once; email changes only after a 6-digit code to the new address (and the current one when Supabase's Secure Email Change is on; the Change Email Address template must carry `{{ .Token }}`); password changes with the current password or an emailed code, then every other device is signed out. Sign-in with an unconfirmed email sends a fresh code and opens the code screen.
- **Signing out stops notifications**: the phone's push token is removed (`POST /api/notifications/unregister-device`, no sign-in needed; retried on next launch if offline), and reminders scheduled on the phone, the live-ticket notification and the badge are cleared. Signing in moves the phone's token to the new account at once (when notifications are already allowed), so only that account's alerts arrive. Sign out of all devices (`/api/auth/signout-everywhere`) ends every Supabase session and removes every token.
- **Download my data** (Account, and Privacy and security): `/api/auth/export` as a JSON file through the share sheet. Documents are not in it because they never leave the phone.
- **Update notice**: on launch the app reads `/api/app/version`. Older than `APP_*_LATEST`: a card above the tab bar with the app icon, the version, `APP_*_NOTES` (one line on what is new, optional) and Update / Not now; it fades on its own. Older than `APP_*_MINIMUM`: a full screen with one Update button, kept for versions that truly no longer work. A store without `APP_*_URL` gets none. Raise these in `/srv/lyne/.env` after each release goes live.
- **Rate Lyne** in Settings > Support: the store's own rating sheet, or the store page.
- The Notifications screen says when notifications are off and opens the phone's Settings.
- Free in version 1; the premium screens exist but `PAYMENTS_ENABLED` is false and everyone has every feature.
- **Kiosk** (`screens/kiosk/`, on an iPad signed in as a `kiosk_clerk`, or a kiosk computer running Lyne Station): the self-service kiosk at a location's entrance. It stands upright: every size is one unit of the screen (`Stage` in `kit.tsx`), so the same drawing fills a floor stand and an iPad, and in a wide window keeps its upright shape in the middle. It is always light.
  - It rests on **Welcome / Tap To Begin**. A touch anywhere opens **Touch What You Need**: a blue card for people who are expected (I Have A Court Date, or I Have An Appointment) and one card for each of the location's services with its wait. The kiosk lists services, never counters or desks. Up to five cards stand on one screen; more turn like pages, three or four to a page, by a swipe or the arrows (`pagesOf` in `lib/kioskFlow.ts`). A location with more than six services whose names sort into kinds asks **What Do You Need Today?** first (`kindsOf`). With nothing open it says so and keeps the blue card.
  - Then one question to a screen, on the kiosk's own keys. Which questions, in which order and in what words is `lib/kioskFlow.ts`: a court asks the case number and the last name; a hospital its own questions, date of birth and reason; Text Me is offered only where the location's texts are on (`GET /api/sms/status`).
  - The ticket shows the number, or the courtroom to go to, the people or matters ahead and the wait, and clears after 25 seconds. People ahead is the API's `waiting_position` (how many are in front now), not `position`, the day's running number.
  - Untouched for 60 seconds, a half-finished check-in asks **Still There?** and clears at 80, so nobody sees the last person's details. A kiosk that cannot reach Lyne says **Back Soon** and names who to see, and comes back by itself.

Builds are made with EAS ([§17](#17-mobile-releases-app-store-and-google-play)).

### Staff admin — `apps/admin-desktop`

React + Vite, wrapped in Electron for the installed desktop app. The same build is served as the **web admin** at `admin.uselyne.com`. The kiosk is not part of it: see Lyne Station below.

Role dashboards:

| Role | Scope |
|---|---|
| `line_staff` | Their counter: call, verify by code, serve, transfer, skip / no-show |
| `supervisor` | A section of a branch (migration 043: `branch_sections`, `staff.section_id`): only that section's lines, staff, counters, clients and patterns. Without a section, the whole branch. Can close and reopen session registration, register walk-ups at the door, and end a session's day |
| `manager` | One branch: open/close queues, assign counters, branch analytics and targets |
| `executive` | The whole organisation: analytics, targets, trends, reports |
| `kiosk_clerk` | Walk-in intake only; issues `channel='kiosk'` tickets for people without the app |
| `platform_admin` | Lyne staff only; can create organisations (no UI yet; done via API/SQL) |

**Transfers between lines** (migration 049). While serving someone, the desk can press **Transfer** and send them to any other open line at the same branch (triage to radiology, assessment to cashier), with an optional handover note that only staff see. `POST /api/tickets/:id/transfer` closes the old ticket as `served` with `closed_reason = 'transferred'` (counted as a finished visit everywhere, never as incomplete) and opens a new ticket in the new line's own numbering (`RAD-004`), linked both ways (`transferred_from_ticket_id` / `transferred_to_ticket_id`). The new ticket is placed by `journey_started_at`, when the person first arrived, which is carried across every hop: they go in front of the first waiting person who arrived after them, never to the back. A person can be transferred any number of times. The waiting row and the desk show "From Triage · TRI-012" and the note; the patient's phone follows to the new ticket, says where it came from, and restarts the lock-screen ticket with the new number. `GET /api/tickets/:id/transfer-targets` lists the lines it can go to. The branch report's journeys chapter counts transfers and their from-to paths, and notes how many arrivals came by transfer (the receiving line counts the person again).

A manager can switch Line Helper off for their branch (Settings → "Let Lyne Hold A Place For Customers"). The change is audit-logged.

**Settings** has its own menu (`components/dashboard/SettingsMenu.tsx`, used by both the manager's and the executive's Settings): a "Find a setting" box, whose settings they are, then the sections in groups, the chosen one on the right. The manager's are General, People, Services (Courtrooms And Desks in a court), On The Floor (Line Helper, overflow, texting), Closures And Outages, Lobby Screens and Kiosks And Screens; Two-Factor Sign-In and Microsoft Account; and Alerts To Me. The executive's are General, Branches (Courts), Services, People, Closures And Outages, Lobby Screens, Kiosks And Screens and What The Public Sees; Two-Factor Sign-In, Microsoft Account, Your Data and Activity Log. A section is one entry in the list the tab passes, never a second layout.

**People, lines and locations** are kept by the organisation itself in Settings.
- **People** (`PeoplePanel.tsx`, `/api/staff-invite`, `/api/staff`): a manager asks for line staff and supervisors, an executive for managers too. Nobody types a password for anyone else. DKS approves each request (`bash deploy/staff-requests.sh list | approve <id> | decline <id> "why"`), the person opens their link (`/#/invite/<code>`, seven days, one use) and chooses their own password. Lyne emails the link when Resend is set up; otherwise the manager copies it. Switching someone off signs them out and keeps their records.
- **Services / Courtrooms And Desks** (`LinesPanel.tsx`, `/api/lines`, `src/utils/locationLines.js`): add, rename, close and reopen. In a court a courtroom either has its own line (Supreme Court) or shares one (a public day in several courtrooms). A line people are waiting in cannot be closed, a closed desk cannot be given to anyone, and only an executive renames a service other branches also offer.
- **Branches / Courts** (`LocationsPanel.tsx`, executive only): address, parish, phone, hours and days.
- **Forgotten your password?** on the sign-in screen emails a 6-digit code and takes a new password.
- **Activity Log:** every change a manager or executive makes is there, written when it is made; one the server refused reads "… Refused". The repo check `changes-are-logged` fails on a route that leaves this out.

**First-run setup** (`pages/SetupWizard.tsx`, `/setup`): an executive whose organisation has no location yet lands here. Five steps on a dark panel with a tip for each (first location, its services, how many windows serve each, targets, review), worded from the sector's vocabulary, and nothing is written until Create And Finish. The lines it offers come from `suggestedLines` in `hooks/sectorExamples.ts`: a court is offered courtrooms, a registry and an information desk, a lender tellers and loans, and a sector with no list of its own general lines, never another sector's. In a court each line gets one desk carrying the courtroom's name. If saving stops part way, what was saved is kept and Create And Finish carries on from there. Windows and Targets can be skipped (the defaults stand). Save & Finish Later keeps the draft on that computer only and opens the dashboard for the rest of that sitting, whose Overview offers Finish Setup until a location exists.

**Sessions** (Sessions tab, managers and executives) are announced, capped windows people register for and check in to; checking in creates an ordinary ticket. A session can require an approved list (migration 029). People on it can also hold an **appointment time** (migration 042), carried in the list import or typed by staff at the door; members of the public cannot set their own. Check-in opens 15 minutes before the time and the slot is held 10 minutes after (both per session). An on-time check-in goes ahead of walk-ins and behind earlier appointments; an early one is told when check-in opens; a late one joins in the usual order. The rule is `apps/backend/src/utils/appointments.js`. Supervisors, managers and executives open and close registration (Sessions → Registration); line staff check people in from **Bookings & Check-In**, and the kiosk iPad asks first, after Touch To Begin, whether the person has an appointment or booking or wants to join a line, both by code alone (`POST /sessions/check-in-by-code` finds the booking among today's sessions at that branch). Supervisors and managers can also register people at the door (executives cannot: they are not in the branch); supervisors, managers and executives can end the day, which records everyone who never arrived as a no-show. In the mobile app, Home shows the bookings a signed-in person holds, with **Check In** on the day; an organisation's page lists its upcoming sessions (**Book & check in**, shown only when there is one); the session screen (`screens/main/SessionScreen.tsx`) lets a client hold a place (with their list reference where one is required), see their code and appointment time, and check themselves in on the day, including with a code staff gave them. A ticket from a self check-in belongs to the signed-in account. There is still no public web page for this.

**Courts** (organisations with sector `judiciary`). A court's line is a service and its courtrooms are counters. Where each courtroom has its own list, the courtroom is a service with a counter of the same name ("Court No. 9"). Where several courtrooms take one list, as a traffic court does, they are counters on one line ("Traffic Court"), and the next courtroom free calls the next person, the way a tax office's counters share one service. Each day of a line is a session (a *sitting*) whose cause list holds the matters, and checking in to a matter makes an ordinary ticket in that line. The call records the courtroom (`served_at_counter_id`); the phone, the called text and the app push say "Head to Court No. 3" / "Go to Court No. 3" only then (`utils/courtTicket.js`, `shared_line`; `utils/smsAlerts.js`), each clerk's desk holds only the matter it called, and a list with no times is called in check-in order. `GET /api/hearings/floor` returns the sittings as `lines` and the courtrooms as `rooms`: a shared line becomes one room per courtroom with its clerk, what it is hearing and what it has dealt with (`utils/courtFloor.js`), and the line's waiting figures, which screens count once per line (`sitting_id`). History rows name the courtroom that heard the matter. The outcome panel offers first the reasons this court recorded in the last 90 days (`GET /api/hearings/terms`, `used`).

- **The list arrives by itself** (migration 056, `src/routes/listFeed.js`). The Judiciary's case system has no API, only exports, so `apps/backend/connector/lyne-list-connector.js` (Node 20, no dependencies) runs on a registry computer, picks up each export from a folder on a schedule, seals it AES-256-GCM with that computer's connection key (`src/lib/listFeedEnvelope.js`, shared by both ends) and posts it to `POST /api/list-feed/lists`. It only ever calls out, over HTTPS. A registrar can also drop the file in by hand (Sittings, `POST /api/list-feed/upload`). Both take a CSV export (`src/utils/courtList.js`) or the printed weekly **List of Sittings** as a PDF or text (`src/lib/pdfText.js` with `pdfjs-dist`, then `src/utils/sittingsList.js`), which reads the presiding judge, the courtroom and where it is ("Court No. 9, 2nd Floor, Public Building East"), hybrid and video sections, days, times, case numbers, titles and "Event:" hearing types. A matter about a child or a sexual offence keeps its case number and nothing that names anyone. The file is never stored; the same file twice is one import; a corrected file updates the same sittings. Rows that cannot be placed are listed by line with the reason, never guessed. Keys are made and revoked in `GET/POST/DELETE /api/list-feed/keys`.
- **The record goes back** (migration 058, `src/routes/courtRecord.js`). The court's own case system is the record; Lyne is not. The same connector collects what the courtroom clerks recorded (`POST /api/list-feed/records/collect`, answered sealed with the same key, each direction bound to its own purpose so one envelope can never be replayed as another), hands it to the court's system and confirms what that system took (`POST /api/list-feed/records/received`, with the system's own reference when it gives one). Out of the box it writes each batch as one CSV or JSON file into `records_folder`, a folder the case system imports from, written whole and then renamed; for a system with its own interface, `records_module` names a file exporting `deliver(records)` that returns the ids it took. Once it is confirmed, the retention sweep (`src/jobs/retention.js`) erases the case number, the clerk's note, the sitting's list and the case numbers people registered with once the court's keep window after the hearing has passed (`court_record_settings.keep_days`, 0–30 calendar days, default 6, so a matter heard on a Friday is erased in the early hours of the next Thursday; set by the Court Administration Division with `PUT /api/list-feed/records/settings`), and keeps only counts. An outcome the court's system never confirms is erased 30 days after it was recorded (`UNCONFIRMED_KEEP_DAYS`), so a court with no connection does not leave its case numbers here. For the last seven of those days the Overview and Matters say so in red with the date, and the Court Administrator or the Division can download what is waiting, clerk's notes included, to enter by hand (`GET /api/list-feed/records/waiting`, logged). History marks such a row "Erased, never confirmed". Stood Down is never sent, because the outcome the matter ends the day with is. History shows where each outcome stands and the waiting count (`GET /api/list-feed/records/status`); a waiting outcome older than a day is flagged.
- **People check the week by hand.** Imported sittings wait as drafts. Sittings shows the week by day; a supervisor, manager or executive ticks each sitting Checked against the paper list (`PATCH /api/sessions/:id/check`), can edit its mode and video link, and a manager or executive publishes the week (`POST /api/list-feed/publish`). Nothing reaches the public until it is published.
- **Before the day.** A court user cannot pick a day or join a courtroom's line: the court set the date. The court's page (`BranchScreen` in court mode, `components/CourtDoors.tsx`) offers no Now, Later or Book and lists only walk-in offices such as the Registry; `GET /api/services` marks a court's courtrooms `listed_only` (a judiciary service with sittings) and the app hides them. **Court date coming up?** (`screens/main/CourtDateScreen.tsx`) takes the day of the sitting, the case number and surname; `POST /api/sessions/court-date` finds the matter on that day's published list, follows it for the signed-in person (a registration they then see on Home) and returns the courtroom, listed time, how many matters are on the list and the typical wait: the average from joining to being called in the same courtroom over the last 8 weeks, shown only once at least 5 matters were called. The phone sets two local reminders (6 PM the evening before, 7 AM on the day). Lyne does not check the person in by itself: being checked in tells the clerk they are in the building.
- **Arriving.** On the phone, the court's page asks "At the courthouse?" and checks in by case number and surname (`POST /api/sessions/check-in-by-case`, `screens/main/CourtCheckInScreen.tsx`); the kiosk iPad does the same (`POST /api/sessions/check-in-by-reference`). The ticket then shows where to go, how many matters are ahead and who presides (`src/utils/courtTicket.js`, `components/CourtTicketCard.tsx`). For a video or hybrid sitting the holder alone sees the link, in the app, and only until the matter is heard. When a clerk calls a matter in such a sitting, the next two people get a push that says only "You are nearly up" (`warnNearlyUp`): the room and link stay behind sign-in, off the lock screen.
- **In the courtroom** (`components/dashboard/CourtsWorkspace.tsx`). Only the courtroom clerk (`line_staff`) runs a courtroom; the outcome and in-court routes refuse every other role, and supervisors, managers and executives see the same running order read-only. The clerk's desk is the Live Line station worded for a court, and opens on the sitting for the clerk's assigned service: free → **Call** (priority matters, aged 70 and over, minors, custody pleas, first); called → **Matter In Court** (`POST /api/hearings/tickets/:id/in-court`, court lists only, no ticket code because the parties are identified when the matter is called), **Call Again**, or **Not Here · Stand Down**; in court → how it ended. Call Again (and Recall on every desk) tells the person again and logs it without moving the call window, so it never puts off the No Show. The running order below is In Court, Waiting, Not Arrived, Dealt With, with a Call button per matter for calling out of turn. Each matter is closed with one of the Judiciary's own outcomes (migration 057, `src/routes/hearings.js`, words in `src/utils/hearingTerms.js`): Disposed Of, Next Stage (a continuance, not a failure), Adjourned (with a grouped reason, counted against date certainty) or Stood Down (back to the list until later the same day). Next Stage and Adjourned take the next date, enrol the person on that sitting's list when it exists, and the phone shows the date in words. The ticket closes as served either way. A listed matter nobody checked in for is recorded from the running order's Not Arrived rows: **Did Not Appear** (`POST /api/hearings/sittings/:id/not-appeared`; migration 061 lets an outcome have no ticket) adjourns it with one of the not-appearing reasons (`NOT_APPEARING` in `hearingTerms.js`: Not Appearing, Warrant Issued, or Defendant Not Appearing) and a next date, and it counts in the statistics and goes to the court record like any other outcome. A matter someone checked in for is refused there: it is called and recorded at the desk. The afternoon before a sitting, from 4 p.m., everyone on its list Lyne can reach is reminded once (`src/utils/courtReminders.js`, every 10 minutes from `src/index.js`; migration 062 `reminded_at`): an account in the app with a push that names nothing, and by text anyone who agreed to texts at a court with texting on; the text has no case number. When a courtroom calls from a line several courtrooms share, the next two people, in the order the desk calls them (`CALL_FIRST` in `hearingTerms.js`: aged 70 and over, minors, custody pleas, in custody; served per matter as `call_first`), are told to stay close, and the very next one is also texted (`warnNearlyUp` in `utils/courtTicket.js`, `textNearlyUp`). A courtroom with its own list sends nothing; a video sitting tells the next two to be on the link. The Court Administrator's **Floor** shows every room at once (`GET /api/hearings/floor`); the **Bench List** is the judge's read-only list with priority flags (`PATCH /api/hearings/sittings/:id/matters/:key/flags`); **Statistics** gives adjournment reasons, waits and date certainty (`GET /api/hearings/stats`). **End Of Day** (Court Administrator and Division, `CourtEndOfDay.tsx`) is the day on one page: listed, checked in, dealt with and not arrived from the floor, outcomes, reasons and the day's wait to be called from the statistics, and each courtroom's matters from today's history, so every figure matches Courtrooms, Statistics and Matters; each courtroom's wait is the floor's `avg_wait_to_call_minutes`, and both waits count every matter called. The top bar's courtroom count is the floor's too (`useCourtFloor.ts`). A Did Not Appear outcome has no ticket, so the floor, History and the Bench List place it in the courtroom of the clerk who recorded it that day (`recordedAtCounter` in `utils/courtFloor.js`). **Every tier has its own court sidebar** (`components/dashboard/courtNav.ts`, the one place they are defined; each dashboard asks `navFor()` for its sidebar and `courtHead()` for its page head, under Main · Analyse · Account): the Courtroom Clerk has Courtroom, Bench List, Check-In, What To Bring, History and My Stats; the Registry Supervisor has Division Board, Clerk Assignment, Clerks, Sittings, Matters, Court Users, then Statistics, Busy Times and Targets; the Court Administrator has Overview, Courtrooms (the floor; open a room for its Bench List), Clerks, Sittings (the week check, published from here), Matters, Court Users, Readiness, then Statistics, Busy Times, Targets and Reports; the Court Administration Division has Overview, Courts, Court Administrators, Courtrooms Now, then Statistics, Trends, Busy Times, Targets and Reports. What each tier may do (publish, call, flag) is `COURT_PERMS` in the same file, mirroring the API's role checks. The supervisor's **Clerk Assignment** (Desk Assignment outside a court) is one shared board, `components/dashboard/AssignBoard.tsx`, also drawn by the dev-only `/board-preview`: a banner for the whole location (what needs you, the day so far), one card per desk with its marker (On Track, Falling Behind, Overrun against the wait target, or none when no target is set) and half-hour bars of the longest wait to be called (`wait_bars` on `GET /api/analytics/counters`, from `src/utils/waitBars.js`), filters, and one people card whose tiles are dragged or tapped onto a desk (`POST`/`DELETE /api/assignments`). The Division Board (Section Board elsewhere) stays the overview. Targets, redrawn from the owner's reference designs, is mocked with invented data at the dev-only `/redesign-preview` (`pages/redesign/`) and waits for approval before it is built. **Ask Lyne** (`components/dashboard/AskLyne.tsx`) opens from the sidebar card and the page head on every court screen of the three upper tiers; it answers a fixed set of questions (which courtroom is furthest behind, the longest wait, why matters were adjourned, hearing date certainty, which matters keep coming back, who has not arrived) from `/hearings/floor`, `/hearings/stats` and `/hearings/history`, and anything else gets the list of what it can answer. There is no language model behind it. The three Overviews (`CourtOverview.tsx`) are laid out as the manager's Overview is: four figures (waiting, the longest wait against the court's wait target, dealt with, courtrooms with a clerk), the lists right now beside what to do next and this week against the targets (date certainty against the Judiciary's minimum, check-in to called and did-not-attend against the court's own targets, or No Target Set), the clerks, matters dealt with by hour against the last sitting day, where the day leaks (listed, checked in, dealt with, not arrived) and Busy Times (check-ins by courtroom and hour over two weeks). They read only `/hearings/floor`, `/hearings/stats`, `/hearings/history` and `/targets`; the clerks table is the one Clerks (`CourtClerks.tsx`, each clerk's courtroom and what it is hearing, and any courtroom sitting with no clerk) draws, and the target bars are the shared `TargetBars` the manager's Overview uses. The date-certainty standard comes from `GET /api/hearings/terms` (`standards`, from `hearingTerms.js`). The other screens are the shared ones, worded from the sector's vocabulary: `terms` on `/auth/me` carries `counter`, `window`, `served`, `staff`, `org`, `manager`, `arrive`, `noShow` and `visit` as well as the nouns, so a court reads Courtroom, Dealt With, Clerks, Judiciary, Court Administrators, Checked In, Did Not Attend and Appearances where a branch reads Counter, Served, Staff, Company, Managers, Joined The Line, No-Shows and Visits (`DESK_WORDS` in `sectorTerms.js`; the supervisor's desk is `deskWord()`, a courtroom where the desk is the line; migration 059 sets the judiciary row's service to Courtroom and server to Courtroom Clerk). A screen never writes these nouns itself. Each Bench List row opens to show whether the person is here, how they checked in, who presides and the matter's earlier appearances with judge and clerk (`GET /api/hearings/matters`). **Matters** (the clerk's **History**, `components/dashboard/CourtMatters.tsx`) is the whole period on one page from `GET /api/hearings/history` (`days`, counting today as one of them, the same week `/hearings/stats` counts; `service_id`, `branch_id`; up to 5,000 rows, `HISTORY_ROWS`, with a note on the screen when a period reaches it; each row carries `called_at`, how long it waited and `earlier` / `earlier_adjourned`, the matter's earlier appearances): four figures (dealt with, went ahead as listed against the Judiciary's minimum, average wait to be called, adjourned and why most often), a courtroom list that filters, outcome chips with counts, Clerk, Hearing and Date dropdowns, and one table with a header per day, select-all and a selection bar (Export to CSV; Add To A Watch List). Supervisors and up also keep **watch lists** (migration 060, `src/routes/watchLists.js`): a named list of matters with the person who watches it. Only a case number Lyne already holds can go on one, a restricted matter shows its number only, the watcher gets a bell note when a matter on the list is dealt with (from the outcome route, `src/utils/watchAlerts.js`) and, if the list asks for it, a morning note at 8:00 on a day one of its matters is listed (`runMorningNotes`, every 10 minutes from `src/index.js`). The retention sweep takes a case number off every list once Lyne no longer holds that matter anywhere else. On a court every screen uses the court's job titles (`ROLE_TITLES` in `src/utils/sectorTerms.js`, shipped as `terms.roles`): Courtroom Clerk, Registry Supervisor, Court Administrator, Court Administration Division and Information Desk in place of Line Staff, Supervisor, Branch Manager, Executive and Kiosk.
- The Sessions screen groups sittings into one card per day, today and the days ahead first, earlier days folded away; a court calls them Sittings (`terms.session`, `SESSION_WORDS` in `src/utils/sectorTerms.js`).
- **To the next date** (migration 067, `src/utils/nextDates.js`). When a matter is adjourned, continued or not appeared and its next list is not in yet, Lyne keeps a one-way fingerprint of the court and case number. When a later list carries that matter, the person who came is put on it, told in the app, and reminded the day before by `courtReminders.js` (by text if they agreed). The fingerprint is cleared on the match, or 30 days after the next date.
- **Chambers.** Two judges in Chambers on one day need a line each, named for the judge ("Chambers, Lindhurst"). With one shared line, the import says so and names the fix.
- Known limit: attorneys are not on the list exports, so Lyne does not show them.

### Lyne Station — `apps/station`

A small Electron app for Windows that turns a PC into a **kiosk** (a touch screen at the entrance) or a **lobby screen** (the PC behind a TV), installed from a thumb drive. It shows a six-letter code; a manager or executive enters it in **Settings → Kiosks And Screens** (`components/dashboard/StationsPanel.tsx`) and picks Kiosk or one of the Lobby Screens. The device then holds its own key (`Authorization: Station <key>`, migration 064, `src/routes/stations.js`, `src/lib/stations.js`), never a person's sign-in; Unpair withdraws it. A kiosk key acts as that location's Information Desk (`kiosk_clerk`) and nothing more; a screen key can only learn its `/display/<link>`. The kiosk it shows is the phone app's kiosk built for the web (`apps/mobile/App.web.tsx`), which `deploy/deploy.sh` publishes at `admin.uselyne.com/kiosk/`; opened in a plain browser it says it needs Lyne Station. Station runs full screen, starts at sign-in and every five minutes if it is not running, keeps the display awake, speaks calls with no touch, reloads a page that fails, shows **Reconnecting** while Lyne is out of reach, and checks every minute what it should show. Installing, pairing and retiring a device: [docs/STATION_INSTALL.md](docs/STATION_INSTALL.md).

### API — `apps/backend`

Node / Express over MySQL. Supabase is used **only** to verify who is signed in; all application data lives in MySQL.

Route modules (`src/routes`): auth, businesses, branches, services, queues, tickets, staff, staff-invite, assignments, counters, sessions, list-feed, hearings, line-helper, analytics, predictions, pipeline, targets, notifications, history, saved, settings, payments, iap, ocr, audit. Real-time updates are pushed to clients over Server-Sent Events.

### Model worker — `apps/model`

A Python container that runs six models on boot and every two hours and writes the results to `predictive_results`, which the dashboards and the customer wait estimate read. Details in [§12](#12-analytics-and-machine-learning).

### Website — `apps/website`

The public marketing site: product information, the organisation quote estimator (`src/lib/pricing.ts`), the Get the app page, and the legal pages. It never touches customer data. The one exception to "marketing only" is the unlisted DKS Technologies hiring assessments at `/assess` and `/assess/implementation`, which talk only to their own Supabase functions and store invited candidates' names, emails and answers there, never in the Lyne database ([§19](#dks-technologies-hiring-assessment-assess)). Hosted on GoDaddy ([§19](#19-website)).

---

## 5. Architecture

```text
                 uselyne.com (GoDaddy, static, no data)

 Customer app (iOS/Android)        Staff admin (desktop / web)       Lyne Station (kiosk / lobby TV)
            │   Supabase JWT in the Authorization header   │    device key: "Station <key>"  │
            └───────────────────────┬──────────────────────┴─────────────────────────────────┘
                                    ▼
                 Caddy (TLS) on the droplet ── admin.uselyne.com static files
                                    ▼
                 Express API (container lyne_api: WEB_CONCURRENCY workers; jobs on one)
                    │          │             │
        verify JWT  │          │ SQL (TLS)   │ push
                    ▼          ▼             ▼
               Supabase   Managed MySQL   Expo push service / APNs
                 Auth      (private VPC)
                               ▲
                               │ reads history, writes predictive_results
                 Model worker (container lyne_model_worker)
```

- **Auth split.** Supabase handles sign-up, sign-in, password reset and email confirmation. The API verifies the Supabase JWT on every protected request against Supabase's published keys, cached in the process (`getClaims`; no call to Supabase per request), then looks up the matching MySQL user or staff record and its role. A paired kiosk or lobby screen sends its device key instead (`identify()` in `middleware/auth.js`).
- **Several workers.** `src/cluster.js` runs `WEB_CONCURRENCY` copies of the API in one container. Background jobs run in one of them only (the primary picks it, and picks again if it dies); rate-limit counts are kept in the primary and shared. Measured gain and sizing: docs/HOSTING.md, "Court traffic".
- **Tenancy.** Every organisation is a `businesses` row. Each staff route checks business, branch, queue and ticket ownership (`middleware/tenantAccess.js`). A large organisation can also be given its own deployment and database; the tenant checks are a second line of defence, not the only one.
- **One wait formula.** The wait a customer sees is `people ahead ÷ open counters × minutes per person` (`utils/etaMath.js`), where minutes per person is today's average service time for that service at that branch, or the service's base time before anyone is served (`serviceMinutesTodaySql`). A ticket's estimate when it is issued (`utils/ticketSlot.js`) uses the same formula, so the kiosk ticket and the line's figure on the start screen agree. The wait model refines it later where there is history. The same number appears on every screen.

---

## 6. Production environment

| Thing | Detail |
|---|---|
| Droplet | DigitalOcean, Ubuntu 24.04, 2 vCPU / 4 GB, timezone `America/Jamaica`. SSH as `lyne` with keys only; root login and passwords are off. Full root is the DigitalOcean web console. |
| Code on the server | `/srv/lyne`, on the **`production`** branch |
| Containers | `lyne_caddy` (TLS + admin static files), `lyne_api`, `lyne_model_worker` — defined in `deploy/docker-compose.prod.yml` |
| Database | DigitalOcean managed MySQL, same region and VPC. The API uses the **private** host over verified TLS (`secrets/mysql-ca.crt`). Logins: `lyne` (app, DML only), `lyne_backup` (read-only for dumps), `doadmin` (admin, for migrations only). |
| DNS | `uselyne.com` at GoDaddy. `api.` and `admin.` are A records to the droplet. |
| TLS | Let's Encrypt via Caddy, renewed automatically |
| Off-site backups | DigitalOcean Spaces bucket `lyne-backups` |
| Auth | Supabase project **Lyne** (`edavcmrruwxnmzktvwoz`, us-east-2), paid plan |
| Email | Resend: auth email from Supabase over SMTP, check-in codes from the API (`RESEND_API_KEY`); support mailbox `customersupport@uselyne.com` |
| Error tracking | Sentry (mobile app; API when `SENTRY_DSN` is set; uptime monitor on `/health`) |
| Demo sandbox | `demo-api.uselyne.com`, deployed from the `demo` branch. Separate from production. |

Secrets live in `/srv/lyne/.env` and `/srv/lyne/secrets/` on the droplet (mode 600) and in the developer's local `secrets/` folder. They are never committed and never printed in logs or chat. `secrets/deploy-values.txt` holds the **admin** database login and must not be copied into `.env`.

---

## 7. Configuration (environment variables)

Production values go in `/srv/lyne/.env`, created from `deploy/env.production.example`. That file explains each variable. The API container only receives the variables listed under `api.environment` in `deploy/docker-compose.prod.yml`: **adding a variable to `.env` is not enough; it must also be listed there.**

| Group | Variables | Notes |
|---|---|---|
| Hosts and TLS | `API_DOMAIN`, `ADMIN_DOMAIN`, `TLS_EMAIL`, `APP_TZ` | |
| Database | `MYSQL_HOST` (private host), `MYSQL_PORT`, `MYSQL_USER=lyne`, `MYSQL_PASSWORD`, `MYSQL_DATABASE=lyne`, `MYSQL_SSL` | Never the `doadmin` login |
| Supabase | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_KEY` | The service key must never appear in any client bundle |
| Field encryption | `FIELD_ENCRYPTION_KEY` | 32 bytes, `openssl rand -base64 32`. The API refuses to start in production without it. Back it up with the other secrets: without it, sealed values cannot be read. Never change it on a server that holds sealed values |
| Drive times | `MAPBOX_TOKEN` | Live-traffic drive time for the "Time to head out" reminder (`POST /api/travel/drive-time`). Empty = straight-line estimate at 30 km/h. Server-side only |
| Email from the API | `RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_PER_ADDRESS_PER_HOUR`, `EMAIL_DAILY_CAP` | Check-in codes. Empty key = nothing is emailed. Use a key with Sending access only |
| Web | `FRONTEND_URL`, `ALLOWED_ORIGINS`, `TRUST_PROXY`, `PORTAL_HANDOFF_SECRET`, `RATE_LIMIT_MAX` | Generate the handoff secret with `openssl rand -base64 48`. `RATE_LIMIT_MAX` is requests per 15 minutes per signed-in person or paired device (per address with no sign-in); empty means 1,000 |
| API processes | `WEB_CONCURRENCY`, `DB_POOL_SIZE` | How many API workers run (`src/cluster.js`; compose default 2, one per vCPU) and each worker's database connections (compose default 10). Workers × pool must stay under the managed database's connection limit. Measured in docs/HOSTING.md, "Court traffic" |
| Queue lifecycle | `TICKET_EXPIRY_ENABLED`, `TICKET_EXPIRY_GRACE_MINUTES`, `RETENTION_ENABLED`, `RETENTION_MEASUREMENTS_MONTHS` | |
| Model worker | `PIPELINE_EMAIL`, `PIPELINE_PASSWORD`, `PIPELINE_BUSINESS_ID`, `PIPELINE_TIMEZONE` | |
| Errors | `SENTRY_DSN` | Empty = off |
| iOS Live Activities | `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY` (the `.p8` on one line, `\n` for newlines), `APNS_ENV` | Use key `6H44RYBAX3`, the push key. `549M7577B2` is the Sign in with Apple key and cannot send pushes. |
| In-app purchases | `APPSTORE_*`, `GOOGLE_PLAY_SERVICE_ACCOUNT`, `PLAY_PACKAGE_NAME` | Unused in version 1 |
| App Review simulator | `REVIEW_SIMULATOR`, `REVIEW_BUSINESS_ID`, `REVIEW_ACCOUNT_EMAIL` | See [§17](#17-mobile-releases-app-store-and-google-play) |
| Public listing | `LISTED_SECTORS` | Empty (production) lists every sector. The demo overlay sets `healthcare` so the demo shows only the hospital system. |

Never set in production: `NODE_ENV` (the compose file sets it; in `.env` it breaks the admin build), `ALLOW_DEMO_DATA_REFRESH`, `STAFF_TEST_VERIFICATION_CODE`.

Mobile build-time variables (`EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_SITE_URL`, `EXPO_PUBLIC_DEMO_BUILD`, `EXPO_PUBLIC_SENTRY_DSN`) are set per build profile in `apps/mobile/eas.json`. The admin app reads `VITE_API_URL`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` at build time.

---

## 8. Database

**Dates and times.** The API and MySQL keep one wall clock: both take `APP_TZ` (America/Jamaica), and the pool reads and writes instants in the process zone (`timezone: 'local'` in `apps/backend/src/db/pool.js`). A DATE column is a calendar day and leaves the API as `"YYYY-MM-DD"` (`dateStrings: ['DATE']`), whatever zone the server runs in; DATETIME and TIMESTAMP stay instants. The admin and the phone read a day with `parseDateOnly()` (`src/lib/dates.ts` in each), never `new Date("2026-12-03")`, which is midnight UTC and so the evening before in Jamaica. A lint rule in `tools/checks/eslint.config.mjs` stops a DATE field going straight into `new Date()`, and `test/db/date-columns.db.test.js` checks the day comes out the same in five zones.

**Targets** are set by the executive for the company and refined by a manager for their branch. Every save needs a reason, and each metric that moved is written to `target_changes` (migration 044) with its old and new value; both Targets tabs show that change history (`GET /targets/history`).

**Reports** (Reports tab, managers and executives; `dashboard/reportDoc.ts`) are written as a study, not a printout: introduction, methodology with sample sizes, numbered figures each with a "what this shows" paragraph and an analysis, observations, a final analysis with reasoned recommendations, limitations and appendices. Every sentence is generated from the period's figures; charts are table cells so Word keeps them.

**Operating records** (migration 045). National holidays close a branch by themselves (dates as observed, in `public_holidays`, to 2030; health organisations are exempt), and a manager or executive can choose Stay Open in Settings (`holiday_openings`). `branch_closures`: a manager closes their branch, or an executive any branch or all of them, for a run of days, as a closure or an outage, with a reason (Settings). Joining, kiosk tickets, check-in, registering and clocking in are refused (managers and executives may still clock in), the app shows the reason and the expected reopening, anyone waiting is taken off the line and told, staff get a bell message and booked clients a notification. `counter_sittings`: clocking in opens a counter, clocking out or a break closes it, and a supervisor's move shifts the person at once, with a bell message; the desk updates within 15 seconds. A counter's open time is the union of its sittings, so someone picking it up keeps it open. A shift nobody clocked out of is ended at closing time and marked `auto_closed`. Sessions record `started_at` (first check-in) and `ended_at`; ending early needs a reason. Moving a booking is status `rescheduled`, and the next booking links back through `rescheduled_from_id`.

**Devices** (migration 064, `stations`). One row per Lyne Station: its pairing code while it waits (six letters, 15 minutes), a hash of its pairing secret and, once paired, a hash of its key, never the key; what it is (`kiosk` or `screen`), its location and lobby screen, who paired it and who unpaired it. The same migration adds `station` to `audit_logs.actor_type`. Codes nobody used are deleted a day after they expire.

**Case watching** (migration 047). A supervisor can take a client's case, a branch manager or executive can assign one, and the watcher or a manager can transfer it or let it go (`/api/case-watch`, `case_watches`). One watcher at a time; the history stays, and the new supervisor gets a bell message. The watcher hears (`utils/caseAlerts.js`) when the client joins a line, however the visit ends, and when a flag changes. A flagged client with no watcher goes to the branch's supervisors when they join. Staff bell only, never the client. Cases have no due date and are not reopened. The report's Client Cases chapter counts cases watched, taken on and transferred.

**Check-in codes** (migration 065). Booking a place, in the app or at the desk, sends its check-in code: `apps/backend/src/utils/bookingCode.js` texts it to someone who agreed to texts at a branch that sends them, and otherwise emails it to the address typed at the desk or the account's own. A text that cannot go becomes an email. The answer to a booking says which one went (`code_sent`: `text`, `email` or null), so the app and the desk never claim a message that was not sent, and the desk is told to write the code down. The message holds the code, the place, the day and the time, never what the visit is for or a name someone typed. A court sends none: its kiosk asks for the case number. Email goes through `utils/emailSender.js`: nothing sends without `RESEND_API_KEY`, each address is limited per hour and the system per day (`EMAIL_PER_ADDRESS_PER_HOUR`, `EMAIL_DAILY_CAP`), and `email_log` keeps a hash of the address, never the address. The daily limit leaves room for Supabase's sign-in emails, which share the Resend account.

**Text messages** (migration 048). Twilio, behind `apps/backend/src/utils/smsSender.js`: nothing sends unless `SMS_ENABLED=true`, a message over one 160-character segment is refused, each number is limited per hour and the system per day (`SMS_PER_NUMBER_PER_HOUR`, `SMS_DAILY_CAP`), and `sms_log` keeps a hash of the number, never the number. Only someone who said yes is texted: the kiosk's Text Me (`notify_consent_at` on the ticket), registering with consent, or the app's Text Alerts card, the desk's They Agreed To Texts, and only at a branch whose manager switched on texts in Settings (Text Customers, in the organisation's own word). Texts come from the name "Lyne" and cannot take replies, so STOP does not work: accounts stop in the app, and everyone else through `uselyne.com/stop/<code>` in the text (`sms_opt_outs`, by number). The sender is Jamaica only. Sign-up is by email only. A signed-in person verifies a number by text in the Text Alerts card, through Supabase (`updateUser({ phone })` then `verifyOtp` with type `phone_change`, never `signInWithOtp`), whose Phone provider uses Twilio Verify; that service is set in Supabase, not in Lyne's `.env`. Supabase's before-user-created hook (`supabase/migrations/20261106000000_block_phone_only_signup.sql`) refuses any sign-up without an email.

**Branch reports.** `docs/reports/BRANCH_REPORT_REQUIREMENTS.md` is the owner's specification, and anything that writes a report works to it. The manager's Reports tab offers 7, 30 and 90-day editions, ending yesterday. `GET /analytics/branch-report` computes the evidence from one row per visit (`apps/backend/src/utils/branchReport.js`, pure and tested) and `apps/admin-desktop/src/dashboard/branchReportDoc.ts` writes the document from it. `electron/reportPdf.js` prints each chapter alone to count its pages, fills in the contents, then prints the whole with page numbers; Word numbers its own pages. Where Lyne does not record something (a case's owner, a session's actual start, outages as events) the report says so rather than estimating. The executive's company report is still the older format.

**Showcase organisations** (`database/showcase/`): Lignum Bank and Wrenfield Health, fictional examples that sit in the live app beside Blue Harbour so prospects can see a bank and a hospital. Each file holds only the organisation (branches, services, what-to-bring lists, triage questions, counters, targets, and Lignum's next four Saturday Bankings): no logins, staff, people or visits, and nothing outside its own ids. Lignum and Wrenfield also have invented history on the owner's say-so, so they can be demonstrated on production: `apps/backend/scripts/seed-showcase-history.js` prints the SQL for Lignum's 90 days of nameless walk-in visits (ids `lgbv-`), 20 fictional staff rows with no login (ids `stf-lgb-`), and (owner's say-so, 18 Nov 2026) the same 30 invented clients the demo sandbox uses (`usr-lgb-c01`…`c30`, reserved `.example` addresses, no login) with 92 visits and two staff flags (`lgbv-c-`, `lgbv-pf-`), so Client Cases and the Customers directory have people in them; the Half Way Tree presenter desks (`stf-lgbx-off1` at Teller 1, `stf-lgbx-off2` at account opening, created on production with the `lignum.*` logins) serve part of those visits so their History has days in it, so it needs those two staff rows to exist; `seed-showcase-history-wrenfield.js` does the same for Wrenfield's three hospitals (ids `wfv-`, staff `stf-wfh-`, every day of the week, with transfers between departments). It connects to nothing, rerunning replaces its own rows, and today is left alone. Run it again the day before a demo to bring the history up to yesterday, then rebuild Lignum's daily rollup. They are not demo seeds and may run on production, on the owner's say-so. The App Review simulator keeps their lines open and moving when their ids are in `REVIEW_SHOWCASE_IDS`; that list is its own switch, so `REVIEW_SIMULATOR=false` after approval leaves the showcase running. In a showcase organisation anyone who joins is served; elsewhere only the review account. For a live demonstration an organisation can instead be switched on for a set time only (`DEMO_SHOWCASE_IDS`, `DEMO_FROM`, `DEMO_UNTIL`, ISO times with the zone): inside the window its lines fill with made-up walk-ins who are served ahead of whoever joins, but the person at the front waits for the desk, so the presenter calls, serves and transfers them; afterwards the waiting made-up walk-ins are removed. To time it to a presentation, set `DEMO_FRONT_AT` (an ISO time): each line then holds `DEMO_LINE_DEPTH` made-up walk-ins (default 6), and the first real person in it moves up one every `DEMO_STEP_MINUTES` (default 4) so they reach the front at that time; anyone behind them waits until the desk calls the person ahead. Keep that organisation out of `REVIEW_SHOWCASE_IDS`. Rerun `lignum_bank.sql` about monthly to roll Saturday Banking forward.

**Today's numbers are live.** `analytics_summaries` is rolled up at 01:00, so `/analytics/summary` reads today, and any service- or section-scoped view, straight from `wait_time_records`, which is written as each visit finishes. **Overflow:** with a branch's "Allow Overflow Onto Any Window" on, `/queues/mine` also returns the branch's other lines (`is_mine = 0`), and a clerk whose own line is empty is offered them on the desk.

**Schema.** `database/schema.sql` plus every file in `database/migrations/`, in order. Migrations are append-only: never edit one that has been applied anywhere; write a new one.

**Applying migrations is always manual.** `deploy.sh` never runs them. To apply one: take a backup, apply it as `doadmin`, then confirm the result ([§15](#15-deploying-a-change-to-production)).

**Production differences to remember** (managed MySQL):

- `sql_require_primary_key` is ON. A new table without a primary key fails in production only.
- Global SQL mode must **not** include `ANSI_QUOTES`, `PIPES_AS_CONCAT` or `IGNORE_SPACE`. DigitalOcean enables some of these by default, and they break 21 SQL files.
- The app login holds `SELECT, INSERT, UPDATE, DELETE, CREATE TEMPORARY TABLES` only (`database/security/harden_database.sql`). If a feature needs DDL, it belongs in a migration.

**Migration state on production:** 001–036 applied. **037 (`iap_subscriptions`) is deliberately not applied** because payments are off in version 1. **038 (healthcare) and 039 (`branches.country_code`, default `JM`) are not applied yet**; both need a backup and the owner's approval. The code runs without them, but hospital features and country matching need them.

**What is allowed in the production database:** schema, migrations, reference data created by migrations (e.g. `subscription_tiers` via 020), and the review tenant (`review_tenant_seed.sql`, `review_tenant_history.sql`). Nothing else is seeded. Re-run the history file every few weeks to move its 90-day window forward; it is idempotent.

**Health check.** `database/checks/review_readiness.sql` is read-only and prints one OK/NOT READY row per requirement for App Review. Run it as the `lyne_backup` login.

**Queue lifecycle rules** (enforced in code and covered by tests):

- A line belongs to the day it was formed. At each branch's closing time the sweep closes every ticket still open and writes the unserved people into history with a reason. Tomorrow starts at position 1.
- Every branch has a closing time, either its own or the organisation default (`NOT NULL` since migration 032).
- A new arrival is always numbered after everyone already waiting.

**Supabase side.** Supabase holds the auth users. Its `public` tables (`organizations`, `subscription_tiers`, profile tables) are legacy and used only by edge functions with the service key; the mobile and admin apps never read them directly. Supabase-side migrations are in `supabase/migrations/`.

---

## 9. Background jobs

All run inside the API process (`apps/backend/src/jobs`) unless noted. Each logs a line at boot; check them with `docker logs lyne_api | grep -E "LineHelper|ReviewSimulator|TicketExpiry"`.

| Job | Schedule | What it does |
|---|---|---|
| `expireStaleTickets` | Continuous, per branch closing time | End-of-day sweep (see §8). `TICKET_EXPIRY_ENABLED=false` turns it off. |
| `lineHelper` | Every minute | Joins scheduled Line Helper requests, and yields places for called-but-absent customers. Boot log: `[LineHelper] Active`. |
| `retention` | Daily at 03:00 | Deletes data past the retention periods published in the privacy policy (`RETENTION_MEASUREMENTS_MONTHS`, default 12). At 24 months a visit or booking keeps its times and loses the person: which columns that means is one list, `src/lib/forgetPerson.js`, shared with account deletion. The record of what staff did lasts the organisation's own audit years (`businesses.audit_years`, 7 unless its executive chooses 3 to 15); after 12 months it keeps no address, device or customer. Nothing on a day under a pause on erasing (`erasure_pauses`) goes until the pause is lifted, and an account deleted meanwhile leaves its paused visits marked (`forget_asked_at`) for the first night after. Both rules are one file, `src/lib/recordKeeping.js`. `npm run test:db` fails when a new column or table that names a person or a member of staff is not covered, or a new step cannot be paused. |
| `runMorningNotes` | Every 10 minutes | On a day a watched matter is listed, sends each watch list's watcher one bell note from 8:00 naming those matters and their courtrooms (`src/utils/watchAlerts.js`). Once per list per day. |
| `runNextDates` | Every 5 minutes | Puts people from adjourned matters on the later list that carries them (`src/utils/nextDates.js`). |
| `refreshAnalytics` | Every 2 hours, on the even hour | Refreshes the analytics summaries the dashboards read. |
| `reviewSimulator` | Every 15 s, **only when `REVIEW_SIMULATOR=true`** | For the review organisation only: keeps made-up visitors in each line, serves the ones ahead of the review account every 25 s, then calls the reviewer with a notification and serves them. Boot log: `[ReviewSimulator] ACTIVE for …`. |
| Model worker | Boot + every 2 h (own container) | Runs the six models, writes `predictive_results`. |
| Backups | 02:15 nightly (cron on the droplet) | Dump, verify, copy to Spaces ([§16](#16-backups-and-restore)) |

---

## 10. Notifications

- **Push notifications** (called, wait changed, Line Helper joined) go through the **Expo push service** (`utils/pushSender.js`). Devices register their Expo push token with the API (`device_push_tokens`). Tokens Expo reports as dead are deactivated. Apple's APNs credential for these is managed by EAS. Android uses the FCM credential uploaded to EAS.
- **iOS Live Activities** are updated by the API directly through APNs (`utils/apnsSender.js`, `utils/liveUpdates.js`), using the `APNS_*` variables and the `live_activity_tokens` table (migration 036). Without those variables, Live Activities still update while the app is open, just not when it is closed.
- **The staff bell** in the admin (`hooks/useNotifications.ts`) holds two kinds of item. Notifications sent to the person (`/api/notifications`) are marked read on the server. Alerts are what the dashboard works out for itself (`deriveOpsAlerts` in `dashboard/insights.ts`): a desk idle with people waiting, a desk slower than usual, an anomaly and a target slipping, worded in the organisation's vocabulary. Each opens the tab that explains it, and an anomaly opens the executive's Trends. The executive hears about every branch and the targets. A manager or supervisor hears about their own branch only; the manager within their Alerts To Me settings, and the supervisor without the targets. An alert's read state is kept in that browser for each person, by the alert's id, so it stays quiet while the condition lasts and a new one rings again.
- **Check-in codes** are sent by the API as a text or an email when a place is booked (see Check-in codes, above).
- **Auth email** (confirm sign-up, reset password) is sent by Supabase through Resend SMTP. The templates are in `supabase/templates/` and are pasted into Supabase by hand. Both carry a six-digit `{{ .Token }}`. Forgotten password: Forgot Password on the app's sign-in screen calls `/api/auth/password-reset/start`, and the person types the emailed code with a new password into `/finish`, which checks the code on the server, sets the password and signs out every other session. The code is checked on the server so the phone is not signed in before a new password is chosen.

---

## 11. Security model

Trust is the product, so security is layered. Every protected API request passes, in order, through:

1. `helmet` headers, compression, request logging
2. a CORS allowlist (`ALLOWED_ORIGINS`); native apps send no Origin and are allowed through
3. rate limiting (`middleware/rateLimiter.js`): general, auth, queue join, OCR, and public polling limits. The general limit is 1,000 requests per 15 minutes per signed-in person or paired device, and per address only for calls with no sign-in (`RATE_LIMIT_MAX`, keyed by `callerKey` in `middleware/auth.js`): a courthouse's Wi-Fi or a mobile network puts hundreds of people behind one address, and counting them together refused 2,570 of 4,951 requests at 150 phones in the court-morning load test. Every limit counts once across the API's workers (`limiter()` in `rateLimiter.js`, shared through the primary process in `src/cluster.js`). `docker-compose.demo.yml` raises the limit to 20,000
4. Supabase JWT verification (`middleware/auth.js`), using the publishable key, then two-factor: a staff token that has not passed its second factor (`aal2`) is refused where it is required (`src/lib/mfa.js`)
5. session limiting (`middleware/sessionLimiter.js`)
6. tenant access checks (`middleware/tenantAccess.js`)
7. input validation with zod (`middleware/validate.js`)
8. a tenant-scoped audit log (`middleware/auditLog.js`)

Also:

- Ticket verification codes are stripped from staff lists and the live stream; an e2e test fails if any response leaks one.
- Payments, when switched on, are an append-only event ledger.
- The database is protected by least privilege, private networking with verified TLS, and verified backups with a rehearsed restore.
- The Supabase service key is used only by the API and edge functions, and a deploy check confirms it is absent from the admin bundle.
- The firewall allows only 22, 80 and 443; fail2ban and unattended security upgrades are on.
- PII: national ID and TRN are kept on the customer's phone, not by Lyne. The periods are enforced nightly (`retention`); the written retention policy is still owed before a paid contract.
- Field encryption: names, emails, phone numbers, dates of birth and addresses of app users, staff, staff invitations, walk-ins and session registrants are stored AES-256-GCM sealed (`enc:v1:…`) with `FIELD_ENCRYPTION_KEY`; the list is `SEALED` in `apps/backend/src/lib/fieldCrypto.js`. `src/db/pool.js` opens them in every result, so routes never handle ciphertext, and refuses any INSERT or UPDATE that would store one in plain text (wrap values in `seal()`) or write an email or walk-in name without its fingerprint (`email_hash`, `guest_name_hash` = `fingerprint(value)`, a keyed HMAC used for exact lookups and email uniqueness). SQL cannot sort, search or compare a sealed column (a repo check fails if it tries): sort with `sortRows()` (`src/utils/sortRows.js`) and search in JavaScript after the query, as Client Cases does. SMS opt-outs and the SMS log hold keyed fingerprints of numbers, never the numbers. Migrations 054 and 055 make room; after applying them and deploying, run `node scripts/seal-personal-fields.js --apply` to seal older rows and fill every fingerprint, and run it again after loading any SQL seed (showcase files insert plain values). Supabase Auth keeps its own copy of each sign-in email and name; that is Supabase's storage, not ours.

`deploy/verify.sh` checks most of this on the live box; run it after every deploy. `docs/pre-launch-security-checklist.md` is the full checklist.

---

## 12. Analytics and machine learning

The model worker (`apps/model/scripts/live_worker.py`) runs these on boot and every two hours:

| Model | Script | Method |
|---|---|---|
| Wait time | `wait_time_model.py` | Gradient boosting, validated on a time-ordered holdout; powers the wait grid behind the customer estimate |
| Demand forecast | `forecast_demand.py` | Gradient boosting with lag features; beats the seasonal-naive baseline on backtest |
| Staffing | `recommend_staffing.py` | Erlang-C queueing (not ML): how many counters keep the wait under a target |
| No-show risk | `predict_no_show.py` | Gradient boosting classifier, with SHAP reasons per prediction |
| Target attainment | `forecast_targets.py` | Trend projection |
| Anomalies | `detect_operational_anomalies.py` | z-score of each branch's daily figures against its own last 120 days |

Each writes to `predictive_results` with freshness metadata the dashboards show. The anomaly insight carries facts, not finished sentences: each anomaly has a `metric_key` (`avg_wait`, `avg_service`, `no_show_rate`, `volume`, `completion_rate`), `value`, `expected`, `date`, `z_score`, `severity` and `branch_name`, and the admin words it in the organisation's vocabulary in one place, `apps/admin-desktop/src/dashboard/anomalyWords.ts` (the Trends tab's Why It Moved, the bell and the Overview's Needs Attention all use it). Government wording is what the model itself wrote before; its `title`, `message` and `sigma_label` are still sent for admin builds released before 4 Dec 2026. The admin "Update now" button triggers a run. Predictions can be switched off platform-wide, per organisation and per user (migration 030). No persisted model artifacts or drift monitoring yet; real accuracy needs real organisations' history.

---

## 13. Local development

Requirements: Docker, Node 20, npm, Python 3.12 (model work only), Expo Go or a simulator.

```bash
git clone https://github.com/itsdebrakayes/lyne && cd lyne
git checkout staging
cp .env.example .env              # MySQL, Supabase URL + publishable key, allowed origins
docker compose up -d              # MySQL (127.0.0.1:3307) + API (http://localhost:4000/health)
```

To run against the demo agencies instead (on `staging` or `demo`), add the demo overlay. It starts a second, seeded database on `127.0.0.1:3308` and points the API at it, so the clean database is never touched:

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d
```

`README.demo.md` and `docs/TEST_ACCOUNTS.md` list the demo logins.

For a court demo, load **Pearson Specter**, an invented traffic court (Justice Row Traffic Court: one Traffic Court line called by Court No. 1 to 6, no set times, five weeks of lists with about seven tickets per motorist, outcomes and today's line, next week in draft; motorists, ticket numbers and judges invented). The people who sign in are characters from *Suits*, at the owner's request. It has its own sign-ins, never the `demo.*` ones, which stay with the TAJ demo, all `@uselyne.com`:

| Sign-in | Person | Title on screen |
|---|---|---|
| `pearson.clerk` | Harvey Specter | Courtroom Clerk, Court No. 1 |
| `pearson.clerk2` | Jessica Pearson | Courtroom Clerk, Court No. 2 |
| `pearson.clerk3` | Louis Litt | Courtroom Clerk, Court No. 6 |
| `pearson.supervisor` | Mike Ross | Registry Supervisor |
| `pearson.administrator` | Rachel Zane | Court Administrator |
| `pearson.administrator2` | Harold Gunderson | Court Administrator |
| `pearson.executive` | Daniel Hardman | Court Administration Division |
| `pearson.kiosk` | Donna Paulsen | Information Desk (the entrance iPad) |
| `pearson.courtuser` | Daniel Smith | A court user, on the phone |

`--create-logins` works the way the server step scripts do: each sign-in gets a 16-character password of its own, made by the script and written only to `secrets/staff-logins.txt` (one already in the file is kept; the file is owner-only and never committed), never printed. It creates the sign-in in Supabase, or sets an existing one to the file's password, and links it to its staff row (`scripts/lib/supabaseLogins.js`). Without it the seed links the sign-ins that already exist, which is how it runs on the demo server.

```bash
cd apps/backend && ALLOW_DEMO_JUDICIARY_SEED=true MYSQL_HOST=127.0.0.1 MYSQL_PORT=3308 node scripts/seed-demo-judiciary.js --create-logins
```

The seed needs migrations 055–062 on the demo database. Re-run it on the morning of the demo so "today" is today. Today's day is laid out between the court opening (the sitting's `starts_at`, 9:30) and the moment the seed runs, so nobody has checked in before the doors opened: run at 10:30 it is an hour of a court, with waits that keep growing from there; run in the afternoon it is the full day. It also leaves the court user the reminder their phone got at 4 p.m. the day before, written by the reminder job's own words.

Each surface in development:

```bash
cd apps/admin-desktop && npm install && npm run dev      # web admin on Vite; Electron via the build scripts
cd apps/mobile        && npm install && npx expo start
cd apps/website       && npm install && npm run dev
docker compose --profile analytics up -d analytics-worker  # model worker; needs PIPELINE_* set
docker compose --profile tools up -d adminer               # optional database browser
```

`apps/admin-desktop/.env` must point `VITE_API_URL` at `http://localhost:4000/api` for development **and must not be present when building a production installer** (see `docs/launch/desktop-admin-production.md`).

---

## 14. Testing and CI

| Layer | What | Run |
|---|---|---|
| Unit / route wiring | Backend middleware chains, tenant scoping, wait maths, join window, payment ledger, end-of-day contract | `cd apps/backend && npm test` |
| Admin | Setup's lines for each sector, where the tour's card goes, targets before anyone has visited, date windows | `cd apps/admin-desktop && npm test` |
| Check-in codes | Book, read the message that would have been sent, stop texts from its link, check in with the code | `npm run test:db` in `apps/backend` (`test/db/booking-codes.db.test.js`); wording in `test/booking-code.test.js` |
| Lyne Station | What a device shows: code, kiosk or screen, reconnecting, unpaired | `npm --prefix apps/station test`; pairing and permissions in `apps/backend/test/db/stations.db.test.js` (`npm run test:db`) |
| Load | A court morning replayed against a copy of the stack in Docker, with the droplet's CPU count: phones polling their tickets, clerks calling, kiosks checking in, lobby screens | `node tools/loadtest/court-morning.mjs --cpu-speed 1 --workers 2 --steps 150,400`; results in docs/HOSTING.md, "Court traffic" |
| Data invariants | 18 rules checked against a live database (duplicate positions, stale tickets, code reuse…) | `node apps/backend/scripts/check-integrity.mjs` |
| Properties | Position allocator and end-of-day lifecycle | `check-position-allocator.mjs`, `check-end-of-day.mjs` |
| End to end | Playwright against the real admin and mobile web builds, including the verification-code leak check | `npm run test:e2e` (from the repo root, against the demo stack) |
| Model | ML helper tests | `cd apps/model && python -m unittest discover -s tests -v` |
| Corrections | Lint rules and repo checks made from the owner's corrections: no raw timers in UI code, window/main-process import walls, one Supabase service client, every API variable reaches production, demo files off production, no tracked secrets, scoped `umask`, wording, real agencies, excuse comments | `npm --prefix tools/checks ci` once, then `npm --prefix tools/checks run check` |
| Verification | What each feature looks like when it works, walked in the running app | `docs/FEATURE_MAP.md` |

The invariant and property scripts take `MYSQL_*` from the environment and connect as the application user on purpose, which also proves the hardened grants are enough.

GitHub Actions (`.github/workflows/ci.yml`) runs the correction checks, backend tests, the Lyne Station tests, the admin typecheck and tests, the mobile typecheck and tests, and model tests on every push. `tools/checks/baseline.json` lists violations that predate a check; its counts may only go down. Dependabot opens weekly update pull requests against `staging`.

Not yet covered: an automated end-to-end test of join → call → serve → notify through the real routes.

---

## 15. Deploying a change to production

The full first-time setup is `deploy/README.md`. For a routine release:

1. **Merge.** On your machine: `git checkout production && git pull --ff-only && git merge --no-edit staging && git push`, then `git checkout staging`.
2. **Pull on the server.** `ssh lyne@<droplet>`, then `cd /srv/lyne && git checkout production && git pull --ff-only`.
3. **Migrations, only if the release adds any.** First back up: `BACKUP_DIR=/srv/lyne/backups bash deploy/backup-managed-db.sh` (it must print `verified`). Then apply each new file as `doadmin`:
   ```bash
   mysql --host="$MYSQL_HOST" --port="$MYSQL_PORT" --user=doadmin -p \
     --ssl-ca=secrets/mysql-ca.crt --ssl-mode=VERIFY_CA lyne < database/migrations/0NN_name.sql
   ```
4. **Deploy.** `bash deploy/deploy.sh`. This builds the admin app and, when `apps/mobile` has changed, the kiosk's web build into it at `/kiosk/` (the first time also installs the phone app's dependencies on the droplet, a few minutes; later builds are cached by the folder's git tree). It builds the admin app (with Supabase's address and publishable key passed in from `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` in `.env`, and stops if the bundle could not sign in) and the images, starts the containers, waits for `/health`, checks the public URL, and records the commit as last-good. It first resets every tracked file to world-readable (the API container runs as a non-root user, and a checkout made under `umask 077` once took production down with `EACCES` on `index.js`).
   If `deploy/Caddyfile` changed, `deploy.sh` validates the new file and restarts the proxy (a second or two); a file that does not validate stops the deploy with the old proxy still serving.
5. **Verify.** Run `bash deploy/verify.sh`; it should report no failures. The firewall and SSH checks need root and show as "to look at". Check the job lines in `docker logs lyne_api`, and look at the app on a phone.

**Rolling back code:** `bash deploy/deploy.sh rollback` returns to the last good commit. A schema change does not roll back with the code; restore the backup taken in step 3 if a migration was the problem.

**Never** run `scripts/backup-database.sh` on the server (it is for local Docker), apply `database/demo_*.sql` or `seed.sql` to production, or let `deploy.sh` apply migrations.

---

## 16. Backups and restore

- **Nightly** at 02:15 Jamaica time, cron on the droplet runs `deploy/backup-managed-db.sh` as `lyne_backup`. It dumps, gunzips the result to verify it, checks that the key tables are present and keeps 14 days on the droplet. It then calls `deploy/offsite-backup.sh`, which encrypts the dump on the droplet (gpg AES-256, passphrase in `secrets/backup-passphrase`), uploads it to the DigitalOcean Spaces bucket in `secrets/deploy-values.txt` under `prod/`, and checks the uploaded size; it then deletes off-site copies older than 90 days (`prune`, never the newest). Retention is done by the script, not a bucket rule, because the server's Spaces key is deliberately limited to this bucket's files and cannot change bucket settings. A failed upload fails the run. Log: `/srv/lyne/backups/backup.log`. `deploy/verify.sh` fails if the newest backup is not in the bucket. **The passphrase is the only way to open the off-site copies:** the owner keeps a copy off the droplet. To restore from the bucket: `bash deploy/offsite-backup.sh list`, then `bash deploy/offsite-backup.sh fetch <name> /tmp/restore.sql.gz` and restore that file as below. (Off-site copies were set up on 11 November 2026; before that, backups existed only on the droplet.)
- **Before any manual write** (migration, seed, data fix), take a backup by hand with the same script and note the file name.
- **Restore rehearsal** (into a scratch schema, so production is never touched):
  ```bash
  ADMIN_USER=doadmin ADMIN_PASSWORD='…' bash deploy/backup-managed-db.sh \
    --restore /srv/lyne/backups/<file>.sql.gz --into lyne_restore_test
  ```
  It compares tables, triggers, views and key row counts with production. Drop `lyne_restore_test` afterwards. A full rehearsal passed on 3 October 2026.
- Supabase auth users are backed up by Supabase itself (paid plan).

---

## 17. Mobile releases (App Store and Google Play)

Everything is in `docs/launch/`. In short:

- **Build profiles** (`apps/mobile/eas.json`): `development` (simulator, localhost API), `preview` (internal, production API), `demo` (internal, demo API), `production` (store builds, production API, build number auto-increments).
- **Build:** `cd apps/mobile && eas build --platform all --profile production`. EAS numbers each build itself; bump `version` in `apps/mobile/app.json` (and `package.json`) for every store update, because App Store Connect will not take a new release under a version that is already live.
- **Submit:** `eas submit --platform ios --profile production` and `--platform android`. The Android submit profile currently targets Play's **internal** track. Promote the release to Production in Play Console, or change `submit.production.android.track` to `production`.
- **Store accounts:** Apple Developer Program and Google Play Console, both enrolled as the organisation (D-U-N-S). App Store payouts are set up; no paid features are sold.
- **Listings:** `docs/launch/app-store-listing.md`, `play-store-listing.md`, `screenshots.md`. Store screenshots are in `store-assets/`.
- **App Review** needs a working account and something to queue for:
  - Review login: `appreview@uselyne.com`. The password is in App Store Connect and Play Console, not in this repo.
  - Review organisation: Blue Harbour Civic Centre (Demonstration), `biz-review-demo-0001`, four branches, 90 days of history.
  - **Review simulator.** Because no real counter staff are working during review, set `REVIEW_SIMULATOR=true` (with `REVIEW_BUSINESS_ID` and `REVIEW_ACCOUNT_EMAIL`) while a build is in review, so the reviewer's line actually moves. Turn it off (`false`, then `bash deploy/deploy.sh`) once the review is approved. It touches only the review organisation and the review account's tickets.
  - Reviewer notes: `docs/app-review-notes.md` and `docs/launch/reviewer-notes.md`. Apple requires a screen recording from a physical device showing launch, sign-up, sign-in, the main flow and account deletion, attached in App Review Information.
- **Things that cannot change once published:** bundle id / package `com.lyne.mobile`, and the Android upload key. Never generate a new keystore; the signing credentials live in EAS (`eas credentials`).

---

## 18. Desktop admin releases

- Build installers from `apps/admin-desktop`: `npm run package:mac`, `npm run package:win`, or `npm run package:all`. The build needs `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` for the production Supabase project (the server's `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`), from `apps/admin-desktop/.env` or the shell. A localhost `VITE_API_URL` there is replaced with `https://api.uselyne.com/api`, and `check:bundle` refuses an installer that could not sign in or points anywhere else. The Mac installer is universal (one file that runs natively on Apple-chip and Intel Macs); an Intel-only copy on an Apple-chip Mac runs through Rosetta and is visibly slow.
- The packaged app loads from its own `app://lyne-admin` origin. That origin must be in the server's `ALLOWED_ORIGINS`, otherwise every request is refused.
- **Signing:** macOS needs the Apple Developer ID certificate and notarisation, or Gatekeeper refuses the app on first open. Windows needs an OV/EV code-signing certificate through a cloud HSM (SSL.com eSigner or DigiCert KeyLocker); this is not bought yet. Until then, `npm run build:win:unsigned` produces a working but unsigned installer. Details: `docs/launch/desktop-signing.md`.
- Release links shown on the website come from `apps/website/src/lib/desktopRelease.ts`.
- **Lyne Station** (`apps/station`, the kiosk and lobby-screen app) is built the same way: `npm --prefix apps/station run package:win` (unsigned) or `package:win:signed`, which signs with the admin app's `electron/sign-windows.js`. The installer goes on a thumb drive; see `docs/STATION_INSTALL.md`.
- **Presentation mode** (for screen sharing): the screen icon in the top bar, or Ctrl/Cmd + Shift + P, enlarges the working area by 25% (`src/lib/presentation.ts`; it zooms `.qx-main` only, because the sidebar is sized to the window height). Remembered per computer. On the line desk, the action bar (Start Service, Transfer and the rest) sticks to the bottom of the window, so it is on screen at 1280×720 and 1366×768.

---

## 19. Website

`apps/website` is a Vite + React site. GoDaddy runs this repository as a Node application:

- `godaddy-build.mjs` builds `apps/website` into `apps/website/dist`.
- `godaddy-server.mjs` serves that folder (SPA fallback to `index.html`) on `PORT`.
- GoDaddy builds each new `production` commit as a **preview** automatically. It only goes live when someone clicks **Publish to Live** on the app's page in the GoDaddy Node.js hosting panel.

The organisation **quote estimator** reads one price list, `apps/website/src/lib/pricing.ts`, set by the owner on 17 November 2026 (list prices above the Meeting Deck so a founding-partner discount lands on the deck's figures; the discount is never on the site): Lyne Branch (1 location, US$6,000 a month, US$72,000 a year, implementation from US$15,000), Lyne Operations (up to 5, US$15,800 / US$189,600, from US$50,000), Lyne Executive (up to 10, US$31,000 / US$372,000, from US$125,000), and Government / Enterprise (11 or more) as a custom contract. Yearly is twelve monthly payments with no annual discount, so the site shows no "save by paying annually" figure, and implementation is always shown as "from". Like slide 13, the estimator also shows the first-year total (twelve monthly payments plus implementation), the price per location per month, and the deck's exclusions (training, taxes, messaging, hardware, travel, integrations, additional services). Government / Enterprise shows only "Custom" and "Contact us to get started": sales' internal formula for it is kept out of the code on purpose, because everything in `pricing.ts` ships to visitors' browsers. The desktop and mobile pages (`src/pages/JoinUs.tsx`, `src/pages/mobile/MobileJoinUs.tsx`) only display it. Store links are in `src/lib/mobileRelease.ts` (both are live: Google Play since October 2026, the App Store since 16 November 2026) and every download control goes to `/get-the-app`. Legal text appears both on the site and in the app (`apps/mobile/src/lib/legalContent.ts`); keep the two in step with `legal/`.

### DKS Technologies hiring assessment (`/assess`)

The QA & Reliability Specialist assessment: candidates work at `uselyne.com/assess`, the reviewer at `uselyne.com/assess/review`. Neither page is linked from the site; both send `noindex` (a meta tag, plus an `X-Robots-Tag` header from `godaddy-server.mjs`) and show no cookie banner. The scenario product is called LYNE, but every record in it is invented.

**Where it lives.**

- Pages: `apps/website/src/pages/assess/`. The editor is CodeMirror. `api.ts` talks to `VITE_ASSESS_API_URL`, or to the live function when that is unset.
- Functions: `supabase/functions/assess-api` (everything the pages call) and `supabase/functions/assess-run` (runs candidate code). Shared code is in `supabase/functions/_shared/assess/`: `server.ts` (database, sign-in, replies), `sandbox.ts` (the QuickJS sandbox) and `grader.ts` (model grading), all three also used by the implementation assessment below.
- Data: the private `assess` schema in Supabase project `edavcmrruwxnmzktvwoz`, created by the four `supabase/migrations/*_assess_*.sql` migrations. Row-level security is on with no policies, so only the functions (through `SUPABASE_DB_URL`) can read it. Nothing here touches the Lyne MySQL database.
- `_shared/assess/content.ts` is what candidates may see: the tasks, starter code, public test titles and timing.
- **Not in this repository** (it is public): `assess-api/private/` (weights, rubric, answer key, integrity rules), `_shared/assess/grader.ts` (the grading prompt), `_shared/assess/harness.ts` (the hidden tests) and `supabase/tests/assess/acceptance.py` (which holds reference solutions). `.gitignore` keeps them out and `repo-checks.mjs` fails if one is ever tracked. They live in the owner's main checkout at those paths and in the deployed functions; if the local copy is lost, download the deployed source (Supabase dashboard, Edge Functions, or the Supabase MCP `get_edge_function`). The API only returns them to a signed-in reviewer, and the website bundle holds none of them.

**Signing in.** There are no candidate accounts. The reviewer adds each candidate (name and email) on the dashboard's **Invitations** tab; the app sends no email, so the reviewer sends the link. A candidate types their name and email:

- The email must match an active invitation exactly (case aside). The name is loose: the first word must match (or be a 3+ letter start of it) and every other typed word must start an invited word, so "Ana Lee" matches "Ana-Maria Lee".
- One session per invitation. Signing in again, on any device, continues the same session and timer.
- Turning an invitation off stops new sign-ins; a browser already signed in keeps working, so a candidate mid-test is never locked out.
- Ten refused attempts for one email in 15 minutes locks that email for the rest of the window.

When the email and name belong to a reviewer, a password field appears instead. Reviewer passwords are PBKDF2 (210,000 iterations), at least 12 characters, and a reviewer session lasts 12 hours. A reviewer account is created in SQL with a one-time setup link: insert into `assess.reviewers` with `setup_token_hash = sha256('setup:' || token)` and an expiry, then open `/assess/review#setup=<token>` and choose the password there. The token works once. Never put a reviewer password in a file, commit or chat.

**Scoring.** 60 technical points (Level 1 = 33, Level 2 = 27), scored automatically by running the candidate's code against the private tests, plus 20 for the QA notes and 20 for the runbook. Each written answer is scored on five areas, 0 to 4 points each. Before writing, candidates see those five areas, the scale and the rule that a claim their own results contradict scores 0 (`WRITTEN_PROMPTS` in `content.ts`). The grader is given the same instructions and reads for meaning, so a change to the private criteria needs the matching change to that list. Written answers are graded by Claude (`claude-opus-5-5`) when the `ANTHROPIC_API_KEY` secret is set on `assess-api`. Each answer is read three times independently and each area takes its median score; the review page shows the three totals in the summary and each area's three scores under its reason. If fewer than three readings finish after one retry, the answer stays "pending" rather than being scored on fewer. Without the key they stay "pending" and the reviewer grades them by hand on the dashboard. The reviewer can change a written grade or exclude a submission from its cohort; submissions and grades are append-only, so every earlier version is kept. The curve is `raw + 0.20 × (raw − cohort mean)`, clamped to 0–100, over the included, fully graded submissions of one cohort; it is provisional until the reviewer finalises the cohort. A lone submission keeps its raw score.

**Running code.** `assess-run` executes candidate JavaScript in QuickJS compiled to WebAssembly: no network, no file system, a fresh context for every test, 250 ms per call, 1.2 s per run and 32 MB of memory, inside a WebAssembly heap capped at 64 MB that is replaced when it grows or breaks. Only `assess-api` can call it: it sends a header derived from `SUPABASE_DB_URL`, which both functions already have.

**Integrity.** Pasting into the code editors is blocked with a message; copying and pasting within the candidate's own code still works. The page records how code was entered and the server checks that against what was submitted, by rules kept in the private files. The result only raises flags for the reviewer ("review" or "strong"); it never changes a score or stops a submission. Written answers may use AI help.

**Rules for changing it.**

- A Supabase function must read the request body before it replies, or the hosted platform drops the response. `assess-api`'s router does this for every request; keep it.
- Deploy from the owner's main checkout (the only place the private files are) with `npx supabase@2 functions deploy assess-api --project-ref edavcmrruwxnmzktvwoz --no-verify-jwt --use-api` and the same for `assess-run` (and `assess-impl-api`, `assess-impl-run`), or with the Supabase MCP `deploy_edge_function`. Use CLI 2.x with `--use-api`: the Homebrew build here (1.77.9) cannot bundle the QuickJS package the runners use. Sign in first with `supabase login`, which keeps the token in the macOS keychain. The website change goes out through the normal GoDaddy publish.
- Apply migrations by hand, as for the main database.
- After changing anything, run `python3 supabase/tests/assess/acceptance.py <api-url> <setup-token>` against a reviewer setup token made for the test (an `@example.test` reviewer), then run `supabase/tests/assess/clean-synthetic.sql` to remove every synthetic row. Real candidates are never `is_test`, so the clean-up cannot touch them.

**After hiring.** To delete candidate data, `truncate` the `assess` data tables (the append-only triggers block row updates and deletes, not `truncate`). To remove the assessment completely, drop the `assess` schema, delete both functions, and remove the `/assess` routes from `App.tsx`.

### Software Implementation Specialist assessment (`/assess/implementation`)

A second, separate assessment for the LYNE pilot implementation team, taken after the interview: candidates at `uselyne.com/assess/implementation`, the reviewer at `uselyne.com/assess/implementation/review`. Same layout, sign-in, timer, autosave, receipt and reviewer accounts as the QA assessment above; its own invitations, sessions, scores and answer key. One continuous story: Lignum Bank (fictional) adds a second branch, Harbourside, to the pilot.

**What the candidate does.** Suggested 50 minutes; the timer is shown and nobody is locked out, and elapsed time is recorded separately from the score.

- Level 1 A, branch setup (9 min): fix `harbourside.js` so Teller and Loans join, call and complete at the right counters and the lobby display shows them, without touching the shared `routing.js`.
- Level 1 B, triage (6 min): five support tickets; write the shared symptom, the impact and the first check.
- Level 2 A, incident fix (10 min): logs and a failing supplied check; one small patch to `calls.js`, a regression test in `loans.test.js`, and the before and after runs.
- Level 2 B, offline cutover (15 min): five editable sections of `branch-edge.js` and a branch simulator (drop and restore the internet, restart the edge, advance the clock). It passes when joining, calling and completing keep working offline, the display updates locally, a restart keeps tickets, every held event reaches the cloud exactly once, and the branch does not switch back too early.
- Handoff (10 min): a short note to the next person.

Code is typed into the editors (paste from outside the page is refused, as in the QA assessment); written answers accept paste.

**Scoring, out of 100.** Branch setup and acceptance 25 (Level 1 A checks), incident diagnosis and repair 30 (Level 2 A checks 17, before-and-after runs 3, triage 10), local continuity and safe recovery 35 (Level 2 B checks), handoff and reasoning 10. Each check earns its share of its weight, so verified partial results count. Triage (three areas) and the handoff (four areas) are scored 0 to 4 per area like the QA written answers: by Claude, three readings and the median, using the project's `ANTHROPIC_API_KEY` secret (the one the QA grading uses: Supabase secrets reach every function in the project), otherwise by the reviewer by hand. The total stays blank until both are graded. A reviewer can adjust any area by up to 5 points with a written reason (at least 10 characters); the newest adjustment per area counts, the area never leaves 0 to its maximum, and every adjustment is kept. There is no curve.

**Where it lives.**

- Pages: `apps/website/src/pages/assess/implementation/`, built from the same parts as the QA pages (`kit.tsx`, `reviewKit.tsx`, `candidateState.ts`, `reviewSession.ts`). `implementation/api.ts` talks to `VITE_ASSESS_IMPL_API_URL`, or to the live function when that is unset.
- Functions: `assess-impl-api` (everything the pages call) and `assess-impl-run` (runs candidate code and the simulator in the shared QuickJS sandbox, called only by `assess-impl-api` with the same internal header). Candidate-visible content is `_shared/impl/content.ts`.
- Data: the private `assess_impl` schema, created by `supabase/migrations/20261201000000_assess_impl_schema.sql`, locked down like `assess`. Reviewer accounts and sign-in sessions stay in `assess`, so one reviewer login works on both dashboards. `20261212000000_assess_impl_retakes.sql` adds retakes (below).
- **Not in this repository:** `assess-impl-api/private/` (weights, rubric, answer key), `_shared/impl/harness.ts` (the checks, the simulator and the reference fixes) and `supabase/tests/assess/impl_acceptance.py`. Same rules as the QA private files: `.gitignore` and `repo-checks.mjs` keep them out, and they are deployed from the owner's machine.

**Retakes.** An invitation normally gets one attempt: signing in again after submitting shows the same receipt. A reviewer can give a submitted first attempt **one** retake: open the candidate, press **Grant one retake**, and write why (at least 10 characters). The grant records who, when, why and which attempt it follows, and it cannot be edited or taken back. Nothing is emailed; tell the candidate yourself. Their next sign-in at `/assess/implementation` with the same name and email opens attempt 2: starter files, blank notes, a new timer from Begin, and its own autosave, check runs, grade and receipt. A browser still holding attempt 1 is sent to the sign-in form with a note about the second attempt. Signing in again resumes attempt 2, and after it is submitted shows attempt 2's receipt. Attempt 1 (code, written answers, grade, receipt, audit history) is never changed. Both attempts are listed separately, labelled "Attempt 1 · retake …" and "Attempt 2 · retake", and each links to the other. The database holds the limits: one grant per invitation, at most two attempts, grants append-only, and sign-ins for one invitation take turns, so retries and simultaneous sign-ins never open a third attempt. If the invitation's sign-in is turned off, turn it on under Invitations first.

**Running it.** Apply the migrations by hand and deploy both functions with `--no-verify-jwt` from the checkout that holds the private files; automatic grading needs no extra secret. After a change, run `python3 supabase/tests/assess/impl_acceptance.py <api-url> <reviewer.json> [local-db-url]` and `python3 supabase/tests/assess/impl_retake.py <api-url> <reviewer.json> [local-db-url]` with an `@example.test` reviewer's `{"email", "password"}` in a file outside the repository, then `supabase/tests/assess/clean-synthetic-impl.sql` (and `clean-synthetic.sql` for the reviewer's sign-in sessions). `supabase/tests/assess/impl-discrepancies.sql` (read-only; `-v receipt=DKS-…` for one candidate) compares each submission with its last autosave and last check run, file by file. To remove it, drop the `assess_impl` schema, delete both functions and remove the `/assess/implementation` routes from `App.tsx`.

---

## 20. Monitoring

- **Uptime:** Sentry uptime monitor on `https://api.uselyne.com/health` since 5 October 2026. A single failed check is recorded; three in a row count as downtime.
- **Crashes and errors:** Sentry for the mobile app (`EXPO_PUBLIC_SENTRY_DSN`, set in the build profiles). For the API and model worker, set `SENTRY_DSN` in `.env`; it is passed through by the compose file.
- **On the box:** `bash deploy/verify.sh`, `docker ps`, `docker logs lyne_api`, `docker logs lyne_model_worker`, `/srv/lyne/backups/backup.log`.
- **Supabase:** Dashboard → Advisors (security and performance) after any Supabase-side change.

---

## 21. Product decisions and feature flags

| Decision | Where | Current |
|---|---|---|
| Version 1 is free; premium features are on for everyone | `apps/backend/src/lib/premium.js` (`PAYMENTS_ENABLED`), `apps/mobile/src/lib/features.ts` | Payments off |
| In-app purchase tables | migration 037 | Not applied |
| Google / Apple sign-in | `SOCIAL_AUTH_ENABLED` in `apps/mobile/src/lib/features.ts` | Off. They must launch together (App Store Guideline 4.8), and only after both providers are configured in Supabase and tested on devices (`docs/PROVIDER_SETUP.md`). |
| Wallet passes | `WALLET_PASS_ENABLED` | Off |
| Line Helper | `branches.line_helper_enabled` | On by default; managers can switch it off per branch |
| Predictions | platform setting + per organisation + per user (migration 030) | On |
| Lobby "Now Serving" screens | migrations 052 and 063 (`lobby_displays`), `apps/backend/src/routes/display.js`, `src/lib/lobbyDisplay.js`, page in `src/display/`; managed in Settings → Lobby Screens | A web page per screen at `https://<api host>/display/<token>`: open it in any TV or signage browser, or embed it (`<iframe>`). The call being made, the last three before it, and who is next in every open line: four lines to a page, the pages turning every 6 seconds, but not under a call (`test/lobby-pages.test.js`). Each new call (and each Call Again) fills the screen with the number, the name and where to go. Per screen (migration 063, `PATCH /api/displays/:id`): names `off` (default), `short` ("Marcus H.") or `full`, never for a restricted matter or a minor on a court list; `say_times` 0 (chime only) to 3, default 2. Calls are said one at a time in the order they were made (queue_events times are kept to the millisecond), each in full before the next, and two copies of the page on one device take turns (`test/lobby-voice.test.js`). Two screens at a location that can show the same call never both speak: giving one a voice sets the others to a chime. The page carries its own Manrope font and logo, so `/display/*` is exempt from the CORS origin check (index.js) and is the only path that may be framed (Caddyfile and the route's own headers). A manager creates, changes and switches off screens for their branch, an executive for any branch; all of it is audit-logged. `?sound=0` and `?lines=0` on the link. |
| Two-factor sign-in | migration 053 (`businesses.require_2fa`, `branches.require_2fa`), `apps/backend/src/lib/mfa.js`, `src/routes/mfa.js` (`/api/auth/mfa`); admin `components/MfaStep.tsx`, Settings → Two-Factor Sign-In and Two-Factor For Your Organisation | An authenticator-app code (Supabase Auth TOTP) after the password, entered and set up on the sign-in screen before any dashboard loads. Off by default; nobody turns it on for themselves. An executive can require it for the whole organisation (its supervisors, managers and executives) or for single branches; a manager can require it for their own branch only (its supervisors and managers). Strictly scoped: a person is covered only by their own organisation's switch and their own branch's, read in one query that joins the branch only when it belongs to that organisation; tested across two organisations and two branches. Covered people (the one who switched it on included, straight away) set up an authenticator app on the sign-in screen at their next sign-in. Desk staff, kiosks and the public are never asked. Enforced by the API on every request: `GET /api/auth/me`, sign-out and `/api/auth/mfa/status` are the only staff routes open before the code. An executive can reset a lost phone (another executive's, never their own). Every change is audit-logged. No SMS fallback. Single sign-on is planned, not built (`docs/security/SIGN_IN_HARDENING_PLAN.md`). |
| Sign in with Microsoft | `apps/admin-desktop/src/lib/microsoftSignIn.ts`, `electron/main.js` (`oauth:start`), Settings → Microsoft Account; flag `VITE_MICROSOFT_SIGNIN` | Off until set up (`docs/security/MICROSOFT_SIGN_IN_SETUP.md`). A Microsoft account works only once a signed-in staff member has connected it to their own login (Supabase identity linking), never by matching an email. On the desktop app Microsoft's page opens in a separate sandboxed window with a throwaway session. Supabase client uses the PKCE flow. |
| Organisation data export | `apps/backend/src/routes/orgExport.js`, `src/lib/organisationExport.js`; Settings → Your Data (executive) | One zip of 20 CSV files with everything the organisation owns. Always the caller's own organisation; audited before it runs; one a minute. No credentials, codes or app users' own contact details. Cells that would run as spreadsheet formulas are neutralised (`src/utils/csv.js`). |
| Keeping records | migration 068, `apps/backend/src/routes/records.js` (`/api/records`), `src/lib/recordKeeping.js`; Settings → Keeping Records (executive) | How long each kind of record is kept, the years of the audit record, the pause on erasing for a complaint or a case, and the auditor's copy (`POST /api/export/audit`: actions, visits and court results for chosen days, no member of the public in it). Every change and download is in the activity log. |
| What the public sees | `businesses.public_insights` (migration 051), `apps/backend/src/lib/publicInsights.js`; executive sets it in Settings → What The Public Sees (`PUT /api/settings/public-insights`, audit-logged) | `full` by default: best times, heatmap, week planner, personal tips. `limited` returns the organisation to the old free tier (headline best time per service and today's shape only). Live queue lengths and current waits are shown either way. A missing column reads as `full`; any other read error holds detail back. |
| Payments provider for Jamaica | not chosen | Candidates: WiPay, Amber Pay eLink, PayPal card entry (Stripe is unavailable in Jamaica) |

---

## 22. Onboarding a new organisation

`docs/CLIENT_ONBOARDING.md` is the full process. Before calling an organisation live, confirm:

1. It appears in the app (search and home) with the correct name and logo.
2. Every branch has the right location, hours and open/closed state.
3. Every service shows a sensible wait and the right ticket prefix.
4. A test customer can join, see their position, be called and be served.
5. Each staff role signs in to the admin app and sees only its own scope.
6. A manager can open and close queues and assign staff to counters.
7. An executive sees organisation-wide analytics and can set targets.
8. Notifications reach the customer.
9. The organisation has confirmed in writing that Lyne may use its name and branding.

**One sheet sets up an organisation.** Copy `docs/setup/organisation-example.json` to a file outside git, fill in its locations, lines and people, then on the server run `bash deploy/setup-organisation.sh <file>`. That is a practice run and saves nothing. `--apply` saves it all or not at all, `--show-links` prints each person's invite link, and running it again adds only what is missing. The organisation stays hidden from the public until `--open`. After that it looks after itself in Settings.

Nothing about an organisation is built into the mobile app, so onboarding never needs a store release. Its tile acronym is `businesses.short_name` and its Help-centre guide (hours, documents, JP rules) is `businesses.help_guide`, both set through `POST`/`PUT /api/businesses` (migration 040). Without a short name the app shows the name's initials; without a guide the organisation is not listed in Help.

---

## 23. Where the other documents are

| Document | For |
|---|---|
| `docs/FEATURE_MAP.md` | Every feature from the user's side, how to reach it, and what proves it works |
| `deploy/README.md` | Setting up the droplet and database from scratch, and the routine deploy |
| `docs/HOSTING.md` | Why production is shaped the way it is; hardening; measured court traffic and sizing; growth triggers |
| `docs/SCALING.md` | What to change as load grows |
| `docs/PROVIDER_SETUP.md` | Apple, Google and Supabase accounts, keys and sign-in providers |
| `docs/launch/` | Store builds, listings, screenshots, reviewer notes, desktop signing, accounts |
| `docs/app-review-notes.md` | The notes given to App Review |
| `docs/CLIENT_ONBOARDING.md` | Bringing a new organisation live |
| `docs/KIOSK_HARDWARE.md` | Kiosk devices and ticket printing |
| `docs/STATION_INSTALL.md` | Setting up a Windows kiosk or lobby TV with Lyne Station, pairing it, retiring it |
| `docs/LAUNCH_PROCUREMENT.md` | Accounts and purchases, with lead times |
| `docs/TEST_ACCOUNTS.md` | Demo logins (staging / demo only) |
| `docs/pre-launch-security-checklist.md` | The security checklist |
| `docs/SDK_PRIVACY_AUDIT.md` | What each third-party SDK collects (feeds the store privacy answers) |
| `docs/WEB_AND_APP_UX_PRINCIPLES.md` | UX rules for every surface |
| `docs/PRODUCT_VISION.md` | Where the product is going |
| `docs/sales/COMPETITOR_COMPARISON.md` | What Qminder, Skiplino, Qmatic and Wavetec include for their price, against Lyne; where they are ahead |
| `docs/security/SIGN_IN_HARDENING_PLAN.md` | Two-factor (built) and single sign-on (parked) |
| `docs/COMPLETED_WORK.md` | What was fixed and why — read before filing a "bug" that may already be settled |
| `docs/REMAINING_WORK.md` | What is still open |
| `database/README.md`, `database/migrations/README.md` | Database specifics |
| `apps/model/README.md` | The model worker |
| `legal/` | Policy source text |
| `PROVENANCE.md` | Authorship record |

---

## 24. What is still open

The live list is `docs/REMAINING_WORK.md`. The main items:

- **API outage signs users out without explanation.** A server error during session refresh drops people to Sign in.
- The "leave now" reminder is scheduled once and not recalculated as the line moves.
- Google and Apple sign-in (they ship together).
- An automated end-to-end test of join → call → serve → notify; alerting when the model worker stops refreshing.
- **Before onboarding an organisation:** the Judiciary pilot list at the top of that file, a Windows signing certificate, SMS sender registration, and one kiosk device to prove printing.
- **Lyne Station:** not yet run on a real Windows PC (the installer builds; the watchdog task is untested); no automatic update; Android kiosks and TV boxes are not covered.
- **Before a paid contract:** a payments provider and a written data-retention policy.

---

Maintained by DKS Technologies. Questions: `customersupport@uselyne.com`.
