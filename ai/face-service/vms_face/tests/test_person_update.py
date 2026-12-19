"""Editing a person: the three rules, and the photo that is safe to serve.

Before this, nothing in the system could change a person. Fixing a typo meant
deleting them and enrolling again, which threw away their photos, their
sightings and the date they were added. The watch level added by migration
0010 existed but nothing could write to it.

What these tests pin is not "the fields save" -- that part is easy and would
work by accident. It is the three rules that only make sense against the
person as they already are:

  * a watch level obliges someone to write down why, and clearing the level
    clears the reason with it;
  * a rename is refused while attendance still finds people by name, and
    every OTHER field still saves through that refusal;
  * a new name has to reach the gallery vectors, or the cameras go on
    announcing the old one.

Plus the reason the photo route exists at all: it starts from the person, and
the person is scoped to the organisation, so there is no object key for one
customer to guess at another customer's faces with.

The routes are called directly with a fake session, so none of this needs
Postgres, Qdrant, MinIO or a GPU.

Run inside the ai container:

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_person_update -v
"""
from __future__ import annotations

import asyncio
import datetime as dt
import pathlib
import unittest
import uuid
from unittest import mock

from fastapi import HTTPException

from vms_face.api.routes import persons as route
from vms_face.config import settings
from vms_face.domain.enums import PersonRole, WatchLevel
from vms_face.domain.models import FaceEnrollment, Person
from vms_face.domain.schemas import PersonUpdate

TENANT = uuid.uuid4()
OTHER_TENANT = uuid.uuid4()
ACTOR = "operator-7"

_SOURCE = pathlib.Path(route.__file__).read_text(encoding="utf-8")


def make_person(**kw) -> Person:
    """A Person as it would come back from the database.

    Built by hand because SQLAlchemy column defaults are applied on flush, and
    there is no flush here.
    """
    now = dt.datetime(2026, 12, 1, 9, 0, tzinfo=dt.UTC)
    fields = {
        "id": uuid.uuid4(),
        "tenant_id": TENANT,
        "external_id": None,
        "full_name": "Ravi Kumar",
        "role": PersonRole.STAFF,
        "is_active": True,
        "watch_level": WatchLevel.NONE,
        "watch_note": None,
        "watch_set_by": None,
        "watch_set_at": None,
        "name_changed_at": None,
        "metadata_json": {},
        "created_at": now,
        "updated_at": now,
    }
    fields.update(kw)
    p = Person()
    for k, v in fields.items():
        setattr(p, k, v)
    return p


class FakeResult:
    def __init__(self, rows):
        self._rows = rows

    def scalars(self):
        return list(self._rows)

    def all(self):
        return list(self._rows)


class FakeSession:
    """Just enough of AsyncSession for these two routes."""

    def __init__(self, person: Person | None = None, rows=()):
        self.person = person
        self.rows = list(rows)
        self.commits = 0

    async def get(self, _model, _pk):
        return self.person

    async def commit(self):
        self.commits += 1

    async def refresh(self, _obj):
        return None

    async def execute(self, _stmt):
        return FakeResult(self.rows)


class FakeEnroller:
    def __init__(self, ok: bool = True):
        self.ok = ok
        self.calls: list[dict] = []

    async def sync_person_payload(self, **kw):
        self.calls.append(kw)
        return self.ok


class FakeStore:
    """An object store where some keys have gone missing."""

    def __init__(self, available: dict[str, bytes]):
        self.available = available
        self.asked: list[str] = []

    @staticmethod
    def parse_s3_uri(uri: str):
        if not uri or not uri.startswith("s3://"):
            return None, None
        bucket, _, key = uri[len("s3://"):].partition("/")
        return (bucket or None), (key or None)

    def get_bytes(self, _bucket: str, key: str) -> bytes:
        self.asked.append(key)
        if key not in self.available:
            raise FileNotFoundError(key)
        return self.available[key]


def enrolment(uri: str, quality: float | None) -> FaceEnrollment:
    e = FaceEnrollment()
    e.id = uuid.uuid4()
    e.snapshot_uri = uri
    e.quality_score = quality
    e.det_score = 0.9
    e.created_at = dt.datetime(2026, 12, 1, tzinfo=dt.UTC)
    return e


