/**
 * DKS Technologies — Software Implementation Specialist assessment (LYNE pilot
 * team): the PUBLIC content.
 *
 * Everything here is shown to candidates: the story, briefs, evidence, starter
 * files, check names and writing prompts. Scoring weights, hidden checks,
 * reference fixes and the answer key live only in the private harness and the
 * assess-impl-api private folder, and are never imported here.
 *
 * All organisations, people, devices and data are fictional.
 */

export const ASSESSMENT_VERSION = "impl-specialist-v1";
export const ROLE = "implementation-specialist";
export const ROLE_TITLE = "Software Implementation Specialist";

export type PartId = "1a" | "1b" | "2a" | "2b" | "handoff";
export type RunnablePart = "1a" | "2a" | "2b";
export const RUNNABLE_PARTS: RunnablePart[] = ["1a", "2a", "2b"];

export type PublicCheck = { id: string; title: string; description: string };

export type EvidencePanel = {
  id: string;
  title: string;
  kind: "reports" | "trace" | "table" | "code" | "notes";
  intro?: string;
  rows?: string[][];
  columns?: string[];
  lines?: string[];
  code?: string;
};

export type PublicFile = { name: string; editable: boolean; description: string; starter: string };

export type WrittenField = { id: string; label: string; hint: string; minChars: number; maxChars: number; placeholder: string };

export type PublicPart = {
  id: PartId;
  level: 1 | 2 | 3;
  label: string;
  title: string;
  minutes: number;
  tagline: string;
  situation: string[];
  task: string[];
  evidence: EvidencePanel[];
  files: PublicFile[];
  commands: { signature: string; meaning: string }[];
  checks: PublicCheck[];
  written?: { prompt: string; expectations: string[]; fields: WrittenField[] };
  simulator?: boolean;
};

/* ───────────────────────────── the story ───────────────────────────── */

export const STORY = {
  organisation: "Lignum Bank",
  branch: "Harbourside",
  previousBranch: "Northgate",
  summary: [
    "Lignum Bank (fictional) has run LYNE at its Northgate branch since the pilot began. DKS Technologies' LYNE pilot team is now bringing a second branch, Harbourside, onto the pilot, and you are the implementation specialist on the rollout.",
    "Level 1 is Harbourside's first week: you set the branch up and triage the first support tickets. Level 2 follows the same week: you fix the incident those tickets describe and prepare the branch to keep serving customers when its internet line drops. You finish with a short handoff to the person who takes over from you.",
    "Every system here is a simulation that runs on the DKS Technologies server. Nothing you do reaches a real branch, customer or device.",
  ],
};

/* ───────────────────────────── Level 1 A: starter files ───────────────────────────── */

export const NORTHGATE_JS = `// Northgate branch configuration. Live since the pilot began. READ ONLY.

const NORTHGATE = {
  id: "northgate",
  name: "Lignum Bank Northgate",
  counters: [1, 2, 3, 4, 5, 6, 7, 8],
  // Applied to any service below that does not set its own value.
  defaults: { counters: [6, 7], slaMinutes: 20 },
  services: {
    teller:   { name: "Teller",           prefix: "T", counters: [1, 2, 3, 4] },
    loans:    { name: "Loans",            prefix: "L" },
    accounts: { name: "Accounts",         prefix: "A", counters: [5] },
    business: { name: "Business banking", prefix: "B", counters: [8] },
  },
  displays: [
    { id: "NG-LOBBY-1", services: ["teller", "loans", "accounts", "business"] },
  ],
};
`;

export const ROUTING_JS = `// Routing shared by every branch on the LYNE pilot.
// Change it only if a branch's own configuration cannot fix a problem:
// Northgate and every later branch run this same file.

// The settings a service runs with at a branch: the branch's defaults,
// overridden by anything the service sets itself.
function serviceSettings(branch, serviceId) {
  const service = branch.services[serviceId];
  if (!service) return null;
  return Object.assign({}, branch.defaults, service);
}

// The services whose tickets a counter can call.
function servicesAt(branch, counter) {
  return Object.keys(branch.services).filter(
    (id) => serviceSettings(branch, id).counters.indexOf(counter) !== -1
  );
}

// The displays that announce a service's called tickets.
function displaysFor(branch, serviceId) {
  return branch.displays
    .filter((d) => d.services.indexOf(serviceId) !== -1)
    .map((d) => d.id);
}
`;

