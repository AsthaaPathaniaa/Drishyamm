from __future__ import annotations

import asyncio
import datetime as dt
import uuid
from typing import Any

from fastapi import APIRouter, Body, Depends, File, Form, HTTPException, Path, Query, Response, UploadFile, status
from sqlalchemy import func, nullslast, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from vms_face.api.deps import current_tenant_id, db_session, enrollment, operator_id
from vms_face.config import settings
from vms_face.core.exceptions import InferenceError, NotFoundError
from vms_face.core.logging import get_logger
from vms_face.domain.enums import WatchLevel
from vms_face.domain.models import FaceEnrollment, Person


def _aware(value: dt.datetime) -> dt.datetime:
    """Postgres can hand back a naive datetime depending on the driver; a naive
    one compared against an aware now() raises instead of answering, which
    would turn a rename check into a 500."""
    return value if value.tzinfo else value.replace(tzinfo=dt.UTC)


def _loggable(value: Any) -> Any:
    """Make a changed value safe to put in the audit metadata JSON."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, dt.datetime):
        return value.isoformat()
    return getattr(value, "value", str(value))


def _person_or_404(p: Person | None, tenant_id: uuid.UUID) -> Person:
    """Cross-tenant lookups return 404 (same body shape as a real miss) so
    we don't leak the existence of a Person in another tenant."""
    if p is None or p.tenant_id != tenant_id:
        raise HTTPException(404, "person not found")
    return p
from vms_face.domain.schemas import (
    FaceEnrollmentOut,
    PersonCreate,
    PersonOut,
    PersonUpdate,
)
from vms_face.infra.minio_store import get_object_store
from vms_face.infra.qdrant import get_qdrant_appearance, get_qdrant_enrolled
from vms_face.services import audit as audit_log
from vms_face.services.enrollment import EnrollmentService, best_similarity
from vms_face.services.photo_intake import different_person_detail_gallery

router = APIRouter(prefix="/persons", tags=["persons"])
log = get_logger(__name__)


@router.post("", response_model=PersonOut, status_code=status.HTTP_201_CREATED)
async def create_person(
    payload: PersonCreate,
    session: AsyncSession = Depends(db_session),
    tenant_id: uuid.UUID = Depends(current_tenant_id),
) -> PersonOut:
    if payload.tenant_id != tenant_id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "tenant_id does not match token")
    person = Person(
        tenant_id=tenant_id,
        external_id=payload.external_id,
        full_name=payload.full_name,
        role=payload.role,
        metadata_json=payload.metadata,
    )
    session.add(person)
    try:
        await session.commit()
    except IntegrityError as e:
        await session.rollback()
        raise HTTPException(409, "person with that external_id already exists") from e
    await session.refresh(person)
    return PersonOut.model_validate(person)


@router.get("", response_model=list[PersonOut])
async def list_persons(
    q: str | None = Query(None, description="search in full_name"),
    limit: int = Query(50, le=500),
    offset: int = Query(0, ge=0),
    session: AsyncSession = Depends(db_session),
    tenant_id: uuid.UUID = Depends(current_tenant_id),
) -> list[PersonOut]:
    stmt = select(Person).where(Person.tenant_id == tenant_id)
    if q:
        stmt = stmt.where(Person.full_name.ilike(f"%{q}%"))
    stmt = stmt.order_by(Person.created_at.desc()).limit(limit).offset(offset)
    rows = (await session.execute(stmt)).scalars().all()
    return [PersonOut.model_validate(p) for p in rows]


@router.get("/{person_id}", response_model=PersonOut)
async def get_person(
    person_id: uuid.UUID = Path(...),
    session: AsyncSession = Depends(db_session),
    tenant_id: uuid.UUID = Depends(current_tenant_id),
) -> PersonOut:
    p = _person_or_404(await session.get(Person, person_id), tenant_id)
    return PersonOut.model_validate(p)


# Content types we are willing to hand back from the photo route. An
# enrolment crop is written as JPEG by the enrollment service; the rest are
# here for images imported by older paths. Anything else is served as a
# generic download rather than guessed at, so a stored file can never be
# returned as something a browser will execute.
_IMAGE_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}


