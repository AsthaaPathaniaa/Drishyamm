"""What a person may arrive as: category, watch level, and the reason for it.

Enrolment happens through three different doors -- one photo from the add
form (`POST /upload`), a folder of photos from a ZIP (`POST /upload-dataset`),
and the edit screen (`PATCH /persons/{id}`). Before this file, only the edit
screen knew the rules, so a person could be created through the other two with
no category at all, and the category picked in the bulk form was recorded
beside the archive in S3 and then thrown away.

Kept free of FastAPI and of the database on purpose: "is this a category we
accept?" and "does this level oblige someone to write down why?" are the
questions a reviewer asks about, and they must be answerable in a test that
starts in milliseconds rather than one that needs Postgres.

The sentences raised here are shown to the operator, so they say what to do
rather than naming a field.
"""
from __future__ import annotations

from vms_face.domain.enums import PersonRole, WatchLevel

# The note a watch level obliges. Worded identically to PATCH /persons/{id}
# (api/routes/persons.py) -- the same refusal must not read differently
# depending on which screen provoked it.
NOTE_REQUIRED_MESSAGE = (
    "a reason is required when putting someone on the watchlist or blacklist"
)

# What an operator may file someone as. `blacklist` is absent: it used to be a
# category, so flagging a member of staff erased the fact that they were
# staff. Migration 0010 moved it onto its own watch level and nothing creates
# it as a category again -- accepting it here would quietly reopen the defect
# the split exists to close.
CREATABLE_ROLES = tuple(
    role for role in PersonRole if role is not PersonRole.BLACKLIST
)


def parse_role(value: str | None) -> PersonRole | None:
    """The category a new person is filed under, or None to leave the default.

    None and "" both mean "not sent". An unknown value is refused rather than
    silently defaulted: a form that posts `role=staf` and gets back a person
    filed as `unknown` looks like it worked, and the mistake is only found
    months later by whoever searches for staff and does not find them.
    """
    text = (value or "").strip().lower()
    if not text:
        return None
    try:
        role = PersonRole(text)
    except ValueError:
        allowed = ", ".join(r.value for r in CREATABLE_ROLES)
        raise ValueError(f"unknown category '{text}' -- expected one of: {allowed}") from None
    if role is PersonRole.BLACKLIST:
        raise ValueError(
            "'blacklist' is not a category any more -- set a watch level instead, "
            "so the person keeps the category they actually belong to"
        )
    return role


def parse_watch_level(value: str | None) -> WatchLevel | None:
    """How hard the system should react to this person, or None to leave it.

    Unknown text is refused for the opposite reason to a category: a request
    asking for a level we cannot read must not fall back to NONE, because the
    operator would be looking at a person they believe is flagged and who is
    not. The one default that is safe here is no default.
    """
    text = (value or "").strip().lower()
    if not text:
        return None
    try:
        return WatchLevel(text)
    except ValueError:
        allowed = ", ".join(level.value for level in WatchLevel)
        raise ValueError(f"unknown watch level '{text}' -- expected one of: {allowed}") from None


def needs_note(level: WatchLevel | None) -> bool:
    """Whether a level obliges someone to write down why."""
    return level is not None and WatchLevel(level) is not WatchLevel.NONE


def clean_note(level: WatchLevel | None, note: str | None) -> str | None:
    """The reason to store with this level, refusing a level that has none.

    A flagged person found months later with no note is a person nobody can
    decide about, and the only safe thing to do with them is nothing. Levels
    below the bar carry no note at all: keeping the text beside an un-flagged
    person leaves "seen near the server room" on a record nothing is acting on,
    which reads as an accusation.
    """
    text = (note or "").strip()
    if not needs_note(level):
        return None
    if not text:
        raise ValueError(NOTE_REQUIRED_MESSAGE)
    return text[:2000]
