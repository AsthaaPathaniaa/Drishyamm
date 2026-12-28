"""When two detections of one person are the same STOP, and when they are two.

`GET /journey/map` returns a route: a handful of places a person was, in order,
each with a first time, a last time and how long they were there. What the
database holds is one `DetectionEvent` per recognised frame -- a person who
stands in a doorway for twenty-six minutes leaves 139 of them, and chapter 1's
appearance throttle does not thin these: it governs the forensic search index,
and `workers/match_worker.py` writes the DetectionEvent BEFORE that decision is
taken ("The DetectionEvent above and the verdict published earlier are NOT
affected -- only this write is").

So something has to turn a list of frames into a list of stops. The route has
always done that, by one rule: consecutive events from the same camera are one
stop. This module is that rule with the three things it was missing.

── 1. A gap ends a stop ───────────────────────────────────────────────────

The old rule had no clock in it. Same camera meant same stop, however long
the person had been gone, so a guard who passes the loading-bay camera at
09:00 and again at 17:00 -- and is seen nowhere else, which is ordinary on an
estate with one AI camera -- came back as ONE stop, 09:00 to 17:00, "dwell 8
hours". The route drew one visit, the duration was a measurement of nothing,
and there was no way to tell it from a person who really had stood there all
day.

A gap wider than `STOP_GAP_SEC` now ends the stop. 300 seconds, which is the
same number the day view groups a past search on (`PRESENCE_GAP_SEC` in the
browser's presence-model.js) and the same default `/journey/search` sends --
so a person's stays and their route are cut in the same places, and an
operator reading the two screens side by side sees one answer.

── 2. An alert is never merged away ───────────────────────────────────────

An alert event inside a run used to be absorbed: the run stayed one stop and
the stop's `type` flipped to "alert". A twenty-minute stop then said "Needs
review" with no way to see WHEN inside those twenty minutes the alert was, and
if a second alert followed it there was still one stop. The thing the operator
opened the page for was the thing the grouping dissolved.

Every alert is its own stop here, of exactly one event, with its own
timestamp. The run before it and the run after it stay separate, which is also
the truthful shape: something happened between them.

── 3. The picture is the best one, not the last one ───────────────────────

The run's snapshot used to be whichever event with a snapshot came LAST. The
last frame of a stay is frequently the person walking out of shot. `cover()`
ranks the same way `journey/cluster.py` does for a search stay -- quality
times similarity, because the strongest MATCH in a stay is often a small or
blurred face that embedded well, and that is the right answer to "is this
them?" and the wrong picture to put in front of someone who has to recognise
them by eye.

── What this module is not ────────────────────────────────────────────────

Pure: no FastAPI, no SQLAlchemy, no settings import, so it runs under plain
`python -m unittest` on any machine -- which is the only reason it has tests
at all outside the container. It knows nothing about camera names, areas,
notes or map coordinates; the route keeps all of that. It takes event dicts as
`_event_row` builds them and hands back lists of them.
"""
from __future__ import annotations

import datetime as dt
from typing import Any

# A gap wider than this ends a stop. The browser's PRESENCE_GAP_SEC and
# /journey/search's default gap_sec are the same 300, deliberately: three
# screens that cut one person's day in three different places are three
# answers to one question.
STOP_GAP_SEC = 300

# A gap wider than this, INSIDE a stop, is a break: the person stood still out
# of the camera's reach, or turned away, long enough to be worth counting.
# Mirrors the browser's BREAK_GAP_SEC and journey_block_break_gap_sec.
#
# Only a gap narrower than STOP_GAP_SEC can ever be a break -- a wider one ends
# the stop instead -- so a break gap at or above the stop gap can never be
# reached. settings.config_notes() says so at boot rather than correcting it.
BREAK_GAP_SEC = 60

# The `kind` of an event that needs a person to look at it. Matches
# domain.enums.EventKind.ALERT.value, which this module does not import: that
# module pulls in the whole domain package and this one must stay loadable on
# its own.
ALERT_KIND = "alert"


def _when(event: Any) -> dt.datetime | None:
    value = (event or {}).get("occurred_at") if isinstance(event, dict) else None
    return value if isinstance(value, dt.datetime) else None


def _gap_sec(earlier: Any, later: Any) -> float | None:
    """Seconds between two events, or None when either has no usable time.

    None means "do not split here": an event with no timestamp is a broken row,
    and breaking the route into fragments around it would turn one bad record
    into a journey that looks like several.
    """
    a, b = _when(earlier), _when(later)
    if a is None or b is None:
        return None
    return (b - a).total_seconds()


