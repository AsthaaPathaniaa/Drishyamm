/**
 * Known people: what the list shows, who may change it, and what a refused
 * save means.
 *
 * The page used to read its list out of `localStorage['ai-watchlist-roster']`,
 * which is a record of what THIS BROWSER uploaded. So a class imported as a
 * bulk ZIP never appeared, a colleague's enrolments never appeared, and
 * signing in on a second machine showed an empty list for an account with a
 * hundred faces on file. The list is now the server's, and everything here is
 * about reading that list correctly.
 *
 * Pure (its one import is another pure file, by relative path), so it runs
 * under `node --test` — the project has no
 * DOM test library, and "may this person be edited?" and "what do we tell
 * somebody whose save was refused?" are exactly the questions that must not
 * be decided in untestable code.
 */

/* ── Vocabulary ─────────────────────────────────────────────────────────── */

/**
 * What someone is. Mirrors PersonRole in the face service
 * (vms_face/domain/enums.py) and PERSON_ROLES in the backend's Joi schema.
 *
 * `blacklist` is deliberately not here. It used to be a CATEGORY, so flagging
 * a member of staff overwrote the fact that they were staff; migration 0010
 * moved it onto its own watch level and nothing may write it as a category
 * again.
 */
export const CATEGORIES = [
  { value: 'student',  label: 'Student'  },
  { value: 'staff',    label: 'Staff'    },
  { value: 'faculty',  label: 'Faculty'  },
  { value: 'security', label: 'Security' },
  { value: 'visitor',  label: 'Visitor'  },
  { value: 'unknown',  label: 'Not set'  },
];

/**
 * The categories a FORM offers when somebody is being added.
 *
 * The five real ones, and not `unknown`. "Not set" is a state people are
 * already in -- everyone enrolled before the picker existed is in it -- but it
 * is not an answer worth offering on a form that is asking about one person
 * who is standing there. The whole reason this picker exists is that the add
 * form used to produce uncategorised people by default, and an option that
 * reproduces the default would leave the defect in place.
 *
 * Shared by the single-add form and the bulk form, so the two cannot drift
 * into offering different categories for the same gallery.
 */
export const FORM_CATEGORIES = CATEGORIES.filter((c) => c.value !== 'unknown');

/** How hard the system reacts when this person is recognised. */
export const WATCH_LEVELS = [
  { value: 'none',      label: 'None'      },
  { value: 'watchlist', label: 'Watchlist' },
  { value: 'blacklist', label: 'Blacklist' },
];

/** The label for a stored category, including one we have never heard of. */
export function categoryLabel(role) {
  const found = CATEGORIES.find((c) => c.value === String(role || '').toLowerCase());
  return found ? found.label : 'Not set';
}

/* ── One person, as the page reads them ─────────────────────────────────── */

/**
 * Fold one `/api/ai/watchlist` row into the shape the page renders.
 *
 * The id is the important part. Every action on this page used to be keyed on
 * the NAME — delete included — and two people called Priya Sharma are one row
 * and one delete. The server has always had an id; the page simply never
 * carried it.
 */
export function normalizePerson(face) {
  if (!face) return null;
  const id = face.person_id ?? face.personId ?? face.id ?? null;
  const name = String(face.name ?? face.full_name ?? '').trim();
  if (!id || !name) return null;
  const level = String(face.watch_level ?? face.watchLevel ?? 'none').toLowerCase();
  return {
    id: String(id),
    name,
    role: String(face.role ?? 'unknown').toLowerCase(),
    images: Number.isFinite(Number(face.images)) ? Number(face.images) : 0,
    externalId: face.external_id ?? face.externalId ?? null,
    // An unreadable level is treated as "not flagged" HERE, where the question
    // is whether to draw a badge. That is the opposite of how an ALERT reads a
    // missing level (see alertWatchName) and the two defaults point opposite
    // ways on purpose: a list must not invent a flag nobody set, and an alarm
    // must not get quieter because a value could not be read.
    watchLevel: WATCH_LEVELS.some((l) => l.value === level) ? level : 'none',
    watchNote: face.watch_note ?? face.watchNote ?? null,
    isActive: face.is_active !== false,
    addedAt: face.created_at ?? face.createdAt ?? null,
    updatedAt: face.updated_at ?? face.updatedAt ?? null,
  };
}

