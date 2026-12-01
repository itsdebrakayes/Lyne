/**
 * DKS Technologies — QA & Reliability Specialist assessment: the PUBLIC content.
 *
 * Everything in this file is shown to candidates (problem statements, evidence,
 * starter code, check names, writing expectations). Scoring weights, rubric
 * anchors used for grading, and the answer key live only in assess-api and are
 * never imported here, so nothing private can leak through this module.
 */

export const ASSESSMENT_VERSION = "qa-reliability-v1";
export const ROLE = "qa-reliability";
export const ROLE_TITLE = "QA & Reliability Specialist";
export const SUGGESTED_MINUTES = 45;

export type PublicCheck = { id: string; title: string; description: string };

export type EvidencePanel = {
  id: string;
  title: string;
  kind: "reports" | "trace" | "table" | "code" | "notes";
  rows?: string[][];
  columns?: string[];
  lines?: string[];
  code?: string;
};

export type PublicLevel = {
  id: 1 | 2;
  title: string;
  tagline: string;
  problem: string[];
  task: string[];
  target?: string;
  evidence: EvidencePanel[];
  commands: { signature: string; meaning: string }[];
  entry: string[];
  starterCode: string;
  checks: PublicCheck[];
};

export const STARTER_L1 = `// LYNE support gateway: ticket submission handler (SIMULATION)
//
// This runs once for every delivery attempt. A retry can land on a different
// server instance, so nothing kept in variables survives between calls.
// Only what you write through \`db\` is durable.
//
// Supported commands
//   db.insertTicket(fields)    -> ticket    commits one ticket; can fail BEFORE commit
//   db.findTickets(filter)     -> ticket[]  exact match on every field in filter
//   db.newConfirmationCode()   -> string    a fresh code on every call
//   console.log(...values)     -> printed in the test console
//
// req:    { requestId, customer, description }
// return: { ticketId, confirmation }

function handleSubmit(db, req) {
  const confirmation = db.newConfirmationCode();
  const ticket = db.insertTicket({
    requestId: req.requestId,
    customer: req.customer,
    description: req.description,
    confirmation,
  });
  return { ticketId: ticket.id, confirmation };
}
`;

export const STARTER_L2 = `// LYNE audit log (SIMULATION)
//
// recordAudit runs once per delivery attempt, retries included.
// findAudit answers "what happened to request X?" for the support desk.
// The process restarts between loading the log and the lookups, so only what
// you store through \`log\` survives.
//
// Supported commands (probes are counted by the simulator)
//   log.size()                   -> number of entries            free
//   log.read(position)           -> entry, or null               1 probe
//   log.append(entry)            -> position of the new entry    free
//   log.indexGet(key)            -> position, or null            1 probe
//   log.indexPut(key, position)  -> remembers key -> position    free
//   console.log(...values)       -> printed in the test console
//
// event: { requestId, ticketId, action, description, at }

function recordAudit(log, event) {
  log.append(event);
}

function findAudit(log, requestId) {
  for (let i = 0; i < log.size(); i++) {
    const entry = log.read(i);
    if (entry.requestId === requestId) return entry;
  }
  return null;
}
`;

const DESC_PORTMORE = "Queue screen frozen at Portmore branch; customers cannot see their number";