class _Base(unittest.TestCase):
    def setUp(self):
        self.audit = mock.patch.object(
            route.audit_log, "record", new=mock.AsyncMock()
        ).start()
        self.addCleanup(mock.patch.stopall)

    def patch(self, person, payload, *, enroller=None, tenant=TENANT, actor=ACTOR):
        session = FakeSession(person)
        enr = enroller or FakeEnroller()
        result = asyncio.run(
            route.update_person(
                person_id=person.id if person else uuid.uuid4(),
                payload=payload,
                session=session,
                enroller=enr,
                actor=actor,
                tenant_id=tenant,
            )
        )
        return result, session, enr


class TestTheEditItself(_Base):
    def test_category_and_employee_id_save(self):
        p = make_person()
        out, session, _ = self.patch(
            p, PersonUpdate(role=PersonRole.SECURITY, external_id="EMP-204")
        )
        self.assertIs(PersonRole.SECURITY, p.role)
        self.assertEqual("EMP-204", p.external_id)
        self.assertEqual("EMP-204", out.external_id)
        self.assertEqual(1, session.commits)

    def test_a_field_that_was_not_sent_is_left_alone(self):
        # The difference between "not sent" and "sent as null" is what lets the
        # page save one field without resending the rest.
        p = make_person(external_id="EMP-1", metadata_json={"dept": "IT"})
        self.patch(p, PersonUpdate(role=PersonRole.FACULTY))
        self.assertEqual("EMP-1", p.external_id)
        self.assertEqual({"dept": "IT"}, p.metadata_json)

    def test_a_field_sent_as_null_is_cleared(self):
        p = make_person(external_id="EMP-1")
        self.patch(p, PersonUpdate(external_id=None))
        self.assertIsNone(p.external_id)

    def test_the_audit_entry_carries_the_previous_level_and_note(self):
        # An entry saying "level set to blacklist" cannot answer the question
        # anyone actually asks of it: was this an escalation or a reversal?
        p = make_person(watch_level=WatchLevel.WATCHLIST, watch_note="loitering by the gate")
        self.patch(p, PersonUpdate(watch_level=WatchLevel.BLACKLIST))
        meta = self.audit.await_args.kwargs["metadata"]
        self.assertEqual("watchlist", meta["watch_level_before"])
        self.assertEqual("loitering by the gate", meta["watch_note_before"])
        self.assertEqual("blacklist", meta["changed"]["watch_level"]["to"])

    def test_nothing_is_audited_when_nothing_changed(self):
        p = make_person(role=PersonRole.STAFF)
        self.patch(p, PersonUpdate(role=PersonRole.STAFF))
        self.audit.assert_not_awaited()


class TestAnotherOrganisationsPerson(_Base):
    def test_a_person_in_another_tenant_is_a_404(self):
        p = make_person(tenant_id=OTHER_TENANT)
        with self.assertRaises(HTTPException) as ctx:
            self.patch(p, PersonUpdate(role=PersonRole.STAFF))
        self.assertEqual(404, ctx.exception.status_code)

    def test_a_missing_person_is_the_same_404(self):
        # Same status and same body as a cross-tenant miss, so the existence of
        # a person in another organisation is not probeable.
        session = FakeSession(None)
        with self.assertRaises(HTTPException) as ctx:
            asyncio.run(
                route.update_person(
                    person_id=uuid.uuid4(),
                    payload=PersonUpdate(role=PersonRole.STAFF),
                    session=session,
                    enroller=FakeEnroller(),
                    actor=ACTOR,
                    tenant_id=TENANT,
                )
            )
        self.assertEqual(404, ctx.exception.status_code)
        self.assertEqual("person not found", ctx.exception.detail)

    def test_a_refused_edit_writes_nothing(self):
        p = make_person(tenant_id=OTHER_TENANT, role=PersonRole.STAFF)
        with self.assertRaises(HTTPException):
            self.patch(p, PersonUpdate(role=PersonRole.VISITOR))
        self.assertIs(PersonRole.STAFF, p.role)
        self.audit.assert_not_awaited()