def _needs_note(level: WatchLevel | None) -> bool:
    """Whether a level obliges someone to write down why."""
    return level is not None and WatchLevel(level) is not WatchLevel.NONE


@router.patch("/{person_id}", response_model=PersonOut)
async def update_person(
    person_id: uuid.UUID,
    payload: PersonUpdate,
    session: AsyncSession = Depends(db_session),
    enroller: EnrollmentService = Depends(enrollment),
    actor: str = Depends(operator_id),
    tenant_id: uuid.UUID = Depends(current_tenant_id),
) -> PersonOut:
    """Edit a person: name, category, employee id, metadata, watch level, note.

    Three rules live here rather than in the model, because each of them needs
    to see the person as they are now:

    1. A watch level needs a reason. Not as paperwork -- a flagged person
       found months later with no note is a person nobody can decide about,
       and the only safe thing to do with them is nothing.
    2. A rename is refused while attendance still identifies people by name
       (409), and rationed once it is allowed (429). Both refusals still save
       every other field, so an operator fixing a category is not blocked by
       a rename they did not ask for.
    3. A new name or category must reach the gallery vectors, or the cameras
       go on announcing the old one.
    """
    person = _person_or_404(await session.get(Person, person_id), tenant_id)

    sent = payload.model_fields_set
    before_level = WatchLevel(person.watch_level or WatchLevel.NONE)
    before_note = person.watch_note

    # ── Rule 1, checked before anything is written ────────────────────────
    # The level that will be in force once this request is applied, against
    # the note that will be in force with it. Asked in that order so that
    # "set the level" and "set the reason" can arrive in the same request,
    # and so that adding a level to a person who already has a reason on file
    # is not refused for the sake of it.
    after_level = WatchLevel(payload.watch_level) if "watch_level" in sent else before_level
    after_note = payload.watch_note if "watch_note" in sent else before_note
    if _needs_note(after_level) and not (after_note or "").strip():
        raise HTTPException(
            422,
            "a reason is required when putting someone on the watchlist or blacklist",
        )

    changes: dict[str, dict[str, Any]] = {}

    def _apply(field: str, value: Any, *, column: str | None = None) -> None:
        col = column or field
        old = getattr(person, col)
        if old == value:
            return
        setattr(person, col, value)
        changes[field] = {"from": _loggable(old), "to": _loggable(value)}

    if "role" in sent and payload.role is not None:
        _apply("role", payload.role)
    if "external_id" in sent:
        _apply("external_id", payload.external_id)
    if "metadata" in sent:
        _apply("metadata", payload.metadata, column="metadata_json")

    # ── The watch level, and the note that justifies it ───────────────────
    if "watch_level" in sent and after_level is not before_level:
        _apply("watch_level", after_level)
        # Who and when, on every level change. Without these a flagged person
        # has a reason but no author, which is the half that matters when the
        # decision is questioned.
        person.watch_set_by = actor
        person.watch_set_at = dt.datetime.now(dt.UTC)
        if after_level is WatchLevel.NONE:
            # Clearing the level clears the reason with it. Leaving the old
            # text behind would show an un-flagged person still carrying
            # "seen near the server room", which reads as an accusation
            # nothing is acting on.
            _apply("watch_note", None)
            after_note = None
    if "watch_note" in sent and after_level is not WatchLevel.NONE:
        _apply("watch_note", after_note)

    # ── Rule 2: the rename ────────────────────────────────────────────────
    rename_refusal: tuple[int, str] | None = None
    wants_rename = "full_name" in sent and payload.full_name is not None \
        and payload.full_name != person.full_name
    if wants_rename:
        now = dt.datetime.now(dt.UTC)
        interval = dt.timedelta(hours=int(settings.person_rename_interval_hours))
        last = person.name_changed_at
        if not settings.person_rename_enabled:
            rename_refusal = (
                409,
                "renaming is not available yet: attendance still identifies people by "
                "name, so a rename would split this person's attendance history",
            )
        elif last is not None and (now - _aware(last)) < interval:
            nxt = (_aware(last) + interval).isoformat()
            rename_refusal = (429, f"this person was renamed recently; the next rename is allowed at {nxt}")
        else:
            _apply("full_name", payload.full_name)
            person.name_changed_at = now

    await session.commit()
    await session.refresh(person)

    if changes:
        # The previous level and note are in `changes`, which is the point:
        # an audit entry saying "level set to blacklist" without saying what it
        # was before cannot answer whether somebody escalated or reversed it.
        await audit_log.record(
            actor=f"user:{actor}",
            actor_kind="user",
            action="update_person",
            tenant_id=tenant_id,
            target_type="person",
            target_id=str(person_id),
            reason="PATCH /persons/{id}",
            metadata={
                "changed": changes,
                # The level AND the note as they were. An entry reading "level
                # set to blacklist" cannot answer the only question anyone ever
                # asks of it -- was this an escalation or a reversal, and what
                # reason was being replaced. The audit log is the one place the
                # reason is kept in full: it does not travel to a push, an
                # email or a printed report.
                "watch_level_before": before_level.value,
                "watch_note_before": before_note,
                "rename_refused": rename_refusal[0] if rename_refusal else None,
            },
        )

    # ── Rule 3: the gallery has to agree with the database ────────────────
    if "full_name" in changes or "role" in changes:
        synced = await enroller.sync_person_payload(
            tenant_id=tenant_id,
            person_id=person_id,
            full_name=person.full_name,
            role=person.role.value,
        )
        if not synced:
            log.warning(
                "person updated but gallery payload not synced",
                person_id=str(person_id),
                tenant_id=str(tenant_id),
            )

    if rename_refusal is not None:
        # Deliberately raised AFTER the commit. The chapter asks for the other
        # fields to save, so the refusal has to describe a state that already
        # exists rather than roll one back. The list of what did save is in the
        # body so the page can say "category saved, name not changed".
        code, message = rename_refusal
        raise HTTPException(
            code,
            {
                "detail": message,
                "saved": sorted(changes.keys()),
                "not_saved": ["full_name"],
            },
        )

    return PersonOut.model_validate(person)


