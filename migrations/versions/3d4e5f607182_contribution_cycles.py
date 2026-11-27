"""Contribution project caps. Historical contributions remain unassigned."""
import sqlalchemy as sa
from alembic import op

revision = '3d4e5f607182'
down_revision = '2c3d4e5f6071'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('contribution_cycles',
        sa.Column('id', sa.CHAR(36), primary_key=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('community_id', sa.CHAR(36), sa.ForeignKey('communities.id', ondelete='RESTRICT'), nullable=False),
        sa.Column('name', sa.String(160), nullable=False),
        sa.Column('points_cap', sa.Integer(), nullable=False),
        sa.Column('is_active', sa.Boolean(), nullable=False),
        sa.CheckConstraint('points_cap >= 0', name='ck_contribution_cycle_cap'))
    op.create_index('ix_contribution_cycles_community_id', 'contribution_cycles', ['community_id'])
    with op.batch_alter_table('contributions') as batch:
        batch.add_column(sa.Column('submission_key', sa.CHAR(36), nullable=True))
        batch.create_unique_constraint('uq_contribution_submission', ['contributor_id', 'submission_key'])
        batch.add_column(sa.Column('cycle_id', sa.CHAR(36), nullable=True))
        batch.create_foreign_key('fk_contribution_cycle', 'contribution_cycles', ['cycle_id'], ['id'], ondelete='RESTRICT')
        batch.create_index('ix_contributions_cycle_id', ['cycle_id'])
    with op.batch_alter_table('activities') as batch:
        batch.add_column(sa.Column('submission_key', sa.CHAR(36), nullable=True))
        batch.create_unique_constraint('uq_activity_submission', ['user_id', 'submission_key'])


def downgrade():
    if op.get_bind().execute(sa.text('SELECT COUNT(*) FROM contribution_cycles')).scalar():
        raise RuntimeError('Contribution cycle records must be retained')
    for table in ('contributions', 'activities'):
        if op.get_bind().execute(sa.text(
                f'SELECT COUNT(*) FROM {table} WHERE submission_key IS NOT NULL')).scalar():
            raise RuntimeError('Submission idempotency records must be retained')
    with op.batch_alter_table('contributions') as batch:
        batch.drop_constraint('uq_contribution_submission', type_='unique')
        batch.drop_column('submission_key')
        batch.drop_index('ix_contributions_cycle_id')
        batch.drop_constraint('fk_contribution_cycle', type_='foreignkey')
        batch.drop_column('cycle_id')
    with op.batch_alter_table('activities') as batch:
        batch.drop_constraint('uq_activity_submission', type_='unique')
        batch.drop_column('submission_key')
    op.drop_index('ix_contribution_cycles_community_id', table_name='contribution_cycles')
    op.drop_table('contribution_cycles')