export const LEVELS: PublicLevel[] = [
  {
    id: 1,
    title: "Diagnose and repair duplicate tickets",
    tagline: "One logical request must become exactly one ticket, however many times it is delivered.",
    problem: [
      "A customer submits a support request in LYNE. The spinner runs until the app gives up with a timeout, so the customer presses Send again. Support now sees two tickets for one problem.",
      "Separately, another customer deliberately sends two requests with identical wording because the same fault affects two kiosks. Those are two real jobs and must stay two tickets.",
      "The service-health dashboard stays green throughout: the server answered every call it received, so nothing registers as an error.",
    ],
    task: [
      "Use the evidence panels to work out what actually failed and where.",
      "Edit handleSubmit so that each logical request (identified by requestId) produces exactly one ticket, and a retry returns that ticket's ORIGINAL confirmation.",
      "Requests with different requestIds must stay distinct even when every other field matches.",
      "Run the tests as often as you like. Running the unmodified starter code first to see the baseline is encouraged and costs nothing.",
    ],
    evidence: [
      {
        id: "reports",
        title: "Customer and support reports",
        kind: "reports",
        rows: [
          ["10:02", "Customer C-2041", "“I pressed Send and the spinner went round for a minute, then said it timed out. I tried again and it worked, but support says I now have two tickets.”"],
          ["10:04", "Customer C-3310", "“We have the same fault on two kiosks, so I sent the same message for each one. They are separate jobs, please don’t merge them.”"],
          ["10:06", "Support lead", "“T401 and T402 are the same customer and the same request. T403 has identical wording but is a different request. Which ones are duplicates?”"],
          ["10:07", "Service health", "All checks green. Error rate 0.0%. p95 latency 840 ms. No alerts fired."],
        ],
      },
      {
        id: "trace",
        title: "Runtime trace (synthetic)",
        kind: "trace",
        lines: [
          "10:00:00  Request R17 received",
          "10:00:01  Ticket T401 committed for R17",
          "10:00:02  Confirmation lost in transit",
          "10:01:02  R17 retried; ticket T402 created",
          "10:02:00  R18 received with the same description; T403 created",
        ],
      },
      {
        id: "records",
        title: "Stored ticket records",
        kind: "table",
        columns: ["id", "requestId", "customer", "description", "confirmation"],
        rows: [
          ["T401", "R17", "C-2041", DESC_PORTMORE, "CNF-4K7Q2D"],
          ["T402", "R17", "C-2041", DESC_PORTMORE, "CNF-9WX3MA"],
          ["T403", "R18", "C-3310", DESC_PORTMORE, "CNF-2HB8TZ"],
        ],
      },
      {
        id: "handler",
        title: "Deployed handler code",
        kind: "code",
        code: STARTER_L1,
      },
    ],
    commands: [
      { signature: "db.insertTicket(fields)", meaning: "Commits one ticket and returns it with its new id. The simulator can drop the connection before the commit, in which case it throws and nothing is written." },
      { signature: "db.findTickets(filter)", meaning: "Returns every ticket whose fields exactly match all fields in filter, e.g. { requestId: 'R17' }." },
      { signature: "db.newConfirmationCode()", meaning: "Returns a new confirmation code. Every call returns a different code." },
      { signature: "console.log(...values)", meaning: "Prints to the test console under the check that produced it." },
    ],
    entry: ["handleSubmit(db, req)"],
    starterCode: STARTER_L1,
    checks: [
      { id: "l1_ordinary", title: "Ordinary submission", description: "One request, delivered once, creates one ticket and returns that ticket's id and confirmation." },
      { id: "l1_lost_response", title: "Lost response after commit", description: "The ticket commits but the response never reaches the customer. The retry must return the same ticket and the original confirmation, and no second ticket may exist." },
      { id: "l1_identical_text", title: "Distinct requests with identical text", description: "Two different requestIds with the same customer-facing wording must produce two tickets." },
      { id: "l1_retry_after_later", title: "Retry after a later request", description: "R17's response is lost, R18 arrives, then R17 is retried. The retry must return R17's original ticket, not the most recent one." },
      { id: "l1_interrupt_before_commit", title: "Interruption before commit, then retry", description: "The connection drops before the ticket is written. The retry must create exactly one ticket, and the first attempt must not tell the customer it succeeded." },
      { id: "l1_interleaved_burst", title: "Burst of interleaved retries (sequential replay, not a concurrency test)", description: "Twelve deliveries for five requests, with lost responses and retries arriving out of order. The simulator replays them one at a time in that interleaved order; it does not run them in parallel. Every request must end with one ticket and every reply must carry that request's original confirmation." },
    ],
  },
  {
    id: 2,
    title: "Repair the audit log and improve lookups",
    tagline: "Same queue. One audit record per logical request, and late lookups that stay fast as the log grows.",
    problem: [
      "The same LYNE queue writes an audit event for every delivery attempt. Under retry traffic the audit log now stores duplicate entries for one logical request.",
      "When the support desk asks “what happened to request X?”, findAudit reads the log from the start. A request that arrived late in the day forces a scan of the entire log.",
    ],
    task: [
      "Edit recordAudit so each logical request (requestId) has exactly one audit record: the first one written.",
      "Keep distinct requests distinct, even when their descriptions match.",
      "Edit findAudit so a lookup no longer depends on how long the log is.",
      "Compare your measured probes with the baseline below. Probe counts come from the simulator, so they are the same on every computer and network.",
    ],
    target: "Target: at most 2 probes per lookup in the supplied simulator (for example, one index probe plus one read), for any request in the log and for one that is not, at 256 and at 2,048 records.",
    evidence: [
      {
        id: "trace",
        title: "Audit trace (synthetic)",
        kind: "trace",
        lines: [
          "10:00:01  audit.append R17 (ticket T401)      -> position 0",
          "10:01:02  audit.append R17 (retry of R17)     -> position 1   duplicate",
          "10:02:00  audit.append R18 (ticket T403)      -> position 2",
          "14:30:12  lookup R17                          -> 1 probe",
          "14:30:15  lookup R2047 (2,048-record log)     -> 2,048 probes, read every entry",
        ],
      },
      {
        id: "baseline",
        title: "Reproducible baseline (starter code)",
        kind: "table",
        columns: ["log size", "late lookup", "missing lookup", "target"],
        rows: [
          ["256 records", "256 probes", "256 probes", "≤ 2 probes"],
          ["2,048 records", "2,048 probes", "2,048 probes", "≤ 2 probes"],
        ],
      },
      {
        id: "faulty",
        title: "Faulty audit implementation",
        kind: "code",
        code: STARTER_L2,
      },
    ],
    commands: [
      { signature: "log.size()", meaning: "Number of entries. Free." },
      { signature: "log.read(position)", meaning: "The entry at that position, or null. Costs 1 probe." },
      { signature: "log.append(entry)", meaning: "Adds an entry and returns its position. Free." },
      { signature: "log.indexGet(key)", meaning: "The position stored for key, or null. Costs 1 probe." },
      { signature: "log.indexPut(key, position)", meaning: "Stores key -> position. The position must be an existing entry. Free." },
      { signature: "console.log(...values)", meaning: "Prints to the test console." },
    ],
    entry: ["recordAudit(log, event)", "findAudit(log, requestId)"],
    starterCode: STARTER_L2,
    checks: [
      { id: "l2_retry", title: "Retries keep one audit record per request", description: "Six deliveries for three requests. The log must hold three entries and findAudit must return each request's original record." },
      { id: "l2_distinct", title: "Distinct requests with matching descriptions stay distinct", description: "Two requests with identical descriptions keep two records, and an unknown requestId returns null." },
      { id: "l2_lookup_256", title: "Late lookup at 256 records (target ≤ 2 probes)", description: "Loads 256 records, restarts, then looks up an early, a middle and the last request, and one that is not in the log. Request ids are in no particular order, and the log must still hold exactly the 256 delivered records." },
      { id: "l2_lookup_2048", title: "Late lookup at 2,048 records (target ≤ 2 probes)", description: "Loads 2,048 records, restarts, then looks up an early, a middle and the last request, and one that is not in the log. Request ids are in no particular order, and the log must still hold exactly the 2,048 delivered records." },
    ],
  },
];