@router.get("/{person_id}/photo")
async def get_person_photo(
    person_id: uuid.UUID,
    session: AsyncSession = Depends(db_session),
    tenant_id: uuid.UUID = Depends(current_tenant_id),
) -> Response:
    """The person's best enrolment image.

    Exists because the only other route that can serve a stored image,
    /journey/snapshot, checks that the caller is logged in but NOT that the
    file belongs to their organisation. Pointing a people page at that route
    would let one customer fetch another customer's faces by guessing a key.
    This one starts from the person, and the person is scoped to the tenant,
    so there is no key to guess.

    "Best" is the highest quality_score, because a clearer face is the one an
    operator can actually recognise. Objects missing from storage are skipped
    rather than returned as a broken image: a face approved from Teach faces
    can point into a 7-day bucket that has since expired.
    """
    _person_or_404(await session.get(Person, person_id), tenant_id)

    rows = await session.execute(
        select(FaceEnrollment)
        .where(FaceEnrollment.person_id == person_id)
        .order_by(
            nullslast(FaceEnrollment.quality_score.desc()),
            nullslast(FaceEnrollment.det_score.desc()),
            FaceEnrollment.created_at.desc(),
        )
    )
    enrollments = [e for e in rows.scalars() if e.snapshot_uri]
    if not enrollments:
        raise HTTPException(404, "no photo for this person")

    objects = get_object_store()
    for record in enrollments:
        bucket, key = objects.parse_s3_uri(record.snapshot_uri or "")
        if not bucket or not key:
            continue
        try:
            # minio's client is synchronous; off the event loop so one slow
            # object cannot stall every other request on this worker.
            data = await asyncio.to_thread(objects.get_bytes, bucket, key)
        except Exception as e:  # noqa: BLE001
            log.debug("person photo object unavailable", key=key, err=str(e))
            continue
        if not data:
            continue
        ext = key[key.rfind(".") :].lower() if "." in key else ""
        return Response(
            content=data,
            media_type=_IMAGE_TYPES.get(ext, "application/octet-stream"),
            headers={
                # Short, and private: this is a photograph of a person, and it
                # must not sit in a shared proxy cache where the next request
                # for the same URL -- from another account -- could be served
                # it without ever reaching this tenant check.
                "Cache-Control": "private, max-age=60",
            },
        )

    # Rows exist but every object behind them is gone. Same status as "never
    # had one" on purpose: to the page there is no photo either way, and the
    # difference belongs in the log, not in a status code.
    log.info(
        "person has enrolments but no readable image",
        person_id=str(person_id),
        candidates=len(enrollments),
    )
    raise HTTPException(404, "no photo for this person")


