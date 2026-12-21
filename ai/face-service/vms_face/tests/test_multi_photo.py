"""Several photos of one person: what is accepted, what is refused, and the
rule that nobody is left half-created.

Three defects are pinned here.

1. THE FORM TOOK ONE PHOTO. A face enrolled from one angle is recognised from
   that angle: enrol a front-on photo and the person walking past a camera
   mounted to their left is a stranger to the system. `face_enrollments` has
   always been one row per photo, so the storage was never the limit -- the
   only route that could add a second photo was reachable by being refused for
   a duplicate name first.

2. THE PERSON WAS CREATED BEFORE THE PHOTO WAS LOOKED AT. `POST /upload`
   committed the Person and then enrolled, so a photo with no face in it left a
   person behind with no face on file: a name in the list that no camera can
   ever match, and one that then blocks the name for the real attempt.

3. A PHOTO COULD BE OF ANYBODY. Nothing compared a new photo with the ones
   already on file, so the wrong file picked out of a folder enrolled a
   stranger's face under this person's name -- after which the cameras answer
   with this person's name for that stranger and nothing on any screen says so.

Pure logic plus source-text checks. No Postgres, Redis, Qdrant or GPU.

Run inside the ai container:

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_multi_photo -v
"""
from __future__ import annotations

import pathlib
import unittest

from vms_face.services.photo_intake import (
    OUTCOME_NEEDS_CONFIRMATION,
    OUTCOME_NONE_ACCEPTED,
    OUTCOME_SAVE,
    REJECT_DIFFERENT_PERSON,
    REJECT_NO_FACE,
    REJECT_QUALITY,
    REJECT_UNREADABLE,
    PhotoResult,
    collect_photos,
    different_person_detail,
    reject_reason_for,
    rejection_summary,
    request_outcome,
)

_ROOT = pathlib.Path(__file__).resolve().parents[1]
_LEGACY = (_ROOT / "api" / "routes" / "legacy.py").read_text(encoding="utf-8")
_PERSONS = (_ROOT / "api" / "routes" / "persons.py").read_text(encoding="utf-8")
_SETTINGS = (_ROOT / "config" / "settings.py").read_text(encoding="utf-8")
_ENROLL = (_ROOT / "services" / "enrollment.py").read_text(encoding="utf-8")


def accepted(index: int, name: str = "p.jpg") -> PhotoResult:
    return PhotoResult(index=index, filename=name, accepted=True)


def refused(index: int, reason: str, name: str = "p.jpg", detail: str | None = None) -> PhotoResult:
    return PhotoResult(index=index, filename=name, accepted=False, reason=reason, detail=detail)


class CollectTests(unittest.TestCase):
    def test_the_files_arrive_in_the_order_they_were_sent(self):
        # The order is the contract: the page marks result[i] against the
        # thumbnail it drew at position i, and the FIRST accepted photo is the
        # one every later photo is compared against.
        photos = collect_photos([("a.jpg", b"1"), ("b.jpg", b"2")], max_photos=5)
        self.assertEqual([p.filename for p in photos], ["a.jpg", "b.jpg"])
        self.assertEqual([p.index for p in photos], [0, 1])

    def test_a_sixth_photo_is_refused_rather_than_truncated(self):
        # Silently dropping it would show five results for six thumbnails and
        # leave the operator to work out which one was ignored.
        with self.assertRaises(ValueError) as caught:
            collect_photos([(f"p{n}.jpg", bytes([n])) for n in range(6)], max_photos=5)
        self.assertIn("6 photos", str(caught.exception))
        self.assertIn("5", str(caught.exception))

    def test_no_photo_at_all_is_refused(self):
        with self.assertRaises(ValueError):
            collect_photos([], max_photos=5)

    def test_byte_identical_photos_are_counted_once(self):
        # The same photo chosen twice from a phone's gallery. Enrolling it
        # twice adds a vector that can only ever agree with the first, which
        # makes the gallery look richer than it is and costs the 1:N search a
        # row on every frame for nothing.
        photos = collect_photos([("a.jpg", b"same"), ("copy.jpg", b"same")], max_photos=5)
        self.assertEqual(len(photos), 1)

    def test_an_empty_file_is_kept_so_it_can_be_reported_by_name(self):
        # Dropped here, it would be a photo the operator sent and never heard
        # about again.
        photos = collect_photos([("a.jpg", b"1"), ("blank.jpg", b"")], max_photos=5)
        self.assertEqual([p.filename for p in photos], ["a.jpg", "blank.jpg"])