export const HARBOURSIDE_JS = `// Harbourside branch configuration.
// The rollout team started this file as a copy of Northgate's.
// Update it to match the Harbourside brief.

const HARBOURSIDE = {
  id: "harbourside",
  name: "Lignum Bank Harbourside",
  counters: [1, 2, 3, 4, 5],
  // Applied to any service below that does not set its own value.
  defaults: { counters: [6, 7], slaMinutes: 20 },
  services: {
    teller:   { name: "Teller",           prefix: "T", counters: [1, 2, 3] },
    loans:    { name: "Loans",            prefix: "L" },
    accounts: { name: "Accounts",         prefix: "A", counters: [5] },
    business: { name: "Business banking", prefix: "B", counters: [8] },
  },
  displays: [
    { id: "NG-LOBBY-1", services: ["teller", "loans", "accounts", "business"] },
  ],
};
`;

/* ───────────────────────────── Level 2 A: starter files ───────────────────────────── */

export const CALLS_JS = `// calls.js: what Harbourside's counter app runs (SIMULATION).
//
// queue:  { branch, tickets, seq }
// ticket: { id, service, status, joinedAt, counter, history }
//   status is "waiting", "transferred", "called" or "done".
// A customer transferred to another service keeps their original joinedAt,
// so they keep their place instead of going to the back of the new line.

const IN_LINE = ["waiting", "transferred"];

function join(queue, service, now) {
  const prefix = queue.branch.services[service].prefix;
  queue.seq[prefix] = (queue.seq[prefix] || 0) + 1;
  const ticket = {
    id: prefix + String(queue.seq[prefix]).padStart(3, "0"),
    service,
    status: "waiting",
    joinedAt: now,
    counter: null,
    history: [{ at: now, event: "joined" }],
  };
  queue.tickets.push(ticket);
  return ticket;
}

// The customers in one service's line, first in line first.
// The lobby display and the "you're next" text both read this.
function lineFor(queue, service) {
  return queue.tickets
    .filter((t) => t.service === service && IN_LINE.indexOf(t.status) !== -1)
    .sort((a, b) => a.joinedAt - b.joinedAt);
}

function servicesAt(branch, counter) {
  return Object.keys(branch.services).filter(
    (id) => branch.services[id].counters.indexOf(counter) !== -1
  );
}

// "Call next" on a counter: the customer who has waited longest
// in any line this counter serves.
function callNext(queue, counter, now) {
  let best = null;
  for (const service of servicesAt(queue.branch, counter)) {
    const head = lineFor(queue, service)[0];
    if (head && (!best || head.joinedAt < best.joinedAt)) best = head;
  }
  if (!best || best.status !== "waiting") return null;
  best.status = "called";
  best.counter = counter;
  best.history.push({ at: now, event: "called", counter });
  return best;
}

function transfer(queue, ticketId, toService, now) {
  const ticket = queue.tickets.find((t) => t.id === ticketId);
  ticket.history.push({ at: now, event: "transferred", from: ticket.service, to: toService });
  ticket.service = toService;
  ticket.status = "transferred";
  ticket.counter = null;
  return ticket;
}

function complete(queue, ticketId, now) {
  const ticket = queue.tickets.find((t) => t.id === ticketId);
  ticket.status = "done";
  ticket.history.push({ at: now, event: "done", counter: ticket.counter });
  return ticket;
}
`;

export const SUPPLIED_TEST_NAME = "a customer transferred into Loans is called, and the Loans line keeps moving";

