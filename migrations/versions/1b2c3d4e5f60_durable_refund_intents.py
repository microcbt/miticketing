"""Durable refund intents; never rewrite historical payment amounts.

Revision ID: 1b2c3d4e5f60
Revises: 0a1b2c3d4e5f
"""
import sqlalchemy as sa
from alembic import op

revision = '1b2c3d4e5f60'
down_revision = '0a1b2c3d4e5f'
branch_labels = None
depends_on = None


def upgrade():
    # TicketStatus is a non-native varchar enum without a database CHECK; the
    # additional REFUND_PENDING value therefore needs no destructive table rebuild.
    op.create_table('payment_refunds',
        sa.Column('id', sa.CHAR(36), primary_key=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('payment_id', sa.CHAR(36), sa.ForeignKey('payments.id', ondelete='RESTRICT'), nullable=False),
        sa.Column('requested_by_id', sa.CHAR(36), sa.ForeignKey('users.id', ondelete='RESTRICT'), nullable=False),
        sa.Column('scope_key', sa.String(48), nullable=False),
        sa.Column('amount', sa.Numeric(12, 2), nullable=False),
        sa.Column('currency', sa.String(3), nullable=False),
        sa.Column('status', sa.String(24), nullable=False),
        sa.Column('provider_reference', sa.String(128)),
        sa.Column('ticket_states', sa.JSON(), nullable=False),
        sa.Column('error_code', sa.String(64)),
        sa.UniqueConstraint('payment_id', 'scope_key', name='uq_payment_refund_scope'),
        sa.CheckConstraint('amount > 0', name='ck_payment_refund_positive'),
    )
    op.create_index('ix_payment_refunds_status', 'payment_refunds', ['status'])


def downgrade():
    connection = op.get_bind()
    if connection.execute(sa.text('SELECT COUNT(*) FROM payment_refunds')).scalar():
        raise RuntimeError('Refund records must be retained; populated downgrade is unsafe')
    op.drop_index('ix_payment_refunds_status', table_name='payment_refunds')
    op.drop_table('payment_refunds')
