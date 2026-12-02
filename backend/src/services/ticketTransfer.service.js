import crypto from 'node:crypto';
import { createOpaqueToken, hashToken } from '../utils/crypto.js';
import { addDays, parseUtcDate, toIsoUtc } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';
import { audit } from './audit.service.js';
import { requireAvailable } from './availability.service.js';
import { notify } from './notification.service.js';

export const TRANSFER_TTL_DAYS = 7;

const CLAIM_UNUSABLE_STATUSES = new Set([
  'cancelled',
  'refunded',
  'expired',
  'reserved',
  'pending_payment',
]);

export function hashClaimToken(token) {
  return hashToken(token);
}

export function transferState(ticket) {
  if (ticket.status === 'cancelled' || ticket.status === 'refunded') {
    return 'cancelled';
  }
  if (ticket.used_at !== null && ticket.used_at !== undefined) {
    return 'checked_in';
  }
  if (ticket.assignment_state === 'unassigned') {
    return 'unassigned';
  }
  if (ticket.assignment_state === 'invitation_sent') {
    return 'invitation_sent';
  }
  return 'claimed';
}

async function assertClaimable(conn, ticket) {
  if (CLAIM_UNUSABLE_STATUSES.has(ticket.status) || ticket.status !== 'active') {
    throw new HttpError(409, 'This ticket is no longer valid for transfer');
  }
  if (ticket.used_at !== null && ticket.used_at !== undefined) {
    throw new HttpError(409, 'This ticket has already been used');
  }
  const checkedIn = await conn.queryOne(
    `SELECT id FROM attendances
     WHERE event_id = ? AND user_id = ? AND checked_in_at IS NOT NULL`,
    [ticket.event_id, ticket.attendee_id]
  );
  if (checkedIn) {
    throw new HttpError(409, 'This ticket has already been checked in');
  }
}

export async function createTransfer(db, ticket, user, { recipientEmail = null } = {}) {
  const token = createOpaqueToken(32);
  const claimTokenHash = hashClaimToken(token);

  const transfer = await db.transaction(async (conn) => {
    const lockedTicket = await conn.queryOne(
      `SELECT * FROM tickets WHERE id = ? FOR UPDATE`,
      [ticket.id]
    );
    if (!lockedTicket || lockedTicket.attendee_id !== user.id) {
      throw new HttpError(404, 'Ticket not found');
    }
    const event = await conn.queryOne(`SELECT * FROM events WHERE id = ?`, [lockedTicket.event_id]);
    await requireAvailable(conn, event);
    await assertClaimable(conn, lockedTicket);

    const now = new Date();
    const pendingTransfers = await conn.query(
      `SELECT id FROM ticket_transfers WHERE ticket_id = ? AND status = 'pending' FOR UPDATE`,
      [lockedTicket.id]
    );
    for (const pending of pendingTransfers) {
      await conn.execute(
        `UPDATE ticket_transfers SET status = 'cancelled', updated_at = ? WHERE id = ?`,
        [now, pending.id]
      );
    }

    const transferId = crypto.randomUUID();
    const expiresAt = addDays(now, TRANSFER_TTL_DAYS);
    await conn.execute(
      `INSERT INTO ticket_transfers
         (id, ticket_id, created_by_id, recipient_email, recipient_user_id, claim_token_hash,
          status, expires_at, claimed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, 'pending', ?, NULL, ?, ?)`,
      [
        transferId,
        lockedTicket.id,
        user.id,
        recipientEmail || null,
        claimTokenHash,
        expiresAt,
        now,
        now,
      ]
    );

    await conn.execute(
      `UPDATE tickets SET assignment_state = 'invitation_sent', updated_at = ? WHERE id = ?`,
      [now, lockedTicket.id]
    );

    await audit(conn, {
      actorId: user.id,
      communityId: event.community_id,
      action: 'ticket.transfer_created',
      targetType: 'ticket',
      targetId: lockedTicket.id,
      metadata: {
        transfer_id: String(transferId),
        expires_at: toIsoUtc(expiresAt),
      },
    });

    return conn.queryOne(`SELECT * FROM ticket_transfers WHERE id = ?`, [transferId]);
  });

  return {
    transfer: {
      ...transfer,
      expires_at: toIsoUtc(transfer.expires_at),
      claimed_at: toIsoUtc(transfer.claimed_at),
      created_at: toIsoUtc(transfer.created_at),
      updated_at: toIsoUtc(transfer.updated_at),
    },
    token,
  };
}

