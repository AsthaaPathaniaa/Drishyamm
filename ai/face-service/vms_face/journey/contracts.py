"""Pydantic REST/wire shapes for the journey module.

Ported from the former person-tracker `schemas.py` (the contract the SPA already
speaks) plus journey-platform's `Journey`/`JourneyStop` response. Kept in one file
so the API surface is obvious at a glance. These are REST DTOs — distinct from the
SQLAlchemy ORM `DetectionEvent`/`Journey` in vms_face.domain.models (different layer,
same concepts)."""
from __future__ import annotations

import datetime as dt
import uuid
from enum import Enum
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


# ─── search ──────────────────────────────────────────────────────────────
class QueryCreateResponse(BaseModel):
    """A photo processed once, ready to be searched with repeatedly."""
    query_id: uuid.UUID
    query_face_quality: float | None        # SCRFD/ArcFace det_score on the photo
    expires_in_sec: int
    body_ready: bool = False                # body signals cached too, so fusion
                                            # works on a query_id search


class SearchRequest(BaseModel):
    window_start: dt.datetime | None = None
    window_end: dt.datetime | None = None
    min_similarity: float | None = Field(default=None, ge=0.0, le=1.0)
    camera_ids: list[uuid.UUID] = Field(default_factory=list)


class Candidate(BaseModel):
    """One raw match returned by Qdrant before clustering."""
    appearance_id: uuid.UUID
    camera_id: uuid.UUID
    camera_code: str | None = None
    camera_name: str | None = None          # human label ("office 13 - Camera 03")
    event_id: uuid.UUID | None = None       # → detection_events row (snapshot source)
    track_id: str | None = None
    occurred_at: dt.datetime                # when the camera saw it
    # When the record reached the searchable index. Later than occurred_at by
    # however long the pipeline took; None on records written before this was
    # logged, which is why the UI treats absent as "no delay to report" rather
    # than as zero delay.
    saved_at: dt.datetime | None = None
    similarity: float = Field(ge=0.0, le=1.0)
    # How good the crop is, as the pipeline scored it. Carried so a stay can
    # pick a cover that is both a strong match AND legible: the highest-scoring
    # match is often a tiny or motion-blurred face that happens to embed well.
    # None on records written before it was indexed.
    quality_score: float | None = None
    snapshot_uri: str | None = None
    # Fusion breakdown (P1b). face is always present; body when available.
    face_similarity: float | None = None
    body_similarity: float | None = None


class SearchResponse(BaseModel):
    query_face_quality: float | None       # SCRFD/ArcFace det_score on the uploaded photo
    candidates: list[Candidate]
    window_start: dt.datetime
    window_end: dt.datetime
    total_matched: int
    body_used: bool = False                # whether body fusion contributed (P1b)


# ─── sightings ───────────────────────────────────────────────────────────
class Sighting(BaseModel):
    """A cluster of consecutive candidates on the same camera."""
    sighting_id: uuid.UUID
    camera_id: uuid.UUID
    camera_code: str | None = None
    camera_name: str | None = None
    started_at: dt.datetime
    ended_at: dt.datetime
    # When the record that opens this stay became searchable. Paired with
    # started_at, which is the time the card shows as "captured", so the two
    # describe the same record rather than two different ones.
    saved_at: dt.datetime | None = None
    best_snapshot_uri: str | None = None
    best_similarity: float
    candidate_count: int
    location: dict[str, float] | None = None   # {"lat": ..., "lng": ...} when configured


class Block(Sighting):
    """A Sighting with what a UI needs to draw it without the raw records.

    Subclasses Sighting rather than replacing it so a block can be handed
    straight back to POST /journey/stitch, which takes `list[Sighting]`.

    The browser used to build these itself from the full candidate list. It can
    only count breaks and pick first/last frames for the candidates that
    actually reached it, so a capped search quietly produced a block whose
    numbers described the sample rather than the stay. Counted here, they
    describe the stay.
    """
    first_snapshot_uri: str | None = None   # earliest frame of the stay
    last_snapshot_uri: str | None = None    # latest frame of the stay
    # Gaps inside the stay wider than the break gap: the person stood out of
    # view, or the camera lost them, without the stay ending.
    breaks: int = 0


