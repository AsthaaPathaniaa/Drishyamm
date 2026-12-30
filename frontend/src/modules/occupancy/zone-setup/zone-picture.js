/**
 * What a drawing surface asks the server for, and what it says about the
 * picture it got.
 *
 * WHY THIS EXISTS
 *
 * Opening a counting area used to show a picture, then four seconds later
 * REPLACE it with a worse one. Two requests: the first asks only for a picture
 * the server already holds (`?cached=1`, which never makes it grab), and the
 * second -- fired on a timer when live had not played -- asks without that
 * flag, which makes the server take a fresh frame. Those two grabs are not the
 * same thing. A saved reference picture comes from the camera's MAIN stream at
 * up to 1280 px; an ordinary snapshot request prefers the SUB stream at 640 px
 * and a lower JPEG quality. So the second answer arrived blurrier than the
 * first, replaced it on screen, and -- because the server caches a still for a
 * minute -- handed the softer one to every other page too.
 *
 * The scene a zone is drawn on does not move. A second picture of it buys
 * nothing, so the rule here is: ask for what is held; if the server holds
 * NOTHING, ask it to take one, and ask immediately rather than after a wait;
 * once a picture is on screen, never ask again. The sharpness problem then
 * disappears without touching the server, because the one grab left -- a
 * camera with no saved picture at all -- already takes the saved-quality path.
 *
 * Pure, so it runs under `node --test`: the decision is the part worth pinning,
 * and it was previously spread across a timer, a boolean and a hook argument
 * in a .jsx the runner cannot reach.
 */

/**
 * The next request a surface should make, from what has come back so far.
 *
 * @param snap the `useSnapshot` entry for this camera, or null before the
 *        first answer. `url` means a picture is held; `fromCache` says the
 *        answer came from a cached-only ask; `error` is the HTTP status.
 * @returns {'cached'|'grab'|null} `cached` = `?cached=1`, never grabs.
 *          `grab` = let the server take one. `null` = ask for nothing.
 */
export function nextAsk(snap) {
  // Nothing has come back yet: ask for what is held. This is the only ask that
  // can never cost the recorder anything.
  if (!snap) return 'cached';
  // A picture is on screen. It is never replaced -- not by a sharper one, not
  // by a newer one. Furniture moving is answered by "Update saved picture",
  // which the operator chooses, with the picture's date beside it.
  if (snap.url) return null;
  // The cached-only ask came back empty (404 not_cached). The server holds no
  // picture for this camera, so there is nothing to protect: grab one, now.
  if (snap.fromCache) return 'grab';
  // A grab has answered. Whatever it said -- a picture, or a 409 saying why
  // there is none -- is final for this opening.
  return null;
}

/**
 * The chip over the picture: what it is, and when it was taken.
 *
 * Without live video the picture IS the truth on screen, so its age has to be
 * visible. An offline camera says so plainly rather than looking current.
 *
 * @returns {{ label: string, at: Date, stale: boolean, title: string }|null}
 *          null when there is no picture to label.
 */
export function pictureChip({ snap, offline } = {}) {
  if (!snap?.url) return null;
  // `stale` is the server's own X-Snapshot-Stale: the picture is older than it
  // would like, usually because the camera could not be reached to re-take it.
  const stale = Boolean(snap.stale);
  if (offline) {
    return {
      label: 'Offline',
      at: snap.at,
      stale,
      title: 'The camera is offline. This is its last saved picture.',
    };
  }
  return {
    label: 'Reference picture',
    at: snap.at,
    stale,
    title: stale
      ? 'The newest picture saved for this camera, and not a recent one. Re-take it with "Update saved picture".'
      : 'The saved picture this zone is drawn on. Re-take it with "Update saved picture".',
  };
}

/**
 * Why there is no picture at all, in the operator's words.
 *
 * Only a real answer counts. A cached-only miss means "not held", which is on
 * its way to becoming a grab (see `nextAsk`) -- saying "no picture" then would
 * be wrong a second later.
 *
 * NONE OF THESE STOP THE WORK, and the copy must not pretend they do. The
 * drawing surface sits ABOVE the picture and is independent of it (ZoneCanvas
 * renders the media `pointer-events-none`), so a zone can be placed on an
 * empty surface and saved exactly as it would be over a picture. This text
 * used to end "so there is nothing to draw on", which read as a dead end and
 * sent operators away from a page that was still working -- on testing, for
 * every camera at once, the day the surface stopped falling back to live
 * video. What IS worth saying is that the scene is not visible, and -- when
 * the camera's size is unknown too -- that the surface's shape is a guess.
 *
 * @returns {{ title: string, detail: string, health: boolean }|null}
 */
export function noPicture(snap) {
  if (!snap || snap.url || !snap.error || snap.fromCache) return null;
  if (snap.reason === 'never_connected') {
    return {
      title: 'Never connected',
      detail: 'This camera has not sent a picture yet. The zone can still be drawn and saved, on an empty surface.',
      health: true,
    };
  }
  if (snap.reason === 'expired') {
    // Was 'No recent picture', from when an overdue picture was refused and
    // this was the only word for it. An overdue picture is now served (see the
    // service's loadSaved), so reaching here means there is no saved picture
    // at all -- "no recent" would have the operator hunting for an old one
    // that does not exist.
    return {
      title: 'No picture saved',
      detail: 'No picture of this camera is saved. The zone can still be drawn and saved, on an empty surface.',
      health: true,
    };
  }
  return {
    title: 'No picture yet',
    detail: 'Still trying to reach the camera.',
    health: false,
  };
}

/**
 * The line under "Update saved picture" in the canvas bar's menu.
 *
 * The action was already there; what was missing is WHEN the picture it
 * replaces was taken. Without live video on the drawing surface, nothing else
 * on the page could tell an operator whether the scene they are drawing on is
 * this morning's or last November's -- and a zone drawn against a view that has
 * since moved counts the wrong doorway without ever looking broken.
 *
 * Says nothing about a camera nobody has asked about: an absent cache entry is
 * "not asked yet", not "no picture".
 *
 * @returns {{ kind: 'taken', at: Date }|{ kind: 'none' }|null}
 */
export function savedPictureNote(snap) {
  if (!snap) return null;
  if (snap.url) return { kind: 'taken', at: snap.at };
  // A real answer with no picture: the server holds none for this camera.
  // A cached-only miss is on its way to a grab, so it says nothing yet.
  if (snap.error && !snap.fromCache) return { kind: 'none' };
  return null;
}
