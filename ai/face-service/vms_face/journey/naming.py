"""What counts as a camera's NAME, in the one place every answer reads it from.

This service keeps its own camera table and fills it in itself: switching AI on
for a monitor inserts a row with the monitor id in BOTH the code and the name
column (`_resolve_or_create_camera` in api/routes/legacy.py), and the update
branch never touches the name again. So the name column holds a database id for
nearly every camera, and this service has never held a camera's real name.

The real name belongs to the VMS and is attached by the gateway on the way out
(`attachCameraNames` in backend/src/controllers/personTracker.controller.js).
What this module decides is the narrow question that remains: whether the name
this service happens to hold is a name at all, or the id showing through.

It lived in three places -- the journey route, the map builder and the PDF
report -- and three copies of one rule drift: a camera named on one screen and
not on another reads as two cameras to the person comparing them.

NOTHING here ever invents a substitute. No "Camera 01", no placeholder, no
empty string, no monitor id. The caller gets None and says "Unnamed camera",
which is the truth about a camera nobody has named.
"""
from __future__ import annotations

from typing import Any

# Words that arrive in a name column meaning "no name". Treating them as names
# puts the word "Unknown" on a card as though somebody had typed it.
_NON_NAMES = {"unknown", "none", "null"}

# Below this many characters a hex string is a word ("decade", "beef"), not a
# key. Monitor ids and uuids are 24 and 32 hex digits.
_ID_MIN_LEN = 16


def is_human_camera_label(value: Any) -> bool:
    """Could a person have typed this, or is it a database key?

    The browser applies the same test (`looksLikeId` in the SPA's
    journey-model.js). The two must agree, or one of them labels a camera the
    other refuses to.
    """
    if value is None:
        return False
    text = str(value).strip()
    if not text:
        return False
    compact = text.replace("-", "").replace("_", "")
    if len(compact) >= _ID_MIN_LEN and all(ch in "0123456789abcdefABCDEF" for ch in compact):
        return False
    if text.lower() in _NON_NAMES:
        return False
    return True


def human_camera_name(name: Any, code: Any = None) -> str | None:
    """The stored name when somebody actually typed one, else nothing.

    Two rules, because the auto-created row defeats the first one on its own:

      * a name that is plainly an id is not a name;
      * a name equal to the camera's code is the monitor id echoed back. A
        monitor id of plain hex is caught above, but one like "GATE-01" reads
        as a name and would print as one.
    """
    if not is_human_camera_label(name):
        return None
    text = str(name).strip()
    if code is not None and text == str(code).strip():
        return None
    return text
