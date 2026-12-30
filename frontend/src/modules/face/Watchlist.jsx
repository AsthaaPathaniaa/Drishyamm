import { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Users, UsersRound, Upload, Trash2, CheckCircle2, AlertCircle, UserRoundPlus,
  X, Archive, Database, Download, Clock, FileArchive, RefreshCw, Search,
  GraduationCap, Briefcase, Shield, UserCheck, Info, Zap, Pencil, BookOpen, Users2,
} from 'lucide-react';
import { REFUSED, removalMessage, removalOutcome } from './watchlist-removal';
import { Card } from '@/core/ui/card';
import { Button } from '@/core/ui/button';
import { Input } from '@/core/ui/input';
import { Badge } from '@/core/ui/badge';
import { Progress } from '@/core/ui/progress';
import { Separator } from '@/core/ui/separator';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/core/ui/tooltip';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/core/ui/dialog';
import { ConfirmDialog } from '@/core/ui/confirm-dialog';
import { OperationsPage, PageHeader, PageContent, PageTabs } from '@/core/layout/OperationsPage';
import { aiService } from '@/core/services/ai';
import api from '@/core/services/api';
import { useAuthStore } from '@/core/store/authStore';
import { aiFailure, FAILURE } from '@/core/services/ai-failure';
import PersonAvatar from './PersonAvatar';
import EditPersonDialog from './EditPersonDialog';
import {
  addFields, addOutcome, canEditPeople, categoryLabel, filterPeople, FORM_CATEGORIES,
  matchesByName, normalizePeople, noteRequired, tabsFor, watchBadge, WATCH_LEVELS,
} from './known-people';
import { peopleInZip, readZipTail } from './zip-folder-names';
import {
  MAX_IMAGE_BYTES, MAX_IMAGE_MB, MAX_PHOTOS, PHOTO_HINT,
  addPhotos, addPhotosOutcome, readPhotoResults, rejectWording, removePhoto,
  savedSummary,
} from './photo-set';
import {
  SEED_FETCH_FAILED, matchSizeWarning, seedCaption, seedFileName,
} from './detection-seed';

/* ─── helpers ─────────────────────────────────────────────────────────────── */
// Largest training archive we accept, end to end.
//
// A single request can never exceed the CDN's 100 MB body limit — it is rejected
// at the edge, before reaching our servers, so no server-side setting can lift
// it. Anything bigger is therefore sliced and sent as parts, which the API
// reassembles. That is why this ceiling is the API's own limit rather than the
// CDN's: chunking makes the edge limit a per-part concern, not a per-file one.
const MAX_ZIP_MB    = 500;
const MAX_ZIP_BYTES = MAX_ZIP_MB * 1024 * 1024;

// Above this we switch to the chunked path. Kept well under the 100 MB edge
// limit so a single request always has headroom for multipart overhead.
const SINGLE_SHOT_MAX_BYTES = 80 * 1024 * 1024;
const CHUNK_BYTES           = 20 * 1024 * 1024;

// The single-photo ceiling and the five-photo ceiling both live in
// photo-set.js now, because the EDIT screen enforces the same two and a second
// copy of either number is a copy that drifts. Kept in step with the API's own
// FACE_IMAGE_MAX_MB: the old 5 MB ceiling rejected ordinary phone photos,
// which are routinely 8-12 MB, and because the check runs in the browser the
// upload never left the machine and nothing in the server logs explained it.