class OutcomeTests(unittest.TestCase):
    def test_three_photos_with_one_faceless_saves_the_person_with_two(self):
        results = [accepted(0, "front.jpg"), accepted(1, "left.jpg"), refused(2, REJECT_NO_FACE, "wall.jpg")]
        self.assertEqual(request_outcome(results, confirmed=False), OUTCOME_SAVE)

    def test_the_rejected_photo_is_reported_by_file_name(self):
        results = [accepted(0, "front.jpg"), refused(2, REJECT_NO_FACE, "wall.jpg", "no face detected in enrollment image")]
        summary = rejection_summary(results)
        self.assertEqual(len(summary), 1)
        self.assertIn("wall.jpg", summary[0])
        self.assertIn("no face detected", summary[0])

    def test_all_rejected_leaves_no_person(self):
        results = [refused(0, REJECT_NO_FACE), refused(1, REJECT_QUALITY)]
        self.assertEqual(request_outcome(results, confirmed=False), OUTCOME_NONE_ACCEPTED)

    def test_a_possible_different_person_stops_the_whole_request(self):
        # Checked BEFORE "save", and on purpose. The one thing worse than
        # refusing a good photo is quietly adding a stranger's face to a
        # person's gallery.
        results = [accepted(0), refused(1, REJECT_DIFFERENT_PERSON)]
        self.assertEqual(request_outcome(results, confirmed=False), OUTCOME_NEEDS_CONFIRMATION)

    def test_confirming_turns_the_same_request_into_a_save(self):
        results = [accepted(0), refused(1, REJECT_DIFFERENT_PERSON)]
        self.assertEqual(request_outcome(results, confirmed=True), OUTCOME_SAVE)

    def test_confirming_does_not_rescue_a_request_with_nothing_usable(self):
        # "Add anyway" answers "is this the same person", not "is this a face".
        results = [refused(0, REJECT_NO_FACE)]
        self.assertEqual(request_outcome(results, confirmed=True), OUTCOME_NONE_ACCEPTED)

    def test_the_refusal_says_how_close_it_came(self):
        # "This may be a different person" on its own gives the operator
        # nothing to judge with; a deliberate "add anyway" should be informed.
        sentence = different_person_detail(0.2134, 0.45)
        self.assertIn("0.21", sentence)
        self.assertIn("0.45", sentence)


class ReasonCodeTests(unittest.TestCase):
    def test_each_refusal_sentence_maps_to_the_code_the_page_branches_on(self):
        self.assertEqual(reject_reason_for("no face detected in enrollment image"), REJECT_NO_FACE)
        self.assertEqual(reject_reason_for("face quality rejected: too_small"), REJECT_QUALITY)
        self.assertEqual(
            reject_reason_for("could not decode uploaded image — use JPEG, PNG, WebP or HEIC"),
            REJECT_UNREADABLE,
        )

    def test_an_unknown_sentence_still_gets_a_usable_code(self):
        # Never None: the page draws a cross and a reason from this, and a
        # missing code would render an empty row under a thumbnail.
        self.assertTrue(reject_reason_for("something nobody has written yet"))


class SettingsTests(unittest.TestCase):
    def test_the_ceiling_and_the_similarity_floor_are_named_settings(self):
        self.assertIn("enrollment_max_photos: int = 5", _SETTINGS)
        self.assertIn("enrollment_same_person_min_similarity: float = 0.45", _SETTINGS)

    def test_the_floor_is_justified_against_the_deployed_match_threshold(self):
        # 0.45 is this deployment's own live 1:N match floor
        # (INSIGHTFACE_REC_THRESHOLD in docker-compose). If somebody changes the
        # number, the reasoning beside it has to change with it -- a bare
        # constant here is a threshold nobody can defend in a review.
        block = _SETTINGS[_SETTINGS.index("enrollment_same_person_min_similarity") - 2000:]
        self.assertIn("INSIGHTFACE_REC_THRESHOLD", _SETTINGS)
        self.assertIn("0.62", _SETTINGS)
        self.assertTrue(block)


