/**
 * hearingTerms.js — the ONE list of what can happen to a matter in a courtroom
 * (migration 057), and the words for each.
 *
 * The adjournment reasons are the Judiciary's own: the categories its
 * Statistics Unit counts in the Chief Justice's reports (Supreme Court 2025
 * tables 1.0a and 30.0; Parish Courts 2025 table 1.19.01). Recording them in
 * those words means what the courtroom clerk presses can be handed straight to
 * the people who compile those reports, without anyone re-keying it.
 *
 * Each reason carries a group, because the question an administrator asks is
 * "how many of these were somebody not turning up?" — the only kind a reminder
 * or a live call can change, and the kind a court pays for in full: the room,
 * the judge and the other side were all ready.
 *
 * The admin app reads this list from GET /api/hearings/terms rather than keeping
 * its own copy.
 */

/* The Judiciary separates a continuance (the case moves to its next stage)
   from an adjournment (it could not go ahead, which counts against date
   certainty). Both set a next date; only one is a failure. */
const OUTCOMES = Object.freeze({
  disposed: { label: 'Disposed Of', past: 'disposed of', next_date: false },
  continued: { label: 'Next Stage', past: 'continued', next_date: true },
  adjourned: { label: 'Adjourned', past: 'adjourned', next_date: true },
  stood_down: { label: 'Stood Down', past: 'stood down', next_date: false },
});

const GROUPS = Object.freeze({
  attendance: 'Somebody did not attend',
  readiness: 'The case was not ready',
  court: 'The court could not take it',
  parties: 'The parties asked for time',
});

const ADJOURN_REASONS = Object.freeze([
  { value: 'defendant_absent', label: 'Defendant not appearing', group: 'attendance' },
  { value: 'dna_warrant', label: 'Not appearing, warrant issued', group: 'attendance' },
  { value: 'claimant_absent', label: 'Claimant or complainant not available', group: 'attendance' },
  { value: 'attorney_absent', label: 'Attorney absent', group: 'attendance' },
  { value: 'witness_absent', label: 'Witness absent', group: 'attendance' },
  { value: 'officer_absent', label: 'Investigating officer to attend', group: 'attendance' },
  { value: 'file_to_be_completed', label: 'File or documents to be completed', group: 'readiness' },
  { value: 'disclosure', label: 'For disclosure', group: 'readiness' },
  { value: 'report_awaited', label: 'Report awaited (medical, psychiatric, social enquiry)', group: 'readiness' },
  { value: 'file_not_found', label: 'File not found', group: 'readiness' },
  { value: 'not_reached', label: 'Matter not reached', group: 'court' },
  { value: 'judge_unavailable', label: 'Judge unavailable', group: 'court' },
  { value: 'discussions', label: 'Parties in discussion or settling', group: 'parties' },
  { value: 'mediation', label: 'Referred to mediation', group: 'parties' },
  { value: 'party_request', label: 'At the request of a party', group: 'parties' },
  { value: 'other', label: 'Other', group: 'parties' },
]);

/* The next stage, in the words the lists print (M, T, PT, S, CH on a Parish
   Court list). */
const CONTINUE_REASONS = Object.freeze([
  { value: 'for_mention', label: 'For mention' },
  { value: 'for_trial', label: 'Set for trial' },
  { value: 'time_to_pay', label: 'Time to pay the fine' },
  { value: 'part_heard', label: 'Part-heard, to continue' },
  { value: 'case_management', label: 'Case management or pre-trial review' },
  { value: 'for_plea', label: 'For plea' },
  { value: 'for_sentencing', label: 'For sentencing' },
  { value: 'committal', label: 'Committal proceedings' },
  { value: 'other', label: 'Other next step' },
]);

const DISPOSED_REASONS = Object.freeze([
  { value: 'plea_fine', label: 'Plea taken, fine imposed' },
  { value: 'judgment', label: 'Judgment or ruling given' },
  { value: 'dismissed', label: 'Dismissed' },
  { value: 'withdrawn', label: 'Withdrawn' },
  { value: 'struck_out', label: 'Struck out' },
  { value: 'settled', label: 'Settled' },
  { value: 'other', label: 'Other' },
]);

const STAND_DOWN_REASONS = Object.freeze([
  { value: 'waiting_attorney', label: 'Waiting for an attorney' },
  { value: 'waiting_party', label: 'Waiting for the other party' },
  { value: 'waiting_file', label: 'Waiting for the file' },
  { value: 'court_busy', label: 'Court taking another matter first' },
  { value: 'other', label: 'Other' },
]);

/* The Judiciary's own published standard for its headline measure: hearing
   date certainty of at least 85%, against the Chief Justice's target of 95%
   (Parish Courts of Jamaica, the Chief Justice's statistics report, Q2 2025,
   criminal matters). Screens show a court's figure against these until the
   court sets its own targets. */
const STANDARDS = Object.freeze({
  hearing_date_certainty: {
    minimum: 85,
    target: 95,
    source: 'The Chief Justice\'s statistics reports (Parish Courts, 2025)',
  },
});

const REASONS_BY_OUTCOME = Object.freeze({
  disposed: DISPOSED_REASONS,
  continued: CONTINUE_REASONS,
  adjourned: ADJOURN_REASONS,
  stood_down: STAND_DOWN_REASONS,
});

function reasonFor(outcome, value) {
  return (REASONS_BY_OUTCOME[outcome] || []).find((r) => r.value === value) || null;
}

/** The labels for a stored reason, for history rows and exports. */
function reasonLabel(outcome, value) {
  return reasonFor(outcome, value)?.label || null;
}

/** The adjournment reasons for a matter whose person never came: the only ones
 *  a clerk can record for a matter nobody checked in for. */
const NOT_APPEARING = ['dna_warrant', 'defendant_absent'];

/** List flags that put a matter ahead of the rest: the desk calls these first,
 *  and the people told they are nearly up are told in the same order. */
const CALL_FIRST = ['aged_70_plus', 'minor', 'custody_plea', 'in_custody'];
const callsFirst = (flags) => flags.some((f) => CALL_FIRST.includes(f));

module.exports = {
  NOT_APPEARING, CALL_FIRST, callsFirst,
  OUTCOMES, GROUPS, STANDARDS, ADJOURN_REASONS, CONTINUE_REASONS, DISPOSED_REASONS, STAND_DOWN_REASONS, REASONS_BY_OUTCOME, reasonFor, reasonLabel,
};