// The local roster is gone. It used to hold this browser's own uploads in
// localStorage and WAS the list on screen, so a class imported as a bulk ZIP
// never appeared, a colleague's enrolments never appeared, and the same
// account on a second machine showed an empty list. The list now comes from
// GET /api/ai/watchlist, which is the gallery the cameras actually match
// against.
const fmtSize     = b => b > 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${(b / 1024).toFixed(0)} KB`;
const fmtDate     = d => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const fmtDateTime = d => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

// One category list for both forms, from known-people.js, which is also what
// the edit screen and the list tabs read. The bulk form used to carry its own
// four-option list, so "Faculty" existed on the edit screen and nowhere a
// person could actually be filed as one -- and the choice it did offer never
// left the browser.
const CATEGORY_ICONS = {
  student:  GraduationCap,
  staff:    Briefcase,
  faculty:  BookOpen,
  security: Shield,
  visitor:  UserCheck,
};
const CATEGORY_CHOICES = FORM_CATEGORIES.map(c => ({ ...c, Icon: CATEGORY_ICONS[c.value] || UserCheck }));

// The bulk form's extra answer, and only the bulk form's. A ZIP of a whole
// campus genuinely is mixed, and forcing one category on it would file the
// staff in it as students; the single-add form has no such excuse, because
// there is one person and the operator can see them.
const MIXED = '__mixed__';

// The two ways a face gets onto the list. Rendered as the shared segmented
// control in the page header rather than a tab strip on its own row — that row
// was costing 56px of the height the form needs to stay above the fold.
const MODES = [
  { id: 'individual', label: 'Individual Upload', Icon: Upload   },
  { id: 'bulk',       label: 'Bulk Dataset',      Icon: Database },
];

/* ═══════════════════════════════════════════════════════════════ */
export default function Watchlist() {
  const [mode, setMode]               = useState('individual');
  // How a detection clicked on the Live detections page gets here: the page
  // navigates with the detection in the router's state, and this form reads it
  // once and takes it back out of history.
  const location = useLocation();
  const navigate = useNavigate();

  // Who is signed in decides whether the pencil and the bin are offered at
  // all. It is not the boundary -- the route refuses the same accounts -- but
  // an operator must not be shown an action that would 403.
  const user      = useAuthStore(st => st.user);
  const canEdit   = canEditPeople(user);

  /* the enrolled list, from the server */
  const [people, setPeople]           = useState([]);
  const [peopleState, setPeopleState] = useState({ kind: 'loading', msg: '' });
  const [tab, setTab]                 = useState('all');
  const [editing, setEditing]         = useState(null);
  const [confirming, setConfirming]   = useState(null);

  /* individual */
  const [name, setName]               = useState('');
  // The category is a required answer now, so it starts unanswered. Defaulting
  // it to "Student" would have the form quietly filing whoever is added in a
  // hurry, which is the defect in a different coat.
  const [category, setCategory]       = useState('');
  const [watchLevel, setWatchLevel]   = useState('none');
  const [watchNote, setWatchNote]     = useState('');
  // The two questions the add form has to stop and ask. `confirmAdd` holds the
  // name being confirmed; `duplicate` holds the people already enrolled under
  // it, once the service has refused the name as taken.
  const [confirmAdd, setConfirmAdd]   = useState(null);
  const [duplicate, setDuplicate]     = useState(null);
  // The third question: one of these photos may not be the same person. Holds
  // the refusal (the similarity, the threshold and the per-photo verdicts) so
  // the box can show the figure rather than only the worry.
  const [mismatch, setMismatch]       = useState(null);
  // Up to five photos, as `{ file, key, url }`. A list, not one file, because
  // a face enrolled from one angle is recognised from that angle. `url` is an
  // object URL this component owns and must revoke.
  const [photos, setPhotos]           = useState([]);
  // What the service said about each photo of the request just sent, in the
  // order they were sent. Drawn against the thumbnails still on screen.
  const [photoResults, setPhotoResults] = useState([]);
  // Files refused before anything was uploaded -- not an image, too big, the
  // same file twice, or past the five. Separate from indivStatus so picking a
  // sixth photo does not wipe the "added successfully" line.
  const [pickNotice, setPickNotice]   = useState([]);
  const [imgDrag, setImgDrag]         = useState(false);
  // The live detection this form was opened from, when it was opened from one.
  // Held so the thumbnail can say which camera and when, and so the form can
  // warn that the face in it is too small for the cameras to match later.
  const [seed, setSeed]               = useState(null);
  const [seedNotice, setSeedNotice]   = useState('');
  const [indivStatus, setIndivStatus] = useState({ kind: 'idle', msg: '' });
  const [indivPct, setIndivPct]       = useState(0);
  const [filter, setFilter]           = useState('');
  // A removal that did not land. Held separately from `indivStatus`, which
  // belongs to the add form on the other side of the page -- an error about
  // deleting Aastha has no business appearing under the upload button.
  const [rosterStatus, setRosterStatus] = useState({ kind: 'idle', msg: '' });
  const fileRef = useRef(null);

  /* bulk */
  const [personType, setPersonType]   = useState('');
  // Who the archive says it is about, read from the ZIP's own index before
  // anything is uploaded. null while unread or unreadable.
  const [zipPeople, setZipPeople]     = useState(null);
  const [zipReading, setZipReading]   = useState(false);
  const [batchName, setBatchName]     = useState('');
  const [zipFile, setZipFile]         = useState(null);
  const [zipDrag, setZipDrag]         = useState(false);
  const [bulkStatus, setBulkStatus]   = useState({ kind: 'idle', msg: '', pct: 0 });
  const [datasets, setDatasets]       = useState([]);
  const [dsLoading, setDsLoading]     = useState(false);
  const zipRef = useRef(null);

  // One object URL per thumbnail, revoked when the component goes away. A page
  // that forgets leaks one image's memory per photo per visit, and this form
  // can hold five at a time.
  const photosRef = useRef(photos);
  photosRef.current = photos;
  useEffect(() => () => { photosRef.current.forEach(p => URL.revokeObjectURL(p.url)); }, []);

  /**
   * The enrolled people, from the gallery the cameras match against.
   *
   * A failure here is NOT reported as an outage by default: this endpoint
   * answers 403 when the account simply does not have face recognition
   * switched on, and 401 when the login has expired. An operator told "the
   * service is unreachable" waits for something that is never coming back.
   */
  const loadPeople = useCallback(async () => {
    setPeopleState(st => (st.kind === 'ready' ? st : { kind: 'loading', msg: '' }));
    try {
      const data = await aiService.listFaces();
      setPeople(normalizePeople(data?.faces));
      setPeopleState({ kind: 'ready', msg: '' });
    } catch (err) {
      const failure = aiFailure(err, 'Could not load the enrolled list — the AI service may be offline.');
      if (failure.kind === FAILURE.ABORTED) return;
      setPeopleState({ kind: 'error', msg: failure.message });
    }
  }, []);

  useEffect(() => { loadPeople(); }, [loadPeople]);

  const fetchDatasets = useCallback(async () => {
    setDsLoading(true);
    try { const r = await api.get('/ai/watchlist/datasets'); setDatasets(r.data?.datasets || []); }
    catch { /* silent */ }
    finally { setDsLoading(false); }
  }, []);

  /* ── individual ── */
  /**
   * Add picked or dropped files to the set, up to five.
   *
   * Every rule about which files are acceptable lives in photo-set.js, which is
   * pure and tested. What is left here is making the object URL and saying
   * what was refused: picking eight photos is an ordinary thing to do, and a
   * form that silently kept five of them would leave the operator to work out
   * which three it ignored.
   */
  const addFiles = list => {
    const chosen = Array.from(list || []);
    if (chosen.length === 0) return;
    const { photos: next, rejected } = addPhotos(photos, chosen, { max: MAX_PHOTOS });
    setPhotos(next.map(p => (p.url ? p : { ...p, url: URL.createObjectURL(p.file) })));
    setPickNotice(rejected.map(r => r.message));
    // A new photo makes last save's verdicts stale: they described a different
    // set of files, and leaving them on screen puts a red cross under a
    // thumbnail the operator has just replaced.
    setPhotoResults([]);
    if (rejected.length === 0) setIndivStatus({ kind: 'idle', msg: '' });
    if (fileRef.current) fileRef.current.value = '';
  };

  /** Take one photo back out of the set, and give its memory back with it. */
  const dropPhoto = key => {
    const gone = photos.find(p => p.key === key);
    if (gone) URL.revokeObjectURL(gone.url);
    setPhotos(removePhoto(photos, key));
    setPhotoResults([]);
    setPickNotice([]);
    if (fileRef.current) fileRef.current.value = '';
  };
  /**
   * The picture from the live detection the operator clicked on.
   *
   * Fetched HERE rather than carried from the other page: a router state entry
   * is browser history, and a few hundred kilobytes of JPEG stored in history
   * is paid for on every back and forward. The seed carries only where to get
   * it -- either the byte relay the detections page already shows it through,
   * or an event id that has to be signed for first.
   *
   * Returns a File, so the picture goes through exactly the same checks, the
   * same five-photo ceiling and the same per-photo verdicts as a photo picked
   * from disk. The one thing a seeded photo must not become is a second,
   * quieter upload path with rules of its own.
   */
  const fetchSeedPhoto = async detection => {
    let url = detection.src;
    if (!url && detection.eventId) {
      const res = await aiService.getSnapshotUrl(detection.eventId);
      url = res?.url || res?.data?.url || null;
    }
    if (!url) throw new Error('no snapshot url');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`snapshot ${res.status}`);
    const blob = await res.blob();
    if (!blob.size) throw new Error('empty snapshot');
    // The relay answers image/jpeg, but a blob with no type at all would be
    // refused by addPhotos as "not an image" -- and refused about a picture
    // the operator never chose, which they cannot act on.
    const type = String(blob.type || '').startsWith('image/') ? blob.type : 'image/jpeg';
    return new File([blob], seedFileName(detection), { type });
  };

  /**
   * Arriving from Live detections: seed the form with that detection.
   *
   * The watch level comes with it. "Add to Watchlist" used to enrol with no
   * level at all, so the person was not on any list and no alert was ever
   * raised -- the one defect on that flow that nothing on screen revealed. The
   * level is PRESELECTED, not forced: the reason is still required and the
   * operator can still drop it back to None before saving.
   *
   * The seed is taken out of history as soon as it is read. Left there, a
   * refresh or a press of Back would re-seed a form the operator had already
   * cleared, and put a picture they removed on purpose back on screen.
   */
  const seededRef = useRef(false);
  useEffect(() => {
    const detection = location.state?.seedDetection || null;
    const level = location.state?.seedWatchLevel || null;
    if (!detection && !level) return undefined;
    if (seededRef.current) return undefined;
    seededRef.current = true;
    navigate(location.pathname, { replace: true, state: null });
    setMode('individual');
    if (level === 'watchlist' || level === 'blacklist') setWatchLevel(level);
    if (!detection) return undefined;
    setSeed(detection);
    let cancelled = false;
    (async () => {
      try {
        const file = await fetchSeedPhoto(detection);
        if (cancelled) return;
        const { photos: next } = addPhotos([], [file], { origin: seedCaption(detection) });
        setPhotos(next.map(ph => ({ ...ph, url: URL.createObjectURL(ph.file) })));
      } catch {
        // Not a dead end: the form still takes a photo from disk, which is
        // what it asked for before this feature existed. Saying so beats a
        // form that silently shows no picture and looks broken.
        if (!cancelled) setSeedNotice(SEED_FETCH_FAILED);
      }
    })();
    return () => { cancelled = true; };
  }, [location, navigate]);

  // `keepStatus` exists for the post-submit call: clearing the fields must not
  // also wipe the "added successfully" confirmation the user just earned.
  //
  // The CATEGORY survives a successful add and the WATCH LEVEL does not. A
  // class is enrolled one person after another and retyping "Student" forty
  // times is friction for its own sake; a level left behind would silently
  // flag the next person added, which is the one mistake on this form that
  // nobody would notice.
  const resetIndiv = ({ keepStatus = false, keepCategory = false, keepResults = false } = {}) => {
    photos.forEach(p => URL.revokeObjectURL(p.url));
    setName(''); setPhotos([]);
    setWatchLevel('none'); setWatchNote('');
    setPickNotice([]);
    // The seed belongs to the person who was just added, or to the form that
    // was just cleared. Left behind, its camera-and-time label would sit under
    // the NEXT person's first photo.
    setSeed(null); setSeedNotice('');
    // The per-photo verdicts outlive the thumbnails on a SUCCESSFUL save: they
    // are the only place that says one of the five was not used, and clearing
    // them with the form would leave the operator believing all five landed.
    if (!keepResults) setPhotoResults([]);
    if (!keepCategory) setCategory('');
    setIndivPct(0);
    if (!keepStatus) setIndivStatus({ kind: 'idle', msg: '' });
    if (fileRef.current) fileRef.current.value = '';
  };

  // What the form is still missing, in the order it is filled in. One sentence
  // rather than a mark against each field, because the action row is where the
  // operator is looking when they press the button.
  const indivGap = () => {
    if (!name.trim()) return 'Enter the person\u2019s full name.';
    if (!category)    return 'Choose what this person is \u2014 student, staff, faculty, security or visitor.';
    if (photos.length === 0) return 'Upload at least one clear face photo.';
    if (noteRequired(watchLevel) && !watchNote.trim()) {
      return 'Give a reason for the watch level \u2014 it is what anyone deciding about this person later will have to go on.';
    }
    return null;
  };

  /**
   * Press Add: read the name back before anything is written.
   *
   * The name is the one field that cannot be corrected afterwards. Renaming is
   * switched off until attendance stops identifying people by name, so the
   * only fix available today is to delete the person and add them again --
   * which throws away their photos, their sightings and the date they were
   * added. A confirmation that shows the typed name in large type costs one
   * keypress and is the only chance to catch "Rahul Shrama".
   */
  const submitIndiv = e => {
    e.preventDefault();
    const gap = indivGap();
    if (gap) { setIndivStatus({ kind: 'error', msg: gap }); return; }
    setIndivStatus({ kind: 'idle', msg: '' });
    setConfirmAdd(name.trim());
  };

  /**
   * Actually add the person, with every photo that is on screen.
   *
   * `allowDuplicate` is the operator's answer to "someone of this name is
   * already enrolled", and is never set by default. Without it the service
   * refuses, which is the point: it used to find-or-create by name, so a
   * second Priya Sharma's face was enrolled into the first Priya Sharma's
   * gallery and the cameras then answered with the wrong person's identity.
   *
   * `confirmDifferent` is their answer to the other question the service cannot
   * answer for itself -- "one of these photos may be a different person" --
   * and is never set by default for the same reason.
   *
   * NOTHING IS CLEARED ON A REFUSAL THAT SAVED NOBODY. A 422 where no photo had
   * a usable face, and a 409 where a photo may be somebody else, both leave no
   * person behind; wiping the name and the five thumbnails would make the
   * operator type the name again and re-pick five files to fix one of them.
   */
  const performAdd = async ({ allowDuplicate = false, confirmDifferent = false } = {}) => {
    const typed = name.trim();
    const sending = photos.map(p => p.file);
    setIndivStatus({ kind: 'loading', msg: '' });
    setIndivPct(0);
    setPickNotice([]);
    try {
      const data = await aiService.uploadFace(typed, sending, {
        ...addFields({ name: typed, role: category, watchLevel, watchNote, allowDuplicate }),
        ...(confirmDifferent ? { confirm_different_person: true } : {}),
        onUploadProgress: ev => {
          if (!ev?.total) return;
          setIndivPct(Math.max(0, Math.min(100, Math.round((ev.loaded * 100) / ev.total))));
        },
      });
      // The verdicts survive the form being cleared: they are the only place
      // that says one of the five photos was not used, and a page that cleared
      // them would have told the operator all five landed.
      const results = readPhotoResults(data);
      resetIndiv({ keepStatus: true, keepCategory: true, keepResults: true });
      setPhotoResults(results);
      setDuplicate(null);
      setMismatch(null);
      setIndivStatus({
        kind: 'success',
        msg: results.length ? savedSummary(typed, results) : `\u201C${typed}\u201D added successfully.`,
      });
      // Re-read the gallery rather than guessing at a row. The service decides
      // the person's id, their category and how many usable faces it kept, and
      // a locally invented row with none of those cannot be edited or deleted.
      loadPeople();
    } catch (err) {
      setIndivPct(0);
      const outcome = addPhotosOutcome(err, 'Upload failed \u2014 the AI service may be offline.');
      setPhotoResults(outcome.results);
      if (outcome.kind === 'name-taken') {
        // Not a failure: a question the service cannot answer for itself. The
        // page already holds the gallery, so it can say WHO has that name
        // instead of only that somebody does.
        setIndivStatus({ kind: 'idle', msg: '' });
        setDuplicate({ name: typed, matches: matchesByName(people, typed) });
        return;
      }
      if (outcome.kind === 'different-person') {
        // Also not a failure, and nobody was added. The thumbnails and the
        // name stay exactly where they are: the operator either removes the
        // odd photo or says it is them, and both answers need the set intact.
        setIndivStatus({ kind: 'idle', msg: '' });
        setMismatch(outcome);
        return;
      }
      setIndivStatus({ kind: 'error', msg: outcome.message });
      // Re-thrown so the confirmation box stays open with the reason on it,
      // instead of closing as though the person had been added.
      throw new Error(outcome.message);
    }
  };

  /**
   * "Yes, it is the same person" -- the photos join the record that exists.
   *
   * One request per photo, because the AI route that adds to an existing
   * person takes one file: the per-photo refusals it can raise (no face, a
   * face that may be somebody else) are about the gallery that is already
   * there, so each photo has to be judged against it on its own. Reported as a
   * count, so "3 of 4 added" is what the operator reads rather than a bare
   * success after one of them was refused.
   */
  const addPhotoToExisting = async (person, { confirmDifferent = false } = {}) => {
    const sending = photos.map(p => p.file);
    setIndivStatus({ kind: 'loading', msg: '' });
    setIndivPct(0);
    const results = [];
    let added = 0;
    try {
      for (const [i, file] of sending.entries()) {
        try {
          await aiService.addPersonPhoto(person.id, file, {
            confirmDifferent,
            onUploadProgress: ev => {
              if (!ev?.total) return;
              const share = Math.round((ev.loaded * 100) / ev.total);
              setIndivPct(Math.max(0, Math.min(100, Math.round(((i * 100) + share) / sending.length))));
            },
          });
          added += 1;
          results.push({ index: i, filename: file.name || 'photo', accepted: true, reason: null, detail: null, similarity: null, enrollmentId: null });
        } catch (err) {
          const outcome = addPhotosOutcome(err, 'This photo could not be added.');
          if (outcome.kind === 'different-person') {
            // Stop and ask, rather than quietly skipping it. A photo that may
            // be somebody else is the one refusal where carrying on would
            // leave the operator thinking the set went in whole.
            setIndivPct(0);
            setMismatch({ ...outcome, person, addedSoFar: added });
            setIndivStatus({ kind: 'idle', msg: '' });
            return;
          }
          results.push({
            index: i,
            filename: file.name || 'photo',
            accepted: false,
            reason: outcome.kind === 'no-usable-photo' ? 'no_face' : 'quality',
            detail: outcome.message,
            similarity: outcome.similarity,
            enrollmentId: null,
          });
        }
      }
      if (added === 0) {
        setIndivPct(0);
        setPhotoResults(results);
        setIndivStatus({ kind: 'error', msg: `No photo could be added to \u201C${person.name}\u201D.` });
        return;
      }
      resetIndiv({ keepStatus: true, keepCategory: true, keepResults: true });
      setPhotoResults(results);
      setDuplicate(null);
      setMismatch(null);
      const kept = added === 1 ? '1 photo' : `${added} photos`;
      const lost = results.length - added;
      setIndivStatus({
        kind: 'success',
        msg: lost === 0
          ? `${kept} added to \u201C${person.name}\u201D.`
          : `${kept} added to \u201C${person.name}\u201D \u2014 ${lost === 1 ? '1 photo was not used' : `${lost} photos were not used`}. See the reasons below.`,
      });
      loadPeople();
    } finally {
      if (indivStatus.kind === 'loading') setIndivPct(0);
    }
  };
  /**
   * Remove one person from the gallery.
   *
   * BY ID, not by name. The old call deleted by name, and an account with two
   * people called Priya Sharma had one row for them both and one delete for
   * them both -- on a privacy control, removing the wrong Priya while the
   * right one goes on being matched.
   *
   * It also used to swallow the server's refusal and delete locally anyway:
   *
   *     try { await aiService.deleteFace(entry.name); } catch { }
   *     saveRoster(roster.filter(...));          // ran regardless
   *
   * So a failed removal LOOKED like a successful one -- the person vanished
   * from the screen and went on being recognised. Now the list is re-read from
   * the server afterwards, so what is on screen is what the gallery holds,
   * whichever way the call went. The wording lives in watchlist-removal.js,
   * pure and tested.
   */
  const deletePerson = async person => {
    setRosterStatus({ kind: 'idle', msg: '' });
    let outcome; let failure;
    try {
      await aiService.deletePerson(person.id);
      outcome = removalOutcome();
    } catch (err) {
      failure = err;
      outcome = removalOutcome(err);
    }
    setRosterStatus(removalMessage(person.name, outcome, failure));
    await loadPeople();
    // A refusal is re-thrown so the shared confirm dialog stays open with the
    // reason on it, instead of closing as though the person had gone.
    if (outcome === REFUSED) throw failure || new Error('Removal was refused.');
  };

  /* ── bulk ── */
  const setZip = f => {
    if (!f) return;
    if (!f.name.toLowerCase().endsWith('.zip')) { setBulkStatus({ kind: 'error', msg: 'Only .zip files are accepted.', pct: 0 }); return; }
    // Files above the API's own ceiling can't be rescued by chunking, so refuse
    // them here — while we can still explain what to do — rather than after a
    // long upload.
    if (f.size > MAX_ZIP_BYTES) {
      const mb = Math.round(f.size / (1024 * 1024));
      setBulkStatus({
        kind: 'error',
        msg: `This ZIP is ${mb} MB. Maximum ${MAX_ZIP_MB} MB — please split it into smaller batches and upload them one after another.`,
        pct: 0,
      });
      return;
    }
    setZipFile(f); setBulkStatus({ kind: 'idle', msg: '', pct: 0 });
    readZipPeople(f);
  };

  /**
   * Who this archive is about, read before anything is uploaded.
   *
   * A bulk upload CREATES PEOPLE, and until now the operator found out which
   * ones twelve hours later from the list -- by which time a stray wrapper
   * folder, a `__MACOSX` directory or a misspelt name had already produced
   * people nobody asked for. A name typed into the form beside this one gets a
   * confirmation box for exactly that reason; a hundred names out of a folder
   * tree had nothing.
   *
   * It reads the ZIP's own index off the end of the file -- no unpacking, no
   * upload -- so a 300 MB archive costs one small read. If it cannot be read,
   * the form says so and the upload still goes ahead: this is a preview, and
   * the face service remains the thing that decides what is really in there.
   */
  const readZipPeople = async f => {
    setZipPeople(null);
    setZipReading(true);
    try {
      const { tail, tailOffset } = await readZipTail(f) || {};
      setZipPeople(tail ? peopleInZip(tail, tailOffset) : null);
    } catch {
      setZipPeople(null);
    } finally {
      setZipReading(false);
    }
  };

  const resetBulk = () => {
    setZipFile(null); setBatchName(''); setZipPeople(null);
    setBulkStatus({ kind: 'idle', msg: '', pct: 0 });
    if (zipRef.current) zipRef.current.value = '';
  };
  const submitBulk = async e => {
    e.preventDefault();
    if (!zipFile) return;
    if (!personType) {
      setBulkStatus({ kind: 'error', msg: 'Choose what these people are, or say the archive is mixed.', pct: 0 });
      return;
    }
    setBulkStatus({ kind: 'loading', msg: '', pct: 0 });
    try {
      // "Mixed" sends nothing, so the face service applies its own default and
      // everyone lands under Not set -- which is what the Not set tab on the
      // list is for. Sending a category nobody chose would file a whole campus
      // as students and nothing on screen would say it had happened.
      const category = personType === MIXED ? '' : personType;
      const label    = batchName.trim() || zipFile.name;

      if (zipFile.size <= SINGLE_SHOT_MAX_BYTES) {
        // Small enough to fit in one request — keep the simple path.
        const form = new FormData();
        form.append('dataset', zipFile);
        form.append('category', category);
        form.append('batchName', label);
        await api.post('/ai/watchlist/dataset', form, {
          headers: { 'Content-Type': 'multipart/form-data' },
          onUploadProgress: ev => setBulkStatus({ kind: 'loading', msg: '', pct: Math.round((ev.loaded * 100) / ev.total) }),
        });
      } else {
        // Too big for one request: slice it. Each part stays well under the
        // edge's body limit, and the API reassembles them.
        const totalChunks = Math.ceil(zipFile.size / CHUNK_BYTES);

        const { data: init } = await api.post('/ai/watchlist/dataset/chunk/init', {
          size: zipFile.size,
          filename: zipFile.name,
        });
        const uploadId = init?.uploadId;
        if (!uploadId) throw new Error('Could not start the upload.');

        for (let i = 0; i < totalChunks; i += 1) {
          const slice = zipFile.slice(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES);
          const form  = new FormData();
          form.append('uploadId', uploadId);
          form.append('index', String(i));
          form.append('chunk', slice, `${zipFile.name}.part${i}`);

          // eslint-disable-next-line no-await-in-loop -- parts are sent in order
          await api.post('/ai/watchlist/dataset/chunk', form, {
            headers: { 'Content-Type': 'multipart/form-data' },
            onUploadProgress: ev => {
              // Progress across the whole file, not just the current part —
              // a bar that resets on every chunk reads as though it is stuck.
              const done = i * CHUNK_BYTES + (ev.loaded || 0);
              const pct  = Math.min(99, Math.round((done * 100) / zipFile.size));
              setBulkStatus({ kind: 'loading', msg: `Uploading part ${i + 1} of ${totalChunks}…`, pct });
            },
          });
        }

        setBulkStatus({ kind: 'loading', msg: 'Assembling and processing…', pct: 99 });
        await api.post('/ai/watchlist/dataset/chunk/complete', {
          uploadId,
          filename: zipFile.name,
          totalChunks,
          category,
          batchName: label,
        });
      }
      setBulkStatus({ kind: 'success', msg: 'Dataset uploaded. Face recognition will be active within 12–24 hours.', pct: 100 });
      setZipFile(null); setBatchName(''); setZipPeople(null);
      // The gallery has grown. The list beside this form is the one place an
      // operator can check what the archive actually created, so it is re-read
      // rather than left showing the count from before the upload.
      loadPeople();
      if (zipRef.current) zipRef.current.value = '';
      fetchDatasets();
    } catch (err) {
      // A 413 should no longer be reachable for large files (they go out in
      // parts), so if one appears it means a single request was still too big —
      // most likely the edge limit tightened. Say so plainly rather than
      // repeating generic advice.
      const msg = err?.response?.status === 413
        ? `Upload rejected as too large (${MAX_ZIP_MB} MB maximum). If this ZIP is smaller than that, please report it — the size limit may have changed.`
        : err?.response?.data?.message || 'Upload failed. Please try again.';
      setBulkStatus({ kind: 'error', msg, pct: 0 });
    }
  };

  // The tabs and the rows, both derived from the one server list. A flagged
  // member of staff appears under Staff AND under their level: the tab that
  // hid them was the defect the level split exists to end.
  const tabs    = useMemo(() => tabsFor(people), [people]);
  const visible = useMemo(() => filterPeople(people, { tab, query: filter }), [people, tab, filter]);

  // A tab that disappears (the last uncategorised person was filed) must not
  // leave the page showing a tab that is no longer there, which renders as an
  // empty list with nothing selected.
  useEffect(() => {
    if (!tabs.some(t => t.id === tab)) setTab('all');
  }, [tabs, tab]);

  // Entering the bulk view is what pulls the upload history — the individual
  // view never needs it, so it is not fetched on mount.
  const switchMode = id => { setMode(id); if (id === 'bulk') fetchDatasets(); };

  /* ════════════════════════════════════════════════ RENDER ══ */
  // Frame, height, inset and header typography all come from OperationsPage —
  // the same shell Camera Setup, Health, Live View, Playback and Map use, so
  // this page inherits the viewport lock instead of re-deriving it. Inside it,
  // each form is header / scrolling body / pinned action row: the fields are
  // the only thing that can ever overflow, so Clear and Add to Watchlist stay
  // on screen at every window height.
  return (
    <OperationsPage>
      <PageHeader
        icon={UsersRound}
        title="Known people"
        description="Register known faces so cameras identify students, staff & security in real time."
        actions={
          <>
            {people.length > 0 && (
              <Badge variant="secondary" className="gap-1.5 px-3 py-1.5 text-body">
                <CheckCircle2 size={13} className="text-success" />
                {people.length} {people.length === 1 ? 'person' : 'people'} registered
              </Badge>
            )}
            {mode === 'bulk' && (
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-warning-line bg-warning-soft px-3 py-1 text-small font-semibold text-warning-ink">
                <Zap size={13} className="shrink-0" />
                Processing Time: 12–24 hrs
              </span>
            )}
            <PageTabs tabs={MODES} active={mode} onChange={switchMode} />
          </>
        }
      />

      <PageContent>
        {/* Two panes side by side as soon as there is room for them. The
            sidebar eats 256px, so `lg` here is ~700px of usable content —
            still comfortable for the form. Narrower than that the panes
            stack, and a stacked pair genuinely cannot fit one viewport, so
            this column scrolls as a whole rather than making each card
            scroll its own middle. */}
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto pr-1 min-[1284px]:grid min-[1284px]:grid-cols-12 min-[1284px]:items-stretch min-[1284px]:overflow-hidden">

        {mode === 'individual' ? (
          <>
            {/* ══════════════ INDIVIDUAL — add one face ══════════════ */}
            <Card className="flex w-full shrink-0 flex-col gap-0 overflow-hidden py-0 min-[1284px]:col-span-5 min-[1284px]:min-h-0">
              <form onSubmit={submitIndiv} className="flex flex-col min-[1284px]:min-h-0 min-[1284px]:flex-1">

                <div className="shrink-0 px-6 pb-4 pt-5">
                  <h2 className="text-sm font-semibold text-fg sm:text-base">Add a known face</h2>
                  <p className="mt-0.5 text-small text-fg-muted">
                    Provide the person&apos;s name and up to five clear photos of their face.
                  </p>
                </div>
                <Separator />

                <div className="flex flex-col gap-5 px-6 py-5 min-[1284px]:min-h-0 min-[1284px]:flex-1 min-[1284px]:overflow-y-auto">

                  {/* Step 1 — Name */}
                  <div className="shrink-0 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-small font-semibold uppercase tracking-wider text-fg-muted">
                        Full name
                      </label>
                      <span className="text-micro font-medium text-danger-ink">Required</span>
                    </div>
                    <Input
                      value={name}
                      onChange={e => { setName(e.target.value); if (indivStatus.kind === 'error') setIndivStatus({ kind: 'idle', msg: '' }); }}
                      placeholder="e.g. Rahul Sharma"
                      autoComplete="off"
                      className="h-11"
                    />
                  </div>

                  {/* Step 2 — Category. Required, and starting unanswered.
                      A default here would quietly file whoever is added in a
                      hurry, which is the defect this picker exists to end:
                      everybody enrolled before it showed up as "Not set" and
                      somebody had to open each one. */}
                  <div className="shrink-0 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-small font-semibold uppercase tracking-wider text-fg-muted">
                        What is this person?
                      </label>
                      <span className="text-micro font-medium text-danger-ink">Required</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {CATEGORY_CHOICES.map(({ value, label, Icon }) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={category === value}
                          onClick={() => { setCategory(value); if (indivStatus.kind === 'error') setIndivStatus({ kind: 'idle', msg: '' }); }}
                          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-body font-medium transition-all ${
                            category === value
                              ? 'border-brand bg-brand/10 text-brand-ink'
                              : 'border-line bg-surface-muted/20 text-fg-muted hover:bg-surface-muted/40 hover:text-fg'
                          }`}
                        >
                          <Icon size={14} className="shrink-0" />
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Step 3 — Watch level. Only for an account that may set
                      one: the route refuses the rest, and a form that appears
                      to accept a level and does not set one is worse than one
                      that does not offer it — the person looks flagged and
                      is not. */}
                  {canEdit && (
                    <div className="shrink-0 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-small font-semibold uppercase tracking-wider text-fg-muted">
                          Watch level
                        </label>
                        <span className="text-micro text-fg-muted">Most people need none</span>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        {WATCH_LEVELS.map(level => {
                          const active = watchLevel === level.value;
                          const tone = level.value === 'blacklist'
                            ? 'border-danger bg-danger/10 text-danger-ink'
                            : level.value === 'watchlist'
                              ? 'border-warning bg-warning-soft text-warning-ink'
                              : 'border-brand bg-brand/10 text-brand-ink';
                          return (
                            <button
                              key={level.value}
                              type="button"
                              aria-pressed={active}
                              onClick={() => {
                                setWatchLevel(level.value);
                                if (level.value === 'none') setWatchNote('');
                                if (indivStatus.kind === 'error') setIndivStatus({ kind: 'idle', msg: '' });
                              }}
                              className={`rounded-lg border px-3 py-2 text-body font-medium transition-all ${
                                active ? tone : 'border-line bg-surface-muted/20 text-fg-muted hover:bg-surface-muted/40 hover:text-fg'
                              }`}
                            >
                              {level.label}
                            </button>
                          );
                        })}
                      </div>
                      {noteRequired(watchLevel) && (
                        <div className="space-y-1.5 pt-1">
                          <div className="flex items-center justify-between">
                            <label className="text-small font-semibold uppercase tracking-wider text-fg-muted">
                              Reason
                            </label>
                            <span className="text-micro font-medium text-danger-ink">Required</span>
                          </div>
                          <textarea
                            value={watchNote}
                            onChange={e => { setWatchNote(e.target.value); if (indivStatus.kind === 'error') setIndivStatus({ kind: 'idle', msg: '' }); }}
                            rows={2}
                            placeholder="Why is this person being watched?"
                            className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-body outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
                          />
                          {/* Said out loud, because it is the only thing that
                              makes the reason worth typing: a flagged person
                              found months later with no note is a person
                              nobody can decide about. */}
                          <p className="text-micro text-fg-muted">
                            Kept on the person’s record for whoever has to decide about them later.
                            It never appears in an alert, an email or a report.
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Step 4 — Photos, up to five. Absorbs whatever height is
                      left over, and gives it back on short windows rather than
                      pushing the action row out of view.

                      Five and not one, because a face enrolled from one angle
                      is recognised from that angle: enrol a front-on photo and
                      the person walking past a camera mounted to their left is
                      a stranger to the system. The hint names the three views
                      that matter -- "up to 5 photos" on its own tells somebody
                      they may add more without telling them which more, and
                      five front-on shots of one face are five copies of one
                      angle. */}
                  <div className="flex min-h-0 flex-1 flex-col space-y-1.5">
                    <div className="flex shrink-0 items-center justify-between">
                      <label className="text-small font-semibold uppercase tracking-wider text-fg-muted">
                        Face photos
                      </label>
                      <span className="text-micro font-medium text-fg-muted">
                        {photos.length}/{MAX_PHOTOS}
                        <span className="mx-1.5 text-fg-disabled">·</span>
                        <span className="text-danger-ink">Required</span>
                      </span>
                    </div>
                    <p className="shrink-0 text-micro text-fg-muted">{PHOTO_HINT}</p>
                    <div
                      onClick={() => { if (photos.length < MAX_PHOTOS) fileRef.current?.click(); }}
                      onDragOver={e => { e.preventDefault(); setImgDrag(true); }}
                      onDragLeave={() => setImgDrag(false)}
                      onDrop={e => { e.preventDefault(); setImgDrag(false); addFiles(e.dataTransfer.files); }}
                      className={`relative min-h-[140px] max-h-[15rem] flex-1 overflow-y-auto rounded-lg border-2 border-dashed transition-colors ${
                        photos.length >= MAX_PHOTOS ? 'cursor-default border-line bg-surface-muted/20'
                        : photos.length > 0 ? 'cursor-pointer border-brand/40 bg-brand/5'
                        : imgDrag ? 'cursor-pointer border-brand/60 bg-brand/10'
                        : 'cursor-pointer border-line bg-surface-muted/20 hover:border-brand/40 hover:bg-brand/5'
                      }`}
                    >
                      <input
                        ref={fileRef}
                        type="file"
                        accept="image/*"
                        multiple
                        className="hidden"
                        onChange={e => addFiles(e.target.files)}
                      />
                      {photos.length > 0 ? (
                        <div className="grid grid-cols-3 gap-2 p-2 sm:grid-cols-5">
                          {photos.map((photo, i) => {
                            // The verdict for THIS photo, matched by position:
                            // the service answers in the order the files were
                            // sent, which is the order they are drawn in.
                            const verdict = photoResults.find(r => r.index === i) || null;
                            return (
                              <div
                                key={photo.key}
                                className={`group relative aspect-square overflow-hidden rounded-md border ${
                                  verdict && !verdict.accepted ? 'border-danger-line ring-1 ring-danger/30'
                                  : verdict ? 'border-success-line'
                                  : 'border-line'
                                }`}
                              >
                                <img src={photo.url} alt="" className="h-full w-full object-cover" />
                                {verdict ? (
                                  <span
                                    className={`absolute bottom-0 left-0 right-0 px-1 py-0.5 text-center text-micro font-semibold text-white ${
                                      verdict.accepted ? 'bg-success/80' : 'bg-danger/80'
                                    }`}
                                  >
                                    {verdict.accepted ? 'Added' : 'Not used'}
                                  </span>
                                ) : photo.origin ? (
                                  /* The one photo on this form the operator did
                                     not choose: it says which camera saw this
                                     face and when, because an unlabelled
                                     picture that simply appeared is one nobody
                                     can check before it becomes an identity.
                                     The verdict replaces it after a save --
                                     "Not used" is the more urgent of the two. */
                                  <span
                                    className="absolute bottom-0 left-0 right-0 truncate bg-black/70 px-1 py-0.5 text-center text-micro font-semibold text-white"
                                    title={`From this detection — ${photo.origin}`}
                                  >
                                    {photo.origin}
                                  </span>
                                ) : null}
                                <button
                                  type="button"
                                  onClick={ev => { ev.stopPropagation(); dropPhoto(photo.key); }}
                                  className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white transition hover:bg-black/80"
                                  title={photo.origin ? `Remove the picture from ${photo.origin}` : `Remove ${photo.file.name || 'this photo'}`}
                                  aria-label={photo.origin ? `Remove the picture from ${photo.origin}` : `Remove ${photo.file.name || 'this photo'}`}
                                >
                                  <X size={12} />
                                </button>
                              </div>
                            );
                          })}
                          {photos.length < MAX_PHOTOS ? (
                            <button
                              type="button"
                              onClick={ev => { ev.stopPropagation(); fileRef.current?.click(); }}
                              className="flex aspect-square flex-col items-center justify-center gap-1 rounded-md border border-dashed border-line text-fg-muted transition hover:border-brand/40 hover:text-brand-ink"
                            >
                              <Upload size={16} />
                              <span className="text-micro font-medium">Add</span>
                            </button>
                          ) : null}
                        </div>
                      ) : (
                        <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
                          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-line bg-surface-muted dark:border-line-strong dark:bg-surface-sunken">
                            <Upload size={20} className="text-fg-muted dark:text-brand-ink" />
                          </div>
                          <div>
                            <p className="text-body font-semibold">Drop photos or click to browse</p>
                            <p className="mt-0.5 text-small text-fg-muted">
                              Up to {MAX_PHOTOS} · JPG · PNG · WEBP · max {MAX_IMAGE_MB} MB each
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* The picture from the detection could not be fetched.
                      Said plainly, with the way round it: a form that showed
                      no picture and no reason looks broken, and the operator
                      came here from a face they were looking at. */}
                  {seedNotice && (
                    <div className="shrink-0 rounded-lg border border-warning-line bg-warning-soft px-3 py-2">
                      <p className="text-small font-medium text-warning-ink">{seedNotice}</p>
                    </div>
                  )}

                  {/* The face in the seeded picture is too small for the
                      cameras to ever match it. It still enrols -- the service
                      accepts it -- so without this line the operator leaves
                      believing this person is now recognised, and the person
                      walks past that same camera every day as a stranger. */}
                  {photos.some(ph => ph.origin) && matchSizeWarning(seed) && (
                    <div className="shrink-0 rounded-lg border border-warning-line bg-warning-soft px-3 py-2">
                      <p className="text-small font-medium text-warning-ink">{matchSizeWarning(seed)}</p>
                    </div>
                  )}

                  {/* Files refused before anything was uploaded. Kept apart
                      from the save result: picking a sixth photo must not wipe
                      the line that says the previous person was added. */}
                  {pickNotice.length > 0 && (
                    <div className="shrink-0 space-y-1 rounded-lg border border-warning-line bg-warning-soft px-3 py-2">
                      {pickNotice.map(msg => (
                        <p key={msg} className="text-small font-medium text-warning-ink">{msg}</p>
                      ))}
                    </div>
                  )}

                  {/* What happened to each photo, by NAME. The operator picked
                      these out of a folder and knows them by name; "photo 3"
                      means nothing once the thumbnails have been cleared, and
                      they are cleared on a successful save. */}
                  {photoResults.some(r => !r.accepted) && (
                    <div className="shrink-0 space-y-1.5 rounded-lg border border-line bg-surface-muted/20 px-3 py-2.5">
                      <p className="text-small font-semibold text-fg">Photos that were not used</p>
                      {photoResults.filter(r => !r.accepted).map(r => (
                        <p key={`${r.index}-${r.filename}`} className="text-small text-fg-muted">
                          <span className="font-medium text-fg">{r.filename || `Photo ${r.index + 1}`}</span>
                          {' \u2014 '}
                          {rejectWording(r)}
                        </p>
                      ))}
                    </div>
                  )}

                  {indivStatus.kind === 'error'   && <Alert kind="error"   icon={AlertCircle}>{indivStatus.msg}</Alert>}
                  {indivStatus.kind === 'success' && <Alert kind="success" icon={CheckCircle2}>{indivStatus.msg}</Alert>}
                  {indivStatus.kind === 'loading' && (
                    <div className="shrink-0 space-y-1.5">
                      <div className="flex justify-between text-small">
                        <span className="text-fg-muted">Uploading…</span>
                        <span className="font-semibold tabular-nums text-brand-ink">{indivPct}%</span>
                      </div>
                      <Progress value={indivPct} className="h-2" />
                    </div>
                  )}
                </div>

                {/* Action row — pinned, never scrolled past */}
                <Separator />
                <div className="flex shrink-0 flex-col gap-3 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => resetIndiv()}
                    disabled={indivStatus.kind === 'loading' || (!name && photos.length === 0 && !category)}
                    className="h-11 w-full px-6 sm:w-auto"
                  >
                    Clear
                  </Button>
                  <Button
                    type="submit"
                    disabled={!!indivGap() || indivStatus.kind === 'loading'}
                    className="h-11 gap-2 px-6"
                  >
                    {indivStatus.kind === 'loading'
                      ? <><BtnSpinner /> Adding…</>
                      : <><UserRoundPlus size={15} /> Add person</>}
                  </Button>
                </div>
              </form>
            </Card>

            {/* Known faces roster */}
            <Card className="flex w-full shrink-0 flex-col gap-0 overflow-hidden py-0 min-[1284px]:col-span-7 min-[1284px]:min-h-0">
              <div className="flex shrink-0 flex-col items-start justify-between gap-3 px-6 pb-4 pt-5 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <h2 className="text-sm font-semibold text-fg sm:text-base">Known faces</h2>
                  <p className="mt-0.5 text-small text-fg-muted">
                    View, search or manage faces registered in this list in real time.
                  </p>
                </div>
                <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto">
                  <div className="relative w-full sm:w-64">
                    <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted" />
                    <Input
                      value={filter}
                      onChange={e => setFilter(e.target.value)}
                      placeholder="Search by name..."
                      disabled={people.length === 0}
                      className="h-10 rounded-lg pl-9 text-small transition-all duration-200 hover:border-line-strong focus:border-brand focus:ring-2 focus:ring-brand/20 focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/20"
                    />
                  </div>
                  {/* The list is shared now, so it can change while you are
                      looking at it -- a colleague enrolling somebody, or a
                      bulk import finishing. The page does not poll (a list
                      that reorders under the cursor is worse than a stale
                      one), so re-reading it is a deliberate press. */}
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={loadPeople}
                    disabled={peopleState.kind === 'loading'}
                    title="Reload the enrolled list"
                    aria-label="Reload the enrolled list"
                    className="h-10 w-10 shrink-0"
                  >
                    <RefreshCw size={14} className={peopleState.kind === 'loading' ? 'animate-spin' : undefined} />
                  </Button>
                </div>
              </div>
              <Separator />
              {/* The category strip. It sits with the list, not in the page
                  header, because the header already carries Individual / Bulk
                  and two tab strips in one row read as one control. */}
              {people.length > 0 && (
                <div className="shrink-0 px-6 pt-4">
                  <PageTabs
                    tabs={tabs.map(t => ({ id: t.id, label: `${t.label} ${t.count}` }))}
                    active={tab}
                    onChange={setTab}
                  />
                </div>
              )}
              {/* Beside the list it is about, not under the upload form on the
                  other side of the page. A removal that did not land is the
                  one thing an operator must not miss here: the face is still
                  being matched. */}
              {rosterStatus.kind !== 'idle' && (
                <div
                  role={rosterStatus.kind === 'error' ? 'alert' : 'status'}
                  className={`mx-6 mt-4 flex items-start gap-2 rounded-lg border px-3 py-2 text-small font-medium ${
                    rosterStatus.kind === 'error'
                      ? 'border-danger-line bg-danger-soft text-danger-ink'
                      : 'border-success-line bg-success-soft text-success-ink'
                  }`}
                >
                  {rosterStatus.kind === 'error'
                    ? <AlertCircle size={14} className="mt-0.5 shrink-0" />
                    : <CheckCircle2 size={14} className="mt-0.5 shrink-0" />}
                  <span className="min-w-0 flex-1">{rosterStatus.msg}</span>
                  <button
                    aria-label="Dismiss"
                    className="shrink-0 opacity-70 transition hover:opacity-100"
                    onClick={() => setRosterStatus({ kind: 'idle', msg: '' })}
                    type="button"
                  >
                    <X size={13} />
                  </button>
                </div>
              )}
              <div className="max-h-[600px] overflow-y-auto pr-1 min-[1284px]:min-h-0 min-[1284px]:flex-1">
                {peopleState.kind === 'error' ? (
                  <div className="flex h-full flex-col items-center justify-center gap-3 px-6 py-16 text-center">
                    <AlertCircle size={22} className="text-danger-ink" />
                    <p className="max-w-sm text-body text-fg-muted">{peopleState.msg}</p>
                    <Button variant="outline" size="sm" className="gap-1.5" onClick={loadPeople}>
                      <RefreshCw size={13} /> Try again
                    </Button>
                  </div>
                ) : peopleState.kind === 'loading' ? (
                  <div className="flex h-full items-center justify-center px-6 py-16">
                    <p className="text-body text-fg-muted">Loading the enrolled list…</p>
                  </div>
                ) : people.length === 0 ? (
                  <EmptyState
                    icon={Users}
                    title="No faces registered yet"
                    body={
                      <>
                        Use the form on the left, or switch to{' '}
                        <span className="font-medium text-brand-ink">Bulk Dataset</span>{' '}
                        to import an entire class or team.
                      </>
                    }
                  />
                ) : visible.length === 0 ? (
                  <div className="flex h-full items-center justify-center px-6 py-16">
                    <p className="text-body text-fg-muted">
                      {filter
                        ? <>No results for &quot;<span className="text-fg">{filter}</span>&quot;</>
                        : 'Nobody is filed under this tab yet.'}
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-line">
                    {visible.map(entry => {
                      const badge = watchBadge(entry.watchLevel);
                      return (
                        /* Keyed on the id, not the name. Two people called
                           Priya Sharma were one row and one React key. */
                        <div key={entry.id} className="group flex items-center gap-3 px-6 py-3.5 transition hover:bg-surface-muted/30">
                          <PersonAvatar personId={entry.id} name={entry.name} images={entry.images} />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <p className="truncate text-body font-semibold">{entry.name}</p>
                              {badge ? (
                                <span
                                  className={`shrink-0 rounded-full border px-1.5 py-0.5 text-micro font-semibold ${
                                    badge.tone === 'warning'
                                      ? 'border-warning-line bg-warning-soft text-warning-ink'
                                      : 'border-danger-line bg-danger-soft text-danger-ink'
                                  }`}
                                >
                                  {badge.label}
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-0.5 flex items-center gap-1 text-caption text-fg-muted">
                              <CheckCircle2 size={10} className="text-success" />
                              {categoryLabel(entry.role)}
                              <span className="text-fg-disabled">·</span>
                              {entry.images} {entry.images === 1 ? 'photo' : 'photos'}
                              {entry.addedAt ? <><span className="text-fg-disabled">·</span>Added {fmtDate(entry.addedAt)}</> : null}
                            </p>
                          </div>
                          {/* Always visible, not hover-only. The bin used to
                              appear only under the cursor, so on a touch screen
                              there was no way to remove anybody at all. */}
                          <button
                            type="button"
                            onClick={() => setEditing(entry)}
                            className="rounded-md p-1.5 text-fg-muted transition hover:bg-brand/10 hover:text-brand-ink"
                            title={canEdit ? `Edit ${entry.name}` : `View ${entry.name}`}
                            aria-label={canEdit ? `Edit ${entry.name}` : `View ${entry.name}`}
                          >
                            <Pencil size={13} />
                          </button>
                          {canEdit ? (
                            <button
                              type="button"
                              onClick={() => setConfirming(entry)}
                              className="rounded-md p-1.5 text-fg-muted transition hover:bg-danger/10 hover:text-danger-ink"
                              title={`Remove ${entry.name}`}
                              aria-label={`Remove ${entry.name}`}
                            >
                              <Trash2 size={13} />
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </Card>
          </>
        ) : (
          <>
            {/* ══════════════ BULK — import a dataset ══════════════ */}
            <Card className="flex w-full shrink-0 flex-col gap-0 overflow-hidden py-0 min-[1284px]:col-span-5 min-[1284px]:min-h-0">
              <form onSubmit={submitBulk} className="flex flex-col min-[1284px]:min-h-0 min-[1284px]:flex-1">

                <div className="shrink-0 px-6 pb-3 pt-4">
                  <h2 className="text-sm font-semibold text-fg sm:text-base">Upload face dataset</h2>
                  <p className="mt-0.5 text-small text-fg-muted">
                    Upload a labelled ZIP of photos — your cameras will recognise them within 12–24 hours.
                  </p>
                </div>
                <Separator />

                {/* Scrolls only in the height-locked 2-col mode, so a short viewport
                    never presses the drop zone flush against the action row below. */}
                <div className="flex flex-col gap-3 px-6 py-3 min-[1284px]:min-h-0 min-[1284px]:flex-1 min-[1284px]:overflow-y-auto">

                  {/* What these people are. The same list as the form beside
                      this one, and it now reaches the people the ZIP creates:
                      until this, the choice was filed with the archive and
                      thrown away, so an archive uploaded as "Students"
                      produced a hundred people marked Not set. */}
                  <div className="shrink-0 space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-small font-semibold uppercase tracking-wider text-fg-muted">
                        What are these people?
                      </label>
                      <span className="text-micro font-medium text-danger-ink">Required</span>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {CATEGORY_CHOICES.map(({ value, label, Icon }) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={personType === value}
                          onClick={() => { setPersonType(value); if (bulkStatus.kind === 'error') setBulkStatus({ kind: 'idle', msg: '', pct: 0 }); }}
                          className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-body font-medium transition-all ${
                            personType === value
                              ? 'border-brand bg-brand/10 text-brand-ink'
                              : 'border-line bg-surface-muted/20 text-fg-muted hover:bg-surface-muted/40 hover:text-fg'
                          }`}
                        >
                          <Icon size={14} className="shrink-0" />
                          {label}
                        </button>
                      ))}
                      {/* The honest answer for an archive of a whole site.
                          Without it the operator has to pick a category that
                          is wrong for most of the batch, and a wrong category
                          is harder to find later than a missing one. */}
                      <button
                        type="button"
                        aria-pressed={personType === MIXED}
                        onClick={() => { setPersonType(MIXED); if (bulkStatus.kind === 'error') setBulkStatus({ kind: 'idle', msg: '', pct: 0 }); }}
                        className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-body font-medium transition-all ${
                          personType === MIXED
                            ? 'border-brand bg-brand/10 text-brand-ink'
                            : 'border-line bg-surface-muted/20 text-fg-muted hover:bg-surface-muted/40 hover:text-fg'
                        }`}
                      >
                        <Users2 size={14} className="shrink-0" />
                        Mixed
                      </button>
                    </div>
                    {personType === MIXED && (
                      <p className="text-micro text-fg-muted">
                        Everyone lands under <b>Not set</b> — the tab on the list beside this
                        one — so you can file them from there.
                      </p>
                    )}
                  </div>

                  {/* Batch name */}
                  <div className="shrink-0 space-y-1.5">
                    <label className="text-small font-semibold uppercase tracking-wider text-fg-muted">
                      Batch name <span className="font-normal normal-case text-fg-muted/60">(optional)</span>
                    </label>
                    <Input
                      value={batchName}
                      onChange={e => setBatchName(e.target.value)}
                      placeholder="e.g. Grade 10 — Semester 2"
                      className="h-11"
                    />
                  </div>

                  {/* Who the archive says it is about. Rendered under the
                      drop zone so it reads as a property of the chosen file,
                      and before the action row so it is seen before Upload. */}
                  {zipFile && (
                    <div className="shrink-0 rounded-lg border border-line bg-surface-muted/20 px-3.5 py-3">
                      {zipReading ? (
                        <p className="text-small text-fg-muted">Reading the archive…</p>
                      ) : zipPeople === null ? (
                        /* Honest about not knowing. An empty list here would
                           read as "this ZIP contains nobody" and stop an
                           upload that would have worked. */
                        <p className="text-small text-fg-muted">
                          Could not read this archive’s contents in the browser. The upload will
                          still work — the list of who it created appears beside this form
                          afterwards.
                        </p>
                      ) : (
                        <>
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-small font-semibold text-fg">
                              {zipPeople.names.length === 0
                                ? 'No photos found in this archive'
                                : `${zipPeople.names.length} ${zipPeople.names.length === 1 ? 'person' : 'people'}, ${zipPeople.photos} ${zipPeople.photos === 1 ? 'photo' : 'photos'}`}
                            </p>
                            {zipPeople.skipped > 0 && (
                              <span className="shrink-0 text-micro text-fg-muted">
                                {zipPeople.skipped} {zipPeople.skipped === 1 ? 'file' : 'files'} ignored
                              </span>
                            )}
                          </div>
                          {zipPeople.names.length === 0 ? (
                            <p className="mt-1 text-micro text-fg-muted">
                              Each person needs their own folder, with their photos inside it.
                            </p>
                          ) : (
                            <>
                              <ul className="mt-2 max-h-28 overflow-y-auto pr-1">
                                {zipPeople.names.map(person => (
                                  <li key={person.name} className="flex items-baseline justify-between gap-3 py-0.5 text-small">
                                    <span className="truncate text-fg">{person.name}</span>
                                    <span className="shrink-0 tabular-nums text-fg-muted">{person.photos}</span>
                                  </li>
                                ))}
                              </ul>
                              {/* The same warning the single-add form gives,
                                  for the same reason: these names become
                                  identities and cannot be corrected later. */}
                              <p className="mt-2 text-micro text-fg-muted">
                                Each folder name becomes that person’s name, and names cannot be
                                changed later. Check the spellings before uploading.
                              </p>
                            </>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {/* ZIP drop zone */}
                  <div className="flex min-h-0 flex-1 flex-col space-y-1.5">
                    <div className="flex shrink-0 items-center justify-between">
                      <label className="text-small font-semibold uppercase tracking-wider text-fg-muted">ZIP file</label>
                      <span className="text-micro font-medium text-danger-ink">Required</span>
                    </div>
                    <div
                      onClick={() => zipRef.current?.click()}
                      onDragOver={e => { e.preventDefault(); setZipDrag(true); }}
                      onDragLeave={() => setZipDrag(false)}
                      onDrop={e => { e.preventDefault(); setZipDrag(false); setZip(e.dataTransfer.files?.[0]); }}
                      className={`flex min-h-[140px] max-h-[13rem] flex-1 min-[1284px]:min-h-[112px] cursor-pointer items-center justify-center overflow-hidden rounded-lg border-2 border-dashed transition-colors ${
                        zipFile   ? 'border-brand/40 bg-brand/5'
                        : zipDrag ? 'border-brand/60 bg-brand/10'
                        :           'border-line bg-surface-muted/20 hover:border-brand/40 hover:bg-brand/5'
                      }`}
                    >
                      <input ref={zipRef} type="file" accept=".zip" className="hidden" onChange={e => setZip(e.target.files?.[0])} />
                      {zipFile ? (
                        <div className="flex w-full items-center gap-3 px-5">
                          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-brand/20 bg-brand/10">
                            <FileArchive size={20} className="text-brand" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-body font-semibold">{zipFile.name}</p>
                            <p className="text-small text-fg-muted">{fmtSize(zipFile.size)}</p>
                          </div>
                          <button
                            type="button"
                            onClick={ev => { ev.stopPropagation(); setZipFile(null); setZipPeople(null); if (zipRef.current) zipRef.current.value = ''; }}
                            className="shrink-0 rounded-md p-1.5 text-fg-muted transition hover:bg-surface-muted hover:text-fg"
                            title="Remove file"
                          >
                            <X size={14} />
                          </button>
                        </div>
                      ) : (
                        <div className="flex w-full items-center gap-3 px-5">
                          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-muted">
                            <FileArchive size={20} className="text-fg-muted" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-body font-semibold">Drop ZIP here or click to browse</p>
                            <p className="mt-0.5 text-small text-fg-muted">Max {MAX_ZIP_MB} MB · one folder per person · large archives upload in parts automatically</p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {bulkStatus.kind === 'loading' && (
                    <div className="shrink-0 space-y-1.5">
                      <div className="flex justify-between text-small">
                        <span className="text-fg-muted">Uploading…</span>
                        <span className="font-semibold tabular-nums text-brand-ink">{bulkStatus.pct}%</span>
                      </div>
                      <Progress value={bulkStatus.pct} className="h-2" />
                    </div>
                  )}
                  {bulkStatus.kind === 'error'   && <Alert kind="error"   icon={AlertCircle}>{bulkStatus.msg}</Alert>}
                  {bulkStatus.kind === 'success' && <Alert kind="success" icon={CheckCircle2}>{bulkStatus.msg}</Alert>}
                </div>

                <Separator />
                <div className="flex shrink-0 flex-col gap-3 px-6 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={resetBulk}
                    disabled={bulkStatus.kind === 'loading' || (!zipFile && !batchName)}
                    className="h-11 px-6"
                  >
                    Clear
                  </Button>
                  <Button
                    type="submit"
                    disabled={!zipFile || bulkStatus.kind === 'loading'}
                    className="h-11 w-full gap-2 px-6 sm:w-auto"
                  >
                    {bulkStatus.kind === 'loading'
                      ? <><BtnSpinner /> Uploading…</>
                      : <><Upload size={15} /> Upload Dataset</>}
                  </Button>
                </div>
              </form>
            </Card>

            {/* Right side: notice + history + format guide. This column is the
                one region allowed to scroll, so the form opposite it keeps its
                action row anchored. */}
            <div className="flex w-full shrink-0 flex-col min-[1284px]:col-span-7 min-[1284px]:min-h-0">

              <Card className="flex flex-col gap-0 overflow-hidden py-0 min-[1284px]:min-h-0 min-[1284px]:flex-1">
                <div className="flex shrink-0 items-center gap-3 px-6 pb-4 pt-5">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <h2 className="text-sm font-semibold text-fg sm:text-base">Upload history</h2>
                      <ZipStructureInfo />
                    </div>
                    <p className="mt-0.5 text-small text-fg-muted">Datasets you have submitted.</p>
                  </div>
                  <Button variant="ghost" size="icon" onClick={fetchDatasets} title="Refresh" className="h-8 w-8 shrink-0">
                    <RefreshCw size={14} className={dsLoading ? 'animate-spin' : ''} />
                  </Button>
                </div>
                <Separator />
                <div className="min-h-0 flex-1 overflow-y-auto">
                  {dsLoading ? (
                    <div className="flex flex-col items-center justify-center gap-3 py-16 text-fg-muted">
                      <span className="h-6 w-6 animate-spin rounded-full border-2 border-line-strong border-t-brand" />
                      <p className="text-body">Loading…</p>
                    </div>
                  ) : datasets.length === 0 ? (
                    <EmptyState icon={Archive} title="No uploads yet" body="Your uploaded datasets will appear here." />
                  ) : (
                    <div className="divide-y divide-line">
                      {datasets.map(ds => (
                        <div key={ds.key} className="group flex items-center gap-3 px-6 py-4 transition hover:bg-surface-muted/20">
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-brand/20 bg-brand/10">
                            <FileArchive size={18} className="text-brand" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-body font-semibold">{ds.originalName || ds.filename}</p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-2.5">
                              <span className="flex items-center gap-1 text-caption text-fg-muted">
                                <Clock size={10} /> {fmtDateTime(ds.lastModified)}
                              </span>
                              <span className="text-caption text-fg-muted">{fmtSize(ds.sizeBytes)}</span>
                            </div>
                          </div>
                          <a
                            href={ds.downloadUrl}
                            download
                            className="flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-surface-muted px-3 py-1.5 text-small font-medium opacity-0 transition hover:bg-surface-muted/80 group-hover:opacity-100"
                          >
                            <Download size={12} /> Download
                          </a>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </Card>
            </div>
          </>
        )}
        </div>
      </PageContent>

      {/* One person, open for reading or editing. Mounted here rather than per
          row: a dialog inside the scrolling list is unmounted the moment the
          list reloads underneath it, which closed itself mid-edit on every
          refresh. */}
      <EditPersonDialog
        person={editing}
        open={!!editing}
        onOpenChange={o => { if (!o) setEditing(null); }}
        canEdit={canEdit}
        onSaved={result => {
          // A photo added or removed reports no sentence: the strip inside the
          // dialog has already said what happened, and a second banner behind
          // the open dialog is a message nobody is looking at. The LIST still
          // has to be re-read -- it carries a photo count per person, and that
          // count has just changed.
          if (result.message) {
            setRosterStatus({ kind: result.kind === 'partial' ? 'error' : 'success', msg: result.message });
          }
          loadPeople();
        }}
      />

      {/* The same confirm dialog as every other destructive action in the app,
          so an operator's caution carries over from deleting a camera. */}
      <ConfirmDialog
        open={!!confirming}
        onOpenChange={o => { if (!o) setConfirming(null); }}
        title="Remove this person"
        description={
          <>
            Remove <b>{confirming?.name}</b> from the known people list? Their photos are
            deleted and the cameras stop recognising them. This cannot be undone.
          </>
        }
        confirmLabel="Delete this person"
        onConfirm={() => deletePerson(confirming)}
      />

      {/* Read the name back before writing it.
          A name cannot be edited after saving -- renaming stays switched off
          until attendance stops identifying people by name -- so the only
          correction available today is deleting the person and adding them
          again, which throws away their photos, their sightings and the date
          they were added. The name is shown LARGE and on its own line rather
          than inside the sentence, so the thing being confirmed is the thing
          that gets read. */}
      <ConfirmDialog
        open={!!confirmAdd}
        onOpenChange={o => { if (!o) setConfirmAdd(null); }}
        title="Check the name"
        description="Names cannot be changed later."
        tone="warning"
        confirmLabel="Yes, add this person"
        cancelLabel="Go back and edit"
        onConfirm={() => performAdd()}
      >
        <p className="break-words rounded-lg border border-line bg-surface-muted/30 px-4 py-3 text-center text-xl font-semibold text-fg">
          {confirmAdd}
        </p>
        <p className="text-small text-fg-muted">
          Filed as <b>{categoryLabel(category)}</b>
          {noteRequired(watchLevel) && <> and on the <b>{watchLevel === 'blacklist' ? 'Blacklist' : 'Watchlist'}</b></>}.
          To correct a name after saving, the person has to be deleted and added again,
          which loses their photos and their history.
        </p>
      </ConfirmDialog>

      {/* One of these photos may not be the same person.
          Asked, not decided: the service can measure how far apart two faces
          are but it cannot know whether the operator photographed one person
          twice or two people once. Saying nothing and enrolling both would put
          a stranger's face in this person's gallery, after which the cameras
          answer with this person's name for that stranger and nothing on any
          screen says so. Nobody has been added at this point -- the name and
          the thumbnails are still on screen, so "Go back" is a real answer. */}
      <ConfirmDialog
        open={!!mismatch}
        onOpenChange={o => { if (!o) setMismatch(null); }}
        title="This may be a different person"
        description="Add anyway?"
        tone="warning"
        confirmLabel="Yes, add anyway"
        cancelLabel="Go back and check"
        onConfirm={() => {
          const pending = mismatch;
          setMismatch(null);
          return pending?.person
            ? addPhotoToExisting(pending.person, { confirmDifferent: true })
            : performAdd({ allowDuplicate: !!duplicate, confirmDifferent: true });
        }}
      >
        {/* The figure, because "may be a different person" on its own gives
            them nothing to judge with. A deliberate "add anyway" should be an
            informed act, not a reflex. */}
        {mismatch?.similarity != null && (
          <p className="rounded-lg border border-line bg-surface-muted/30 px-4 py-3 text-center">
            <span className="block text-xl font-semibold tabular-nums text-fg">
              {Math.round(mismatch.similarity * 100)}% alike
            </span>
            {mismatch.threshold != null && (
              <span className="mt-0.5 block text-small text-fg-muted">
                {Math.round(mismatch.threshold * 100)}% or more is treated as the same person
              </span>
            )}
          </p>
        )}
        {(mismatch?.results || []).filter(r => r.reason === 'different_person').map(r => (
          <p key={`${r.index}-${r.filename}`} className="text-small text-fg-muted">
            <span className="font-medium text-fg">{r.filename || `Photo ${r.index + 1}`}</span>
            {' \u2014 '}
            {r.detail || 'does not look like the first photo.'}
          </p>
        ))}
        <p className="text-small text-fg-muted">
          Nobody has been added yet. Remove the odd photo and add the rest, or confirm
          if you are sure these are the same person.
        </p>
      </ConfirmDialog>

      {/* Someone of this name is already enrolled.
          The service cannot answer this one: two people genuinely may share a
          name, and guessing is how a second Priya Sharma's face ended up in
          the first Priya Sharma's gallery. Both answers here do something --
          there is no button that only explains the problem. */}
      <Dialog open={!!duplicate} onOpenChange={o => { if (!o) setDuplicate(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Someone of this name is already here</DialogTitle>
            <DialogDescription>
              Is this the same person, or a different person with the same name?
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            {(duplicate?.matches || []).map(match => (
              <div key={match.id} className="flex items-center gap-3 rounded-lg border border-line bg-surface-muted/20 px-3 py-2.5">
                <PersonAvatar personId={match.id} name={match.name} images={match.images} size={40} eager />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body font-semibold text-fg">{match.name}</p>
                  <p className="text-small text-fg-muted">
                    {categoryLabel(match.role)} · {match.images} {match.images === 1 ? 'photo' : 'photos'}
                    {match.addedAt && <> · Added {fmtDate(match.addedAt)}</>}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={indivStatus.kind === 'loading'}
                  onClick={() => addPhotoToExisting(match).catch(() => {})}
                  className="shrink-0"
                >
                  Same person
                </Button>
              </div>
            ))}
            {(duplicate?.matches || []).length === 0 && (
              /* The name is taken by somebody this page is not showing -- an
                 archived person, or a list that has moved on since it loaded.
                 Say so rather than showing an empty box. */
              <p className="text-small text-fg-muted">
                The person with this name is not in the list on screen. Reload the list to see
                them, or add this photo as a separate person.
              </p>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setDuplicate(null)} disabled={indivStatus.kind === 'loading'}>
              Cancel
            </Button>
            <Button
              disabled={indivStatus.kind === 'loading'}
              onClick={() => performAdd({ allowDuplicate: true }).catch(() => {})}
            >
              Different person, add separately
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </OperationsPage>
  );
}

/* ─── shared sub-components ─────────────────────────────────────────────── */

// One source for the layout, so the tooltip preview and the dialog can never
// drift apart. Indentation is data rather than markup because the box-drawing
// characters have to line up exactly to read as a tree.
const ZIP_TREE = [
  { depth: 0, text: 'faces.zip/',       tone: 'font-bold text-fg' },
  { depth: 1, text: '├── Rahul_Sharma/', tone: 'text-brand-ink'   },
  { depth: 2, text: '│   ├── photo1.jpg', tone: 'text-fg-muted'   },
  { depth: 2, text: '│   └── photo2.jpg', tone: 'text-fg-muted'   },
  { depth: 1, text: '└── Priya_Mehta/',  tone: 'text-brand-ink'   },
  { depth: 2, text: '    └── front.jpg', tone: 'text-fg-muted'    },
];

const ZIP_NOTE =
  "Each subfolder name becomes the person's identity label. Use clear, front-facing photos for best accuracy.";

function ZipTree({ muted = false }) {
  return (
    <div
      className={`space-y-0.5 rounded-lg border p-4 font-mono text-small ${
        muted ? 'border-white/15 bg-white/5' : 'border-line bg-surface-muted/30'
      }`}
    >
      {ZIP_TREE.map((row) => (
        <p className={muted ? '' : row.tone} key={row.text}>
          {row.text}
        </p>
      ))}
    </div>
  );
}

/**
 * The ZIP layout requirement, attached to the thing it describes.
 *
 * It used to be a standalone card at the bottom of the column — furthest from
 * the drop zone it explains, and taking permanent height from a pane that has
 * none to spare. As an affordance on the heading it costs 14px: hovering gives
 * the one-line rule, clicking gives the full tree.
 *
 * The trigger is a real <button> so it is keyboard reachable; Radix opens the
 * tooltip on focus as well as hover, so the preview is not mouse-only.
 */
function ZipStructureInfo() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            aria-label="Expected ZIP structure"
            className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-brand-soft text-brand transition hover:bg-brand/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            onClick={() => setOpen(true)}
            type="button"
          >
            <Info size={14} />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">Expected ZIP structure</TooltipContent>
      </Tooltip>

      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Expected ZIP structure</DialogTitle>
            <DialogDescription>
              Your archive needs one folder per person at the top level.
            </DialogDescription>
          </DialogHeader>
          <ZipTree />
          <p className="text-small text-fg-muted">{ZIP_NOTE}</p>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Alert({ kind, icon: Icon, children }) {
  return (
    <div className={`flex items-start gap-2.5 px-3.5 py-3 rounded-lg border text-body ${
      kind === 'success'
        ? 'bg-success/10 border-success/20 text-success'
        : 'bg-danger/10 border-danger/20 text-danger-ink'
    }`}>
      <Icon size={14} className="shrink-0 mt-0.5" />
      <p className="font-medium leading-snug">{children}</p>
    </div>
  );
}

function EmptyState({ icon: Icon, title, body }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-16 px-8">
      <div className="w-14 h-14 rounded-2xl bg-surface-muted border border-line flex items-center justify-center text-fg-muted mb-4">
        <Icon size={24} />
      </div>
      <p className="text-body font-semibold mb-1.5">{title}</p>
      <p className="text-small text-fg-muted max-w-xs leading-relaxed">{body}</p>
    </div>
  );
}

function BtnSpinner() {
  return <span className="w-4 h-4 rounded-full border-2 border-current border-r-transparent animate-spin" />;
}
