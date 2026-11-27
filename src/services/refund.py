"""Refund intents, original-amount accounting and fail-closed provider recovery.

Lock order matches payment finalization: payment -> order -> tickets -> refund.
A submitted/ambiguous intent is never automatically sent to the provider twice.
"""

from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.models import (
    Event,
    Order,
    OrderStatus,
    Payment,
    PaymentRefund,
    PaymentStatus,
    PlatformRole,
    Ticket,
    TicketStatus,
)
from src.services.notification import audit


def purchased_unit_amount(order: Order, tickets: list[Ticket]) -> Decimal:
    if not tickets or len({ticket.ticket_type_id for ticket in tickets}) != 1:
        raise HTTPException(409, 'Original ticket allocation requires financial review')
    amount = order.total_amount / len(tickets)
    if amount != amount.quantize(Decimal('0.01')):
        raise HTTPException(409, 'Original ticket amount cannot be allocated safely')
    return amount


def _lock(db, order_id):
    payments = list(db.scalars(select(Payment).where(Payment.order_id == order_id)
        .order_by(Payment.id).with_for_update().execution_options(populate_existing=True)))
    order = db.scalar(select(Order).where(Order.id == order_id).with_for_update()
                      .execution_options(populate_existing=True))
    if order is None:
        raise HTTPException(404, 'Order not found')
    tickets = list(db.scalars(select(Ticket).where(Ticket.order_id == order_id)
        .order_by(Ticket.id).with_for_update().execution_options(populate_existing=True)))
    paid = [item for item in payments if item.status in {PaymentStatus.SUCCESSFUL, PaymentStatus.REFUNDED}]
    if len(paid) > 1:
        raise HTTPException(409, 'Multiple successful payments require financial review')
    return paid[0] if paid else None, order, tickets


def _apply(db, payment, order, tickets, intent, result):
    status = str(result.get('status', 'pending'))
    intent.status = 'processed' if status in {'success', 'processed'} else 'failed' if status == 'failed' else 'pending'
    reference = result.get('reference')
    if reference is not None:
        intent.provider_reference = str(reference)
    for ticket in tickets:
        previous = intent.ticket_states.get(str(ticket.id))
        if previous is not None:
            if intent.status == 'processed':
                ticket.status = TicketStatus.REFUNDED
            elif intent.status == 'failed' and ticket.status == TicketStatus.REFUND_PENDING:
                ticket.status = TicketStatus(previous)
    db.flush()
    refunded = sum(item.amount for item in db.scalars(select(PaymentRefund).where(
        PaymentRefund.payment_id == payment.id, PaymentRefund.status == 'processed')))
    if refunded >= payment.amount:
        payment.status = PaymentStatus.REFUNDED
        payment.refunded_at = datetime.now(UTC)
        order.status = OrderStatus.REFUNDED
    metadata = dict(payment.provider_metadata or {})
    metadata['refund_reference'] = intent.provider_reference
    metadata['refund_status'] = intent.status
    payment.provider_metadata = metadata
    event = db.get(Event, order.event_id)
    audit(db, actor_id=intent.requested_by_id, community_id=event.community_id,
          action='refund.status_updated', target_type='payment_refund', target_id=intent.id,
          metadata={'status': intent.status, 'amount': str(intent.amount)}, commit=False)
    db.commit()
    return intent