@router.delete("/{person_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_person(
    person_id: uuid.UUID,
    session: AsyncSession = Depends(db_session),
    enroller: EnrollmentService = Depends(enrollment),
    actor: str = Depends(operator_id),
    tenant_id: uuid.UUID = Depends(current_tenant_id),
) -> None:
    """Soft DB delete + Qdrant gallery delete. For full DPDP hard-delete
    (purges appearance log and MinIO snapshots too) use POST /persons/{id}/forget."""
    p = _person_or_404(await session.get(Person, person_id), tenant_id)
    await session.delete(p)
    await session.commit()
    await enroller.delete_person_vectors(tenant_id=tenant_id, person_id=person_id)
    await audit_log.record_delete(
        tenant_id=tenant_id,
        person_id=person_id,
        operator_id=actor,
        reason="soft delete via DELETE /persons/{id}",
    )


@router.post("/{person_id}/forget", status_code=status.HTTP_200_OK)
async def forget_person(
    person_id: uuid.UUID,
    payload: dict = Body(default_factory=dict),
    session: AsyncSession = Depends(db_session),
    actor: str = Depends(operator_id),
    caller_tenant_id: uuid.UUID = Depends(current_tenant_id),
) -> dict:
    """DPDP Act 2023 hard-delete (Right to Erasure).

    Removes:
      * all `face_enrollments` rows + the `persons` row (cascade)
      * all enrolled vectors in the gallery Qdrant collection
      * all appearance vectors that referenced this person
      * MinIO snapshots under {tenant}/{person}/ (enrollment images) AND
        every snapshot key referencing this person via its tracks (best
        effort; the key shape is {tenant}/{camera}/{track}/...).
      * an audit_log entry capturing the operator and reason.

    The operation is idempotent — subsequent calls return ok with deleted=0.
    A failure of any step is logged but does NOT roll back the others; we
    prefer "best-effort full erasure with detailed audit" over "all-or-nothing"."""

    reason = (payload.get("reason") or "DPDP right-to-erasure request").strip()[:256]

    person = await session.get(Person, person_id)
    if person is None:
        # Idempotent: already gone. Audit against the caller's tenant so the
        # log entry is unambiguous and never fabricates a fake tenant id.
        await audit_log.record_delete(
            tenant_id=caller_tenant_id,
            person_id=person_id,
            operator_id=actor,
            reason=reason,
            metadata={"already_absent": True},
        )
        return {"ok": True, "deleted": False, "person_id": str(person_id)}

    # Cross-tenant erasure attempts return the same idempotent shape as a
    # genuine miss so existence in another tenant isn't probeable.
    if person.tenant_id != caller_tenant_id:
        await audit_log.record_delete(
            tenant_id=caller_tenant_id,
            person_id=person_id,
            operator_id=actor,
            reason=reason,
            metadata={"cross_tenant_attempt": True},
        )
        return {"ok": True, "deleted": False, "person_id": str(person_id)}

    tenant_id = person.tenant_id

    enrollments = (
        await session.execute(
            select(FaceEnrollment).where(FaceEnrollment.person_id == person_id)
        )
    ).scalars().all()
    enrollment_count = len(enrollments)
    snapshot_keys = [e.snapshot_uri for e in enrollments if e.snapshot_uri]

    # 1. Postgres cascade
    await session.delete(person)
    await session.commit()

    deleted = {
        "person_id": str(person_id),
        "tenant_id": str(tenant_id),
        "enrollments_db": enrollment_count,
        "qdrant_enrolled": False,
        "qdrant_appearance": False,
        "snapshots_minio": 0,
    }

    # 2. Enrolled-gallery Qdrant
    try:
        await get_qdrant_enrolled().delete_person(tenant_id=tenant_id, person_id=person_id)
        deleted["qdrant_enrolled"] = True
    except Exception as e:
        log.warning("forget: enrolled qdrant delete failed", err=str(e), person_id=str(person_id))
    # Purge the identity from every local gallery cache (DPDP hard-delete).
    from vms_face.services.enrollment import notify_gallery_changed
    await notify_gallery_changed(tenant_id, reason="forget")

    # 3. Appearance log Qdrant
    if settings.qdrant_appearance_enabled:
        try:
            await get_qdrant_appearance().delete_person(tenant_id=tenant_id, person_id=person_id)
            deleted["qdrant_appearance"] = True
        except Exception as e:
            log.warning("forget: appearance qdrant delete failed", err=str(e), person_id=str(person_id))

    # 4. MinIO snapshots
    try:
        objects = get_object_store()
        client = objects._client  # noqa: SLF001 — internal access for bulk delete
        from minio.deleteobjects import DeleteObject  # type: ignore

        prefix_enroll = f"{tenant_id}/{person_id}/"
        prefix_snapshots = f"{tenant_id}/"

        # Enrollment images: path-addressable by person_id.
        to_delete = [
            DeleteObject(o.object_name)
            for o in client.list_objects(
                settings.minio_bucket_enrollments, prefix=prefix_enroll, recursive=True
            )
        ]
        if to_delete:
            errors = list(client.remove_objects(settings.minio_bucket_enrollments, to_delete))
            deleted["snapshots_minio"] += len(to_delete) - len(errors)

        # Snapshot bucket: keys are partitioned by camera, not person. We
        # delete the explicitly-known enrollment-derived snapshots above;
        # appearance-derived snapshots remain pinned by retention TTL.
        for uri in snapshot_keys:
            if not uri or not uri.startswith("s3://"):
                continue
            # parse "s3://bucket/key"
            try:
                _, _, rest = uri.partition("//")
                bucket_name, _, object_name = rest.partition("/")
                if not bucket_name or not object_name:
                    continue
                client.remove_object(bucket_name, object_name)
                deleted["snapshots_minio"] += 1
            except Exception:
                continue
    except Exception as e:
        log.warning("forget: minio cleanup failed", err=str(e), person_id=str(person_id))

    # 5. Audit log
    await audit_log.record_delete(
        tenant_id=tenant_id,
        person_id=person_id,
        operator_id=actor,
        reason=reason,
        metadata=deleted,
    )

    log.info("person erased (DPDP)", person_id=str(person_id), tenant_id=str(tenant_id), deleted=deleted)
    return {"ok": True, "deleted": True, **deleted}