class TestRuleOneAReasonIsRequired(_Base):
    def test_a_level_with_no_reason_is_422(self):
        p = make_person()
        with self.assertRaises(HTTPException) as ctx:
            self.patch(p, PersonUpdate(watch_level=WatchLevel.WATCHLIST))
        self.assertEqual(422, ctx.exception.status_code)

    def test_a_blank_reason_does_not_count(self):
        p = make_person()
        with self.assertRaises(HTTPException) as ctx:
            self.patch(
                p, PersonUpdate(watch_level=WatchLevel.BLACKLIST, watch_note="   ")
            )
        self.assertEqual(422, ctx.exception.status_code)

    def test_the_refusal_saves_nothing_at_all(self):
        # 422 is a validation failure, so unlike the rename refusals it must
        # leave the person exactly as it found them.
        p = make_person(role=PersonRole.STAFF)
        with self.assertRaises(HTTPException):
            self.patch(
                p, PersonUpdate(role=PersonRole.VISITOR, watch_level=WatchLevel.WATCHLIST)
            )
        self.assertIs(PersonRole.STAFF, p.role)
        self.assertIs(WatchLevel.NONE, p.watch_level)

    def test_level_and_reason_can_arrive_together(self):
        p = make_person()
        self.patch(
            p,
            PersonUpdate(
                watch_level=WatchLevel.WATCHLIST, watch_note="seen tailgating at the door"
            ),
        )
        self.assertIs(WatchLevel.WATCHLIST, p.watch_level)
        self.assertEqual("seen tailgating at the door", p.watch_note)

    def test_a_person_who_already_has_a_reason_can_be_escalated(self):
        # Re-asking for a reason that is already on file would be paperwork,
        # not safety.
        p = make_person(watch_level=WatchLevel.WATCHLIST, watch_note="prior incident")
        self.patch(p, PersonUpdate(watch_level=WatchLevel.BLACKLIST))
        self.assertIs(WatchLevel.BLACKLIST, p.watch_level)
        self.assertEqual("prior incident", p.watch_note)

    def test_who_set_the_level_and_when_are_recorded(self):
        p = make_person()
        before = dt.datetime.now(dt.UTC)
        self.patch(p, PersonUpdate(watch_level=WatchLevel.WATCHLIST, watch_note="why"))
        self.assertEqual(ACTOR, p.watch_set_by)
        self.assertIsNotNone(p.watch_set_at)
        self.assertGreaterEqual(p.watch_set_at, before)

    def test_clearing_the_level_clears_the_reason(self):
        # Leaving the text behind would show an un-flagged person still
        # carrying an accusation nothing is acting on.
        p = make_person(watch_level=WatchLevel.BLACKLIST, watch_note="banned after the July incident")
        self.patch(p, PersonUpdate(watch_level=WatchLevel.NONE))
        self.assertIs(WatchLevel.NONE, p.watch_level)
        self.assertIsNone(p.watch_note)

    def test_clearing_the_level_is_never_refused_for_want_of_a_reason(self):
        p = make_person(watch_level=WatchLevel.WATCHLIST, watch_note="x")
        self.patch(p, PersonUpdate(watch_level=WatchLevel.NONE, watch_note=None))
        self.assertIs(WatchLevel.NONE, p.watch_level)

    def test_there_is_no_expiry(self):
        # A level stays until someone clears it. Nothing in the route may age
        # it out: an alert that switches itself off on a timer is one nobody
        # can rely on.
        self.assertNotIn("watch_expires", _SOURCE)
        self.assertNotIn("expires_at", _SOURCE)


