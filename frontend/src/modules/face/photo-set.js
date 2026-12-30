/**
 * Several photos of one person, as the add form and the edit screen handle
 * them: how many may be chosen, which files are refused before any upload,
 * and what the server's per-photo verdicts say on screen.
 *
 * The form took ONE photo, and a face enrolled from one angle is recognised
 * from that angle: a person enrolled front-on walks past a camera mounted to
 * their left and the system does not know them. The storage was never the
 * limit -- the service has always held a list of photos per person -- so the
 * whole of this feature is the picker, the strip of previews, and reading the
 * answer back honestly when some photos were taken and some were not.
 *
 * Pure (no React, no DOM, no network), so it runs under `node --test`. The
 * decisions that must not live in untestable code are the ones that lose the
 * operator's work: which of five photos was refused and why, and whether a
 * refused request left a person behind.
 */

/** The ceiling, in step with the face service's `enrollment_max_photos`. */
export const MAX_PHOTOS = 5;

/** The per-file size ceiling, in step with the API's FACE_IMAGE_MAX_MB. */
export const MAX_IMAGE_MB = 20;
export const MAX_IMAGE_BYTES = MAX_IMAGE_MB * 1024 * 1024;

/**
 * The ceiling for the WHOLE request, which is not five times the per-file one.
 *
 * Five photos at the per-file maximum is about 100 MB, and the CDN in front of
 * this refuses any single body over 100 MB -- at the edge, before our servers,
 * so no server-side setting can lift it and nothing in the application logs
 * would say why the upload failed. The same number the bulk ZIP form uses as
 * its single-shot ceiling, for the same reason.
 *
 * Refused HERE rather than there, because a refusal we control can say which
 * photo crossed the line and what to do about it. In practice nobody meets it:
 * five phone photos are 40-60 MB.
 */
export const MAX_TOTAL_MB = 80;
export const MAX_TOTAL_BYTES = MAX_TOTAL_MB * 1024 * 1024;

/**
 * Said on the form, because it is the one sentence that makes the feature
 * work. "Up to 5 photos" tells somebody they may add more; it does not tell
 * them WHICH more, and five front-on photos of the same face are five copies
 * of one angle and buy nothing.
 */
export const PHOTO_HINT = 'Add front, left and right views';

/* ── Choosing files ─────────────────────────────────────────────────────── */

/**
 * Fold newly picked or dropped files into the set already on screen.
 *
 * Returns `{ photos, rejected }` and NEVER throws: picking eight photos is an
 * ordinary thing to do, and the form has to keep the five it can take and say
 * what happened to the rest. Each rejection names the file, because the
 * operator picked these out of a folder and knows them by name.
 *
 * `photos` entries are `{ file, key }`, plus `origin` when the photo came from
 * somewhere other than the operator's own file picker. The key is what React draws by and
 * what a remove button removes by -- a name is not unique (two folders can
 * each hold `photo.jpg`) and an index shifts under every removal, so neither
 * can identify a row that is about to be deleted.
 */
export function addPhotos(current, incoming, { max = MAX_PHOTOS, origin = null } = {}) {
  const photos = [...(current || [])];
  const rejected = [];
  for (const file of Array.from(incoming || [])) {
    if (!file) continue;
    if (!String(file.type || '').startsWith('image/')) {
      rejected.push({ name: file.name || 'file', reason: 'type', message: `${file.name || 'This file'} is not an image — pick a JPG, PNG or WEBP.` });
      continue;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      const mb = Math.round(file.size / (1024 * 1024));
      rejected.push({ name: file.name || 'file', reason: 'size', message: `${file.name || 'This photo'} is ${mb} MB. Maximum ${MAX_IMAGE_MB} MB — try a smaller or resized photo.` });
      continue;
    }
    // The same file picked twice is easy to do when choosing from a phone's
    // gallery, and enrolling it twice adds a vector that can only ever agree
    // with the one already there -- which makes the gallery look richer than
    // it is, and costs the 1:N search a row on every frame for nothing.
    if (photos.some((p) => samePhoto(p.file, file))) {
      rejected.push({ name: file.name || 'file', reason: 'duplicate', message: `${file.name || 'This photo'} is already in the list.` });
      continue;
    }
    const totalSoFar = photos.reduce((sum, p) => sum + (p.file?.size || 0), 0);
    if (totalSoFar + file.size > MAX_TOTAL_BYTES) {
      rejected.push({
        name: file.name || 'file',
        reason: 'total',
        message: `These photos come to more than ${MAX_TOTAL_MB} MB together — ${file.name || 'this photo'} was not added. Add it on its own afterwards.`,
      });
      continue;
    }
    if (photos.length >= max) {
      rejected.push({ name: file.name || 'file', reason: 'limit', message: `Only ${max} photos can be added at once — ${file.name || 'this photo'} was not added.` });
      continue;
    }
    // `origin` marks a photo the operator did not choose -- today, the live
    // detection they clicked on. The strip labels those, because a picture
    // that simply appeared on the form, with nothing saying where it came
    // from, is a picture nobody can check before it becomes somebody's
    // identity. Absent on a photo picked from disk: its own file name says.
    photos.push({ file, key: photoKey(file, photos.length), ...(origin ? { origin } : {}) });
  }
  return { photos, rejected };
}

/** Two File objects that are the same picked photo. */
function samePhoto(a, b) {
  if (!a || !b) return false;
  return a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
}

let seq = 0;
function photoKey(file, index) {
  seq += 1;
  return `${file.name || 'photo'}-${file.size}-${index}-${seq}`;
}