export const LOANS_TEST_JS = `// Checks for Harbourside's lines. "Run tests" runs every test() in this file
// against calls.js, then the server's own checks.
//
// Test kit: test(name, fn), expect(value).toBe(x) / .toEqual(x) / .toBeNull(),
//           harbourside() -> a fresh, empty Harbourside queue,
//           at("10:01")   -> a time on Tuesday 8 December.

test("${SUPPLIED_TEST_NAME}", () => {
  const q = harbourside();
  q.seq.T = 30;                  // Teller had issued T001 to T030 before 09:41
  const t031 = join(q, "teller", at("09:41"));
  join(q, "loans", at("09:52")); // L001
  join(q, "loans", at("09:55")); // L002
  callNext(q, 2, at("09:58"));   // counter 2 calls T031
  transfer(q, t031.id, "loans", at("10:01"));

  const first = callNext(q, 4, at("10:03"));
  expect(first && first.id).toBe("T031"); // joined first, so keeps first place
  complete(q, "T031", at("10:15"));

  const second = callNext(q, 4, at("10:16"));
  expect(second && second.id).toBe("L001");
});

// Add one regression check below: show that your change leaves the Teller
// line working as it did before.
`;

/* ───────────────────────────── Level 2 B: starter file ───────────────────────────── */

export const BRANCH_EDGE_JS = `// hs-edge: Harbourside's branch server. Offline cutover settings (SIMULATION).
//
// The platform calls the functions below. Change what is inside the five
// sections; keep the function names and what each one returns.
//
// Commands
//   disk.write(key, value)  stores plain data on hs-edge's disk; survives a restart
//   disk.read(key)          -> the value, or null
//   disk.list(prefix)       -> the keys that start with prefix, sorted
//   disk.remove(key)
//   outbox.list()           -> events waiting for the cloud, oldest first:
//                              { id, type, ticketId, at }. An event's id never changes.
//   outbox.remove(id)       removes one event
//   outbox.clear()          removes every event
//   cloud.upload(event, key) -> { cloudId, duplicate }
//                              key (optional): the cloud saves only the first upload
//                              with a given key and answers duplicate: true after that.
//                              Throws if no answer arrives; the upload may still have been saved.
//   console.log(...values)  prints to the simulator log
//   Date.now()              the simulated time

/* ── 1. MODE AND CUTOVER ─────────────────────────────────────────────
   Called after every health check (one every 5 seconds).
   health: { ok, okStreak, failStreak }  ok: this check reached the cloud.
           The streaks count checks in a row with the same result.
   state:  { mode, unsynced }  mode: "cloud" or "local".
           unsynced: events still in the outbox.
   Return "cloud" or "local". */
function chooseMode(health, state) {
  return health.ok ? "cloud" : "local";
}

/* ── 2. DEVICE CONNECTIONS ───────────────────────────────────────────
   device: { id, kind }  kind: "kiosk", "counter" or "display".
   Return the address the device should use in this mode. */
const CLOUD = "https://api.lyne.example";
const EDGE = "http://hs-edge.lignum.local:8080";

const DEVICES = {
  kiosk:   { cloud: CLOUD, local: EDGE },
  counter: { cloud: CLOUD, local: EDGE },
  display: { cloud: CLOUD, local: CLOUD },
};

function endpointFor(device, mode) {
  return DEVICES[device.kind][mode];
}

/* ── 3. LOCAL TICKET STORAGE ─────────────────────────────────────────
   saveTicket runs every time a ticket changes, in either mode.
   loadTickets runs when hs-edge starts and returns today's tickets. */
const tickets = {};

function saveTicket(disk, ticket) {
  tickets[ticket.id] = ticket;
}

function loadTickets(disk) {
  return Object.keys(tickets).map((id) => tickets[id]);
}

/* ── 4. CLOUD-ONLY FEATURES WHILE OFFLINE ───────────────────────────
   Asked whenever a cloud-only feature fires while the cloud cannot be
   reached. feature is a name from the feature table.
   Return "queue" (keep it, send it once the cloud is back) or
   "pause" (do not send it at all). */
function offlinePolicy(feature) {
  return "queue";
}

/* ── 5. RECONCILE ────────────────────────────────────────────────────
   Runs after each health check while the cloud is reachable and the
   outbox is not empty. */
function reconcile(outbox, cloud) {
  const events = outbox.list();
  outbox.clear();
  for (const event of events) {
    cloud.upload(event);
  }
}
`;

