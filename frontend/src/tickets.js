/** The holder-facing ticket vocabulary, shared by the wallet, ticket detail and the claim page.
 *
 * The backend sends facts (`status`, `transfer_state`, `checked_in_at`, `checked_out_at`); this
 * module is the single place that turns them into one participant-facing state, so My Tickets,
 * the detail screen and the claim page can never disagree about what a ticket is doing.
 */

/** Every state carries a glyph as well as a colour, so state never depends on colour alone. */
export const TICKET_STATE = {
  refunded: { label: 'Refunded', glyph: '↩', chip: 'chip-default', help: 'This ticket was refunded and is no longer valid for entry.' },
  refund_pending: { label: 'Refund pending', glyph: '↩', chip: 'chip-yellow', help: 'Admission and transfers are paused while the refund is being confirmed. Check the refund status below.' },
  cancelled: { label: 'Cancelled', glyph: '✕', chip: 'chip-red', help: 'This ticket was cancelled and is no longer valid for entry.' },
  expired: { label: 'Expired', glyph: '⌛', chip: 'chip-default', help: 'This ticket expired before it was used.' },
  checked_out: { label: 'Checked out', glyph: '⇥', chip: 'chip-blue', help: 'You checked in and have since checked out of this event.' },
  checked_in: { label: 'Checked in', glyph: '✓', chip: 'chip-green', help: 'Your attendance at this event is recorded.' },
  used: { label: 'Checked in', glyph: '✓', chip: 'chip-green', help: 'This ticket has been used for entry.' },
  unassigned: { label: 'Unassigned', glyph: '○', chip: 'chip-yellow', help: 'No one holds this ticket yet. Send it to the person who will attend.' },
  invitation_sent: { label: 'Invitation sent', glyph: '↗', chip: 'chip-yellow', help: 'A claim link is outstanding. The ticket moves once it is claimed.' },
  claimed: { label: 'Claimed', glyph: '●', chip: 'chip-teal', help: 'This ticket is held and ready to use.' } };

/**
 * Resolve the one state a participant should see.
 *
 * Order matters: a refund outranks attendance, and attendance outranks the assignment state,
 * because "checked in" is the fact a participant acts on at the venue.
 */
export function ticketState(ticket) {
  if (ticket.status === 'refunded') return 'refunded';
  if (ticket.status === 'refund_pending') return 'refund_pending';
  if (ticket.status === 'cancelled' || ticket.transfer_state === 'cancelled') return 'cancelled';
  if (ticket.status === 'expired') return 'expired';
  if (ticket.checked_out_at) return 'checked_out';
  if (ticket.checked_in_at || ticket.used_at || ticket.transfer_state === 'checked_in') return 'checked_in';
  if (ticket.status === 'used') return 'used';
  if (ticket.transfer_state === 'unassigned') return 'unassigned';
  if (ticket.transfer_state === 'invitation_sent') return 'invitation_sent';
  return 'claimed';
}

/** A ticket can only be handed on while it is still valid for entry and not yet checked in. */
export function isTransferable(ticket) {
  if (ticket.status !== 'active') return false;
  if (ticket.used_at || ticket.checked_in_at) return false;
  return ['unassigned', 'invitation_sent', 'claimed'].includes(ticket.transfer_state ?? 'claimed');
}

export function formatDuration(seconds) {
  if (seconds == null || seconds < 0) return '';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours && minutes) return `${hours}h ${minutes}m`;
  if (hours) return `${hours}h`;
  if (minutes) return `${minutes}m`;
  return `${seconds}s`;
}

// ── Ticket detail contract (`GET /tickets/{ticket_id}`) ──────────────────────

/** Human wording for a transfer link's own lifecycle, distinct from the ticket's state. */
export const TRANSFER_STATUS_LABEL = {
  pending: 'Waiting to be claimed',
  claimed: 'Claimed',
  cancelled: 'Cancelled',
  expired: 'Expired' };
