"""No live provider traffic: exercise original amounts, durable intents and recovery."""

from decimal import Decimal

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from src.database import Base
from src.models import (
    AuditLog,
    Order,
    OrderStatus,
    Payment,
    PaymentRefund,
    PaymentStatus,
    Ticket,
    TicketStatus,
    TicketType,
)
from src.payments.providers import TestPaymentProvider
from src.services.refund import reconcile_refund
from src.services.ticket import refund_order, refund_single_ticket
from tests.test_database import create_event_context, create_user


class RecordingProvider(TestPaymentProvider):
    def __init__(self, status='success', fail=False):
        self.calls = []
        self.status = status
        self.fail = fail

    def refund(self, reference, amount):
        self.calls.append(amount)
        if self.fail:
            raise TimeoutError('ambiguous network result')
        return {'status': self.status, 'reference': str(len(self.calls))}

    def fetch_refund(self, reference):
        return {'reference': reference, 'status': self.status,
                'amount': str(self.calls[int(reference)-1]), 'currency':'NGN'}


@pytest.fixture
def purchase():
    engine = create_engine('sqlite://')
    Base.metadata.create_all(engine)
    with Session(engine, expire_on_commit=False) as db:
        user, _community, event = create_event_context(db)
        kind = TicketType(event_id=event.id, name='Paid', price=Decimal(100), quantity=10)
        order = Order(reference='audit',idempotency_key='audit-order',user_id=user.id,event_id=event.id,
                      total_amount=Decimal(200),currency='NGN',status=OrderStatus.CONFIRMED)
        db.add_all([kind,order]); db.flush()
        tickets = [Ticket(public_id=f'audit-{i}',qr_token=f'qr-{i}',event_id=event.id,ticket_type_id=kind.id,
                          order_id=order.id,attendee_id=user.id,status=TicketStatus.ACTIVE) for i in range(2)]
        payment = Payment(order_id=order.id,provider='test',provider_reference='charge',idempotency_key='charge',
                          amount=Decimal(200),currency='NGN',status=PaymentStatus.SUCCESSFUL)
        db.add_all([*tickets,payment]); db.commit()
        yield db,user,kind,order,tickets,payment
    engine.dispose()


def test_used_ticket_blocks_full_order_refund(purchase):
    db,user,_,order,tickets,_ = purchase
    tickets[0].status = TicketStatus.USED; db.commit()
    provider = RecordingProvider()
    with pytest.raises(HTTPException) as result:
        refund_order(db,order,user,provider)
    assert result.value.status_code == 409
    assert provider.calls == []


def test_unsupported_provider_preserves_tickets_and_creates_no_intent(purchase):
    db, user, _, order, tickets, _ = purchase

    class UnsupportedProvider:
        name = 'test'

    with pytest.raises(HTTPException) as result:
        refund_order(db, order, user, UnsupportedProvider())
    assert result.value.status_code == 409
    db.commit()
    assert db.scalar(select(PaymentRefund)) is None
    assert all(ticket.status == TicketStatus.ACTIVE for ticket in tickets)
    assert order.status == OrderStatus.CONFIRMED


def test_refund_uses_original_amount_and_full_refund_only_remaining_balance(purchase):
    db,user,kind,order,tickets,payment = purchase
    kind.price = Decimal(300); db.commit()  # Simulate legacy/manual catalog drift, not an allowed API edit.
    provider = RecordingProvider()
    assert refund_single_ticket(db,tickets[0],user,provider)[1]
    assert tickets[1].status == TicketStatus.ACTIVE
    refund_order(db,order,user,provider)
    refund_order(db,order,user,provider)
    assert provider.calls == [Decimal(100),Decimal(100)]
    assert payment.status == PaymentStatus.REFUNDED
    assert all(ticket.status == TicketStatus.REFUNDED for ticket in tickets)


def test_ambiguous_refund_is_not_submitted_again(purchase):
    db,user,_,order,tickets,_ = purchase
    provider = RecordingProvider(fail=True)
    with pytest.raises(HTTPException) as result:
        refund_single_ticket(db,tickets[0],user,provider)
    assert result.value.status_code == 502
    assert tickets[0].status == TicketStatus.REFUND_PENDING
    assert not refund_single_ticket(db,tickets[0],user,provider)[1]
    with pytest.raises(HTTPException):
        refund_order(db,order,user,provider)
    assert provider.calls == [Decimal(100)]
    assert db.scalar(select(PaymentRefund)).status == 'needs_review'


def test_pending_refund_reconciles_without_duplicate_provider_submission(purchase):
    db,user,_,_,tickets,_ = purchase
    provider = RecordingProvider(status='pending')
    assert not refund_single_ticket(db,tickets[0],user,provider)[1]
    intent = db.scalar(select(PaymentRefund))
    assert tickets[0].status == TicketStatus.REFUND_PENDING
    outsider = create_user(db,'outsider@example.com','outsider'); db.commit()
    with pytest.raises(HTTPException) as denied:
        reconcile_refund(db,intent.id,outsider,provider)
    assert denied.value.status_code == 404
    provider.status = 'processed'
    for _ in range(2):
        reconcile_refund(db,intent.id,user,provider)
    assert tickets[0].status == TicketStatus.REFUNDED
    assert tickets[1].status == TicketStatus.ACTIVE
    assert len(provider.calls) == 1


def test_failed_refund_restores_admission_only_after_provider_confirmation(purchase):
    db,user,_,_,tickets,_ = purchase
    provider = RecordingProvider(status='pending')
    refund_single_ticket(db,tickets[0],user,provider)
    intent = db.scalar(select(PaymentRefund))
    provider.status = 'failed'
    reconcile_refund(db,intent.id,user,provider)
    assert tickets[0].status == TicketStatus.ACTIVE
    assert intent.status == 'failed'


def test_free_refund_has_atomic_audit_without_provider_call(purchase):
    db, user, kind, order, tickets, payment = purchase
    db.delete(payment)
    order.total_amount = Decimal(0)
    kind.price = Decimal(0)
    db.commit()
    provider = RecordingProvider()
    refund_order(db, order, user, provider)
    assert provider.calls == []
    assert all(ticket.status == TicketStatus.REFUNDED for ticket in tickets)
    log = db.scalar(select(AuditLog).where(AuditLog.action == 'refund.free_tickets_released'))
    assert log is not None
    assert log.target_id == order.id