export const WRITTEN_PROMPTS = [
  {
    id: "qa_notes",
    title: "QA notes",
    prompt: "Write the QA notes you would hand to the engineering lead for both levels. They are scored on the five areas listed here, 0 to 4 points each (20 in total). An area earns full marks when another person could reproduce or act on it without asking you. A claim that your own code or test results contradict scores 0 in that area. Use any layout you like: a point counts wherever you make it.",
    expectations: [
      "Reproducibility: for each level, steps another tester could follow exactly (the inputs, the order of events, what you observed), with expected and actual behaviour stated separately and who was affected.",
      "Evidence-backed diagnosis: the cause of each defect, argued from the evidence supplied (trace lines, stored records, the handler code, test results), and why your repair fixes that cause rather than the symptom.",
      "Isolation: Level 1 and Level 2 kept apart as separate defects, including why requests with matching wording are not automatically duplicates and why the green dashboard did not detect either problem.",
      "Regression coverage: which checks now protect each fix, what each check would catch if the fix broke, and what they do not cover.",
      "Before and after: numbers from your own runs, namely checks passed for each level with the starter code and with your fix, and late-lookup probe counts at 256 and 2,048 records against the baseline.",
    ],
    placeholder: "Reproduction (both levels)…\nDiagnosis and evidence…\nIsolation: Level 1 vs Level 2…\nRegression coverage…\nBefore and after…",
  },
  {
    id: "runbook",
    title: "Launch recommendation and runbook",
    prompt: "Recommend GO, CONDITIONAL GO, or HOLD for releasing these fixes, and write the runbook for launch day. Debra-Kaye retains launch approval. Scored like the QA notes: the five areas listed here, 0 to 4 points each (20 in total), with full marks when someone else could carry out each step without asking you, and 0 for a claim your own results contradict.",
    expectations: [
      "Release judgment: GO, CONDITIONAL GO, or HOLD, consistent with your actual results and the evidence behind it. If conditional, each condition is specific and testable.",
      "Residual risk: what the simulator could not prove, and what each remaining risk would mean for customers if it happened.",
      "Monitoring: the signals to watch on launch day, each with a threshold and the specific action a breach triggers.",
      "Recovery and re-verification: containment or recovery steps someone else could carry out, and how to prove afterwards that the system has recovered.",
      "Ownership and escalation: who owns each step, and exactly when and how to escalate to Debra-Kaye.",
    ],
    placeholder: "Recommendation and evidence…\nResidual risks…\nMonitoring and thresholds…\nRecovery and re-verification…\nOwners and escalation…",
  },
] as const;

export const WRITTEN_LIMITS = { minChars: 120, maxChars: 12000 };

export function publicContent() {
  return {
    assessmentVersion: ASSESSMENT_VERSION,
    role: ROLE,
    roleTitle: ROLE_TITLE,
    suggestedMinutes: SUGGESTED_MINUTES,
    levels: LEVELS,
    written: WRITTEN_PROMPTS,
    writtenLimits: WRITTEN_LIMITS,
  };
}