@router.post(
    "/{person_id}/enrollments",
    response_model=FaceEnrollmentOut,
    status_code=status.HTTP_201_CREATED,
)
async def enroll_face(
    person_id: uuid.UUID,
    file: UploadFile = File(...),
    confirm_different_person: bool = Form(False),
    session: AsyncSession = Depends(db_session),
    enroller: EnrollmentService = Depends(enrollment),
    actor: str = Depends(operator_id),
    tenant_id: uuid.UUID = Depends(current_tenant_id),
) -> FaceEnrollmentOut:
    """Add one more photo to somebody already enrolled.

    This is how a person comes to be recognised from more than one angle. It is
    also where the wrong file gets picked out of a folder, which is why the
    photo is compared against the ones already on file: a stranger's face added
    to this person's gallery makes the cameras answer with THIS person's name
    for that stranger, and nothing on any screen says so. Below the configured
    cosine floor the answer is 409 with the figure, until the operator confirms.
    """
    # Cross-tenant enroll would let an attacker poison another tenant's
    # gallery with a chosen face. Authorize the person upfront.
    person = _person_or_404(await session.get(Person, person_id), tenant_id)
    image_bytes = await file.read()
    if not image_bytes:
        raise HTTPException(400, "empty file")
    try:
        prepared = await enroller.prepare_face(image_bytes)
    except InferenceError as e:
        raise HTTPException(422, str(e)) from e

    # The yardstick here is the person's OWN vectors -- what the cameras
    # currently match them by -- not a photo in this request. A person with no
    # usable vectors on file (every enrolment lost to a collection migration,
    # or a gallery we cannot read right now) gives `None`, and `None` is not a
    # refusal: a Qdrant hiccup must not read as "this is a different person".
    threshold = float(settings.enrollment_same_person_min_similarity)
    if not confirm_different_person:
        references = await enroller.gallery_vectors(session, person_id)
        similarity = best_similarity(prepared.embedding, references)
        if similarity is not None and similarity < threshold:
            raise HTTPException(
                409,
                detail={
                    "detail": different_person_detail_gallery(similarity, threshold),
                    "code": "PHOTO_DIFFERENT_PERSON",
                    "similarity": round(similarity, 4),
                    "threshold": threshold,
                },
            )

    try:
        record = await enroller.commit_face(
            session,
            person=person,
            prepared=prepared,
            source="upload",
            operator_id=actor,
        )
        await session.commit()
        await session.refresh(record)
    except NotFoundError as e:
        raise HTTPException(404, str(e)) from e
    except InferenceError as e:
        raise HTTPException(422, str(e)) from e
    return FaceEnrollmentOut.model_validate(record)


