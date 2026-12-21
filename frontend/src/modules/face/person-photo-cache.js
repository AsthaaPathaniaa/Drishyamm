/**
 * Enrolled photos, fetched once per person and shared by every row that shows
 * them.
 *
 * Why the photo is fetched at all, rather than put in an `<img src>`:
 *
 *   - every request to this app carries the login as an Authorization header,
 *     and an `<img>` cannot send a header, so a plain URL answers 401 for
 *     everybody;
 *   - the other way round — putting the token in the URL — writes a WORKING
 *     CREDENTIAL into the browser history, into the referrer of anything the
 *     page loads next, and into every proxy log between here and the server.
 *
 * So it is fetched like any other authenticated call and handed to the image
 * as an object URL.
 *
 * The cache is per person and lives as long as the page. Without it, typing in
 * the search box or switching category tab re-downloaded every face that was
 * already on screen.
 */

// person id -> Promise<objectURL | null>
const CACHE = new Map();

/**
 * @param personId  whose photo
 * @param fetchBlob (id) => Promise<Blob>; injected so this file can be tested
 *                  without a network or a DOM
 * @param makeUrl   Blob -> string; defaults to URL.createObjectURL
 */
export function photoFor(personId, fetchBlob, makeUrl = (blob) => URL.createObjectURL(blob)) {
  if (!personId) return Promise.resolve(null);
  if (!CACHE.has(personId)) {
    CACHE.set(
      personId,
      Promise.resolve()
        .then(() => fetchBlob(personId))
        .then((blob) => (blob && blob.size > 0 ? makeUrl(blob) : null))
        // A person with no stored image answers 404, which is an ORDINARY
        // answer here and not a failure: the row falls back to initials.
        // Remembered as null so it is not asked for again on every re-render.
        .catch(() => null),
    );
  }
  return CACHE.get(personId);
}

/**
 * Forget ONE person's cached photo.
 *
 * Needed once a person's photos can be added to and removed: the cache holds
 * their BEST photo, and removing that photo leaves every avatar on screen
 * showing a face the gallery no longer has -- the operator presses remove, the
 * strip updates, and the circle beside the name goes on showing the photo they
 * just deleted until the page is reloaded.
 */
export function forgetPerson(personId, revoke = (url) => URL.revokeObjectURL(url)) {
  const pending = CACHE.get(personId);
  if (!pending) return Promise.resolve();
  CACHE.delete(personId);
  return Promise.resolve(pending).then((url) => { if (url) revoke(url); }).catch(() => {});
}

/**
 * Drop everything, revoking the object URLs.
 *
 * Called when the signed-in account changes: these are photographs of
 * identified people, and the next operator at the same machine must not be
 * handed the last organisation's faces out of this tab's memory.
 */
export function forgetPersonPhotos(revoke = (url) => URL.revokeObjectURL(url)) {
  const pending = Array.from(CACHE.values());
  CACHE.clear();
  return Promise.all(
    pending.map((p) => Promise.resolve(p).then((url) => { if (url) revoke(url); }).catch(() => {})),
  );
}

/** How many people are remembered. Exported for the tests. */
export function cachedCount() {
  return CACHE.size;
}
