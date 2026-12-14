"""Decides whether one candidate earns a row in the forensic search index.

A LATCHED track re-verifies every identity_latch_reverify_sec. Each re-check
appended an appearance row, so a person standing in view of one camera all day
left ~7,200 rows that all say the same thing: same person, same camera, seconds
apart. A search then pays to fetch, body-fuse, rank and cluster all of them back
down to the one stay they describe.

What a search actually needs from a stay is when it started, when it ended, and
the best crop in it. That is what the rules here keep:

  * the track's FIRST record — always, so no stay is ever missing its start;
  * a record whose crop beats the best one already indexed by
    appearance_quality_jump — so the stay's cover keeps improving;
  * one record every appearance_min_interval_sec — so a long stay still has
    interior points, and its end is never more than that stale;
  * every record where the track's IDENTITY CHANGED. This one is not about
    describing the stay — it is the audit trail for the latch itself. Throttling
    is irreversible: a row not written cannot be recovered, so if the latch ever
    fixes on the wrong person, the thinner index is also thinner evidence of the
    mistake. The moment a track's identity flips is exactly the record someone
    reviewing that mistake needs, so it is never dropped.

An UNIDENTIFIED track is never throttled. An unknown face is the one someone
searches for later, and its appearance rows are the only trail it leaves.

State lives in Redis, not in the process: the match worker is documented as
stateless and horizontally scaled, so two workers handling the same camera have
to agree on when that track last wrote, and a restart must not let every track
write again at once. The key expires on its own; nothing sweeps it.
"""
from __future__ import annotations

import json
import uuid
from dataclasses import dataclass

from vms_face.config import settings
from vms_face.core.logging import get_logger

log = get_logger(__name__)

# Slack for binary-float subtraction when comparing a quality improvement
# against the configured jump. Far below any real difference in a 0..1 score.
_EPS = 1e-9


@dataclass(frozen=True)
class Decision:
    write: bool
    # Why, for the metric and the debug log: first | quality_jump | interval |
    # identity_changed | unidentified | throttle_off | no_track | throttled
    reason: str


def _key(tenant_id: uuid.UUID, camera_id: uuid.UUID, track_id: str) -> str:
    return f"vms:appearance:lastwrite:{tenant_id}:{camera_id}:{track_id}"


def _ttl_sec() -> int:
    # Twice the interval: long enough that the interval rule can see the last
    # write, short enough that a track id recycled after an orchestrator restart
    # (ids are per-process counters) is treated as the new track it is rather
    # than throttled against a dead track's history. A track quiet for longer
    # than this writes again on its next sighting, which is correct — someone
    # returning after six minutes is a new thing to index.
    return max(2 * int(settings.appearance_min_interval_sec), 60)


async def decide(
    redis,
    *,
    tenant_id: uuid.UUID,
    camera_id: uuid.UUID,
    track_id: str | None,
    quality_score: float | None,
    occurred_at_ts: float,
    identified: bool,
    person_id: object = None,
) -> Decision:
    """Whether to append this candidate to the appearance log.

    `redis` is the existing client (the worker passes the bus's). A Redis
    failure resolves to writing: losing a forensic record is worse than writing
    one too many, so the throttle fails open.
    """
    if not settings.appearance_throttle_enabled:
        return Decision(True, "throttle_off")
    if not identified:
        return Decision(True, "unidentified")
    if not track_id:
        # Nothing to throttle against; a per-track rule needs a track.
        return Decision(True, "no_track")

    try:
        raw = await redis.get(_key(tenant_id, camera_id, track_id))
    except Exception as e:  # noqa: BLE001
        log.debug("appearance throttle read failed; writing", err=str(e))
        return Decision(True, "first")
    if not raw:
        return Decision(True, "first")

    try:
        last = json.loads(raw)
        last_ts = float(last["ts"])
        last_q = last.get("q")
        last_q = float(last_q) if last_q is not None else None
        last_pid = last.get("pid")
    except (ValueError, KeyError, TypeError):
        return Decision(True, "first")

    # The identity on this track changed since its last indexed row. Checked
    # before the quality and interval rules because it does not care about
    # either: whether the crop improved or how long ago the last row was, a
    # track that was person A and is now person B is the one thing a reviewer
    # looking for a mis-latch has to be able to find.
    #
    # Only when BOTH are known. State written before this field existed has no
    # pid, and reading that as "changed" would make every live track write once
    # the moment this deploys.
    if last_pid is not None and person_id is not None and str(person_id) != str(last_pid):
        return Decision(True, "identity_changed")

    # Measured against the best crop ALREADY INDEXED, not the previous one: a
    # quality that bounces 0.50/0.62/0.50/0.62 must not buy a write on every
    # upswing, while a genuinely improving crop still earns one.
    #
    # _EPS because these are binary floats: 0.50 - 0.40 is 0.09999999999999998,
    # so a crop improving by exactly the configured jump failed a bare `>=` and
    # was dropped — the rule's main case, silently not firing.
    if (
        quality_score is not None
        and last_q is not None
        and (quality_score - last_q) >= float(settings.appearance_quality_jump) - _EPS
    ):
        return Decision(True, "quality_jump")

    if (occurred_at_ts - last_ts) >= float(settings.appearance_min_interval_sec):
        return Decision(True, "interval")

    return Decision(False, "throttled")


async def mark_written(
    redis,
    *,
    tenant_id: uuid.UUID,
    camera_id: uuid.UUID,
    track_id: str | None,
    quality_score: float | None,
    occurred_at_ts: float,
    person_id: object = None,
) -> None:
    """Record that this track now has a row in the index.

    Called only after the upsert succeeded, so the stored state describes what
    is actually searchable. `q` keeps the best quality indexed for the track, so
    the quality rule compares against the best cover a search can already find.
    `pid` is the identity that row was written under, so the next candidate can
    tell a re-check of the same person from the latch changing its mind.
    """
    if not settings.appearance_throttle_enabled or not track_id:
        return
    key = _key(tenant_id, camera_id, track_id)
    best_q = quality_score
    try:
        raw = await redis.get(key)
        if raw:
            prev = json.loads(raw).get("q")
            if prev is not None and (best_q is None or float(prev) > best_q):
                best_q = float(prev)
    except Exception:  # noqa: BLE001
        pass  # no previous best to keep; the new one stands
    state: dict = {"ts": occurred_at_ts, "q": best_q}
    if person_id is not None:
        state["pid"] = str(person_id)
    try:
        await redis.set(key, json.dumps(state), ex=_ttl_sec())
    except Exception as e:  # noqa: BLE001
        # The next candidate reads no state and writes. One extra row, not a
        # lost one.
        log.debug("appearance throttle write failed", err=str(e))