@router.get("/{person_id}/enrollments", response_model=list[FaceEnrollmentOut])
async def list_enrollments(
    person_id: uuid.UUID,
    session: AsyncSession = Depends(db_session),
    tenant_id: uuid.UUID = Depends(current_tenant_id),
) -> list[FaceEnrollmentOut]:
    """Every photo on file for this person, newest first.

    Ordered, where it used to come back in whatever order Postgres felt like.
    The edit screen draws these as a strip and the operator reads it as a
    history -- "this is the one I added this morning" -- so an unordered list
    makes the same gallery look different on every open.
    """
    _person_or_404(await session.get(Person, person_id), tenant_id)
    rows = await session.execute(
        select(FaceEnrollment)
        .where(FaceEnrollment.person_id == person_id)
        .order_by(FaceEnrollment.created_at.desc())
    )
    return [FaceEnrollmentOut.model_validate(r) for r in rows.scalars()]


async def _enrollment_or_404(
    session: AsyncSession,
    person_id: uuid.UUID,
    enrollment_id: uuid.UUID,
    tenant_id: uuid.UUID,
) -> tuple[Person, FaceEnrollment]:
    """One photo, scoped twice: to the person, and the person to the tenant.

    Both checks matter and they catch different mistakes. Without the tenant
    check, another organisation's photo is one guessed id away. Without the
    person check, a photo id from the right organisation but the WRONG person
    would delete off somebody else's record -- the ids are independent, so
    nothing about holding one implies the other.
    """
    person = _person_or_404(await session.get(Person, person_id), tenant_id)
    record = await session.get(FaceEnrollment, enrollment_id)
    if record is None or record.person_id != person.id:
        raise HTTPException(404, "photo not found")
    return person, record


