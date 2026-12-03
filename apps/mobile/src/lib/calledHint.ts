/**
 * The line under "it's your turn", on the floating ticket bar and the
 * lock-screen notification alike. A court ticket names its courtroom; a court
 * user is never sent to a counter.
 */
export function calledHint(ticket?: { court?: { room?: string | null } | null } | null): string {
  if (ticket?.court) return `Go into ${ticket.court.room || 'your courtroom'} now`;
  return 'Head to the counter and show your code';
}
