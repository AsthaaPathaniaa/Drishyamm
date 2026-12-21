from __future__ import annotations

from enum import StrEnum


class CameraStatus(StrEnum):
    OFFLINE = "offline"
    ONLINE = "online"
    ERROR = "error"
    PAUSED = "paused"


class PersonRole(StrEnum):
    """Who someone is. Not what we think of them.

    BLACKLIST is kept only so rows and payloads written before watch levels
    existed still parse. Nothing creates it any more: being watched is
    WatchLevel, which is a separate field, so a person can be STAFF and
    watchlisted at the same time. Before this split, flagging a member of
    staff meant overwriting their category and losing it.
    """

    STUDENT = "student"
    STAFF = "staff"
    FACULTY = "faculty"
    SECURITY = "security"
    VISITOR = "visitor"
    BLACKLIST = "blacklist"   # legacy; migrated to WatchLevel.BLACKLIST
    UNKNOWN = "unknown"


class WatchLevel(StrEnum):
    """How hard the system reacts when this person is recognised.

    NONE is the default and the overwhelming majority: being enrolled is not
    being watched. A level above NONE turns a sighting into an alert, and
    decides how loud that alert is.
    """

    NONE = "none"
    WATCHLIST = "watchlist"
    BLACKLIST = "blacklist"


def raises_alert(level: "WatchLevel | str | None") -> bool:
    """True when seeing this person should alert rather than just be recorded.

    Deliberately strict about the default: anything unreadable counts as NONE.
    A person record always has a level (the column is NOT NULL), so an
    unreadable one means a bug, and the safe failure for a *recognition* is a
    quiet record rather than an alarm nobody can explain. The opposite default
    applies once an alert exists -- see watch_severity.
    """
    if level is None:
        return False
    try:
        return WatchLevel(str(level)) is not WatchLevel.NONE
    except ValueError:
        return False


def alert_watch_level(level: "WatchLevel | str | None") -> WatchLevel:
    """The level an alert that ALREADY EXISTS should be read as.

    The default is the opposite of raises_alert's, on purpose. By the time this
    is asked, something has already decided this sighting was worth alerting
    on, so the question is no longer "alarm or not" but "how loud".

    Missing, unreadable, or NONE all come back as BLACKLIST. Alerts raised
    before watch levels existed carry no level at all, and every one of those
    was a blacklist hit; an alert raised through the legacy role carries the
    level NONE for the same reason. Reading either as a warning would quietly
    soften alerts that were critical when they were raised.
    """
    try:
        parsed = WatchLevel(str(level))
    except (ValueError, TypeError):
        return WatchLevel.BLACKLIST
    return WatchLevel.BLACKLIST if parsed is WatchLevel.NONE else parsed


def watch_severity(level: "WatchLevel | str | None") -> str:
    """How loud an alert that has already been raised should be."""
    return "warning" if alert_watch_level(level) is WatchLevel.WATCHLIST else "critical"


class EventKind(StrEnum):
    DETECTION = "detection"     # face seen, no match yet
    MATCH = "match"             # face matched a known person
    UNKNOWN = "unknown"         # face seen, no match found
    ALERT = "alert"             # blacklist / zone violation
    HEALTH = "health"           # camera health change


class QualityReject(StrEnum):
    TOO_SMALL = "too_small"
    LOW_DET_SCORE = "low_det_score"
    BLURRY = "blurry"
    EXTREME_POSE = "extreme_pose"
    LOW_BRIGHTNESS = "low_brightness"
