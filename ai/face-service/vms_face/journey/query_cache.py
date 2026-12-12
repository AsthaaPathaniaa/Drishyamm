"""Cache for one search's query photo, keyed by an opaque query_id.

Live tracking re-runs the same search every few seconds. Each poll used to
re-upload the photo and redo all of the per-photo work — SCRFD detect, ArcFace
embed, clothing colour, the OSNet body vector — to reach the identical vector it
reached a moment earlier. Done once at POST /journey/query and cached, a poll
carries a query_id instead of a JPEG.

Plain redis, like journey.stitch_jobs: RedisBus is stream-only and has no
expiring-key semantics. The tenant is part of the key, so another tenant's
query_id does not resolve here even if it leaks — the lookup cannot return a
vector belonging to someone else.

The cached value is derived data about an uploaded photo, not the photo: a face
embedding, its detection score and bbox, and the body signals. It expires on its
own (journey_query_ttl_sec); nothing else has to clean it up.
"""
from __future__ import annotations

import datetime as dt
import json
import uuid
from typing import Any

import redis.asyncio as aioredis

from vms_face.config import settings
from vms_face.core.logging import get_logger

log = get_logger(__name__)


class CacheUnavailable(RuntimeError):
    """Redis could not be written, so no query_id can be promised.

    Separate from "that id is gone": an expired id means re-upload the photo,
    while this means the optimisation itself is off right now. The caller
    turns it into a 503 so the browser stops asking for ids and goes back to
    sending the photo per poll. Search never needed Redis before this cache
    existed, and a blip in an optimisation must not take live tracking down
    with it.
    """

_async: aioredis.Redis | None = None


def _get_async() -> aioredis.Redis:
    global _async
    if _async is None:
        _async = aioredis.from_url(settings.redis_url, decode_responses=True)
    return _async


def _key(tenant_id: uuid.UUID, query_id: uuid.UUID | str) -> str:
    return f"vms:journey:query:{tenant_id}:{query_id}"


def ttl_sec() -> int:
    return int(getattr(settings, "journey_query_ttl_sec", 1800))


async def put(
    *,
    tenant_id: uuid.UUID,
    embedding: list[float],
    det_score: float | None,
    bbox: list[float] | None,
    body_attrs: dict[str, Any] | None = None,
    body_vec: list[float] | None = None,
) -> uuid.UUID:
    """Cache one query's derived signals; returns the id a search quotes back."""
    query_id = uuid.uuid4()
    value = {
        "embedding": list(embedding),
        "det_score": det_score,
        "bbox": list(bbox) if bbox is not None else None,
        "body_attrs": body_attrs or {},
        "body_vec": list(body_vec) if body_vec else None,
        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
    }
    try:
        await _get_async().set(_key(tenant_id, query_id), json.dumps(value), ex=ttl_sec())
    except Exception as e:  # noqa: BLE001 — any Redis failure, not a chosen few
        log.warning("journey query cache write failed; caching off", err=str(e))
        raise CacheUnavailable(str(e)) from e
    return query_id


async def get(*, tenant_id: uuid.UUID, query_id: uuid.UUID | str) -> dict[str, Any] | None:
    """The cached query, or None when it has expired or never existed.

    One answer for both, deliberately: the caller's move is the same either way
    (upload the photo again), and telling an unknown id apart from an expired one
    would say whether some other query_id exists.
    """
    try:
        raw = await _get_async().get(_key(tenant_id, query_id))
    except Exception as e:                      # a Redis blip is not a 500 here
        log.warning("query cache read failed", err=str(e))
        return None
    if not raw:
        return None
    try:
        value = json.loads(raw)
    except ValueError:
        log.warning("query cache held unreadable json", query_id=str(query_id))
        return None
    if not isinstance(value, dict) or not value.get("embedding"):
        return None
    return value