class SearchBlocksResponse(BaseModel):
    """Response for POST /journey/search with group=true.

    Deliberately a separate model from SearchResponse: the ungrouped response is
    a contract the SPA's live mode already speaks, and adding fields to it (or
    making `candidates` mean something new) would change that path. A caller
    that does not ask for grouping gets SearchResponse, unchanged.

    `candidates` holds the raw records of the blocks ON THIS PAGE only, and is
    additionally capped at journey_search_max_wire_candidates and sampled across
    time, so the frame-by-frame drawer still works while the reply stays inside
    the gateway's size ceiling. `blocks` is never capped: the stays have to
    describe the whole window or the page would claim a day the person was not
    seen on.
    """
    query_face_quality: float | None
    blocks: list[Block]
    candidates: list[Candidate]
    window_start: dt.datetime
    window_end: dt.datetime
    total_matched: int                     # raw records fetched across the window
    total_blocks: int                      # blocks in the whole window, not this page
    page: int                              # 1-based
    page_size: int
    capped: bool                           # a hard limit cut the window short
    # The raw record list was sampled down to fit the wire. Separate from
    # `capped` because they mean different things to an investigator: `capped`
    # says the window was not fully walked and a stay may be missing, while this
    # says every stay is here and only the frame-level rows behind them were
    # thinned. Conflating the two would have the page warn about a missing day
    # when nothing is missing.
    candidates_trimmed: bool = False
    body_used: bool = False
    gap_sec: int                           # the gap the blocks were grouped on
    # The gap this response's `breaks` counts were taken at. Sent because the
    # browser used to keep its own hand-typed copy of this number: retune the
    # service and the two silently disagree, so one stay reports "0 breaks" in
    # a block the server grouped and "2 breaks" in the browser's own count of
    # the same records. A number the client needs travels with the data.
    break_gap_sec: int


class ClusterRequest(BaseModel):
    candidates: list[Candidate]
    window_sec: int | None = None


class ClusterResponse(BaseModel):
    sightings: list[Sighting]


# ─── stitch jobs (P1d) ───────────────────────────────────────────────────
class JobStatus(str, Enum):
    queued    = "queued"
    rendering = "rendering"
    done      = "done"
    failed    = "failed"


class StitchRequest(BaseModel):
    sightings: list[Sighting]
    include_overlays: bool = True
    include_intro_card: bool = True
    person_id: uuid.UUID | None = None      # link the rendered journey to a global person


class JobCreateResponse(BaseModel):
    job_id: uuid.UUID
    status: JobStatus
    poll_url: str


class JobStatusResponse(BaseModel):
    # Built via JobStatusResponse(**job) where `job` also holds the raw `request`
    # JSON (tenant_id/created_by). extra="ignore" guarantees those sensitive keys
    # are dropped from the API response — keep this explicit, do not return `job` raw.
    model_config = ConfigDict(extra="ignore")

    job_id: uuid.UUID
    status: JobStatus
    progress: float = Field(ge=0.0, le=1.0)
    message: str | None = None
    video_url: str | None = None
    report_url: str | None = None
    map_url: str | None = None
    failed_reason: str | None = None
    created_at: dt.datetime
    updated_at: dt.datetime


# ─── journey (persisted reconstruction, P1c) ─────────────────────────────
class JourneyStop(BaseModel):
    seq: int
    camera_id: uuid.UUID
    camera_code: str | None = None
    location_name: str | None = None
    lat: float | None = None
    lng: float | None = None
    started_at: dt.datetime
    ended_at: dt.datetime
    confidence: float
    snapshot_uri: str | None = None
    detection_count: int = 0


class Journey(BaseModel):
    journey_id: uuid.UUID
    person_id: uuid.UUID | None = None
    is_unknown: bool = True
    display_name: str | None = None
    mode: str = "forensic"
    first_seen_at: dt.datetime | None = None
    last_seen_at: dt.datetime | None = None
    cameras_count: int = 0
    confidence: float | None = None
    stops: list[JourneyStop] = Field(default_factory=list)
    path: list[list[float]] = Field(default_factory=list)   # [[lat,lng],...]
    video_url: str | None = None
    report_url: str | None = None
    status: str = "building"


# ─── shared error envelope ───────────────────────────────────────────────
class ApiError(BaseModel):
    error: str
    detail: Any | None = None