@router.delete("/{person_id}/enrollments/{enrollment_id}", status_code=status.HTTP_200_OK)
async def delete_enrollment(
    person_id: uuid.UUID,
    enrollment_id: uuid.UUID,
    session: AsyncSession = Depends(db_session),
    enroller: EnrollmentService = Depends(enrollment),
    actor: str = Depends(operator_id),
    tenant_id: uuid.UUID = Depends(current_tenant_id),
) -> dict:
    """Remove ONE photo from a person, without removing the person.

    The point of the whole feature. Before this, a bad photo -- the wrong file,
    a blurred frame, somebody standing behind the subject -- could only be got
    rid of by deleting the person, which threw away their category, their watch
    level and the reason for it, their sightings and the date they were added,
    and then needed every other photo uploaded again.

    REMOVING THE LAST PHOTO IS REFUSED (409). A person with no photos is not a
    person the cameras can ever match: they stay in the list, stay in the
    reports and stay in attendance, and never appear again. Deleting the person
    is a different act with a different button, and making the operator use it
    is the honest reading of what they are asking for.
    """
    person, record = await _enrollment_or_404(session, person_id, enrollment_id, tenant_id)

    remaining = await session.execute(
        select(func.count())
        .select_from(FaceEnrollment)
        .where(FaceEnrollment.person_id == person.id)
    )
    if int(remaining.scalar() or 0) <= 1:
        raise HTTPException(
            409,
            detail={
                "detail": (
                    "this is the only photo on file -- a person with no photo can "
                    "never be recognised again. Remove the person instead, or add "
                    "another photo first"
                ),
                "code": "LAST_PHOTO",
            },
        )

    done = await enroller.delete_enrollment(session, person=person, record=record)
    await session.commit()

    # Audited as a change to the PERSON, because that is what it is: the set of
    # faces this name answers to is what the audit trail has to be able to
    # reconstruct, and "which photo" is meaningless once the row is gone.
    await audit_log.record(
        actor=f"user:{actor}",
        actor_kind="user",
        action="delete_enrollment",
        tenant_id=tenant_id,
        target_type="person",
        target_id=str(person_id),
        reason="DELETE /persons/{id}/enrollments/{enrollment_id}",
        metadata={
            "enrollment_id": str(enrollment_id),
            "qdrant_point_id": str(record.qdrant_point_id),
            "snapshot_uri": record.snapshot_uri,
            "source": record.source,
            # Whether each half of the removal actually landed. A vector left
            # behind means the person is STILL matched by the photo the
            # operator just removed, which is the one failure here that looks
            # like success on screen.
            "vector_removed": done.get("vector"),
            "object_removed": done.get("object"),
        },
    )
    log.info(
        "enrollment deleted",
        person_id=str(person_id),
        enrollment_id=str(enrollment_id),
        **done,
    )
    return {"ok": True, "person_id": str(person_id), "enrollment_id": str(enrollment_id), **done}


@router.get("/{person_id}/enrollments/{enrollment_id}/photo")
async def get_enrollment_photo(
    person_id: uuid.UUID,
    enrollment_id: uuid.UUID,
    session: AsyncSession = Depends(db_session),
    tenant_id: uuid.UUID = Depends(current_tenant_id),
) -> Response:
    """One specific stored photo.

    Separate from GET /persons/{id}/photo, which serves the BEST one. A strip
    of thumbnails needs each photo by name, and "best" cannot address the
    second-best. Scoped the same way: the photo is reached through the person,
    and the person is scoped to the tenant, so there is no key to guess --
    unlike /journey/snapshot, which checks only that the caller is logged in.
    """
    _, record = await _enrollment_or_404(session, person_id, enrollment_id, tenant_id)

    objects = get_object_store()
    bucket, key = objects.parse_s3_uri(record.snapshot_uri or "")
    if not bucket or not key:
        raise HTTPException(404, "no image stored for this photo")
    try:
        # minio's client is synchronous; off the event loop so one slow object
        # cannot stall every other request on this worker.
        data = await asyncio.to_thread(objects.get_bytes, bucket, key)
    except Exception as e:  # noqa: BLE001
        log.debug("enrollment object unavailable", key=key, err=str(e))
        data = None
    if not data:
        # The row exists and the object behind it does not -- an enrolment
        # whose crop expired with its bucket, or a failed upload. Same status
        # as "no such photo": to the page there is no image either way, and the
        # difference belongs in the log, not in a status code.
        raise HTTPException(404, "photo image is no longer stored")

    ext = key[key.rfind(".") :].lower() if "." in key else ""
    return Response(
        content=data,
        media_type=_IMAGE_TYPES.get(ext, "application/octet-stream"),
        headers={
            # Short, and private: this is a photograph of a person, and it must
            # not sit in a shared proxy cache where the next request for the
            # same URL -- from another account -- could be served it.
            "Cache-Control": "private, max-age=60",
        },
    )