class TestRuleTwoTheRename(_Base):
    def test_rename_is_off_by_default(self):
        self.assertFalse(settings.person_rename_enabled)

    def test_with_rename_off_a_name_change_is_409(self):
        p = make_person()
        with mock.patch.object(settings, "person_rename_enabled", False):
            with self.assertRaises(HTTPException) as ctx:
                self.patch(p, PersonUpdate(full_name="Ravi Kumaar"))
        self.assertEqual(409, ctx.exception.status_code)
        self.assertEqual("Ravi Kumar", p.full_name)

    def test_the_other_fields_still_save_through_a_409(self):
        # The point of the whole arrangement: an operator fixing a category is
        # not blocked by a rename they did not ask for.
        p = make_person()
        with mock.patch.object(settings, "person_rename_enabled", False):
            with self.assertRaises(HTTPException) as ctx:
                self.patch(
                    p,
                    PersonUpdate(full_name="Ravi Kumaar", role=PersonRole.SECURITY,
                                 external_id="EMP-9"),
                )
        self.assertIs(PersonRole.SECURITY, p.role)
        self.assertEqual("EMP-9", p.external_id)
        self.assertEqual("Ravi Kumar", p.full_name)
        detail = ctx.exception.detail
        self.assertIn("role", detail["saved"])
        self.assertEqual(["full_name"], detail["not_saved"])

    def test_the_first_rename_is_allowed_once_it_is_switched_on(self):
        p = make_person(name_changed_at=None)
        with mock.patch.object(settings, "person_rename_enabled", True):
            self.patch(p, PersonUpdate(full_name="Ravi Kumaar"))
        self.assertEqual("Ravi Kumaar", p.full_name)
        self.assertIsNotNone(p.name_changed_at)

    def test_a_second_rename_inside_the_window_is_429(self):
        p = make_person(name_changed_at=dt.datetime.now(dt.UTC) - dt.timedelta(hours=2))
        with mock.patch.object(settings, "person_rename_enabled", True):
            with self.assertRaises(HTTPException) as ctx:
                self.patch(p, PersonUpdate(full_name="Someone Else"))
        self.assertEqual(429, ctx.exception.status_code)
        self.assertEqual("Ravi Kumar", p.full_name)

    def test_the_429_says_when_the_next_rename_is_allowed(self):
        last = dt.datetime.now(dt.UTC) - dt.timedelta(hours=2)
        p = make_person(name_changed_at=last)
        with mock.patch.object(settings, "person_rename_enabled", True):
            with self.assertRaises(HTTPException) as ctx:
                self.patch(p, PersonUpdate(full_name="Someone Else"))
        expected = (last + dt.timedelta(hours=settings.person_rename_interval_hours)).isoformat()
        self.assertIn(expected, ctx.exception.detail["detail"])

    def test_a_rename_after_the_window_is_allowed(self):
        p = make_person(name_changed_at=dt.datetime.now(dt.UTC) - dt.timedelta(hours=25))
        with mock.patch.object(settings, "person_rename_enabled", True):
            self.patch(p, PersonUpdate(full_name="Ravi Kumaar"))
        self.assertEqual("Ravi Kumaar", p.full_name)

    def test_a_naive_timestamp_does_not_crash_the_check(self):
        # Depending on the driver, Postgres can hand back a naive datetime.
        # Comparing one against an aware now() raises, which would turn this
        # rule into a 500 instead of a refusal.
        naive = (dt.datetime.now(dt.UTC) - dt.timedelta(hours=2)).replace(tzinfo=None)
        p = make_person(name_changed_at=naive)
        with mock.patch.object(settings, "person_rename_enabled", True):
            with self.assertRaises(HTTPException) as ctx:
                self.patch(p, PersonUpdate(full_name="Someone Else"))
        self.assertEqual(429, ctx.exception.status_code)

    def test_sending_the_same_name_is_not_a_rename(self):
        p = make_person(full_name="Ravi Kumar")
        with mock.patch.object(settings, "person_rename_enabled", False):
            out, _, _ = self.patch(
                p, PersonUpdate(full_name="Ravi Kumar", role=PersonRole.VISITOR)
            )
        self.assertIs(PersonRole.VISITOR, out.role)


class TestRuleThreeTheGalleryAgrees(_Base):
    def test_a_rename_reaches_the_gallery_payload(self):
        p = make_person()
        enr = FakeEnroller()
        with mock.patch.object(settings, "person_rename_enabled", True):
            self.patch(p, PersonUpdate(full_name="Ravi Kumaar"), enroller=enr)
        self.assertEqual(1, len(enr.calls))
        self.assertEqual("Ravi Kumaar", enr.calls[0]["full_name"])
        self.assertEqual(TENANT, enr.calls[0]["tenant_id"])

    def test_a_category_change_reaches_it_too(self):
        # The payload carries role as well, and the match worker reads it.
        p = make_person()
        enr = FakeEnroller()
        self.patch(p, PersonUpdate(role=PersonRole.SECURITY), enroller=enr)
        self.assertEqual("security", enr.calls[0]["role"])

    def test_a_refused_rename_does_not_touch_the_gallery(self):
        p = make_person()
        enr = FakeEnroller()
        with mock.patch.object(settings, "person_rename_enabled", False):
            with self.assertRaises(HTTPException):
                self.patch(p, PersonUpdate(full_name="Ravi Kumaar"), enroller=enr)
        self.assertEqual([], enr.calls)

    def test_an_edit_that_changes_neither_does_not_touch_the_gallery(self):
        p = make_person()
        enr = FakeEnroller()
        self.patch(p, PersonUpdate(external_id="EMP-3"), enroller=enr)
        self.assertEqual([], enr.calls)

    def test_a_gallery_failure_does_not_undo_the_edit(self):
        # The operator has already been told it saved. Raising here would make
        # the screen contradict the database over a Qdrant hiccup.
        p = make_person()
        enr = FakeEnroller(ok=False)
        out, _, _ = self.patch(p, PersonUpdate(role=PersonRole.SECURITY), enroller=enr)
        self.assertIs(PersonRole.SECURITY, out.role)