/** The whole list, dropping rows with no id or no name rather than rendering blanks. */
export function normalizePeople(faces) {
  return (Array.isArray(faces) ? faces : []).map(normalizePerson).filter(Boolean);
}

/* ── Badges ─────────────────────────────────────────────────────────────── */

/**
 * The badge on a row: `null` when the person is not flagged.
 *
 * Amber for Watchlist, red for Blacklist. Before the split, both were red and
 * both said "Watchlist", so a person banned from the site and a person merely
 * being kept an eye on produced an identical row.
 */
export function watchBadge(level) {
  const value = String(level || 'none').toLowerCase();
  if (value === 'watchlist') return { label: 'Watchlist', tone: 'warning' };
  if (value === 'blacklist') return { label: 'Blacklist', tone: 'danger' };
  return null;
}

/**
 * What an ALERT that already exists is called — re-exported so the page has
 * one import, while the rule itself lives in core/services/watch-level.js and
 * is read identically by the alert wording and the AI Feed.
 */
export { alertWatchName } from '../../core/services/watch-level.js';

/* ── Tabs ───────────────────────────────────────────────────────────────── */

/**
 * The category strip above the list. A person who is flagged appears under
 * BOTH their category and their level — a flagged member of staff is still
 * staff, and the Staff tab that hid them was the bug the level split exists
 * to end.
 */
export const BASE_TABS = [
  { id: 'all',       label: 'All'      },
  { id: 'staff',     label: 'Staff'    },
  { id: 'student',   label: 'Students' },
  { id: 'faculty',   label: 'Faculty'  },
  { id: 'security',  label: 'Security' },
  { id: 'visitor',   label: 'Visitors' },
  { id: 'watchlist', label: 'Watchlist' },
  { id: 'blacklist', label: 'Blacklist' },
];

/** Is this person shown under this tab? */
export function inTab(person, tab) {
  if (!person) return false;
  if (!tab || tab === 'all') return true;
  if (tab === 'watchlist' || tab === 'blacklist') return person.watchLevel === tab;
  return person.role === tab;
}

/**
 * The tabs to draw, with a count each.
 *
 * "Not set" is appended only when somebody actually has no category. Everyone
 * enrolled before the category picker worked is stored as `unknown`, so on a
 * real account most of the list is uncategorised: without this tab every
 * category reads 0 and the people are nowhere, which looks like a list that
 * failed to load rather than a field nobody filled in.
 */
export function tabsFor(people) {
  const rows = Array.isArray(people) ? people : [];
  const tabs = BASE_TABS.map((t) => ({ ...t, count: rows.filter((p) => inTab(p, t.id)).length }));
  const unset = rows.filter((p) => p.role === 'unknown').length;
  if (unset > 0) tabs.push({ id: 'unknown', label: 'Not set', count: unset });
  return tabs;
}

/** The rows on screen: the chosen tab, then the name search. */
export function filterPeople(people, { tab = 'all', query = '' } = {}) {
  const needle = String(query || '').trim().toLowerCase();
  return (Array.isArray(people) ? people : [])
    .filter((p) => inTab(p, tab))
    .filter((p) => !needle || p.name.toLowerCase().includes(needle));
}

/* ── Who may change a person ────────────────────────────────────────────── */

/** Role tiers that carry the AI capability. Mirror of ROLE_CAPABILITIES. */
const AI_ROLES = ['admin', 'user', 'manager', 'owner'];

/**
 * May this account edit or delete people?
 *
 * The login payload carries `capabilities`, which is the same list the backend
 * gates the route on — so the screen and the server agree, including for an
 * account on a CUSTOM role whose name is not one of the four tiers. The role
 * fallback is for a `user` object written to localStorage by an older sign-in,
 * before capabilities were included: without it, everyone would be shown a
 * read-only page until they signed in again.
 *
 * This is the SCREEN's decision, not the boundary. The route refuses the same
 * accounts (requireCapability(USE_AI) in ai.routes.js); hiding the pencil only
 * stops an operator being offered an action that would 403.
 */
