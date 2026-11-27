"""Payment initialization, verification, and signed webhook routes."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.api.auth import get_current_user
from src.config import settings
from src.database import get_db
from src.models import Order, Payment, PaymentRefund, PlatformRole, User
from src.monitoring import emit
from src.payments.live_providers import FlutterwaveProvider, PaystackProvider, StripeProvider
from src.payments.providers import PaymentProvider, TestPaymentProvider
from src.schemas.payment import (
    PaymentCancelRequest,
    PaymentInitializeRequest,
    PaymentInitializeResponse,
    PaymentReferenceVerifyRequest,
    PaymentVerifyRequest,
)
from src.services.payment import (
    apply_successful_payment,
    cancel_pending_checkout,
    initialize_payment,
    reconcile_payment,
)
from src.services.refund import reconcile_refund
from src.services.ticket import refund_order

router = APIRouter(prefix="/payments", tags=["payments"])
_test_provider = TestPaymentProvider()


class RefundReconcileInput(BaseModel):
    provider_reference: str | None = Field(default=None, min_length=1, max_length=128, pattern=r'^[0-9A-Za-z_-]+$')


def refund_response(item):
    return {'id': str(item.id), 'payment_id': str(item.payment_id), 'amount': str(item.amount),
            'currency': item.currency, 'status': item.status, 'created_at': item.created_at,
            'ticket_ids': list(item.ticket_states)}


def get_payment_provider() -> PaymentProvider:
    if settings.payment_provider == "test" or settings.environment in {"development", "test"}:
        return _test_provider
    if settings.payment_provider == "paystack":
        return PaystackProvider(
            settings.paystack_secret_key.get_secret_value() if settings.paystack_secret_key else "",
            settings.paystack_webhook_secret.get_secret_value()
            if settings.paystack_webhook_secret
            else None,
            settings.frontend_url or settings.canonical_url,
        )
    if settings.payment_provider == "flutterwave":
        return FlutterwaveProvider(
            settings.flutterwave_secret_key.get_secret_value()
            if settings.flutterwave_secret_key
            else "",
            settings.flutterwave_webhook_secret.get_secret_value()
            if settings.flutterwave_webhook_secret
            else "",
        )
    if settings.payment_provider == "stripe":
        return StripeProvider(
            settings.stripe_secret_key.get_secret_value() if settings.stripe_secret_key else "",
            settings.stripe_webhook_secret.get_secret_value() if settings.stripe_webhook_secret else None,
        )
    raise HTTPException(status_code=503, detail="Payment provider is not configured")


@router.get('/refunds/me')
def my_refunds(db: Annotated[Session, Depends(get_db)], user: Annotated[User, Depends(get_current_user)]):
    query = select(PaymentRefund).join(Payment, Payment.id == PaymentRefund.payment_id).join(Order, Order.id == Payment.order_id)
    if user.role != PlatformRole.SUPER_ADMIN:
        query = query.where((Order.user_id == user.id) | (PaymentRefund.requested_by_id == user.id))
    return [refund_response(item) for item in db.scalars(query.order_by(PaymentRefund.created_at.desc()).limit(100))]


@router.post('/refunds/{refund_id}/reconcile')
def reconcile_refund_status(refund_id: UUID, payload: RefundReconcileInput,
    db: Annotated[Session, Depends(get_db)], user: Annotated[User, Depends(get_current_user)],
    provider: Annotated[PaymentProvider, Depends(get_payment_provider)]):
    return refund_response(reconcile_refund(db, refund_id, user, provider,
                                           provider_reference=payload.provider_reference))


@router.post("/initialize", response_model=PaymentInitializeResponse)
def initialize(
    payload: PaymentInitializeRequest,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    provider: Annotated[PaymentProvider, Depends(get_payment_provider)],
):
    order = db.get(Order, payload.order_id)
    if order is None or order.user_id != user.id:
        raise HTTPException(status_code=404, detail="Order not found")
    payment, initialized = initialize_payment(db, order, user.email, payload.idempotency_key, provider)
    return PaymentInitializeResponse(
        payment_id=payment.id,
        provider_reference=initialized.provider_reference,
        checkout_url=initialized.checkout_url,
    )


@router.post("/verify-reference")
def verify_reference(
    payload: PaymentReferenceVerifyRequest,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    provider: Annotated[PaymentProvider, Depends(get_payment_provider)],
):
    payment = db.query(Payment).filter_by(
        provider=provider.name,
        provider_reference=payload.provider_reference,
    ).one_or_none()
    if payment is None:
        raise HTTPException(status_code=404, detail="Payment not found")
    order = db.get(Order, payment.order_id)
    if order is None or order.user_id != user.id:
        raise HTTPException(status_code=404, detail="Payment not found")
    apply_successful_payment(db, payment, provider)
    return {
        "payment_id": str(payment.id),
        "order_id": str(order.id),
        "order_reference": order.reference,
        "status": payment.status.value,
        "order_status": order.status.value,
        "provider_reference": payment.provider_reference,
    }


@router.post("/cancel")
def cancel_checkout(
    payload: PaymentCancelRequest,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    provider: Annotated[PaymentProvider, Depends(get_payment_provider)],
):
    """Release the reservation behind a checkout the buyer cancelled.

    No provider callback drives this. Paystack is sent only a `callback_url`, and it appends a
    reference to it only when a charge completes, so a checkout that is cancelled or simply closed
    returns the browser nowhere and TickVendor is told nothing at all. What reaches this route is
    therefore the buyer's own browser, naming the abandoned checkout by whichever handle it holds —
    the payment id, the provider reference, or the order id it created itself. The provider is asked
    what it thinks before anything is released, which is what keeps a click that races a successful
    charge from cancelling a paid reservation; anything that cannot be confirmed is left alone for
    `expire_pending_orders` to release on its own timeout.
    """
    if payload.payment_id is not None:
        payment = db.get(Payment, payload.payment_id)
    elif payload.order_id is not None:
        payment = db.scalar(
            select(Payment)
            .where(Payment.order_id == payload.order_id)
            .order_by(Payment.created_at.desc())
        )
    else:
        payment = db.query(Payment).filter_by(
            provider=provider.name,
            provider_reference=payload.provider_reference,
        ).one_or_none()
    order = db.get(Order, payment.order_id) if payment is not None else None
    if payment is None or order is None or order.user_id != user.id:
        raise HTTPException(status_code=404, detail="Payment not found")
    released = cancel_pending_checkout(db, payment, provider, user)
    return {
        "payment_id": str(payment.id),
        "order_id": str(order.id),
        "event_id": str(order.event_id),
        "status": payment.status.value,
        "order_status": order.status.value,
        "released": released,
    }


@router.get("/{payment_id}")
def payment_status(payment_id: UUID, db: Annotated[Session, Depends(get_db)], user: Annotated[User, Depends(get_current_user)]):
    payment = db.get(Payment, payment_id)
    if payment is None:
        raise HTTPException(status_code=404, detail="Payment not found")
    order = db.get(Order, payment.order_id)
    if order is None or order.user_id != user.id:
        raise HTTPException(status_code=404, detail="Payment not found")
    return {"payment_id": str(payment.id), "order_id": str(order.id), "order_reference": order.reference,
            "status": payment.status.value, "order_status": order.status.value,
            "provider_reference": payment.provider_reference}


@router.post("/verify")
def verify(
    payload: PaymentVerifyRequest,
    db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    provider: Annotated[PaymentProvider, Depends(get_payment_provider)],
):
    payment = db.get(Payment, payload.payment_id)
    if payment is None:
        raise HTTPException(status_code=404, detail="Payment not found")
    order = db.get(Order, payment.order_id)
    if order is None or order.user_id != user.id:
        raise HTTPException(status_code=404, detail="Payment not found")
    apply_successful_payment(db, payment, provider)
    return {"status": payment.status.value}


@router.post("/{payment_id}/refund")
def refund(
    payment_id: UUID, db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    provider: Annotated[PaymentProvider, Depends(get_payment_provider)],
):
    payment = db.get(Payment, payment_id)
    if payment is None:
        raise HTTPException(status_code=404, detail="Payment not found")
    order = db.get(Order, payment.order_id)
    if order is None:
        raise HTTPException(status_code=404, detail="Payment not found")
    return refund_order(db, order, user, provider)


@router.post("/{payment_id}/reconcile")
def reconcile(
    payment_id: UUID, db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    provider: Annotated[PaymentProvider, Depends(get_payment_provider)],
):
    payment = db.get(Payment, payment_id)
    if payment is None:
        raise HTTPException(status_code=404, detail="Payment not found")
    return reconcile_payment(db, payment, provider, user)


@router.post("/tickets/{ticket_id}/refund")
def refund_ticket(
    ticket_id: UUID, db: Annotated[Session, Depends(get_db)],
    user: Annotated[User, Depends(get_current_user)],
    provider: Annotated[PaymentProvider, Depends(get_payment_provider)],
):
    """Refund one ticket of a multi-ticket order; sibling tickets are never affected."""
    from src.models import Ticket
    from src.services.ticket import refund_single_ticket

    ticket = db.get(Ticket, ticket_id)
    if ticket is None:
        raise HTTPException(status_code=404, detail="Ticket not found")
    updated, completed = refund_single_ticket(db, ticket, user, provider)
    return {"ticket_id": str(updated.id), "status": updated.status.value, "completed": completed}


@router.post("/webhooks/{provider_name}")
async def webhook(
    provider_name: str,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    provider: Annotated[PaymentProvider, Depends(get_payment_provider)],
    x_paystack_signature: Annotated[str | None, Header()] = None,
    x_payment_signature: Annotated[str | None, Header()] = None,
):
    if provider_name != provider.name:
        raise HTTPException(status_code=404, detail="Provider not configured")
    try:
        signature = x_paystack_signature if provider.name == "paystack" else x_payment_signature
        event = provider.verify_webhook(await request.body(), signature)
    except ValueError as exc:
        emit("payment_webhook_failure", provider=provider_name, error_type=type(exc).__name__)
        raise HTTPException(status_code=400, detail="Invalid webhook signature") from exc
    if provider.name == 'paystack' and str(event.get('event', '')).startswith('refund.'):
        reference = str(event.get('refund_reference') or '')
        intent = db.scalar(select(PaymentRefund).join(Payment).where(
            PaymentRefund.provider_reference == reference, Payment.provider == provider.name))
        recovery_reference = None
        if intent is None and str(event.get('merchant_note', '')).startswith('tickvendor-refund:'):
            try:
                intent_id = UUID(str(event['merchant_note']).split(':', 1)[1])
                intent = db.get(PaymentRefund, intent_id)
                recovery_reference = reference
            except ValueError:
                pass
        if intent is None:
            return {'status': 'unmatched_refund'}
        reconcile_refund(db, intent.id, db.get(User, intent.requested_by_id), provider,
                         provider_reference=recovery_reference)
        return {'status': 'processed'}
    if provider.name == "paystack" and event.get("event") != "charge.success":
        return {"status": "ignored"}
    reference = str(event.get("provider_reference", ""))
    payment = db.query(Payment).filter_by(provider=provider.name, provider_reference=reference).one_or_none()
    if payment is None:
        raise HTTPException(status_code=404, detail="Payment not found")
    apply_successful_payment(db, payment, provider)
    return {"status": "processed"}