def is_alert(event: Any, *, alert_kind: str = ALERT_KIND) -> bool:
    return isinstance(event, dict) and event.get("kind") == alert_kind


def split_runs(
    events: list[dict[str, Any]],
    *,
    gap_sec: int | float = STOP_GAP_SEC,
    alert_kind: str = ALERT_KIND,
) -> list[list[dict[str, Any]]]:
    """Events, in time order, cut into the runs that become stops.

    Three reasons to start a new run, checked in this order:

      the camera changed       -- the person moved, which is the whole point
      either side is an ALERT  -- an alert is always a stop of its own
      the gap is too wide      -- they left and came back

    EXPECTS CHRONOLOGICAL ORDER, which the route guarantees with
    `_oldest_first()`: the cap reads newest-first and the route turns the
    survivors around before anything groups them. Out-of-order input produces a
    negative gap, which is never wider than the threshold, so the events merge
    -- the same thing the old rule did, rather than a new failure mode.

    A `gap_sec` of 0 or less puts every event in its own run. That is a
    self-defeating setting rather than an invalid one, and it is used exactly
    as configured; nothing here quietly raises it.
    """
    runs: list[list[dict[str, Any]]] = []
    for event in events or []:
        if not isinstance(event, dict):
            continue
        current = runs[-1] if runs else None
        if current is None:
            runs.append([event])
            continue

        previous = current[-1]
        gap = _gap_sec(previous, event)
        starts_new = (
            previous.get("camera_id") != event.get("camera_id")
            or is_alert(event, alert_kind=alert_kind)
            or is_alert(previous, alert_kind=alert_kind)
            or (gap is not None and gap > gap_sec)
        )
        if starts_new:
            runs.append([event])
        else:
            current.append(event)
    return runs


def count_breaks(run: list[dict[str, Any]], *, break_gap_sec: int | float = BREAK_GAP_SEC) -> int:
    """Quiet stretches inside one stop, wider than the break gap.

    Counts the GAPS between consecutive events, so N breaks means N quiet
    stretches -- not N+1 and not the number of events. The same arithmetic as
    `cluster.count_breaks` and the browser's `countBreaks`, so a stop, a search
    stay and a browser-grouped block never report three different numbers for
    the same minutes.

    Returned by the route so the browser does not have to recount: the journey
    map never receives the raw events behind a stop, and on a capped journey it
    could not count them even if it did.
    """
    times = sorted(t for t in (_when(e) for e in run or []) if t is not None)
    return sum(1 for a, b in zip(times, times[1:]) if (b - a).total_seconds() > break_gap_sec)


def _scored(value: Any) -> float | None:
    try:
        return None if value is None else float(value)
    except (TypeError, ValueError):
        return None


def cover(run: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The event whose picture represents the stop, or None if none has one.

    Only events that actually carry a snapshot are candidates: choosing the
    best-scoring event and then finding it has no crop would leave the stop
    with no picture at all, where the old last-one-wins rule would at least
    have shown something.

    The ladder, and why it has rungs rather than one formula. Scores are
    nullable on this table -- rows written before quality scoring was indexed
    have neither, and an alert may carry no similarity -- and multiplying by a
    missing factor read as zero would rank a fully-scored crop below an
    unscored one at the first null.

      both known on some event  rank by quality x similarity, which is
                                cluster.py's rule for a search stay
      only similarity known     rank by similarity, so rows written before
                                quality scoring keep exactly the cover they had
      only quality known        rank by quality
      nothing scored            the LAST one, which is what this route did for
                                every stop before scores were consulted at all

    Ties break on the later event, so an unscored run keeps the picture it
    used to have and the choice is deterministic either way.
    """
    shots = [e for e in run or [] if isinstance(e, dict) and str(e.get("snapshot_uri") or "").strip()]
    if not shots:
        return None

    has_quality = any(_scored(e.get("quality_score")) is not None for e in shots)
    has_similarity = any(_scored(e.get("similarity")) is not None for e in shots)
    if not has_quality and not has_similarity:
        return shots[-1]

    def rank(event: dict[str, Any]) -> float:
        quality = _scored(event.get("quality_score"))
        similarity = _scored(event.get("similarity"))
        if has_quality and has_similarity:
            return (quality or 0.0) * (similarity or 0.0)
        return (similarity if has_similarity else quality) or 0.0

    best = shots[0]
    best_rank = rank(best)
    for event in shots[1:]:
        value = rank(event)
        if value >= best_rank:
            best, best_rank = event, value
    return best


def best_snapshot(run: list[dict[str, Any]]) -> str | None:
    """`cover()`'s snapshot URI, or None."""
    chosen = cover(run)
    return chosen.get("snapshot_uri") if chosen else None