export function canEditPeople(user) {
  if (!user) return false;
  if (Array.isArray(user.capabilities)) return user.capabilities.includes('use_ai');
  return AI_ROLES.includes(String(user.role || '').toLowerCase());
}

/* ── Saving ─────────────────────────────────────────────────────────────── */

/** A level above "none" needs a reason on file; the face service returns 422 otherwise. */
export function noteRequired(level) {
  const value = String(level || 'none').toLowerCase();
  return value === 'watchlist' || value === 'blacklist';
}

/**
 * The edit, as the fields that actually changed.
 *
 * Only changed fields are sent, because the face service distinguishes an
 * ABSENT field from a null one: absent leaves a value alone, null clears it.
 * Sending the whole form on every save would re-write — and re-audit — fields
 * nobody touched, and would stamp a watch level's author and timestamp again
 * every time somebody corrected a spelling.
 */
export function changedFields(before, draft) {
  const out = {};
  if (!before || !draft) return out;
  const name = String(draft.name ?? '').trim();
  if (name && name !== before.name) out.full_name = name;
  if (draft.role && draft.role !== before.role) out.role = draft.role;
  const ext = String(draft.externalId ?? '').trim();
  if (ext !== String(before.externalId ?? '')) out.external_id = ext || null;
  const level = String(draft.watchLevel ?? 'none').toLowerCase();
  if (level !== before.watchLevel) out.watch_level = level;
  const note = String(draft.watchNote ?? '').trim();
  // The reason only travels while a level is in force. Clearing the level
  // clears the reason in the service, so sending both would be describing the
  // same change twice.
  if (noteRequired(level) && note !== String(before.watchNote ?? '')) out.watch_note = note;
  return out;
}

/** Nothing to send is not an error; it is a Save that changes nothing. */
export function hasChanges(fields) {
  return !!fields && Object.keys(fields).length > 0;
}

/**
 * What a refused save means to the person who pressed Save.
 *
 * The important case is the one that looks like a failure and is not: a 409 or
 * a 429 means the NAME was refused and EVERYTHING ELSE SAVED. Told "save
 * failed", an operator retypes the category they already changed — or worse,
 * believes the watch level they just set did not take.
 *
 * It is keyed on the backend's machine-readable `code`, not on the sentence:
 * the sentence is written for a human and a copy edit to it would otherwise
 * silently turn "mostly saved" back into "failed".
 *
 * @param err      the axios rejection
 * @param attempted the field names that were sent, so the message can name
 *                  what did save
 */
export function saveOutcome(err, attempted = []) {
  const status = err?.response?.status ?? err?.status ?? null;
  const data = err?.response?.data || {};
  const code = typeof data.code === 'string' ? data.code : '';
  const sentence = typeof data.message === 'string' && data.message ? data.message : '';
  const others = (Array.isArray(attempted) ? attempted : []).filter((f) => f !== 'full_name');

  if (code === 'PERSON_RENAME_DISABLED' || status === 409) {
    return {
      kind: 'rename-refused',
      savedTheRest: others.length > 0,
      message: others.length
        ? 'The name was not changed — renaming is not available yet. Your other changes were saved.'
        : 'The name was not changed — renaming is not available yet.',
    };
  }
  if (code === 'PERSON_RENAME_TOO_SOON' || status === 429) {
    // The service's own sentence ends in a machine timestamp
    // ("...allowed at 2026-12-20T11:04:19+00:00"). Shown as-is that puts an
    // ISO string in front of a guard, so the time is pulled out and written
    // the way the rest of the app writes times.
    const when = nextRenameAt(sentence);
    const whenText = when
      ? when.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
      : null;
    const head = whenText
      ? `The name was not changed — it can only change once a day. You can rename this person after ${whenText}.`
      : 'The name was not changed — it can only change once a day.';
    return {
      kind: 'rename-too-soon',
      savedTheRest: others.length > 0,
      nextRenameAt: when,
      message: others.length ? `${head} Your other changes were saved.` : head,
    };
  }
  if (status === 422) {
    return {
      kind: 'rejected',
      savedTheRest: false,
      message: sentence || 'Give a reason before putting someone on a watch list.',
    };
  }
  if (status === 401 || status === 403) {
    return { kind: 'no-access', savedTheRest: false, message: 'You do not have permission to change this person.' };
  }
  if (status === 404) {
    return { kind: 'gone', savedTheRest: false, message: 'This person is no longer on the list.' };
  }
  return {
    kind: 'failed',
    savedTheRest: false,
    message: sentence || 'Could not save — the AI service may be offline.',
  };
}