export async function cancelTransfer(db, ticket, user) {
  return db.transaction(async (conn) => {
    const lockedTicket = await conn.queryOne(
      `SELECT * FROM tickets WHERE id = ? FOR UPDATE`,
      [ticket.id]
    );
    if (!lockedTicket || lockedTicket.attendee_id !== user.id) {
      throw new HttpError(404, 'Ticket not found');
    }
    const transfer = await conn.queryOne(
      `SELECT * FROM ticket_transfers WHERE ticket_id = ? AND status = 'pending' FOR UPDATE`,
      [lockedTicket.id]
    );
    if (!transfer) {
      throw new HttpError(404, 'No pending transfer for this ticket');
    }
    const now = new Date();
    await conn.execute(
      `UPDATE ticket_transfers SET status = 'cancelled', updated_at = ? WHERE id = ?`,
      [now, transfer.id]
    );
    await conn.execute(
      `UPDATE tickets SET assignment_state = 'claimed', updated_at = ? WHERE id = ?`,
      [now, lockedTicket.id]
    );

    const event = await conn.queryOne(`SELECT id, community_id FROM events WHERE id = ?`, [
      lockedTicket.event_id,
    ]);
    await audit(conn, {
      actorId: user.id,
      communityId: event ? event.community_id : null,
      action: 'ticket.transfer_cancelled',
      targetType: 'ticket',
      targetId: lockedTicket.id,
      metadata: { transfer_id: String(transfer.id) },
    });

    const updated = await conn.queryOne(`SELECT * FROM ticket_transfers WHERE id = ?`, [
      transfer.id,
    ]);
    return {
      ...updated,
      expires_at: toIsoUtc(updated.expires_at),
      claimed_at: toIsoUtc(updated.claimed_at),
    };
  });
}

async function expireTransfer(conn, transfer) {
  const now = new Date();
  await conn.execute(
    `UPDATE ticket_transfers SET status = 'expired', updated_at = ? WHERE id = ?`,
    [now, transfer.id]
  );
  const ticket = await conn.queryOne(`SELECT id, assignment_state FROM tickets WHERE id = ?`, [
    transfer.ticket_id,
  ]);
  if (ticket && ticket.assignment_state === 'invitation_sent') {
    await conn.execute(
      `UPDATE tickets SET assignment_state = 'claimed', updated_at = ? WHERE id = ?`,
      [now, ticket.id]
    );
  }
  transfer.status = 'expired';
}

export async function transferPreview(db, token) {
  const transfer = await db.queryOne(
    `SELECT * FROM ticket_transfers WHERE claim_token_hash = ?`,
    [hashClaimToken(token)]
  );
  if (!transfer) {
    throw new HttpError(404, 'This transfer link is not valid');
  }
  if (transfer.status === 'pending' && parseUtcDate(transfer.expires_at) <= new Date()) {
    await db.transaction(async (conn) => {
      await expireTransfer(conn, transfer);
    });
  }
  const ticket = await db.queryOne(`SELECT * FROM tickets WHERE id = ?`, [transfer.ticket_id]);
  const event = ticket
    ? await db.queryOne(`SELECT id, title, starts_at FROM events WHERE id = ?`, [ticket.event_id])
    : null;
  const ticketType = ticket
    ? await db.queryOne(`SELECT id, name FROM ticket_types WHERE id = ?`, [ticket.ticket_type_id])
    : null;
  return {
    status: transfer.status,
    claimable: transfer.status === 'pending',
    expires_at: toIsoUtc(transfer.expires_at),
    event_title: event ? event.title : null,
    event_starts_at: event ? toIsoUtc(event.starts_at) : null,
    ticket_type_name: ticketType ? ticketType.name : null,
    requires_authentication: true,
  };
}

