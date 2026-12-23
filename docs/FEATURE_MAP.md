# Feature map

What Lyne does, from the user's side: how a person reaches each feature, and
what proves it works. An agent that changes a feature walks its row in the
running app (see "How to check" at the end) and brings back the proof: a
screenshot, a short recording, or the network response. A passing build or
typecheck is not proof. A row is "done" only when the proof column is true
on screen.

When you add a feature, add its row. When a fix touches a row, re-walk it.

## Customer mobile app (`apps/mobile`, iOS + Android, "Lyne: Skip the Wait")

| Feature | How a user reaches it | Proof it works |
|---|---|---|
| Sign up / sign in | First launch → Get started → email + code, or Sign in | Lands on Home with the person's first name; a wrong code says so in words, no spinner left running |
| Onboarding | After first sign-up: city, then sectors | Each step fades in fully readable; Finish lands on Home; never a washed-out or blank step |
| Find an organisation | Home → search, or a sector tile | Typing "lignum" finds Lignum Bank; tiles show real organisations, never TAJ/PICA/NHT on production |
| Titles that change with the kind of place | Home search bar and Search field, watched for 25 s; then the headings over the lists | "Search agencies & branches" turns every 3 s to courts & courtrooms, hospitals & departments, banks, credit unions, universities and labs (`lib/placeKinds.ts`), "Search" staying still. A heading over a list names only the kinds in it: with only a court listed, "Every court on Lyne" and "2 courts". Under Reduce Motion it reads "Search places & services" and does not move |
| Branch and service | Organisation → branch → service | Branch shows Open/Closed matching its hours; service shows people waiting and estimated wait |
| What to bring | Service screen, before joining | The service's checklist set by the manager (Readiness) appears before the Join button |
| Join a line remotely | Service → Join | A ticket with number, place in line and estimated wait; the same ticket appears in the admin Live line within 30 s |
| Live ticket | Ticket screen, and the Live Activity on iPhone | Place and wait change when staff call the person ahead, without touching the phone |
| A ticket that has gone | Ticket screen opened on a ticket that no longer exists (an old notification, a reset demo) | Reads "This ticket has closed" with Find a branch, never "check your connection", and stops asking the server for it |
| Time to leave | Join a line with location allowed | "Time to head out" arrives at wait minus drive time minus 10 min; `POST /api/travel/drive-time` answers `source: "traffic"` when `MAPBOX_TOKEN` is set (`estimate` otherwise); directions open in Apple/Google Maps/Waze |
| Leave the line | Ticket → Leave | Ticket disappears here and from the admin Live line; reason recorded |
| Plan your visit / busy times | Branch → Busy times, Plan your visit (premium) | Hour-by-hour bars for the chosen day; free and premium are visibly different |
| Sessions and bookings | Organisation with a session → Register / Check in | Access code issued and sent by text or email, with "We texted it to you too" or "We emailed it to you too" under it only when it went; check-in turns it into a ticket in the right line |
| Court check-in | Pearson Specter → At the courthouse? → case number + surname | Ticket shows "Court No. 9", "2nd Floor, East Wing", matters ahead and who presides; a wrong surname says the number is not on today's list with those details |
| Court page | Search → Pearson Specter → Justice Row Courthouse | Title "At the court" in the large display size; "At the courthouse?" and "Court date coming up?" are two big stacked cards, each with its three steps and its button, filling the screen down to the home bar (and above Android's buttons); no Now, Later or Book; with a registry line, the Registry is listed under them and the cards keep their natural height |
| Court date | Court page → Court date coming up? → Tomorrow + SU2025CV03233 + Smith | "The court has set your date" is in the display size and sits down the card, with the day, the two fields and Find my hearing at its foot, the card reaching the privacy line above the home bar; the hearing day is the same size. The day is chosen from the published sittings only; the result shows the courtroom and where it is, the listed time, the number of matters on the list and the typical wait (or "Not enough past sittings yet"); Done goes Home, where the card reads "Court date · Pearson Specter · Court No. 9"; View shows "You are following this matter", "Listed for 10:00 AM" and no mention of walk-ins; reminders at 6 PM the evening before and 7 AM on the day |
| Court ticket on the day | Court ticket while waiting, called, heard | "Where to go" → "Now calling · go in now" → "Being heard now"; a video sitting shows Join the video hearing to the holder only; after an adjournment the next date appears in words with the reason |
| Line helper | Account → Line helper | A helper can hold a place for someone; the hold shows on both phones |
| Cancel a Line Helper | Plan your visit → Next week → the bar at the foot → Line Helper; and Home → Leave by … → Helper scheduled | The Line Helper form has an X at top right that goes straight back to where planning started (Home), past every planning screen; Helper scheduled has an X at top right and "Cancel this helper" at the foot ("Release my place" once it has joined), each asking first and ending on Home with the helper gone; scheduling while one runs says so with "Open your Line Helper" above the button |
| No empty band at the foot of a screen | Every phone screen: Home, Search, Saved, Settings, Plan your visit, Busy times, Next week, Line Helper, Helper scheduled, the court page, the court date, Notifications, History, a ticket | Short screens stretch their main card (chart, week grid, plan, timeline) to the foot; a list ends one gap above the tab bar, the button bar or the home bar, never 150pt of canvas; an empty list sits in the middle of the page; on Android the last item clears the navigation buttons. `ScreenScroll` owns the end; the lint rule in `tools/checks` refuses a screen that pads its own |
| Notifications | Account → Notifications | Called / almost-your-turn alerts arrive; the opt-in switches persist after relaunch |
| Offline banner | Turn off Wi-Fi and data | Banner appears; it clears within ~5 s of the connection returning |
| Account deletion | Account → Privacy & Security → Delete | Account and sign-in removed; signing in again is refused (App Store 5.1.1(v)) |
| Update notice | Older app version than API's `APP_*_MINIMUM` | Required update blocks the app; optional one hides itself |

## Kiosk (`apps/mobile/src/screens/kiosk`: an iPad at the entrance, or a kiosk computer in Lyne Station)

| Feature | How a user reaches it | Proof it works |
|---|---|---|
| Tap To Begin | Kiosk idle | The organisation and location with the time on top; one blue block with Welcome centred, Tap To Begin large, and a white "Check In Or Get A Number" well clear of the g (a court with no walk-in services: "Check In Here"); a touch anywhere opens the choices |
| Touch What You Need | Touch the start screen | The blue card, then one card for each open service with its wait and people waiting; services only, never counters or desks; the one for enquiries reads I'm Not Sure |
| More cards than fit | A location with six services, or more whose names do not sort into kinds | Three or four large cards to a page; a swipe or the round arrows turn them, dots show the page; I'm Not Sure is on the first page; Back from a question returns to the page it was on |
| What Do You Need Today? | A location with more than six services that sort into kinds | Pay Something, File Or Collect Papers, Speak To A Registry (court) or their everyday names, each naming its services; one opens Touch What You Need with only those |
| Nothing open | Close every service at the location | "No Lines Are Open Right Now" in a small card in the middle, who can help, and the blue card still there; a failed read says "We Can't Show The Lines Right Now" with Try Again |
| Join a line | A service → a name → How Should We Call You? | "You're In The Line" with the number, people ahead, wait and line; the same ticket is in the admin Live Line. Text Me asks for a Jamaican cell number; a location with texts off never offers it |
| Court check-in | A court's kiosk → I Have A Court Date → case number → last name | "Go To Court No. 3" with matters ahead and the number, or the number when several courtrooms share a line; a number not on today's list is refused in words, and Back keeps what was typed |
| Appointment check-in | I Have An Appointment → the code | Number, wait and the appointment's time; a late arrival is told they joined the line in the usual order |
| Hospital questions | A hospital's kiosk → a department | Its yes or no questions, then name, date of birth and reason (both can be skipped); an urgent answer ends on "Go To The Triage Desk Now" |
| Still There? | Leave a half-finished check-in untouched | The blue block at 60 s with a countdown; Keep Going keeps the details; at 80 s, or I'm Finished, it rests with nothing kept |
| Ticket clears | Leave the ticket on the screen | Back to Tap To Begin at 25 s |
| Back Soon | Turn off the network | Within a minute "No Connection, Back Soon" and who to see; it returns by itself, with a half-typed answer still there |
| Kiosk sizes | iPad (simulator), 1080×1920 stand, a wide window | The same upright drawing on each, no word cut or ended with "…"; in a wide window it stands in the middle |

## Lyne Station (`apps/station`, a Windows PC as a kiosk or lobby TV)

| Feature | How a user reaches it | Proof it works |
|---|---|---|
| Pairing code | Install from the thumb drive, or start an unpaired device | Navy screen: "Pair This Device", a code such as `QRD-CTK` in very large letters, the two steps naming Settings → Kiosks And Screens, "This code changes in 15 minutes"; a new code appears by itself when it expires |
| Pair as a kiosk | Manager → Settings → Kiosks And Screens → the code, Kiosk, a name → Pair Device | Within about 3 s the device opens the kiosk for that location (its organisation, location and lines), with nobody signed in on it; the row reads Paired with the platform and who paired it |
| Check in on it | The paired kiosk → Tap To Begin → a service → a name → I'll Watch The Screens | A ticket such as ENQ-001 with place and wait; in the database a `kiosk` ticket at that location |
| Pair as a lobby screen | Kiosks And Screens → the code, Lobby Screen, which screen → Pair Device | The device shows that screen's Now Calling page (organisation, location, clock, Next In Line, Live) with no pointer; a call is spoken with nobody touching it |
| Unpair | Kiosks And Screens → Unpair → Yes, Unpair It | Within a minute the device drops its key and shows a new code; the row is gone |
| Lost network | Unplug the network (or stop the API) | After about a minute: "Reconnecting", the device's name above it and a countdown; within 30 s of the network returning it is back on the kiosk or screen by itself |
| Switched-off screen | Settings → Lobby Screens → switch the paired screen off | The TV reads "This Screen Is Switched Off" until it is switched on again |
| Kiosk outside Station | Open `admin.uselyne.com/kiosk/` in an ordinary browser | "Lyne Kiosk" and a line saying it runs on a kiosk set up with Lyne Station; no sign-in form |

## Admin desktop (`apps/admin-desktop`, Electron, Mac universal + Windows)

Sign in with a staff login from `secrets/staff-logins.txt` (never print the passwords).
Common to every role:

| Feature | How a user reaches it | Proof it works |
|---|---|---|
| Sign in | Launch → email + password (+ authenticator code for managers and up) | Lands on the role's dashboard; an expired saved session signs out quietly, never "invalid token" |
| First load | Any dashboard right after sign-in | Skeletons, never a black or blank screen; "Your Figures Did Not Load" + Try Again on failure |
| Freshness | Top bar | "Updated …" ages on its own; turns stale when a refresh fails |
| Move the window | Drag the top bar | Window moves on Mac and Windows; buttons in the bar still click |
| One copy | Open the app twice | The second launch focuses the first window |
| Idle sign-out | Leave it untouched | Warning with countdown, then signed out |
| Tour | First sign-in for a role (line staff: once clocked in), or Help & Support → Replay | Three to five steps, each on the thing it names, in the light and dark themes; the highlight stays inside the window and does not trail behind a page that is settling; its card is wholly in the window, at 1024×700 and up, for every role; replay goes back to the first screen and shows the same steps; a court's words ("Your Court", Ask Lyne) in a court |

### Line staff (officer at a counter)

| Feature | How | Proof |
|---|---|---|
| Live line | Live line tab | Waiting people in order; Call next moves the first one to "called" and starts the timer at 0:00 |
| Confirm the ticket | Live line → type the 4-character code | Correct code starts service; wrong code says so |
| Finish a visit | Served / No-show / Couldn't finish + reason | Ticket leaves the line; reason appears in History and in manager reports |
| Transfer | Live line → Transfer | Ticket appears in the other service's line at its arrival-time place; confirmation clears after 8 s |
| Bookings & check-in | Bookings & Check-In tab | Today's appointments; check-in puts the person into the line. Registering someone at the desk with an email, or a phone and They Agreed To Texts, sends their code and says which way it went; with neither, it says to write it on their slip. A court shows no email field |
| Load the day's list | Sessions → Load Today's List → paste, or Choose A File (.csv/.tsv/.txt) | "Read N entries" matches the file's rows (a heading row is not counted) before Load |

### Supervisor

| Feature | How | Proof |
|---|---|---|
| Section board | Section Board tab | Each counter, who is at it, and its line, live; Served Today, and Seen Today on Staff, count today only (0 before the first visit) |
| Desk assignment | Desk Assignment tab (Clerk Assignment in a court) | Dragging or tapping a tile onto a desk saves it and clears that desk's warning at once; the officer then calls from that counter and the wait estimate follows |
| Customer cases | Customer Cases tab, 7 or 30 days | People with repeated unresolved visits, flags visible (Lignum: Beverley Walters flagged) |

### Branch manager

| Feature | How | Proof |
|---|---|---|
| Overview | Overview tab | Waits, served, counters open, services behind target, "Do this next" |
| Targets | Targets tab | Saving shows "Saved" for ~3 s and every branch figure is measured against it |
| Readiness | Readiness tab | Publishing a checklist shows it in the mobile service screen |
| Reports | Reports tab | Preview builds; card lifts only once the document is visible; Download gives a .doc/.pdf |

### Courts (organisations with sector `judiciary`; Courts tab)

| Feature | How | Proof |
|---|---|---|
| Week check | Supervisor or manager → Courts → Week Check | Next week's sittings by day as drafts; ticking Checked sticks after reload; the count of checked sittings moves; only a manager or executive sees Publish, and publishing turns the drafts live |
| Drop in a list | Week Check → drop a List of Sittings PDF or CSV | "N matters read into M sittings"; lines it could not place are listed with the reason; dropping the same file again changes nothing |
| Clerk's desk | Courtroom Clerk → Courts → Courtroom | Opens on the clerk's own courtroom; the dark Live Line stage reads "Your Courtroom Is Free" with the next case number large and "Call SU…" as the main button, a flagged matter first; the phone changes to Now calling |
| Called | Desk after Call | "Called — Waiting For Them", Since You Called counting; Matter In Court moves it to "In Court Now" without a code; Call Again keeps the timer; Not Here · Stand Down puts it back in Waiting marked Stood down 1× today |
| Record the outcome | Desk, In Court Now → How Did It End? | Disposed Of, Next Stage, Adjourned (grouped reasons), Stood Down; Record stays disabled until a reason and, for Next Stage and Adjourned, a next date are chosen; the date appears on the person's phone |
| Watching a courtroom | Registry Supervisor, Court Administrator or the Division → Courts → Courtroom | Same running order with "Watching. The Courtroom Clerk calls and records." and no Call or outcome controls |
| Court job titles | Sign in as each role on a court | Account menu reads Courtroom Clerk, Registry Supervisor, Court Administrator, Court Administration Division; never Branch Manager |
| Court Overview | Court Administrator (pearson.administrator), Registry Supervisor or the Division → Overview, while the court is sitting | The manager's Overview in court words: Waiting Right Now, Longest Wait Now (with "N Over" or On Target against the court's wait target), Dealt With Today, Courtrooms With A Clerk (Courts Sitting for the Division); The Lists Right Now with each courtroom, its judge, Waiting, Longest Wait, Dealt With "x of y" and Falling Behind / On Track, and an All Courtrooms total; Look Here First (or Put A Clerk In … when that courtroom has nobody at its desk); This Week Against Your Target with Hearing Date Certainty against the 85% minimum, Check-In To Called and Did Not Attend; Clerks In Court; Matters Dealt With Today by hour against the last sitting day; Where The Day Leaks; Busy Times by courtroom and hour |
| Floor | Manager → Courts → Floor | Every courtroom today with who presides, now hearing, waiting and dealt with |
| Clerk's nav | Sign in as pearson.clerk (Harvey Specter, Court No. 9) | Nav reads Courts, Bench List, Service checklist, Sittings & Check-In, History, My stats; no Live Line or Tickets; the side card reads "N Matters Remaining" |
| Bench list | Courts → Bench List | Read-only list in order with priority flags; a restricted matter shows the case number only; clicking a row opens Here, Now, Before, Courtroom and Earlier Appearances with judge and clerk |
| Matters / History | Court Administrator or Registry Supervisor → Matters; Courtroom Clerk → History | Four figures (Matters Dealt With, Went Ahead As Listed with the Standard 85% chip, Average Wait To Be Called, Adjourned with its top reason); a Courtrooms list that filters (hidden for a clerk); outcome chips with counts; Clerk, Hearing and Date dropdowns; one table with "Today · Thu 3 Dec" / "Yesterday · …" day headers, select-all and a selection bar; each row shows the case number, title (or "Restricted"), Called and Ended times in Jamaica time, Waited, the appearance dots and the outcome with its reason; Export downloads a CSV of the selected rows |
| Watch lists | Matters → Watch Lists, or select matters in History → Add To A Watch List | New Watch List: name, tags, why it exists, Quick Start chips, matters grouped by courtroom with checkboxes, and In This Watch List (count, split bar by reason, who watches it, Morning Note toggle); Create opens the list; each list shows appearances, last hearing and next date, a matter can be taken off, and Delete asks first; the watcher's bell gets "… On your watch list “…”" when a listed matter is dealt with |
| Ask Lyne | Court Administrator, Registry Supervisor or the Division → the Ask Lyne card in the sidebar, or Ask Lyne in the page head | A panel slides in with the Lyne symbol on blue; each suggested question gets an answer worked out from today's courtrooms, the last 7 days' outcomes or the last 30 days' matters, with where it came from; a question it does not know gets the list of what it can answer; What Lyne Knows and Coverage By Area match the data |
| Court record feed | History, top | "Not yet connected to the court's case system" until a connector key exists; once connected, the waiting count, each row "In the court's system" or "Waiting to go", and a warning when the oldest has waited over a day; erased rows read "With the court's system only"; the note says case details go 6 days after the hearing once confirmed, and 30 days after recording if never |
| Outcomes about to be erased unconfirmed | Local demo: clear `delivered_at` on outcomes recorded 23 to 29 days ago, then Overview and Matters | One red box with the count and the date of the first; the Court Administrator and the Division get Download Them (case number, outcome, reason, next date, note); a clerk is told to tell the Court Administrator and the server refuses them the file; a row erased this way reads "Erased, never confirmed" |
| How long records are kept | Settings → Keeping Records, as an executive | Every period in force, from the server; a court also sees its case numbers. Changing the audit record's years asks first: fewer years says what goes tonight, more says nothing comes back. The change is in the Activity Log with the number of years |
| Pause erasing | Settings → Keeping Records | Where, first and last day, why. The pause then shows who made it and how many visits (and court results) it holds, or says nothing was found on those days; open over 180 days it says so. End Pause asks first, and the pause moves to Ended |
| For an audit | Settings → Keeping Records → Download The Audit Record | A zip for the chosen days: actions, visits, a court's results and a README. No member of the public in any file; the download is in the Activity Log |
| Sittings by day | Sittings & Check-In, or Sessions on any organisation | One card per day, today outlined, the days ahead first; "Show N earlier days" opens the rest; a court says Sittings |
| Statistics | Supervisor and up → Courts → Statistics | Adjournment reasons by group, average wait and Hearing Date Certainty for the period |
| Shared line, many courtrooms | Court Administrator → Courtrooms, or Overview, while a line has more than one courtroom calling (Pearson Specter's Traffic Court: Court No. 1–6) | One card per courtroom with its clerk, Before It, Dealt With and Called After, each reading "Calls from the Traffic Court line, N waiting"; the Overview's shared-line table lists every courtroom with No Clerk / Hearing / Between Matters; the line's totals are counted once |
| Called to a courtroom | Clerk in Court No. 3 calls the next person on the shared line | The person's phone and text say "Go to Court No. 3" (the text only when they agreed to texts and the court has texts on); a clerk's desk counts only what its own courtroom dealt with |
| Did not appear | Courtroom Clerk → Courtroom → a Not Arrived row → Did Not Appear | Why (Not Appearing, Warrant Issued first), a next date after today, Record Adjourned; the matter moves to Dealt With reading "To <date> · Adjourned: Not Appearing, Warrant Issued"; History shows it with no wait |
| Reminder and you are next | A court user with a court date tomorrow; then the second-in-line on a shared line | After 4 PM the day before: a bell notice and push "Your court date is tomorrow, <day>, at <court>…" (and a text when agreed); on the day the next two get "you are next… a text will say which courtroom to go to"; a courtroom with its own list sends none of these |
| End Of Day | Court Administrator or the Division → End Of Day (Analyse) | Dealt With Today of N listed, Not Arrived with warrants issued, Check-In To Called with the longest, Hearing Date Certainty; How Every Matter Ended (Disposed Of, Next Stage with time to pay, Adjourned with warrants, Still Open); Why Matters Were Adjourned Today; one row per courtroom; the totals match Courtrooms, Matters and Statistics; Print gives the page alone |
| Lobby screen settings | Manager or Executive → Settings → Lobby Screens | Each screen has With Each Number (Number Only, First Name And Initial, Full Name) and Each Call (Chime Only, Said Once, Said Twice, Said Three Times); giving one screen a voice sets any other screen at the location showing the same lines to Chime Only and says so ("Main Hall Is Now Chime Only"); a new screen beside one that speaks starts as Chime Only |
| Ask for a person's account | Manager or Executive → Settings → People → Add Someone | "Sent to DKS Technologies", and the person appears under Not Set Up Yet; a manager is offered only line staff and supervisors, an executive managers too; after `deploy/staff-requests.sh approve <id>` the row says until when the link works, and Copy Link puts it on the clipboard |
| Accept an invite | Open the invite link | Name, job and place are shown in the organisation's own words; two different passwords are refused; Set Up My Account lands signed in on the right dashboard; the same link a second time, or a withdrawn one, reads This Link Does Not Work |
| Forgotten password | Sign-in screen → Forgotten your password? | A wrong code says so; the right one saves the new password, and it signs in |
| Courtrooms and desks | Manager or Executive → Settings → Courtrooms And Desks (Services elsewhere) | Add, rename, close and open again show at once; "Court 2" is refused when Court No. 2 exists; a line with people waiting will not close |
| Courts and branches | Executive → Settings → Courts (Branches) | A new one is listed with its hours and is offered in the other settings |
| Activity Log | Executive → Settings → Activity Log | The change just made is on top with who and when; a refused one ends in "Refused"; DKS's approval reads DKS Technologies |
| Adjourned to a later list | Record an adjournment with a next date, then import a list for that date with the same case number | The person who came is on the new sitting and has a "court date" note in the app within 5 minutes; `npm run test:db` (next-dates) passes |
| Settings menu | Manager or Executive → Settings | Left: Find a setting, Settings For (the location or organisation), sections in groups; typing "screen" leaves Lobby Screens; the chosen section's cards fill the right and their controls still save |
| First-run setup | An executive of an organisation with no location (or `/setup-preview` in a dev build) | Dark panel with five steps, subtitles and a tip that follows the step; "Step N of 5 · about N min left"; Skip This Step only on Windows and Targets; Save & Finish Later opens the dashboard, whose Overview shows Finish Setup. A court is offered Court No. 1 to 3, Civil Registry, Traffic Ticket Payments and Information Desk, never tax lines. Create And Finish saves the location, lines, desks and targets; if it stops part way, pressing it again adds only the rest. The Overview then says 1 location and "No Visits Yet", with nothing in red |

### Executive

| Feature | How | Proof |
|---|---|---|
| Overview across branches | Overview, Branches, Managers | Every branch against its target; demand heatmap by branch |
| Company report | Reports tab | Changing sections or branches rebuilds the preview immediately (no fake loading) |

## Public API and server

| Feature | Proof |
|---|---|
| Health | `curl https://api.uselyne.com/health` → 200 |
| App version gate | `GET /api/app/version` → the `APP_*` values from `.env` |
| Deploy | `bash deploy/verify.sh` ends with all checks passed |
| TV call screen | Open a lobby screen's link on a TV (Pearson Specter: Waiting Hall), then call a court user from a desk | Within ~5 s the call fills the screen: Now Calling, the number, the name (Full Name screen), "Please Go To Court No. 2"; it is said aloud as often as the screen is set ("Number T zero one two. Marcus Hall. Please go to Court Number 2."); Call Again shows "Calling Again"; a restricted matter shows and says no name; on a screen turned upright nothing is cut off |
| Who is next on the TV | Open a lobby screen's link at a location with more than four lines open | Next In Line shows four lines at a time, each with its whole name and only the number that is next (No Wait when nobody is), Court No. 2 before Court No. 10; Page 1 Of 4 turns every 6 s until every line has been shown, never while a call covers the screen, and a page keeps the time it had left; with one to four lines nothing turns. Checked at 1280×800, 1366×768, 1920×1080, 3840×2160 and 1080×1920 with 1 to 16 lines, names on and off: nothing cut. `node --test test/lobby-pages.test.js` passes |
| Calls never talk over each other | Call three people from three desks within the same second | The screen shows, chimes and says them one at a time, oldest call first (to the millisecond), each in full before the next; two copies of the page on one computer take turns; `node --test test/lobby-voice.test.js` passes |
| Court-morning load | `node tools/loadtest/court-morning.mjs --cpu-speed 1 --workers 2 --steps 150` (Docker, at the laptop's own speed, other programs quit): no request is refused or fails and 95% of the phones' requests take under 0.1 s. It checks the code, not production's size: see docs/HOSTING.md, "Court traffic" |
| Several API workers | `docker logs lyne_api` after a deploy: "[cluster] starting 2 API workers", then each job's start line once, not once per worker |
| Field encryption | Names, emails, phones and dates of birth read `enc:v1:…` in the database and plain in every screen; Client Cases search by part of a name, email or phone still finds the person; staff lists stay in name order; `npm run test:db` (field-encryption) passes |

## How to check

- Admin window in a browser: `preview_start` with `admin` (from `.claude/launch.json`), then sign in.
  The packaged app: `npm --prefix apps/admin-desktop run package:mac`, open the .dmg from `release/`.
- Mobile: iOS Simulator (see memory "mobile testing setup"), or `mobile-web` for layout only.
  Mobile changes are checked on a device before promotion (CLAUDE.md rule 3).
- Bring back a screenshot or recording of the proof column, not a description of it.