/** Does this outcome mean the dialog should close and the list reload? */
export function savedSomething(outcome) {
  return !!outcome && outcome.savedTheRest === true;
}

/**
 * When the next rename is allowed, from the 429's own sentence.
 *
 * The service puts an ISO timestamp in its message. Parsing it back out is
 * ugly, but the alternative — showing the raw sentence — puts
 * "2026-12-20T11:04:19.512Z" in front of a guard.
 */
export function nextRenameAt(message) {
  const m = /(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})?)/.exec(String(message || ''));
  if (!m) return null;
  const when = new Date(m[1]);
  return Number.isNaN(when.getTime()) ? null : when;
}


/* ── Adding somebody ────────────────────────────────────────────────────── */

/**
 * The fields the add form posts.
 *
 * Built here rather than in the component for the same reason the edit screen's
 * are: a level that travels without its reason is refused by the service, and a
 * level the operator never set must not travel at all. Absent means "use the
 * service's default", so an empty string is never sent in place of a choice.
 */
export function addFields(draft = {}) {
  const out = {};
  const name = String(draft.name ?? '').trim();
  if (name) out.name = name;
  if (draft.role) out.role = String(draft.role);
  const level = String(draft.watchLevel ?? 'none').toLowerCase();
  if (level !== 'none') {
    out.watch_level = level;
    const note = String(draft.watchNote ?? '').trim();
    if (note) out.watch_note = note;
  }
  // Only once the operator has actually been asked and has answered. Sending
  // it by default would restore the silent merge the 409 exists to stop.
  if (draft.allowDuplicate === true) out.allow_duplicate_name = true;
  return out;
}

/**
 * Everyone already enrolled under this name.
 *
 * The page holds the whole gallery, so when the service refuses a name as
 * taken it does not need to be told WHO took it -- it can say so itself, with
 * their photo and how many photos they already have. That is the difference
 * between "this name exists" and "is this her?".
 */
export function matchesByName(people, name) {
  const wanted = String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!wanted) return [];
  return (Array.isArray(people) ? people : []).filter(
    (p) => String(p?.name ?? '').trim().toLowerCase().replace(/\s+/g, ' ') === wanted,
  );
}

/**
 * What a refused ADD means to the person who pressed the button.
 *
 * Keyed on the backend's `code` before its status, like saveOutcome: a 409 is
 * "this name is taken" on this route and "renaming is switched off" on the
 * edit route, and a page that matched on the sentence would break on the next
 * copy edit.
 *
 * `name-taken` is the one that is not a failure. Nothing was created and
 * nothing was lost -- the service is asking a question it cannot answer
 * itself, because two people genuinely may share a name.
 */
export function addOutcome(err) {
  const status = err?.response?.status ?? err?.status ?? null;
  const data = err?.response?.data || {};
  const code = typeof data.code === 'string' ? data.code : '';
  const sentence = typeof data.message === 'string' && data.message ? data.message : '';

  if (code === 'PERSON_NAME_TAKEN' || status === 409) {
    return { kind: 'name-taken', message: sentence || 'Someone of this name is already enrolled.' };
  }
  if (status === 422) {
    // The service's own sentence: "a reason is required...", "no face found in
    // the image", "unknown category 'staf'". Each of them tells the operator
    // what to change, which our own wording could only blur.
    return { kind: 'rejected', message: sentence || 'That photo or those details were refused.' };
  }
  if (status === 401 || status === 403) {
    return { kind: 'no-access', message: 'You do not have permission to add people.' };
  }
  if (status === 413) {
    return { kind: 'rejected', message: 'That photo is too large.' };
  }
  return { kind: 'failed', message: sentence || 'Upload failed \u2014 the AI service may be offline.' };
}