def request_refund(db: Session, order_id, user, provider, *, ticket_id=None):
    payment, order, tickets = _lock(db, order_id)
    selected = [ticket for ticket in tickets if ticket.id == ticket_id] if ticket_id else tickets
    if ticket_id and not selected:
        raise HTTPException(404, 'Ticket not found')
    owner_id = selected[0].attendee_id if ticket_id else order.user_id
    if user.id != owner_id and user.role != PlatformRole.SUPER_ADMIN:
        raise HTTPException(403, 'Refund ownership required')
    scope = str(ticket_id) if ticket_id else 'order'
    if payment:
        existing = db.scalar(select(PaymentRefund).where(
            PaymentRefund.payment_id == payment.id, PaymentRefund.scope_key == scope))
        if existing:
            # Read-only provider reconciliation is separate; retries cannot double-submit.
            return existing, order, selected
    if any(ticket.status == TicketStatus.USED or ticket.used_at for ticket in selected):
        raise HTTPException(409, 'A checked-in ticket cannot be refunded automatically')
    if any(ticket.status == TicketStatus.REFUND_PENDING for ticket in selected):
        raise HTTPException(409, 'A refund is already pending for this ticket')
    selected = [ticket for ticket in selected if ticket.status != TicketStatus.REFUNDED]
    if order.status not in {OrderStatus.CONFIRMED, OrderStatus.PENDING, OrderStatus.CANCELLED}:
        raise HTTPException(409, 'Order cannot be refunded')
    if not payment:
        if order.total_amount != 0:
            raise HTTPException(409, 'No settled payment is available to refund')
        for ticket in selected:
            ticket.status = TicketStatus.REFUNDED
        if all(ticket.status == TicketStatus.REFUNDED for ticket in tickets):
            order.status = OrderStatus.REFUNDED
        event = db.get(Event, order.event_id)
        audit(db, actor_id=user.id, community_id=event.community_id,
              action='refund.free_tickets_released', target_type='order', target_id=order.id,
              metadata={'ticket_ids': [str(ticket.id) for ticket in selected], 'amount': '0'},
              commit=False)
        db.commit()
        return None, order, selected
    prior = list(db.scalars(select(PaymentRefund).where(PaymentRefund.payment_id == payment.id)))
    if not prior and ((payment.provider_metadata or {}).get('refund_reference')
                      or (payment.provider_metadata or {}).get('ticket_refunds')):
        raise HTTPException(409, 'Historical refund requires provider reconciliation before another refund')
    if payment.provider != provider.name:
        raise HTTPException(409, 'The original payment provider must process this refund')
    if not (callable(getattr(provider, 'submit_refund', None))
            or callable(getattr(provider, 'refund', None))):
        raise HTTPException(409, 'Automatic refunds are not supported by this payment provider')
    reserved = sum(item.amount for item in prior if item.status != 'failed')
    amount = purchased_unit_amount(order, tickets) if ticket_id else payment.amount - reserved
    if amount <= 0 or amount + reserved > payment.amount or payment.currency != order.currency:
        raise HTTPException(409, 'Refund exceeds the remaining original payment')
    intent = PaymentRefund(payment_id=payment.id, requested_by_id=user.id, scope_key=scope,
        amount=amount, currency=payment.currency, status='requesting',
        ticket_states={str(ticket.id): ticket.status.value for ticket in selected})
    db.add(intent)
    for ticket in selected:
        ticket.status = TicketStatus.REFUND_PENDING
    db.flush()
    event = db.get(Event, order.event_id)
    audit(db, actor_id=user.id, community_id=event.community_id, action='refund.requested',
          target_type='payment_refund', target_id=intent.id,
          metadata={'amount': str(amount), 'currency': intent.currency}, commit=False)
    db.commit()  # Durable before contacting the provider. Unknown results cannot be re-sent.
    intent_id = intent.id
    try:
        submit = getattr(provider, 'submit_refund', None)
        result = submit(payment.provider_reference, amount, str(intent_id)) if submit else provider.refund(payment.provider_reference, amount)
    except Exception as exc:
        db.rollback()
        payment, order, tickets = _lock(db, order_id)
        intent = db.scalar(select(PaymentRefund).where(PaymentRefund.id == intent_id).with_for_update()
                           .execution_options(populate_existing=True))
        if intent.status in {'processed', 'failed'} or intent.provider_reference:
            return intent, order, [ticket for ticket in tickets if str(ticket.id) in intent.ticket_states]
        intent.status = 'needs_review'
        intent.error_code = type(exc).__name__[:64]
        db.commit()
        raise HTTPException(502, 'Refund result is uncertain. Reconcile it; do not submit another refund.') from exc
    payment, order, tickets = _lock(db, order_id)
    intent = db.scalar(select(PaymentRefund).where(PaymentRefund.id == intent_id).with_for_update()
                       .execution_options(populate_existing=True))
    if intent.status not in {'processed', 'failed'}:
        _apply(db, payment, order, tickets, intent, result)
    return intent, order, [ticket for ticket in tickets if str(ticket.id) in intent.ticket_states]


def reconcile_refund(db: Session, refund_id, user, provider, *, provider_reference=None):
    intent = db.get(PaymentRefund, refund_id)
    if intent is None:
        raise HTTPException(404, 'Refund not found')
    payment = db.get(Payment, intent.payment_id)
    order = db.get(Order, payment.order_id)
    if user.id not in {order.user_id, intent.requested_by_id} and user.role != PlatformRole.SUPER_ADMIN:
        raise HTTPException(404, 'Refund not found')
    reference = intent.provider_reference
    if provider_reference:
        # Recovery requires the provider's own immutable merchant-note binding;
        # knowing an unrelated refund id never authorizes attaching it here.
        reference = provider_reference
    if intent.status in {'processed', 'failed'}:
        return intent
    if not reference or not hasattr(provider, 'fetch_refund') or provider.name != payment.provider:
        raise HTTPException(409, 'Provider refund reference is required for reconciliation')
    result = provider.fetch_refund(reference)
    if (str(result.get('reference')) != str(reference)
            or Decimal(str(result.get('amount', '-1'))) != intent.amount
            or result.get('currency') != intent.currency
            or (provider_reference and result.get('merchant_note') != f'tickvendor-refund:{intent.id}')):
        raise HTTPException(409, 'Provider refund evidence does not match this request')
    payment, order, tickets = _lock(db, order.id)
    intent = db.scalar(select(PaymentRefund).where(PaymentRefund.id == UUID(str(refund_id)))
        .with_for_update().execution_options(populate_existing=True))
    if intent.status in {'processed', 'failed'}:
        return intent
    return _apply(db, payment, order, tickets, intent, result)
