"""Several photos of one person, in one add request: what is accepted, what is
refused, and what the operator is told about each one.

The defect this exists for is small to describe and expensive to live with.
The add form took ONE photo. A face enrolled from one angle is recognised from
that angle: the person walks past a camera mounted to their left and the system
does not know them. The service could already hold many photos per person --
`face_enrollments` has always been a list -- but the only way to add a second
one was to be refused for a duplicate name first, which is not a route anybody
would find on purpose.

Everything here is pure: no FastAPI, no database, no model. The two decisions
that must not live in untestable code are

  1. WHICH files a request is actually offering (the old single `file` field
     and the new `files` list, de-duplicated, capped, with empty ones named
     rather than silently dropped); and
  2. WHAT a set of per-photo outcomes means for the request as a whole -- save
     the person, refuse with the reasons, or stop and ask whether this is even
     the same human.

Run inside the ai container:

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_multi_photo -v
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Iterable

# Machine-readable refusal codes. The page keys its wording off these, never
# off the sentence: a copy edit must not be able to break a branch in the UI.
REJECT_NO_FACE = "no_face"
REJECT_QUALITY = "quality"
REJECT_EMPTY = "empty_file"
REJECT_UNREADABLE = "unreadable"
REJECT_DIFFERENT_PERSON = "different_person"

# What the whole request should do once every photo has been judged.
OUTCOME_SAVE = "save"
OUTCOME_NONE_ACCEPTED = "none_accepted"
OUTCOME_NEEDS_CONFIRMATION = "needs_confirmation"


@dataclass(slots=True)
class PhotoResult:
    """One uploaded file's verdict, in the order the operator chose them.

    `index` is the position in the request and NOT a database id: the page
    draws the results against the thumbnails still on screen, and after a
    partial save some of those thumbnails have no row behind them.
    """

    index: int
    filename: str
    accepted: bool
    reason: str | None = None
    detail: str | None = None
    similarity: float | None = None
    enrollment_id: str | None = None
    quality_score: float | None = None
    det_score: float | None = None

    def as_dict(self) -> dict[str, Any]:
        return {k: v for k, v in asdict(self).items()}


@dataclass(slots=True)
class UploadedPhoto:
    """A file as it arrived, before anything has looked at the pixels."""

    index: int
    filename: str
    data: bytes = field(repr=False)


def reject_reason_for(message: str) -> str:
    """Turn the enrolment service's refusal sentence into a code the page can
    branch on.

    The sentences come from `EnrollmentService.prepare_face` and from
    `_decode_image`, which are the only two places a single photo can be
    refused for what is in it. Matching on prose is fragile, which is exactly
    why the result carries a code as well -- the SENTENCE still travels, so
    the operator reads the specific reason ("face quality rejected: too small")
    and the page reads the category.
    """
    text = (message or "").lower()
    if "no face detected" in text:
        return REJECT_NO_FACE
    if "quality rejected" in text:
        return REJECT_QUALITY
    if "could not decode" in text or "empty file" in text:
        return REJECT_UNREADABLE
    if "landmark" in text or "no embedding" in text:
        # The detector found a face the recognizer cannot turn into a vector.
        # Practically this is the same outcome as a quality refusal -- an
        # unusable photo -- and saying "quality" is closer to true than
        # inventing a fifth category nobody can act on differently.
        return REJECT_QUALITY
    return REJECT_QUALITY


def too_many_message(count: int, max_photos: int) -> str:
    return (
        f"{count} photos were sent and at most {max_photos} can be added at once -- "
        "remove some and try again"
    )


def collect_photos(
    pairs: Iterable[tuple[str, bytes]],
    *,
    max_photos: int,
) -> list[UploadedPhoto]:
    """Turn the request's files into the list the route will work through.

    `pairs` is (filename, bytes) in request order: the caller has already put
    the new `files` field and the legacy single `file` field in that order, so
    a client that sends both does not get the same photo twice from here.

    Refuses rather than truncates. Silently dropping the sixth photo would
    show the operator five results for six thumbnails and leave them to work
    out which one the system ignored.
    """
    photos: list[UploadedPhoto] = []
    seen: set[bytes] = set()
    for name, data in pairs:
        # Byte-identical duplicates are the same photo chosen twice -- easy to
        # do when picking from a phone's gallery, and enrolling it twice adds a
        # second vector that can only ever agree with the first, which makes
        # the gallery look richer than it is.
        if data and data in seen:
            continue
        if data:
            seen.add(data)
        photos.append(UploadedPhoto(index=len(photos), filename=name or "photo", data=data))
    if not photos:
        raise ValueError("at least one photo is required")
    if len(photos) > max_photos:
        raise ValueError(too_many_message(len(photos), max_photos))
    return photos


def request_outcome(results: list[PhotoResult], *, confirmed: bool) -> str:
    """What to do with a request whose photos have all been judged.

    Three answers, and the order of the checks is the whole point:

      * nothing was accepted -> OUTCOME_NONE_ACCEPTED. The route must leave no
        person behind. The old route created the person FIRST and enrolled
        afterwards, so a photo with no face in it produced a person with no
        face on file -- a name in the list that no camera can ever match, and
        one that then blocks the name for the real attempt.
      * a photo looks like somebody else and the operator has not said
        otherwise -> OUTCOME_NEEDS_CONFIRMATION, and again nothing is written.
        Checked BEFORE "save", because the one thing worse than refusing a good
        photo is quietly adding a stranger's face to a person's gallery: from
        then on the cameras answer with this person's name for that stranger.
      * otherwise -> OUTCOME_SAVE, with the rejected photos reported alongside.
    """
    if not any(r.accepted for r in results):
        return OUTCOME_NONE_ACCEPTED
    if not confirmed and any(r.reason == REJECT_DIFFERENT_PERSON for r in results):
        return OUTCOME_NEEDS_CONFIRMATION
    return OUTCOME_SAVE


def different_person_detail(similarity: float, threshold: float) -> str:
    """The sentence that goes with a 409, in numbers an operator can repeat.

    Deliberately says what was compared and how close it came. "This may be a
    different person" on its own gives them nothing to judge with; the figure
    is what makes a deliberate 'add anyway' an informed act rather than a
    reflex.
    """
    return (
        f"this photo is {similarity:.2f} similar to the first accepted photo, "
        f"below the {threshold:.2f} needed to treat them as the same person -- "
        "confirm if you are sure it is them"
    )


def different_person_detail_gallery(similarity: float, threshold: float) -> str:
    """Same refusal, for a photo added to somebody already enrolled."""
    return (
        f"this photo is {similarity:.2f} similar to the photos already on file "
        f"for this person, below the {threshold:.2f} needed to treat them as "
        "the same person -- confirm if you are sure it is them"
    )


def rejection_summary(results: list[PhotoResult]) -> list[str]:
    """One sentence per refused photo, named by file, for a 422 body.

    Named by FILE and not by position: the operator picked these from a folder
    and knows them by name, and "photo 3" means nothing once the thumbnails
    have been cleared off the screen.
    """
    return [
        f"{r.filename}: {r.detail or r.reason or 'rejected'}"
        for r in results
        if not r.accepted
    ]
