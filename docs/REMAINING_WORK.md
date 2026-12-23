# Remaining work

The single list of what is still open. Rewritten on 13 October 2026 after the
version 1 launch; the Judiciary pilot section added 22 December 2026, replacing the July list (that version is in git history at
tag `archive/pre-cleanup-2026-10-13`). When something ships, delete its line
here and add a short entry to [COMPLETED_WORK.md](COMPLETED_WORK.md).

## The Judiciary pilot (22 December 2026)

Two courts: the Supreme Court and the Kingston & St Andrew Parish (Traffic) Court.
**No App Store or Google Play build until the owner says the pilot is ready**, then one build of each.
In order:

| # | What | Who | Notes |
|---|---|---|---|
| 1 | Put `staging` on the server | Owner says yes; DKS runs it | Backup first, then migrations 053, 064, 065, 066, 067, 068 as `doadmin` (037 stays unapplied), deploy, verify. Set `REVIEW_SIMULATOR=false` in the same deploy |
| 2 | Resend key on the server | Owner | `RESEND_API_KEY`, `EMAIL_FROM` in `/srv/lyne/.env`. Until then invite links are copied by hand. The free plan allows 100 a day, shared with sign-in emails: enough for staff, not for a court's public |
| 3 | From each court: its people, courtrooms and hours | Owner asks | One sheet each (`docs/CLIENT_ONBOARDING.md` Part 3) |
| 4 | From each court: one real list export | Owner asks | The connector has only read made-up files (README, "The list arrives by itself"). Also which computer in the registry will run it; it needs Node 20 |
| 5 | Texting | Owner | Sender registration has a lead time; then `SMS_ENABLED=true` and the switch at each court |
| 6 | One Windows PC with an upright touch screen, and one TV | Owner | Lyne Station has not run on real Windows, a real kiosk or a TV. A half day with the device settles it. Unsigned, Windows warns at install: click through for the pilot, or buy the certificate |
| 7 | Bigger server, shortly before the first court day | Owner decides then; not needed now | `docs/HOSTING.md`, "Court traffic": today's server is enough until real court days, and at its limit with both courts open. About US$175 a month against about US$59. One rented hour settles the size first |
| 8 | Paperwork, before anything is signed | Owner, then a Jamaican attorney | Data processing agreement, incident procedure with a breach register, retention policy: `legal/PROMPT_PILOT_DOCUMENTS.md` writes the drafts. A data protection officer (Data Protection Act s.20; an outside person on contract will do). Privacy policy: name Resend, Twilio and Mapbox, and correct the line that says no officer is needed. Ask each court to confirm in writing that its own system holds the official record and Lyne's is a working copy: the Archives (Official Records) Regulations 1988 let nobody dispose of an official record without the Archives Advisory Committee. Registration with the Information Commissioner is paused since 1 Dec 2025 with no reopening date and no penalty meanwhile: keep the draft ready |
| 9 | One practice morning in each court | Owner and DKS | A made-up list, real staff, the kiosk and the TV |
| 10 | One phone build for both stores | DKS, on the owner's word | 1.0.2: the court screens and Android's bottom space. Allow about a week for review before the first court day. An iPad kiosk needs it too; a Windows kiosk does not |

## Shipped (for context)

API, web admin, managed database with verified nightly backups and a rehearsed
restore (encrypted off-site copies built 11 Nov 2026, live after secrets/step30), Supabase auth with Resend SMTP, Android app live on Google
Play, iOS 1.0 in App Store review, website live, Sentry uptime monitoring.

## Security and data protection (from the 11 Nov 2026 overview)

See `docs/security/DATA_SECURITY_OVERVIEW.md` §8 for detail.

| Item | Notes |
|---|---|
| Promote two-factor sign-in | On `staging` and `demo` (migration 053). Production needs: owner's approval, backup, 053, then a real-account test (set up, sign in with the code, executive reset). The 12 Nov security fixes, export, lobby screens (052) and new prices went to production on 12 Nov |
| Register with the Information Commissioner; appoint a Data Protection Officer | Owner. Health data from hospitals makes a DPO a legal requirement; update the privacy policy's DPO line and registration number |
| Single sign-on (Microsoft Entra ID, Okta, Google) | Idea, parked by the owner on 12 Nov. Plan in `docs/security/SIGN_IN_HARDENING_PLAN.md` step 2 |
| Incident response procedure and breach register | 72-hour notice to the Commissioner and to affected people |
| Data processing agreement template; complete the sub-processor list | Add Resend and Twilio to the privacy policy §7.2 |
| Deletion of an organisation's data at contract end | The export is built (Settings → Your Data); deletion on request is still done by hand, and must leave anything under a pause on erasing |
| First annual DPIA | Due by 31 March 2027 |

## Operations — small

| Item | Notes |
|---|---|
| Turn the App Review simulator off after Apple approves | `REVIEW_SIMULATOR=false` in `/srv/lyne/.env`, then `bash deploy/deploy.sh` |
| Confirm `SENTRY_DSN` is set for the API and model worker | Mobile is reporting; server-side reporting needs the DSN in `.env` |
| Android submit track | `apps/mobile/eas.json` submits to `internal`; switch to `production` or keep promoting by hand |
| Re-run `database/review_tenant_history.sql` every few weeks | Keeps the review organisation's 90-day history current |
| Mark `docs/launch/checklist.md` | Its boxes were never ticked; most items are done |

## Product — customers will notice

| Item | Notes |
|---|---|
| A server error during session refresh signs the user out silently | Should keep the session and show "Can't reach Lyne right now" |
| "Leave now" reminder is never recalculated | Scheduled once at join; should move with the line |
| Google and Apple sign-in | Ship together (Guideline 4.8). Providers in Supabase first; see `docs/PROVIDER_SETUP.md` |

## Quality

| Item | Notes |
|---|---|
| End-to-end test of join → call → serve → notify through the real routes | Unit and wiring tests exist |
| Alert when the model worker stops refreshing | Insight cards go stale silently today |
| Business-persona walkthrough | Written, never run end to end |
| Accessibility and translation review | Not assessed |

## Before onboarding the first organisation

| Item | Notes |
|---|---|
| Onboarding tutorials (mobile and desktop) | |
| Windows code-signing certificate | Organisation validation is slow; start early (`docs/launch/desktop-signing.md`) |
| SMS sender registration | Approval lead time (`docs/LAUNCH_PROCUREMENT.md`) |
| One kiosk device to prove the print path | `docs/KIOSK_HARDWARE.md` |
| Lyne Station on a real Windows PC | The installer builds on a Mac and has not been run on Windows: install, start at sign-in, the five-minute watchdog task, touch, sound. Needs migration 064 and a deploy first (`docs/STATION_INSTALL.md`) |
| Lyne Station: automatic updates; Android kiosks and TV boxes | Updating means running the new installer on each device. Android is the owner's decision |
| Mobile views for managers and executives | Needs design references |
| Chart legend toggles, multi-select on lists, report cover page | Waiting on reference images |

## Before a paid contract

| Item | Notes |
|---|---|
| Payments provider for Jamaica | WiPay, Amber Pay eLink or PayPal card entry; then apply migration 037 and switch `PAYMENTS_ENABLED` on |
| Written data retention policy | A government CIO will ask. The periods, the 7-year audit record and the pause are built and enforced (Settings → Keeping Records); the document comes from `legal/PROMPT_PILOT_DOCUMENTS.md` |
| Model hardening | Persisted model artifacts, drift monitoring, a longer forecast horizon |
