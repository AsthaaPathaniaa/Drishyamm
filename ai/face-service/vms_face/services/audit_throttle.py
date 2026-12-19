"""One audit row per distinct search per minute, instead of one per refresh.

The Find a person page re-runs its search every 5 seconds so sightings stay
fresh. Every one of those re-runs wrote an audit row: 720 an hour for a single
page nobody is touching, and more for a paged list, because keeping a long list
loaded means re-reading each of its pages on the same tick. A week of one
forgotten tab on a wall display is well over a hundred thousand rows saying the
same thing.

That is not a storage problem, it is an EVIDENCE problem. An audit log is read
when somebody asks who looked up a person and when. A log in which a genuine
lookup is one row among a hundred thousand identical ones cannot answer that,
and the deletion policy that eventually trims it takes the real rows out with
the noise.

So a search earns a row the first time this user runs it, and then not again
for audit_search_dedupe_sec. The window is per (user, tenant, search), so a
DIFFERENT search by the same person — the thing an investigator is actually
looking for — always writes its own row immediately.

PAGING IS NOT PART OF THE SEARCH. `limit` and `offset` are deliberately left
out of the identity below: a list of 120 people is three requests on every
refresh tick, and counting the page number as part of the search would put the
idle page back to three rows a minute instead of one. Asking for more of the
same answer is the same question.

If Redis cannot answer, the row IS written. A duplicate audit row costs
nothing; a missing one is a real search that left no trace, and no later
inspection can tell it apart from a search that never happened.

State lives in Redis rather than in the process because the API is horizontally
scaled: two workers serving the same browser's refreshes have to share one
window, and a restart must not let every open page write again at once. The key
expires on its own; nothing sweeps it.
"""
from __future__ import annotations

import hashlib
import json
import uuid
from typing import Any

from vms_face.config import settings
from vms_face.core.logging import get_logger

log = get_logger(__name__)

_KEY_PREFIX = "vms:audit:search:"


def _fingerprint(params: dict[str, Any] | None) -> str:
    """A stable, short, non-reversible id for one set of search parameters.

    Hashed rather than embedded: `q` is somebody's name, and a Redis key is
    visible to anyone who can run KEYS on the instance — including, in a
    deployment that shares one Redis, people with no business knowing who is
    being searched for. The hash answers "is this the same search?", which is
    the only question this module asks, and nothing else.

    `sort_keys` so that two identical searches whose dicts were built in a
    different order are one search, and `default=str` so a UUID or an enum
    does not raise on the way in.
    """
    blob = json.dumps(params or {}, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:32]


def dedupe_key(*, actor: str, tenant_id: uuid.UUID | None, action: str, params: dict[str, Any] | None) -> str:
    """The window this search shares. Per user AND per tenant: the same
    operator id in two organisations is two different people asking."""
    return f"{_KEY_PREFIX}{action}:{tenant_id or '-'}:{actor}:{_fingerprint(params)}"


async def should_record(
    redis,
    *,
    actor: str,
    tenant_id: uuid.UUID | None,
    action: str,
    params: dict[str, Any] | None = None,
) -> bool:
    """Does this search earn an audit row now?

    True the first time it is seen in the window, and on any Redis trouble.
    False only when Redis positively says an identical search by this user was
    already recorded inside audit_search_dedupe_sec.

    `redis` is the existing client (routes pass the bus's).
    """
    ttl = int(getattr(settings, "audit_search_dedupe_sec", 60) or 0)
    # A window of zero or less switches the throttle off, so an operator who
    # wants every read logged can have that without a code change.
    if ttl <= 0:
        return True
    if redis is None:
        return True

    key = dedupe_key(actor=actor, tenant_id=tenant_id, action=action, params=params)
    try:
        # SET NX EX is one round trip and is atomic, so two workers handling
        # two refreshes of the same page at the same moment cannot both decide
        # they are first. A GET-then-SET here would let exactly that through.
        claimed = await redis.set(key, "1", nx=True, ex=ttl)
    except Exception as e:  # noqa: BLE001
        # Fail OPEN. See the module docstring: a duplicate row is noise, a
        # missing row is a search nobody can prove happened.
        log.debug("audit dedupe unavailable; recording", err=str(e), action=action)
        return True

    # redis-py returns True when it set the key and None when NX refused it.
    # Anything unexpected is treated as "record", for the same reason as above.
    if claimed is None or claimed is False:
        return False
    return True