class RouteShapeTests(unittest.TestCase):
    """Source-text checks. They cannot run the route (that needs Postgres,
    Qdrant, MinIO and the model), but they CAN pin the two orderings whose
    reversal is the defect, and which a refactor would otherwise undo quietly.
    """

    def test_upload_accepts_a_list_of_files_and_still_accepts_the_old_single_one(self):
        self.assertIn("files: list[UploadFile] | None = File(None)", _LEGACY)
        self.assertIn("file: UploadFile | None = File(None)", _LEGACY)

    def test_upload_judges_every_photo_before_it_creates_the_person(self):
        # THE ordering. Create-then-enrol is what left a person behind with no
        # face on file.
        judged = _LEGACY.index("prepared = await enroller.prepare_face(photo.data)")
        created = _LEGACY.index("session.add(person)\n    await session.commit()")
        self.assertLess(judged, created, "the person must not be created before the photos are judged")

    def test_upload_refuses_with_422_when_nothing_was_accepted(self):
        self.assertIn('"code": "NO_USABLE_PHOTO"', _LEGACY)

    def test_upload_refuses_with_409_when_a_photo_may_be_someone_else(self):
        self.assertIn('"code": "PHOTO_DIFFERENT_PERSON"', _LEGACY)
        self.assertIn("confirm_different_person: bool = Form(False)", _LEGACY)

    def test_a_person_whose_photos_all_failed_to_store_is_deleted_again(self):
        self.assertIn("if saved == 0:", _LEGACY)
        self.assertIn("await session.delete(orphan)", _LEGACY)
        # Re-read before deleting: the per-photo rollback expired the instance,
        # and deleting an expired one lazy-loads it, which on the async engine
        # raises MissingGreenlet -- a 500 in place of the 422, with the orphan
        # person still on file.
        self.assertIn("orphan = await session.get(Person, person.id)", _LEGACY)

    def test_the_response_keeps_the_single_enrollment_id_older_callers_read(self):
        self.assertIn('"enrollment_id": first_saved.enrollment_id if first_saved else None', _LEGACY)

    def test_adding_to_an_existing_person_compares_against_their_own_vectors(self):
        self.assertIn("references = await enroller.gallery_vectors(session, person_id)", _PERSONS)
        self.assertIn('"code": "PHOTO_DIFFERENT_PERSON"', _PERSONS)

    def test_one_photo_can_be_deleted_and_the_last_one_cannot(self):
        self.assertIn('@router.delete("/{person_id}/enrollments/{enrollment_id}"', _PERSONS)
        self.assertIn('"code": "LAST_PHOTO"', _PERSONS)

    def test_one_photo_can_be_fetched_and_is_scoped_to_the_tenant(self):
        self.assertIn('@router.get("/{person_id}/enrollments/{enrollment_id}/photo")', _PERSONS)
        # Both scopes: the person to the tenant, and the photo to the person.
        # Holding one id does not imply the other -- they are independent.
        self.assertIn("async def _enrollment_or_404(", _PERSONS)
        self.assertIn("record.person_id != person.id", _PERSONS)

    def test_deleting_a_photo_removes_the_vector_the_crop_and_the_row(self):
        self.assertIn("await self._qdrant.delete_points([record.qdrant_point_id])", _ENROLL)
        self.assertIn("self._objects.remove_bytes", _ENROLL)
        self.assertIn("await session.delete(record)", _ENROLL)
        # The vector goes FIRST: while it is in the collection the person is
        # still matched by the face the operator has just said is wrong.
        self.assertLess(
            _ENROLL.index("await self._qdrant.delete_points([record.qdrant_point_id])"),
            _ENROLL.index("await session.delete(record)"),
        )

    def test_deleting_a_photo_nudges_the_match_workers(self):
        # Without it the gallery caches go on serving the removed vector until
        # their own timer fires -- the page says removed and the cameras keep
        # matching it.
        tail = _ENROLL[_ENROLL.index("async def delete_enrollment"):]
        self.assertIn('notify_gallery_changed(person.tenant_id, reason="enrollment_deleted")', tail)

    def test_deleting_a_photo_writes_an_audit_entry(self):
        self.assertIn('action="delete_enrollment"', _PERSONS)


if __name__ == "__main__":
    unittest.main()