/* ───────────────────────────── parts ───────────────────────────── */

const FEATURE_TABLE: string[][] = [
  ["sms_next", "Texts the customer who is now next in line.", "Customers act on this text at once. One that arrives after they have been called, or minutes late, sends them to the wrong place. While offline the lobby display and the counter announcement tell customers when to go up."],
  ["visit_report", "Sends each finished visit to head-office reporting.", "Every visit must appear in the day's report, even if it arrives late."],
  ["feedback_survey", "Texts a two-question survey after a visit.", "Any time on the same day is fine."],
];

export const PARTS: PublicPart[] = [
  {
    id: "1a",
    level: 1,
    label: "Level 1 · A",
    title: "Set up the Harbourside branch",
    minutes: 9,
    tagline: "Configure Harbourside from its brief and get every service through join, call and complete without breaking Northgate.",
    situation: [
      "Harbourside opens on LYNE on Monday 7 December. The rollout team started Harbourside's configuration as a copy of Northgate's file and has not finished it.",
      "In Friday's dry run a customer took a Loans ticket at the kiosk, the loans officer at counter 4 pressed Call next, and nothing happened. Teller and Accounts looked fine.",
    ],
    task: [
      "Update harbourside.js so it matches the Harbourside brief.",
      "Find why Loans does not reach counter 4 and fix it with the smallest change that works. routing.js is shared by every branch: change it only if Harbourside's own file cannot fix the problem.",
      "Run the acceptance checks as often as you like. Running the unchanged files first, to see where you start, costs nothing.",
    ],
    evidence: [
      {
        id: "brief",
        title: "Harbourside brief (from the branch manager)",
        kind: "table",
        columns: ["Item", "Harbourside"],
        rows: [
          ["Counters", "1, 2, 3, 4, 5"],
          ["Teller", "Counters 1, 2 and 3. Tickets start with T."],
          ["Loans", "Counter 4 (one loans officer). Tickets start with L."],
          ["Accounts", "Counter 5. Tickets start with A."],
          ["Business banking", "Not offered at Harbourside. Business customers are sent to Northgate."],
          ["Lobby display", "One screen, HS-LOBBY-1, announcing called tickets for Teller, Loans and Accounts."],
        ],
      },
      {
        id: "dryrun",
        title: "Dry-run notes (Friday, synthetic)",
        kind: "trace",
        lines: [
          "08:40:12  kiosk HS-KIOSK-1     Loans ticket L001 issued",
          "08:41:05  counter 4            Call next -> nothing to call",
          "08:41:30  counter 4            Call next -> nothing to call",
          "08:44:51  counter 1            Call next -> T001",
          "08:46:02  lobby screen         blank all morning",
        ],
      },
    ],
    files: [
      { name: "harbourside.js", editable: true, description: "Harbourside's configuration. Yours to edit.", starter: HARBOURSIDE_JS },
      { name: "routing.js", editable: true, description: "Routing shared by every branch. Change it only if Harbourside's file cannot fix the problem.", starter: ROUTING_JS },
      { name: "northgate.js", editable: false, description: "Northgate's live configuration, for reference. Read only.", starter: NORTHGATE_JS },
    ],
    commands: [
      { signature: "serviceSettings(branch, serviceId)", meaning: "A service's settings at a branch: the branch defaults overridden by the service's own values (routing.js)." },
      { signature: "servicesAt(branch, counter)", meaning: "The services whose tickets that counter can call (routing.js)." },
      { signature: "displaysFor(branch, serviceId)", meaning: "The displays that announce that service's called tickets (routing.js)." },
    ],
    checks: [
      { id: "a1", title: "Harbourside's configuration matches the brief", description: "Only the services Harbourside offers, unique ticket prefixes, every service on counters that exist at Harbourside, and the lobby display from the brief." },
      { id: "a2", title: "Teller: join, call and complete", description: "A Teller ticket is issued, called at counter 1, 2 or 3, and completed." },
      { id: "a3", title: "Loans: join, call at counter 4 and complete", description: "A Loans ticket is issued, called by the loans officer at counter 4, and completed." },
      { id: "a4", title: "Accounts: join, call at counter 5 and complete", description: "An Accounts ticket is issued, called at counter 5, and completed." },
      { id: "a5", title: "The lobby display announces each call", description: "HS-LOBBY-1 shows every called Teller, Loans and Accounts ticket with its counter." },
      { id: "a6", title: "Northgate still works", description: "All four Northgate services still go through join, call and complete at their usual counters, and its lobby display still announces them." },
      { id: "a7", title: "The fix stays out of shared code", description: "routing.js is unchanged, so no other branch is affected." },
    ],
  },
  {
    id: "1b",
    level: 1,
    label: "Level 1 · B",
    title: "Triage Harbourside's first incident",
    minutes: 6,
    tagline: "Five tickets, one incident. Name the shared symptom, the impact, and the first thing you would check.",
    situation: [
      "Tuesday 8 December, Harbourside's second day. Five support tickets arrive within an hour. They come from different people and each one adds something the others do not.",
      "You will fix this incident in Level 2, with the logs and the code. Here, work only from the tickets.",
    ],
    task: [
      "Read the five tickets as one incident.",
      "Write the shared symptom, the impact, and the first check you would make, each in a few sentences.",
    ],
    evidence: [
      {
        id: "tickets",
        title: "Support tickets, Tuesday 8 December (synthetic)",
        kind: "reports",
        rows: [
          ["10:06", "SUP-2201 · Loans officer, counter 4", "“Call next keeps telling me no one is waiting, but I can see customers sitting in the loans area.”"],
          ["10:09", "SUP-2202 · Greeter, lobby", "“The lobby screen lists T031, L001 and L002 under Loans. Nobody has been called to counter 4 since about ten.”"],
          ["10:24", "SUP-2203 · Contact centre, for a customer", "“Customer says she got a text at 10:01 saying she is next for Loans. She has been sitting there over twenty minutes. Her ticket is T031.”"],
          ["10:31", "SUP-2204 · Teller supervisor", "“Teller is fine, counters 1 to 3 calling normally all morning. Counter 2 sent one customer over to Loans just after ten, she needed a loan payoff letter.”"],
          ["10:47", "SUP-2205 · Branch manager", "“L001 has waited 55 minutes. The loans officer restarted the counter app at 10:30 and it made no difference. Can you just reset the Loans queue so we can start again?”"],
        ],
      },
    ],
    files: [],
    commands: [],
    checks: [],
    written: {
      prompt: "Each field is scored 0 to 4 on the area it names. A point counts wherever you make it. Work from the tickets only; anything you state as fact should be something the tickets show.",
      expectations: [
        "Shared symptom: the one problem all five tickets describe, stated precisely enough that someone could recognise it, and when it started.",
        "Impact: who is affected and how many, for how long, what is not affected, and what will happen next if nothing changes.",
        "First check: the first thing you would look at, why that before anything else, and what it would tell you either way. Whether you would reset the queue, and why.",
      ],
      fields: [
        { id: "symptom", label: "Shared symptom", hint: "The one problem behind all five tickets, and when it started.", minChars: 20, maxChars: 3000, placeholder: "What all five tickets have in common…" },
        { id: "impact", label: "Impact", hint: "Who and how many, for how long, what is not affected, what happens next.", minChars: 20, maxChars: 3000, placeholder: "Who is affected, and how…" },
        { id: "firstCheck", label: "First check", hint: "What you would look at first, why, and what it would tell you.", minChars: 20, maxChars: 3000, placeholder: "The first thing I would check…" },
      ],
    },
  },
  {
    id: "2a",
    level: 2,
    label: "Level 2 · A",
    title: "Fix the Loans incident",
    minutes: 10,
    tagline: "Reproduce the failure, make one small patch, show the before and after, and guard the line that still works.",
    situation: [
      "The tickets from Level 1 B are the same incident. The platform team has pulled the logs and written a check that reproduces it.",
      "Harbourside's counters are configured as in the brief: Teller on 1 to 3, Loans on 4, Accounts on 5.",
    ],
    task: [
      "Run the tests on the unchanged code first, so your record shows the check failing before your fix.",
      "Make one small patch in calls.js that fixes the cause. Keep the business rule: a transferred customer keeps their original place.",
      "Run the tests again to show the check passing after your fix.",
      "Add one regression check to loans.test.js showing that the Teller line, which was not affected, still works as before.",
    ],
    evidence: [
      {
        id: "logs",
        title: "Server log, Tuesday 8 December (synthetic)",
        kind: "trace",
        lines: [
          "09:41:10.204  kiosk    HS-KIOSK-1  join teller          -> T031",
          "09:52:33.918  kiosk    HS-KIOSK-1  join loans           -> L001",
          "09:55:07.441  kiosk    HS-KIOSK-1  join loans           -> L002",
          "09:58:12.006  counter  2           call-next            -> T031",
          "10:01:40.112  counter  2           transfer T031 -> loans   200",
          "10:01:40.118  queue    T031 service=loans status=transferred joinedAt=09:41:10",
          "10:01:41.020  notify   sms_next -> T031 \"You're next at Loans\"",
          "10:03:05.441  counter  4           call-next            -> (none)   line=[T031, L001, L002]",
          "10:03:06.000  display  HS-LOBBY-1  loans waiting: T031, L001, L002",
          "10:07:12.903  counter  1           call-next            -> T034",
          "10:20:44.016  counter  4           call-next            -> (none)   line=[T031, L001, L002]",
          "10:30:02.551  counter  4           app restarted, session restored",
          "10:30:15.207  counter  4           call-next            -> (none)   line=[T031, L001, L002]",
          "10:31:48.660  counter  3           call-next            -> T036",
        ],
      },
      {
        id: "pointers",
        title: "Where to look (from the platform team)",
        kind: "notes",
        lines: [
          "The Call next button on a counter runs callNext in calls.js.",
          "Transfers between services run transfer in calls.js.",
          "The lobby display and the \"you're next\" text both read lineFor in calls.js, which is why they disagree with the counter.",
          "The check in loans.test.js reproduces Tuesday's sequence of events.",
        ],
      },
    ],
    files: [
      { name: "calls.js", editable: true, description: "The counter app's queue logic.", starter: CALLS_JS },
      { name: "loans.test.js", editable: true, description: "The check that reproduces the incident. Add your Teller regression check here.", starter: LOANS_TEST_JS },
    ],
    commands: [
      { signature: "test(name, fn)", meaning: "Declares a check. It passes if fn finishes without a failed expectation or an error." },
      { signature: "expect(value).toBe(x)", meaning: "Fails unless value === x. Also .toEqual(x) for plain data and .toBeNull()." },
      { signature: "harbourside()", meaning: "A fresh, empty Harbourside queue: { branch, tickets: [], seq: {} }." },
      { signature: "at(\"10:01\")", meaning: "A timestamp on Tuesday 8 December, for the now argument." },
      { signature: "join / callNext / transfer / complete / lineFor", meaning: "The functions in calls.js." },
      { signature: "console.log(...values)", meaning: "Prints under the test that produced it." },
    ],
    checks: [
      { id: "c1", title: "The supplied Loans check passes", description: "The platform team's original check, run against your calls.js (editing the check in loans.test.js does not change this one)." },
      { id: "c2", title: "Transfers work in other orders too", description: "A transfer into an empty Loans line, two customers transferred around a waiting one, and no customer called twice." },
      { id: "c3", title: "Teller and Accounts behave as before", description: "Lines are called in order at the right counters, nobody is called twice, and completing a ticket moves the line on." },
      { id: "c4", title: "Your Teller regression check passes and guards Teller", description: "Your added check passes on your code and fails when the Teller line is broken in ways the incident did not touch." },
    ],
  },
  {
    id: "2b",
    level: 2,
    label: "Level 2 · B",
    title: "Keep Harbourside serving when the internet drops",
    minutes: 15,
    tagline: "Cut over to the branch server, keep every ticket through a restart, and catch up with the cloud exactly once.",
    situation: [
      "Harbourside's internet line is unreliable. When it drops, the kiosk, the counter apps and the lobby display lose LYNE's cloud service, and the branch stops serving customers.",
      "The branch has an on-site server, hs-edge, that can run the queue locally. It keeps a copy of today's tickets while the line is up. Its cutover settings are in branch-edge.js and are not finished.",
    ],
    task: [
      "Complete the five sections of branch-edge.js using the infrastructure brief and the feature table.",
      "Use the simulator's controls to drop and restore the internet, restart hs-edge, and serve customers, and watch what happens.",
      "Run the checks. The branch passes when customers can join, be called and complete offline, the lobby display updates locally, a restart keeps waiting customers, every offline event reaches the cloud exactly once, and the branch does not switch back to the cloud too early.",
    ],
    evidence: [
      {
        id: "infra",
        title: "Infrastructure brief (from the network team)",
        kind: "notes",
        lines: [
          "Health checks run every 5 seconds from hs-edge to the LYNE cloud.",
          "Harbourside's line blips for up to 10 seconds several times a day. Those blips must not move the branch off the cloud.",
          "Treat 3 failed checks in a row (15 seconds) as an outage and cut over to hs-edge.",
          "After an outage the line often flaps for the first minute. Switch back to the cloud only after 12 good checks in a row (one minute), and only once every offline event has reached the cloud. Switching back earlier lets the cloud hand out ticket numbers it does not know were already used.",
          "hs-edge is at http://hs-edge.lignum.local:8080. The kiosk, the five counter apps and the lobby display must all talk to it while the branch is offline, and to the cloud at https://api.lyne.example otherwise.",
          "hs-edge can restart at any time (power, updates). Anything only in its memory is lost when it does.",
          "The cloud sometimes saves an upload and then fails to answer.",
        ],
      },
      {
        id: "features",
        title: "Cloud-only features",
        kind: "table",
        columns: ["Feature", "What it does", "What the business needs"],
        rows: FEATURE_TABLE,
      },
    ],
    files: [
      { name: "branch-edge.js", editable: true, description: "hs-edge's cutover settings, in five sections.", starter: BRANCH_EDGE_JS },
    ],
    commands: [
      { signature: "disk.write(key, value) / disk.read(key) / disk.list(prefix) / disk.remove(key)", meaning: "hs-edge's disk. Survives a restart." },
      { signature: "outbox.list() / outbox.remove(id) / outbox.clear()", meaning: "Ticket events made offline, waiting for the cloud. Each event's id never changes." },
      { signature: "cloud.upload(event, key)", meaning: "Sends one event. With a key, the cloud saves only the first upload with that key. Throws when no answer arrives; the upload may still have been saved." },
      { signature: "console.log(...values)", meaning: "Prints to the simulator log." },
    ],
    checks: [
      { id: "b1", title: "Rides out a short blip", description: "Two failed checks (10 seconds) followed by a good one: the branch stays on the cloud throughout." },
      { id: "b2", title: "Cuts over during a real outage", description: "When the line stays down, the branch is on hs-edge by the fourth failed check and stays there while the line is down." },
      { id: "b3", title: "Join, call and complete while offline", description: "The kiosk issues a ticket, counter 4 calls it and completes it, all through hs-edge." },
      { id: "b4", title: "The lobby display updates while offline", description: "HS-LOBBY-1 announces a ticket called while the branch is offline." },
      { id: "b5", title: "A restart keeps waiting customers", description: "Two customers join offline, hs-edge restarts, and both are still waiting in order. New tickets continue the numbering instead of reusing it." },
      { id: "b6", title: "Cloud-only features follow the business rules", description: "No stale \"you're next\" texts after reconnecting; every visit report and survey made offline is sent once." },
      { id: "b7", title: "Every offline event reaches the cloud exactly once", description: "After the line returns, including an upload whose answer is lost, the cloud holds each offline event once: none missing, none twice." },
      { id: "b8", title: "No premature switch-back", description: "While the line flaps and while events are unsynced the branch stays on hs-edge. It returns to the cloud after a stable minute with nothing left to sync." },
    ],
    simulator: true,
  },
  {
    id: "handoff",
    level: 3,
    label: "Handoff",
    title: "Hand over to the next person",
    minutes: 10,
    tagline: "What changed, why, what your tests showed, and when to switch back or escalate.",
    situation: [
      "You are rotating off Harbourside. The person taking over has not seen any of this work and will be on call when the line next drops.",
    ],
    task: [
      "Write the handoff they will read before their first shift.",
    ],
    evidence: [],
    files: [],
    commands: [],
    checks: [],
    written: {
      prompt: "Scored on the four areas below, 0 to 4 each. An area earns full marks when the next person could act on it without asking you. A claim your own code or results contradict scores 0 in that area. Use any layout: a point counts wherever you make it.",
      expectations: [
        "What changed: each change you made across both levels (configuration, the calls.js patch, the cutover settings), in terms the next person can find and check.",
        "Why: the cause behind each change, tied to the evidence (the brief, the tickets, the logs, the infrastructure brief).",
        "What the tests showed: your own before and after results, which checks pass and which do not, and what the tests do not cover.",
        "Switch back and escalation: when it is safe to return Harbourside to the cloud and how to confirm it, what to watch, and exactly when and to whom to escalate.",
      ],
      fields: [
        { id: "handoff", label: "Handoff", hint: "What changed, why, what the tests showed, when to switch back or escalate.", minChars: 120, maxChars: 8000, placeholder: "What changed…\nWhy…\nWhat the tests showed…\nSwitching back and escalation…" },
      ],
    },
  },
];

