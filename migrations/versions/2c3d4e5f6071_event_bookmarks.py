"""Private event bookmarks. Existing event and ticket data is untouched."""
import sqlalchemy as sa
from alembic import op

revision = '2c3d4e5f6071'
down_revision = '1b2c3d4e5f60'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('event_bookmarks',
        sa.Column('id', sa.CHAR(36), primary_key=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('user_id', sa.CHAR(36), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('event_id', sa.CHAR(36), sa.ForeignKey('events.id', ondelete='CASCADE'), nullable=False),
        sa.UniqueConstraint('user_id', 'event_id', name='uq_event_bookmark_user_event'))


def downgrade():
    if op.get_bind().execute(sa.text('SELECT COUNT(*) FROM event_bookmarks')).scalar():
        raise RuntimeError('Export saved bookmarks before downgrading a populated table')
    op.drop_table('event_bookmarks')