/** Remove one photo by its key. Pure: returns the new list. */
export function removePhoto(photos, key) {
  return (photos || []).filter((p) => p.key !== key);
}

/* ── Reading the answer back ────────────────────────────────────────────── */

/**
 * What the server said about each photo, in the order they were sent, as the
 * strip needs it. Accepts the camelCase the backend relays in an error's
 * `details` AND the snake_case the face service puts in a success body, because
 * the same verdicts arrive by both routes.
 */
export function readPhotoResults(payload) {
  const list = Array.isArray(payload) ? payload : (payload?.photos || payload?.details?.photos || []);
  return (Array.isArray(list) ? list : []).map((p, i) => ({
    index: Number.isFinite(Number(p?.index)) ? Number(p.index) : i,
    filename: String(p?.filename || ''),
    accepted: p?.accepted === true,
    reason: p?.reason ?? null,
    detail: p?.detail ?? null,
    similarity: Number.isFinite(Number(p?.similarity)) ? Number(p.similarity) : null,
    enrollmentId: p?.enrollmentId ?? p?.enrollment_id ?? null,
  }));
}

/**
 * The sentence under the form after a save, from the verdicts.
 *
 * It says the number ACCEPTED, not the number sent. "Added Priya Sharma" after
 * a request of three photos of which one was refused is the message that costs
 * the operator the most: they believe three angles are on file, the camera to
 * the left of the door never recognises her, and nothing ever says why.
 */
export function savedSummary(name, results) {
  const kept = results.filter((r) => r.accepted).length;
  const lost = results.length - kept;
  const photos = kept === 1 ? '1 photo' : `${kept} photos`;
  if (lost === 0) return `“${name}” added with ${photos}.`;
  const dropped = lost === 1 ? '1 photo was not used' : `${lost} photos were not used`;
  return `“${name}” added with ${photos} — ${dropped}. See the reasons below.`;
}

/**
 * Did the request leave a person behind?
 *
 * `false` for the two refusals that save nothing -- nothing usable, and "this
 * may be a different person" -- and that is what the form keys the decision to
 * KEEP THE NAME AND THE PHOTOS ON SCREEN on. Clearing them would make the
 * operator type the name again and re-pick five files to fix one of them.
 */
export function savedAnyone(outcomeKind) {
  return outcomeKind !== 'no-usable-photo' && outcomeKind !== 'different-person';
}

/**
 * Read a failed add. Returns `{ kind, message, similarity, threshold, results }`.
 *
 * `kind` is read off the server's CODE, never off its sentence: the page
 * branches on it, and a copy edit must not be able to move a branch. The codes
 * come from the face service and are relayed by the gateway unchanged.
 *
 *   name-taken        someone of this name is already enrolled -- ask which
 *   different-person  a photo may be somebody else -- ask, then resend confirmed
 *   no-usable-photo   nothing had a usable face in it; nobody was added
 *   failed            everything else, including an outage
 */
export function addPhotosOutcome(err, fallbackMessage = 'Could not add this person.') {
  const body = err?.response?.data || {};
  const code = body.code || null;
  const status = err?.response?.status || null;
  const details = body.details || {};
  const results = readPhotoResults(details);
  const base = {
    message: body.message || err?.message || fallbackMessage,
    similarity: Number.isFinite(Number(details.similarity)) ? Number(details.similarity) : null,
    threshold: Number.isFinite(Number(details.threshold)) ? Number(details.threshold) : null,
    results,
    reasons: Array.isArray(details.reasons) ? details.reasons : [],
  };
  if (code === 'PERSON_NAME_TAKEN') return { kind: 'name-taken', ...base };
  if (code === 'PHOTO_DIFFERENT_PERSON') {
    return {
      kind: 'different-person',
      ...base,
      message: 'This may be a different person. Add anyway?',
    };
  }
  if (code === 'NO_USABLE_PHOTO') {
    return {
      kind: 'no-usable-photo',
      ...base,
      message: base.reasons.length
        ? 'None of these photos could be used, so nobody was added.'
        : base.message,
    };
  }
  if (code === 'LAST_PHOTO') return { kind: 'last-photo', ...base };
  if (status === 422 && results.length) return { kind: 'no-usable-photo', ...base };
  return { kind: 'failed', ...base };
}

/**
 * Why one photo was refused, in words an operator can act on.
 *
 * The server's own sentence is preferred where it sent one -- it is the only
 * thing that knows WHICH quality rule bit ("too small", "too dark") -- and
 * these are the fallbacks for the code alone.
 */
export const REJECT_WORDING = {
  no_face: 'No face was found in this photo.',
  quality: 'The face in this photo is not clear enough to enrol.',
  empty_file: 'This file was empty.',
  unreadable: 'This file could not be read as an image.',
  different_person: 'This may be a different person.',
};

export function rejectWording(result) {
  if (!result) return '';
  return result.detail || REJECT_WORDING[result.reason] || 'This photo was not used.';
}

/**
 * May this photo be removed?
 *
 * Only an administrator, and never the LAST one. A person with no photos is
 * not a person the cameras can ever match: they stay in the list, stay in the
 * reports and stay in attendance, and are never recognised again. The server
 * refuses it too (409 LAST_PHOTO) -- this is so the button is not offered,
 * because an action that is always refused reads as a broken page.
 */
export function canRemovePhoto({ canEdit, total }) {
  return Boolean(canEdit) && Number(total) > 1;
}