export const EDITABLE_FILES: Record<RunnablePart, string[]> = {
  "1a": ["harbourside.js", "routing.js"],
  "2a": ["calls.js", "loans.test.js"],
  "2b": ["branch-edge.js"],
};

export const STARTER_FILES: Record<string, string> = {
  "harbourside.js": HARBOURSIDE_JS,
  "routing.js": ROUTING_JS,
  "calls.js": CALLS_JS,
  "loans.test.js": LOANS_TEST_JS,
  "branch-edge.js": BRANCH_EDGE_JS,
};

export const FILE_MAX_CHARS = 20_000;

/* ───────────────────────────── simulator (public shape) ───────────────────────────── */

export const SIM_SERVICES = ["teller", "loans", "accounts"] as const;
export const SIM_COUNTERS = [1, 2, 3, 4, 5] as const;
export const SIM_MAX_STEPS = 240;

export type SimStep =
  | { op: "internet"; up: boolean }
  | { op: "wait"; seconds: number }
  | { op: "join"; service: (typeof SIM_SERVICES)[number] }
  | { op: "call"; counter: number }
  | { op: "complete"; counter: number }
  | { op: "restart" };

export const SUGGESTED_MINUTES = PARTS.reduce((total, p) => total + p.minutes, 0);

export const WRITTEN = PARTS.filter((p) => p.written).map((p) => ({ id: p.id, ...p.written! }));

export function publicContent() {
  return {
    assessmentVersion: ASSESSMENT_VERSION,
    role: ROLE,
    roleTitle: ROLE_TITLE,
    suggestedMinutes: SUGGESTED_MINUTES,
    story: STORY,
    parts: PARTS,
    simulator: { services: SIM_SERVICES, counters: SIM_COUNTERS, maxSteps: SIM_MAX_STEPS },
  };
}