class TestThePhoto(_Base):
    def _photo(self, person, rows, store, tenant=TENANT):
        session = FakeSession(person, rows)
        with mock.patch.object(route, "get_object_store", return_value=store):
            return asyncio.run(
                route.get_person_photo(
                    person_id=person.id, session=session, tenant_id=tenant
                )
            )

    def test_the_best_image_is_returned(self):
        p = make_person()
        rows = [enrolment("s3://vms-enrollments/a/best.jpg", 0.9)]
        store = FakeStore({"a/best.jpg": b"\xff\xd8jpeg"})
        resp = self._photo(p, rows, store)
        self.assertEqual(b"\xff\xd8jpeg", resp.body)
        self.assertEqual("image/jpeg", resp.media_type)

    def test_it_falls_back_when_the_best_image_is_missing(self):
        # A face approved from Teach faces can point into a 7-day bucket that
        # has since expired. A broken image in the modal is worse than the
        # second-best photo.
        p = make_person()
        rows = [
            enrolment("s3://vms-enrollments/a/gone.jpg", 0.95),
            enrolment("s3://vms-enrollments/a/kept.png", 0.4),
        ]
        store = FakeStore({"a/kept.png": b"\x89PNG"})
        resp = self._photo(p, rows, store)
        self.assertEqual(b"\x89PNG", resp.body)
        self.assertEqual("image/png", resp.media_type)
        self.assertEqual(["a/gone.jpg", "a/kept.png"], store.asked)

    def test_no_enrolments_is_404(self):
        p = make_person()
        with self.assertRaises(HTTPException) as ctx:
            self._photo(p, [], FakeStore({}))
        self.assertEqual(404, ctx.exception.status_code)

    def test_every_object_missing_is_the_same_404(self):
        p = make_person()
        rows = [enrolment("s3://vms-enrollments/a/gone.jpg", 0.9)]
        with self.assertRaises(HTTPException) as ctx:
            self._photo(p, rows, FakeStore({}))
        self.assertEqual(404, ctx.exception.status_code)

    def test_another_organisations_photo_is_404(self):
        # The whole reason this route exists instead of reusing
        # /journey/snapshot.
        p = make_person(tenant_id=OTHER_TENANT)
        rows = [enrolment("s3://vms-enrollments/a/best.jpg", 0.9)]
        store = FakeStore({"a/best.jpg": b"jpeg"})
        with self.assertRaises(HTTPException) as ctx:
            self._photo(p, rows, store)
        self.assertEqual(404, ctx.exception.status_code)
        self.assertEqual([], store.asked)

    def test_an_unrecognised_extension_is_not_served_as_html(self):
        p = make_person()
        rows = [enrolment("s3://vms-enrollments/a/thing.svg", 0.9)]
        store = FakeStore({"a/thing.svg": b"<svg onload=alert(1)>"})
        resp = self._photo(p, rows, store)
        self.assertEqual("application/octet-stream", resp.media_type)

    def test_the_photo_is_not_cached_in_a_shared_proxy(self):
        # A photograph of a person served from a shared cache could be handed
        # to the next account that asks for the same URL.
        p = make_person()
        rows = [enrolment("s3://vms-enrollments/a/best.jpg", 0.9)]
        resp = self._photo(p, rows, FakeStore({"a/best.jpg": b"j"}))
        self.assertIn("private", resp.headers["cache-control"])

    def test_it_asks_for_the_clearest_face_first(self):
        # The fake session ignores the statement, so the ordering itself is
        # asserted against the source.
        self.assertIn("nullslast(FaceEnrollment.quality_score.desc())", _SOURCE)

    def test_it_does_not_reuse_the_route_with_no_tenant_check(self):
        self.assertNotIn("journey/snapshot", _SOURCE.split('"""')[0])
        self.assertNotIn("get_presigned_url", _SOURCE)


if __name__ == "__main__":
    unittest.main(verbosity=2)
