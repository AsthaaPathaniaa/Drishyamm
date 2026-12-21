"""watch level, watch note and the Security category

Splits "who someone is" from "how hard we react when we see them".

Until now a person's single `role` did both jobs: the only way to make the
system alarm on somebody was to set their role to 'blacklist', which
overwrote their real category. A watchlisted member of staff stopped being
staff. There was also only one loudness -- every alert was critical -- so a
person you merely wanted to keep an eye on raised the same alarm as a person
banned from the site.

This migration adds `watch_level` beside `role` and moves everyone who was
flagged the old way onto it, giving them back the only category we can honestly
infer: 'unknown'. Their real category is now something an operator can set
without disarming the alert.

The note that comes with a level is deliberately mandatory in the API but
nullable here, because the rows this migration creates have no reason recorded
-- nobody ever wrote one down. They get a note that says exactly that, rather
than a blank that reads as "no reason needed".

Revision ID: 0010_watch_level
Revises: 0009_investigate_speech
Create Date: 2026-12-18
"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import ENUM

revision: str = "0010_watch_level"
down_revision: Union[str, None] = "0009_investigate_speech"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


watch_level_enum = ENUM(
    "none", "watchlist", "blacklist",
    name="watch_level",
    create_type=False,
)

# What a row migrated off role='blacklist' gets as its reason. It is a
# sentence, not an empty string, because an operator opening one of these
# months from now should be told that no reason was ever recorded -- not shown
# a blank box that looks like someone chose to leave it empty.
MIGRATED_NOTE = "Migrated: no reason recorded"


def upgrade() -> None:
    watch_level_enum.create(op.get_bind(), checkfirst=True)

    # Postgres 12 and later allow this inside a transaction, as long as the new
    # value is not USED in the same transaction. Nothing below writes
    # 'security' -- the data move sets role='unknown' -- so this is safe here.
    op.execute("ALTER TYPE person_role ADD VALUE IF NOT EXISTS 'security'")

    op.add_column(
        "persons",
        sa.Column(
            "watch_level",
            watch_level_enum,
            nullable=False,
            server_default="none",
        ),
    )
    op.add_column("persons", sa.Column("watch_note", sa.Text(), nullable=True))
    op.add_column("persons", sa.Column("watch_set_by", sa.String(length=128), nullable=True))
    op.add_column("persons", sa.Column("watch_set_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("persons", sa.Column("name_changed_at", sa.DateTime(timezone=True), nullable=True))

    # Everyone who was flagged the old way keeps being flagged, at the same
    # loudness, and gets their category back as 'unknown'. watch_set_by and
    # watch_set_at stay NULL on purpose: we do not know who did this or when,
    # and inventing an answer would be worse than admitting it.
    op.execute(
        sa.text(
            """
            UPDATE persons
               SET watch_level = 'blacklist',
                   watch_note  = :note,
                   role        = 'unknown'
             WHERE role = 'blacklist'
            """
        ).bindparams(note=MIGRATED_NOTE)
    )


def downgrade() -> None:
    # Put the flagged people back on the old role FIRST, while the column that
    # records them still exists. Dropping the column first would silently
    # disarm every blacklisted person in the database.
    op.execute(
        """
        UPDATE persons
           SET role = 'blacklist'
         WHERE watch_level = 'blacklist'
        """
    )

    op.drop_column("persons", "name_changed_at")
    op.drop_column("persons", "watch_set_at")
    op.drop_column("persons", "watch_set_by")
    op.drop_column("persons", "watch_note")
    op.drop_column("persons", "watch_level")

    watch_level_enum.drop(op.get_bind(), checkfirst=True)

    # 'security' cannot be taken out of person_role: Postgres has no
    # DROP VALUE. Anyone already saved as Security would have no category to
    # fall back to, so the value is left in place. It is inert on the old code,
    # which never writes it.