export async function claimTransfer(db, token, user) {
  const found = await db.queryOne(
    `SELECT * FROM ticket_transfers WHERE claim_token_hash = ?`,
    [hashClaimToken(token)]
  );
  if (!found) {
    throw new HttpError(404, 'This transfer link is not valid');
  }

  const outcome = await db.transaction(async (conn) => {
    // Lock ticket before transfer row
    const ticket = await conn.queryOne(
      `SELECT * FROM tickets WHERE id = ? FOR UPDATE`,
      [found.ticket_id]
    );
    if (!ticket) {
      return { error: new HttpError(404, 'This transfer link is not valid') };
    }
    const transfer = await conn.queryOne(
      `SELECT * FROM ticket_transfers WHERE id = ? FOR UPDATE`,
      [found.id]
    );
    if (!transfer) {
      return { error: new HttpError(404, 'This transfer link is not valid') };
    }
    if (transfer.status === 'claimed') {
      return { error: new HttpError(409, 'This ticket has already been claimed') };
    }
    if (transfer.status !== 'pending') {
      return { error: new HttpError(409, 'This transfer link is no longer active') };
    }
    const now = new Date();
    if (parseUtcDate(transfer.expires_at) <= now) {
      await expireTransfer(conn, transfer);
      return { error: new HttpError(409, 'This transfer link has expired') };
    }
    if (ticket.attendee_id === user.id) {
      return { error: new HttpError(409, 'You already hold this ticket') };
    }

    await assertClaimable(conn, ticket);

    const previousHolder = ticket.attendee_id;
    await conn.execute(
      `UPDATE tickets SET attendee_id = ?, assignment_state = 'claimed', updated_at = ? WHERE id = ?`,
      [user.id, now, ticket.id]
    );
    await conn.execute(
      `UPDATE ticket_transfers
       SET status = 'claimed', recipient_user_id = ?, claimed_at = ?, updated_at = ?
       WHERE id = ?`,
      [user.id, now, now, transfer.id]
    );

    const others = await conn.query(
      `SELECT id FROM ticket_transfers
       WHERE ticket_id = ? AND status = 'pending' AND id != ? FOR UPDATE`,
      [ticket.id, transfer.id]
    );
    for (const other of others) {
      await conn.execute(
        `UPDATE ticket_transfers SET status = 'cancelled', updated_at = ? WHERE id = ?`,
        [now, other.id]
      );
    }

    const event = await conn.queryOne(`SELECT id, title, community_id FROM events WHERE id = ?`, [
      ticket.event_id,
    ]);
    await audit(conn, {
      actorId: user.id,
      communityId: event ? event.community_id : null,
      action: 'ticket.claimed',
      targetType: 'ticket',
      targetId: ticket.id,
      metadata: {
        transfer_id: String(transfer.id),
        previous_holder_id: String(previousHolder),
      },
    });
    await notify(conn, {
      userId: user.id,
      notificationType: 'ticket_claimed',
      title: 'Ticket added to your wallet',
      message: `Your ticket for ${event ? event.title : 'an event'} is now in My Tickets.`,
      payload: { ticket_id: String(ticket.id), event_id: String(ticket.event_id) },
      communityId: event ? event.community_id : null,
    });

    const updatedTicket = await conn.queryOne(`SELECT * FROM tickets WHERE id = ?`, [ticket.id]);
    return { ticket: updatedTicket };
  });

  if (outcome.error) {
    throw outcome.error;
  }

  return {
    ...outcome.ticket,
    used_at: toIsoUtc(outcome.ticket.used_at),
    created_at: toIsoUtc(outcome.ticket.created_at),
    updated_at: toIsoUtc(outcome.ticket.updated_at),
  };
}
