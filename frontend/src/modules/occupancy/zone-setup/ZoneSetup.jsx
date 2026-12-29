/**
 * Zone Setup & Behavior Configuration — /occupancy/zone-setup
 *
 * Two halves, both live at once:
 *
 *   THE PAGE    where the zone IS   — the polygon on each camera that sees it
 *   THE DRAWER  what the zone DOES  — capacity, dwell, schedule, who may enter
 *
 * Both reachable at once rather than one step at a time, because the two are
 * read against each other. "Max 3 people" means nothing until you can see the
 * shape it applies to, and "restricted to IT" is unanswerable while the
 * boundary is off screen. A wizard made the operator hold one half in their
 * head while editing the other.
 *
 * The rules were a third COLUMN until they were measured against how often
 * each half is touched: the shape is drawn against the picture continuously,
 * the rules are set once. So they moved into a right-hand drawer
 * (RulesDrawer.jsx) that opens over the canvas without freezing it, and the
 * 320-380px they were holding went back to the picture. The drawer's trigger
 * in the page header carries the live capacity badge, so the one fact that
 * moves is readable with the drawer shut.
 *
 * Cameras and zones are many-to-many (see zone-model.js): one wide shot can
 * hold several zones, and one hall can need several cameras. Both sides of that
 * are edited where they are seen --
 *
 *   the RAIL      groups by camera (a tree, with per-camera "Add zone" and
 *                 "Add gate" chips inside each expanded camera) or by zone
 *                 (a flat list), behind one switch. Creating is a labelled
 *                 chip; removing is a ... menu on the row itself -- "Delete
 *                 zone" on a zone, "Stop counting" on a gate, because a gate
 *                 cannot be deleted, only switched off.
 *   the CANVAS    draws every zone on the current view at once, each in its
 *                 own colour; the bar above it picks the view and the zone
 *
 * -- which is what made the separate Camera Mapping card redundant: it asked
 * the same question in a list far from the picture, and the canvas could only
 * ever show one of its answers.
 *
 * The page asks in the order a zone becomes useful, and no further:
 *
 *   1  Draw & name   the shape on each view, and what to call it
 *   2  Capacity      the limit and the warning line, in the drawer -- then
 *      & rules       Save, which is on the page header and nowhere else.
 *                    Everything past capacity is closed by default: a zone
 *                    counts without any of it
 *
 * No wizard and no Next buttons. An existing zone opens on the same layout
 * with its values in place, because editing one number should not mean
 * stepping through five screens.
 *
 * The canvas flips between DRAW and LIVE on the same camera and the same
 * polygon, so a rule can be checked against the building while it is being
 * written. The record of what rules have caught lives on the Breaches page,
 * which is for watching; this page is for setting up.
 *
 * A camera can also be a GATE -- a line across its view, counting everyone who
 * crosses it IN or OUT. That is gate mode (GateEditor.jsx), opened from the
 * rail, and it shares this page's frame so switching between a zone and a gate
 * on the same camera does not change the page under the operator.
 *
 * Selection lives in the URL (`?zone=&cam=&group=`, or `?gate=` for gate
 * mode), so a link from the dashboard opens the right thing, and a reload
 * keeps it. `zone` and `gate` are never set together: one thing is edited at
 * a time, and moving between them goes through the unsaved-changes prompt.
 *
 * `?for=` is the one parameter that is not a selection. It is the operator's
 * INTENT for a zone that does not exist yet -- counting, or guard -- and it is
 * read once, when the editor seeds a zone the store has never seen
 * (zone-kind.js). Before it, a zone drawn here was always seeded
 * `mode: 'public'`, so a no-entry zone drawn from the Restricted zone link
 * raised no intrusion event at all. It is cleared whenever the selection
 * moves, because an intent answers for the zone it arrived with and for no
 * other.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight, CameraOff, CircleHelp, Loader2, MapPin, PenTool, Save, ScanEye, ShieldAlert,
  Trash2, Users, Waypoints, Wrench,
} from 'lucide-react';
import { Button } from '@/core/ui/button';
import { EmptyState, LoadingState } from '@/core/ui/states';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/core/ui/tooltip';
import {
  OperationsPage, PageContent, PageAction,
} from '@/core/layout/OperationsPage';
import Panel from '@/core/ui/panel';
import ConfirmDialog from '@/core/ui/confirm-dialog';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/core/ui/dialog';
import ZoneCanvas from '@/modules/headcount/ZoneCanvas';
import { useCameras } from '@/core/hooks/useQueries';
import { aiService } from '@/core/services/ai';
import { buildEnablePayload } from '@/core/services/aiCamera';
// The one reading of a refused write on the front end. Used here so a face
// licence that has run out reaches the operator in the server's own words,
// rather than as "something went wrong" on a dialog they cannot act on.
import { errorText } from '@/core/services/aiConsent';
// "A, B and C" inside a sentence. The save's own failures are worded through
// the same helper, so a half-applied batch reads like the rest of the page.
import { andList } from '../room-messages';
import { useOccupancy } from '../useOccupancy';
import { consentCopy } from '@/modules/headcount/counting-status';
import { defaultRoom, pauseRoom, removeRoom, saveRoom } from '../room-settings';
// Live or paused. `storedPause` is the rule that the EDITOR does not own this
// field -- the rail toggles it on a zone that may be open here, and a draft
// seeded before that must not answer for it.
import { isPaused, pauseApplies, storedPause } from './zone-pause';
// The words the delete confirm says, and whether it may offer a pause. Pure
// and tested, because the sentences ARE the change here.
import { deleteZoneCopy } from './delete-zone-copy';
import {
  boundaryOn, colorsOnCamera, hasShape, newZoneId, zonesOnCamera,
} from '../zone-model';
import {
  applyZoneEntry, enableBodyDetection, zoneEntry,
} from '@/core/services/zoneDetector';
import { ZoneDetectorDialog } from '@/core/components/ZoneDetectorDialog';
import ZoneRail from './ZoneRail';
import CanvasBar from './CanvasBar';
import { ZoneIdentityFields } from './StepBehaviour';
import RulesDrawer from './RulesDrawer';
import DetectionOverlay from './DetectionOverlay';
import CleanFeed from './CleanFeed';
import GateEditor from './GateEditor';
import { clearIntent, warmOnIntent, warmOnPick } from './warm-stream';
import GateLineEditor from './GateLineEditor';
import {
  CanvasFrame, CanvasLoading, CountingLeftOnNote, ResultNote, SetupGrid, SetupHeader, StepTitle,
} from './SetupChrome';
// Converting a counting area into a lockout leaves head counting ON, on
// purpose (room-settings.js says why). What was missing is the sentence that
// comment promised, and the switch beside it.
import { countingLeftOn } from './counting-left-on';
// One rule for what a camera is called, shared by this page and the save path
// -- including the zone of a camera that has been deleted, which carries the
// only name left for it.
import { cameraLabel, savedCameraNames } from './camera-name.js';
import { useZoneDetections } from './useZoneDetections';
// The save sentence is DERIVED from the enforcement table rather than typed
// here. Typed here, it had drifted into claiming the access mode and the
// whitelist never left the browser -- the opposite of what toApi does, and
// the one rule that decides whether the zone alarms at all.
import { savedSummary } from './rule-enforcement';
import { COUNTING_ONLY_AI, countingAiGate, zoneSaveProblems } from './save-problems';
// The privacy mode, which until now reached nothing. These decide what it
// would do to each camera and what the operator is asked; the write itself is
// below, beside the other two gates, because it is the same kind of question.
import { privacyConsentCopy, privacyEffectNote, privacyFaceGate } from '../zone-privacy';
import { alarmsOnEntry, defaultAccess } from './access-data';
// The whitelist's suggestion list, and what to say when the enrolled half of
// it could not be read. Pure, and covered by `npm test`.
import { enrolledNote, suggestPeople } from './whitelist-suggestions';
import { FAILURE, aiFailure } from '@/core/services/ai-failure';
import {
  GUARD, KINDS, accessForKind, kindFromParam, needsKindChoice,
} from './zone-kind';

// Warming a picked camera's sub path is behind a flag until the backend can
// take a `warm` open (chapter 13, prompt D step 7). Today a prefetch arrives in
// the recorder's queue at the same priority as a camera somebody is looking at,
// which is the one thing about it that is wrong: the mechanism to demote it
// (ticket.bump) exists and only needs a flag on /stream/start. Turn this off
// here if a busy site ever shows it.
const WARM_ON_PICK = true;

// What the canvas shows. The zone's shape and the camera's entry line are
// drawn on the same picture, so they are two tools on one canvas, not two pages.
const CANVAS_MODES = [
  // "Detection area", not "Zone area": an AREA in this product is the occupancy
  // unit on Camera setup -- a room with cameras in it -- and this tool draws a
  // shape on ONE camera's picture. The tooltip says which of the two it is, in
  // the place where the operator is about to draw.
  ['draw', 'Detection area', 'Draw the shape on this camera’s picture'],
  ['line', 'Entry line', 'Place a line that counts people IN and OUT (footfall)'],
  ['live', 'Live', 'Watch live detections against this zone'],
];

const LEAVE_UNSAVED = 'This zone has unsaved changes. Leave it without saving?';

/**
 * Resolves which zone is being configured and mounts the editor on it.
 *
 * The split exists so the draft can be seeded by a lazy initialiser keyed on
 * the zone: copying a zone into state from an effect would render one frame of
 * the wrong zone's numbers under the right zone's name, and would quietly
 * overwrite unsaved edits the next time the list reloaded.
 */
export default function ZoneSetup() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  // Live polling off: this page writes rules. The zone list still loads once,
  // so the camera registry and the current counts are real.
  const {
    regionZones, cameras, camByMonitor, rooms: saved, setRooms, gates, refreshGates,
    refreshRegistry, ready, gatesReady, errors,
  } = useOccupancy({ live: false });
  // The footfall camera list could not be read. Every camera then looks
  // unknown to the service, so the gate editors must say the service is down
  // rather than blame the camera (2026-10-27: a clock drift 401'd the list and
  // the page told operators their cameras were not registered).
  const footfallDown = Boolean(errors?.footfall);

  // A zone created from "+ Add zone" exists only here until its first save.
  const [pending, setPending] = useState(null);
  const [flash, setFlash] = useState(null);
  // The editor reports unsaved edits here, so moving to another zone -- from
  // the rail or the canvas bar -- can ask before discarding them.
  const dirtyRef = useRef(false);

  const group = params.get('group') === 'zone' ? 'zone' : 'camera';
  const gateCam = params.get('gate');
  const gateCamera = gateCam ? cameras.find((c) => c.id === gateCam) : null;
  const editing = params.get('zone');
  // The zone the URL states a GUARD intent for: `?for=` names the intent and
  // `?zone=` names the zone it was stated about. The rail reports a zone that
  // is sitting in counting mode despite it (zone-rows' countingOnly), which is
  // the one case `?for=` cannot fix by seeding -- a zone already stored as a
  // counting area must keep its own mode when opened, so the mismatch can only
  // be reported, not corrected.
  const guardIntent = kindFromParam(params) === GUARD ? editing : null;
  const zone = regionZones.find((z) => z.id === editing)
    || (pending?.id === editing ? pending : null)
    // Saved, but none of its cameras is counting right now. Still editable,
    // so a link to it does not silently open some other zone.
    || (saved[editing] ? {
      id: editing, cameraIds: saved[editing].cameras, label: saved[editing].name, count: 0, capacity: 0,
    } : null)
    // A camera that is not counting yet has no live zone, but it can still be
    // opened: its whole view is where its first zone gets drawn.
    || cameraZone(cameras.find((c) => c.id === editing))
    || regionZones[0]
    || cameraZone(cameras[0])
    || null;

  const go = (patch) => setParams((prev) => {
    const p = new URLSearchParams(prev);
    for (const [k, v] of Object.entries(patch)) {
      if (v == null) p.delete(k); else p.set(k, v);
    }
    return p;
  }, { replace: true });

  const guard = (fn) => (...args) => {
    if (dirtyRef.current && !window.confirm(LEAVE_UNSAVED)) return;
    dirtyRef.current = false;
    setFlash(null);
    fn(...args);
  };

  // `for: null` on every move. The intent answered for ONE zone -- the one the
  // click or the link was about -- and a parameter left behind would seed the
  // next camera opened with nothing drawn on it as a locked room.
  const switchZone = guard((id, cam) => go({ zone: id, cam: cam || null, gate: null, for: null }));
  // The same zone under another camera is only a change of view: nothing is
  // discarded, so nothing is asked.
  const pickZone = (id, cam) => (!gateCam && id === zone?.id ? go({ cam: cam || null }) : switchZone(id, cam));
  const pickGate = guard((m) => go({ gate: m, zone: null, cam: null, for: null }));

  // The camera whose new zone is waiting on an answer. Holding the camera id
  // and NOTHING ELSE is the whole of rule 4: there is no draft to abandon, no
  // `?zone=` pointed at an id that was never made, and dismissing is therefore
  // a no-op by construction rather than by a cleanup path that has to be
  // right. See zone-kind.js.
  const [askingKind, setAskingKind] = useState(null);

  const createZone = guard((cam, kind) => {
    const id = newZoneId();
    setPending({
      id,
      cameraIds: [cam],
      label: '',
      count: 0,
      capacity: 0,
      floor: camByMonitor[cam]?.groupName || '',
    });
    // `for` goes in the URL rather than onto the draft, so the editor has one
    // reader of the intent whichever door it came through, and a reload of
    // this URL still means what the click meant.
    go({ zone: id, cam, gate: null, for: kind || null });
  });

  /**
   * "+ Add zone", from the rail.
   *
   * ASKS BEFORE IT CREATES, and the order is the point. This door carries no
   * intent -- the feature links do (`?for=`), this is a chip inside a camera
   * row -- and the editor used to fill the gap with `defaultAccess()`, which
   * is a counting zone. Half the zones drawn here are meant to alarm, and
   * none of them did.
   *
   * NOT wrapped in `guard`: nothing is being left yet. The unsaved-changes
   * prompt belongs to `createZone`, where the draft is actually replaced, so
   * an operator who opens this question and closes it again keeps both their
   * edits and the prompt that protects them.
   */
  const addZone = (cam) => {
    const kind = kindFromParam(params);
    if (needsKindChoice({ isNew: true, kind })) {
      setAskingKind(cam);
      return;
    }
    createZone(cam, kind);
  };

  const cancel = () => navigate('/occupancy');
  const onGroup = (g) => go({ group: g === 'camera' ? null : g });

  // ── Deleting a zone ───────────────────────────────────────────────────────
  // One implementation behind both doors -- the row menu in the rail and the
  // button in the zone header -- because two deletes drift into two ideas of
  // what deleting leaves behind. `deleting` only holds the target while the
  // confirm is up; nothing is touched until it resolves.
  const [deleting, setDeleting] = useState(null);

  // monitorId -> the name the zones saved on it were saved with, for the
  // cameras the registry can no longer name.
  const savedCams = useMemo(() => savedCameraNames(saved), [saved]);

  // A camera the lists cannot find is named from the zones saved on it, and
  // marked -- not printed as its monitor id. See camera-name.js: the zone of a
  // deleted camera keeps the only name anybody has left, and this is where
  // that name is read.
  const nameOfCam = (m) => cameraLabel(m, cameras.find((c) => c.id === m)?.label || camByMonitor[m]?.name, savedCams[m]);

  /**
   * What every delete ends with. Only the zone ON SCREEN loses the editor:
   * deleting some other zone from the rail must not move the operator off the
   * one they are working on, and leaving `?zone=` pointed at a dead id would
   * open the editor on nothing.
   */
  const onZoneDeleted = (rooms, message, deletedId) => {
    setRooms(rooms);
    setFlash(message);
    if (pending?.id === deletedId) setPending(null);
    if (!gateCam && deletedId === zone?.id) {
      dirtyRef.current = false;
      go({ zone: null, cam: null, for: null });
    }
  };

  /**
   * Ask first. The target is described rather than pointed at, because the row
   * that asked may be a draft the store has never seen -- and because the
   * camera names have to be read now, while the zone still lists them.
   */
  const askDelete = ({ id, name, cameras: cams }) => setDeleting({
    id,
    name: name || 'this zone',
    // Never saved: nothing is armed on a camera, and the server has no id for
    // it. Deleting it is discarding a draft, and the dialog says so.
    unsaved: !saved[id],
    // What this zone is DOING while the dialog is open, so the confirm can
    // say it and can offer the pause where a pause would do. Asked of the
    // stored record through the same two functions the rail asks, so the
    // dialog cannot offer a pause on a zone whose menu does not.
    paused: isPaused(saved[id]),
    canPause: pauseApplies(saved[id]),
    cameraNames: [...new Set(cams?.length ? cams : (saved[id]?.cameras || []))].map(nameOfCam),
  });

  /** Remove it everywhere `removeRoom` reaches: here, the server, every camera. */
  const runDelete = async () => {
    const t = deleting;
    if (!t) return;
    if (t.unsaved) {
      // Calling the API here would ask the server to delete an id it was never
      // told about, and would rewrite cameras holding nothing of this zone.
      // Dropping the draft IS the delete.
      onZoneDeleted(saved, `${t.name} discarded. It was never saved.`, t.id);
      return;
    }
    const res = await removeRoom(t.id, { registry: camByMonitor });
    onZoneDeleted(res.rooms, res.error || `${t.name} deleted.`, t.id);
  };

  // ── Pausing a zone ────────────────────────────────────────────────────────
  // A zone could be live or deleted and nothing in between, so an operator who
  // wanted a zone to stop alarming for an afternoon deleted it and drew it
  // again the next morning. This stands it down and puts it back: the row, the
  // boundary, the capacity, the allow-list, the schedule and the breaches it
  // already raised all stay exactly where they are.
  //
  // NO CONFIRM, and no optimistic flip. The server is asked first and the
  // screen follows it (room-settings' `pauseRoom` says why that order and not
  // delete's), so the state on the row is a state the engine agrees with. One
  // at a time: `pausingId` is held for the length of the request, because two
  // menus firing at once on the same zone would land in whichever order the
  // network chose.
  const [pausingId, setPausingId] = useState(null);

  const togglePause = async ({ id, name, paused }) => {
    if (pausingId) return;
    setPausingId(id);
    const res = await pauseRoom(id, !paused);
    setPausingId(null);
    setRooms(res.rooms);
    const notices = res.notices || [];
    // A RESUME can come back "saved, but not guarding yet" -- the pipeline
    // cannot see the zone for a few seconds -- so the sentence does not claim
    // it is guarding when the server has just said it is not. It is the only
    // place the operator could learn that.
    const done = paused
      ? (notices.length ? `${name} is switched back on. ${notices.join(' ')}` : `${name} is guarding again.`)
      : `${name} is paused. It is not guarding until you resume it.`;
    setFlash(res.error || done);
  };

  // ── Stopping a gate ───────────────────────────────────────────────────────
  // The footfall service has no delete: a gate IS a camera with counting
  // switched on, so switching it off is the whole operation. Everything that
  // lists gates -- both rail groupings, the rail's counter, the dashboard's
  // Gate Activity Matrix -- filters on `enabled`, so the gate leaves the
  // product; only the line position and today's history survive. The confirm
  // says both, because "Stop counting" should not have to be trusted blindly.
  const [stopping, setStopping] = useState(null);

  const askStopGate = (target) => setStopping(target);

  const runStopGate = async () => {
    const t = stopping;
    if (!t?.cameraId) return;
    await aiService.footfallPutConfig(t.cameraId, { enabled: false });
    refreshGates();
    setFlash(`${t.name} is no longer counting as a gate.`);
    // Standing in the editor of the gate just stopped would leave the operator
    // looking at a line that counts nothing.
    if (gateCam === t.monitorId) {
      dirtyRef.current = false;
      go({ gate: null });
    }
  };

  const stopGateDialog = (
    <StopGateDialog onCancel={() => setStopping(null)} onConfirm={runStopGate} target={stopping} />
  );

  const deleteDialog = (
    <DeleteZoneDialog
      onCancel={() => setDeleting(null)}
      onConfirm={runDelete}
      // The zone is live, or the dialog would not be offering this: pausing
      // it is the same call the rail's own menu item makes, so there is one
      // pause in this page and not a second one worded differently.
      onPause={() => togglePause({ id: deleting.id, name: deleting.name, paused: false })}
      target={deleting}
    />
  );

  // Rendered in BOTH branches that show the rail -- the zone editor and the
  // gate editor -- because "+ Add zone" is in the rail and the rail is in
  // both. A dialog mounted under only one of them is a chip that does nothing
  // while a gate is open.
  const kindDialog = (
    <ZoneKindDialog
      onCancel={() => setAskingKind(null)}
      onChoose={(kind) => {
        const cam = askingKind;
        // Closed first, so the unsaved-changes prompt `createZone` may raise is
        // not asked from behind a dialog.
        setAskingKind(null);
        createZone(cam, kind);
      }}
      open={Boolean(askingKind)}
    />
  );

  if (gateCamera) {
    // The gates come from their own call, which the camera list does not wait
    // for. Mounting the editor before it answers is what hid saved lines: the
    // editor seeded itself from a gate that was not there yet.
    if (!gatesReady) {
      return (
        <OperationsPage>
          <SetupHeader onCancel={cancel} />
          <PageContent className="gap-3" scroll>
            <Panel bodyClass="p-3" icon={Waypoints} title={<StepTitle n={1} text="Place the line" />}>
              <CanvasFrame>
                <CanvasLoading label={`Loading the saved line for ${gateCamera.label}…`} />
              </CanvasFrame>
            </Panel>
          </PageContent>
        </OperationsPage>
      );
    }
    const colors = colorsOnCamera(saved, gateCam);
    return (
      <>
        <GateEditor
          cameraName={gateCamera.label}
          dirtyRef={dirtyRef}
          flash={flash}
          footfallDown={footfallDown}
          gate={gates[gateCam]}
          key={`gate:${gateCam}`}
          monitorId={gateCam}
          onCancel={cancel}
          onSaved={refreshGates}
          others={zonesOnCamera(saved, gateCam).map((z) => ({
            id: z.id, name: z.name, color: colors[z.id], points: boundaryOn(z, gateCam),
          }))}
          rail={(
            <ZoneRail
              activeGate={gateCam}
              cameras={cameras}
              camByMonitor={camByMonitor}
              gates={gates}
              guardIntent={guardIntent}
              mode={group}
              onAddZone={addZone}
              onDeleteZone={askDelete}
              onMode={onGroup}
              onPick={pickZone}
              onPickGate={pickGate}
              onStopGate={askStopGate}
              onTogglePause={togglePause}
              pendingId={pending?.id || null}
              ready={ready}
              regionZones={regionZones}
              saved={saved}
              zones={saved}
            />
          )}
        />
        {deleteDialog}
        {stopGateDialog}
        {kindDialog}
      </>
    );
  }

  // A gate link can arrive before the camera list has loaded.
  if (!zone || (gateCam && !ready)) {
    return (
      <OperationsPage>
        <SetupHeader onCancel={cancel} />
        <PageContent scroll>
          <Panel bodyClass="p-4" icon={MapPin} title="Zones">
            {ready ? (
              /* Same empty state as the rail, at full width: a panel on an
                 otherwise blank page can afford the sentence and the arrow. */
              <EmptyState
                action={(
                  <Button asChild>
                    <Link to="/camera-setup?tab=cameras">
                      <Wrench />
                      Go to Camera Setup
                      <ArrowRight />
                    </Link>
                  </Button>
                )}
                description="Zones and gates are drawn on a camera's view. Add a camera to this site to start drawing them."
                icon={CameraOff}
                title="No cameras on this site"
              />
            ) : (
              <LoadingState className="py-10" />
            )}
          </Panel>
        </PageContent>
      </OperationsPage>
    );
  }

  return (
    <>
      <ZoneEditorPage
        camByMonitor={camByMonitor}
        camParam={params.get('cam')}
        cameras={cameras}
        dirtyRef={dirtyRef}
        flash={flash}
        footfallDown={footfallDown}
        gatesReady={gatesReady}
        group={group}
        guardIntent={guardIntent}
        isNew={pending?.id === zone.id}
        key={zone.id}
        kind={kindFromParam(params)}
        // Which rules section a link asked to open (`?rules=access`), straight
        // through to the drawer. Read here rather than in the drawer so the
        // page keeps one reader of the URL.
        openSection={params.get('rules') || null}
        onAddZone={addZone}
        onRefreshRegistry={refreshRegistry}
        onAskDelete={askDelete}
        onCam={(cam) => go({ cam })}
        onStopGate={askStopGate}
        onTogglePause={togglePause}
        pendingId={pending?.id || null}
        onCancel={cancel}
        gates={gates}
        onRefreshGates={refreshGates}
        onGroup={onGroup}
        onPickGate={pickGate}
        onPickZone={pickZone}
        onSaved={(rooms) => {
          setRooms(rooms);
          if (pending?.id === zone.id) setPending(null);
        }}
        ready={ready}
        regionZones={regionZones}
        saved={saved}
        zone={zone}
      />
      {deleteDialog}
      {stopGateDialog}
      {kindDialog}
    </>
  );
}

/**
 * The one confirm for deleting a zone, wherever it was asked for.
 *
 * It replaces a `window.confirm` whose text was one sentence, and it says the
 * three things that sentence could not. WHAT is lost -- the boundary, the
 * capacity and the rules, which are stored in three different places and all
 * go. WHERE from -- named cameras, counted, because a zone spanning four views
 * is four boundaries and the operator may only be picturing one. And what is
 * NOT lost: a zone is not a camera, and anyone who suspects this unregisters
 * the stream will not press it. Detaching a single camera from a zone is a
 * different control, on the canvas bar.
 */
/**
 * Stopping a gate, asked the same way deleting a zone is asked.
 *
 * The verb is deliberately not "delete". There is nothing to delete -- the
 * service stores a gate as `enabled` on a camera -- and the two things that
 * survive are exactly the two an operator worries about losing, so the copy
 * names them instead of leaving the word to imply something it cannot.
 */
function StopGateDialog({ target, onCancel, onConfirm }) {
  return (
    <ConfirmDialog
      confirmLabel="Stop counting"
      description={target ? (
        <>
          Stop counting at <b>{target.name}</b>? It disappears from the rail and from the
          Gate Activity Matrix, and nothing new is counted. Today&apos;s IN and OUT are kept in
          the history, and the line stays where you put it — setting this camera up as a gate
          again restores it.
        </>
      ) : null}
      onConfirm={onConfirm}
      onOpenChange={(v) => { if (!v) onCancel(); }}
      open={Boolean(target)}
      title="Stop counting at this gate"
    />
  );
}

function DeleteZoneDialog({ target, onCancel, onConfirm, onPause }) {
  // The words come from delete-zone-copy.js, which is pure and tested: this
  // dialog is the one place in Zone Setup where the sentences are the
  // feature, and they were drifting out of step with what deleting actually
  // does. Only the NAME is assembled here, because it is bold.
  const copy = deleteZoneCopy(target);

  return (
    <ConfirmDialog
      // Beside Delete, never in front of it. The destructive button keeps its
      // label, its colour and its place; this is an alternative on offer, not
      // a gate to get past. Absent entirely on a draft and on a zone that is
      // already paused -- a button that would do nothing is worse than none.
      alternative={copy.offersPause ? {
        label: 'Pause instead',
        onSelect: onPause,
        title: 'Stop this zone guarding, and keep everything it holds',
      } : null}
      confirmLabel={copy.confirmLabel}
      description={!target ? null : (
        <>
          {copy.verb} <b>{target.name}</b>? {copy.sentences.join(' ')}
        </>
      )}
      onConfirm={onConfirm}
      onOpenChange={(v) => { if (!v) onCancel(); }}
      open={Boolean(target)}
      title={copy.title}
    />
  );
}

/**
 * What is this zone for? Asked by "+ Add zone", before anything is created.
 *
 * A CHOICE, NOT A CONFIRMATION -- the same shape as the detector question
 * (ZoneDetectorDialog), and for the same reason: the two answers are different
 * trade-offs, and this component picking for the operator would be picking
 * wrong about half the time. That is not hypothetical. It is what the page did
 * until now: every zone drawn from the rail was seeded `mode: 'public'`, so a
 * no-entry zone raised no intrusion event and nothing said so.
 *
 * It is a FIRST STEP, not a toll gate. Nothing is asked by opening the page,
 * by listing zones, or by clicking between saved ones; only the create action
 * asks, and only when the URL has not already answered (zone-kind.js).
 *
 * DISMISSING CREATES NOTHING, and that is the rule that matters. There is no
 * default button and no third option, because a cancel that fell through to
 * counting would rebuild the exact defect behind a dialog that looks like it
 * fixed it. The footer says what leaving means rather than saying "Cancel".
 */
function ZoneKindDialog({ open, onChoose, onCancel }) {
  return (
    <Dialog onOpenChange={(v) => { if (!v) onCancel?.(); }} open={open}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>What should this zone do?</DialogTitle>
          <DialogDescription className="mt-1">
            {/* Named as a thing that cannot be inferred, so the question does
                not read as a formality to click through. */}
            A zone&apos;s shape does not say what it is for, and the two kinds behave
            differently the moment somebody walks in. You can change this later in the
            zone&apos;s rules.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2.5">
          {KINDS.map((k) => (
            <button
              className="group rounded-xl border border-line bg-surface px-4 py-3 text-left transition
                         hover:border-brand/50 hover:bg-brand-soft/40 focus-visible:outline-none
                         focus-visible:ring-2 focus-visible:ring-brand"
              key={k.id}
              onClick={() => onChoose?.(k.id)}
              type="button"
            >
              <span className="flex items-center gap-2 text-body font-semibold text-fg">
                {k.id === GUARD
                  ? <ShieldAlert className="h-4 w-4 shrink-0" strokeWidth={2.25} />
                  : <Users className="h-4 w-4 shrink-0" strokeWidth={2.25} />}
                {k.label}
              </span>
              <span className="mt-1 block text-caption leading-relaxed text-fg-muted">
                {k.detail}
              </span>
            </button>
          ))}
        </div>

        <DialogFooter>
          <Button onClick={() => onCancel?.()} type="button" variant="outline">
            {/* Not "Cancel". Leaving is a legitimate answer, and this says what
                leaving means: no zone is created, and nothing is changed. */}
            Don&apos;t add a zone
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The implicit whole-view zone of a camera nobody has drawn on yet. */
function cameraZone(cam) {
  return cam ? { id: cam.id, cameraIds: [cam.id], label: '', floor: cam.floor, count: cam.count, capacity: 0 } : null;
}

/**
 * Everything saved on a zone, read once when the editor mounts on it.
 *
 * A camera with no stored shape for this zone takes the one Head Count already
 * has on it -- matched by id, by name, or as the camera's only area when no
 * other zone claims it -- so a zone drawn before this page existed opens with
 * its polygon rather than a blank canvas.
 *
 * `kind` is the operator's intent for a zone the store has never seen, from
 * `?for=` (zone-kind.js). It is the ONE thing that decides whether a new zone
 * alarms, and it is read here because this is the only place a new zone's
 * access record is invented.
 */
function seedFrom(zone, saved, camByMonitor, kind) {
  const stored = saved[zone.id];
  // The kind seeds the NUMBERS as well as the access mode, and only for a
  // zone with nothing stored -- the same rule the access line below states.
  // A stored zone keeps the profile and limits it was saved with.
  const base = { ...defaultRoom(zone, stored ? undefined : kind), ...(stored || {}) };
  const boundaries = { ...(base.boundaries || {}) };
  for (const m of base.cameras) {
    if (hasShape(boundaries[m])) continue;
    const onCamera = camByMonitor[m]?.headcount?.zones || [];
    const othersHere = zonesOnCamera(saved, m).filter((z) => z.id !== zone.id).length;
    const match = onCamera.find((r) => r.id === zone.id || (base.name && r.name === base.name))
      || (onCamera.length === 1 && !othersHere ? onCamera[0] : null);
    boundaries[m] = match?.points || boundaries[m] || [];
  }
  return {
    ...base,
    id: zone.id,
    name: base.name || zone.label || '',
    boundaries,
    // The kind answers only for a zone with NOTHING STORED. A saved zone
    // carries its own mode and must open as itself -- seeding a stored zone
    // from an intent would let a stale `?for=` rewrite what an existing zone
    // does as a side effect of opening it. A stored zone from before access
    // modes existed still falls back to `defaultAccess()`, exactly as before.
    access: { ...(stored ? defaultAccess() : accessForKind(kind)), ...(stored?.access || {}) },
  };
}

function ZoneEditorPage({
  zone, saved, regionZones, cameras, camByMonitor, camParam, group, onGroup, gates, onRefreshGates, isNew,
  pendingId, onPickZone, onPickGate, onStopGate, onTogglePause, onAddZone, onAskDelete, onCam, onSaved, onCancel,
  ready, dirtyRef, flash, footfallDown, gatesReady, onRefreshRegistry, kind,
  guardIntent = null, openSection = null,
}) {
  // Read ONCE, by a lazy initialiser keyed on the zone (`key={zone.id}`
  // above). The intent is a starting point, not a setting: once the editor is
  // open the mode is the operator's to change in the rules drawer, and an
  // effect that re-applied `?for=` would undo that change under them.
  const [draft, setDraft] = useState(() => seedFrom(zone, saved, camByMonitor, kind));
  const [baseline, setBaseline] = useState(() => JSON.stringify(draft));
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  // The cameras the last save left counting for nobody, and which of them is
  // currently being switched off. Its own state rather than the result's,
  // because it reports the state of a CAMERA rather than what the save did,
  // and it outlives the save: it stays until the operator acts on it.
  const [countingLeft, setCountingLeft] = useState(null);
  const [stoppingCam, setStoppingCam] = useState(null);
  const [canvasMode, setCanvasMode] = useState('draw');
  // The inline "catch people with no visible face" action in the access step.
  // Its own state rather than the save's, because it is a change to the
  // CAMERA, not to this zone, and it can succeed or fail on its own.
  const [enablingBody, setEnablingBody] = useState(false);
  const [bodyNote, setBodyNote] = useState('');
  // Whether the operator touched a shape. An empty boundary only clears a
  // camera's shape when they did: the same empty array also means "the camera's
  // shape had not loaded when this opened", and that must not wipe it.
  const [boundaryEdited, setBoundaryEdited] = useState(false);
  // The cameras on this zone that nothing is watching yet, held while the
  // operator answers which detector they should use. The save that raised the
  // question resumes once they have.
  const [zoneGate, setZoneGate] = useState(null);
  // The cameras whose master AI switch has to come on before a COUNTING zone
  // can count. A different question from `zoneGate` with a different answer:
  // that one picks a detector, this one only needs a yes.
  const [countingGate, setCountingGate] = useState(null);
  // The cameras whose FACE RECOGNITION this save would switch on or off,
  // because of the zone's privacy mode. A third question with a third answer:
  // the two above are about whether a camera runs AI at all, this one is about
  // what it does with the people it sees.
  const [privacyGate, setPrivacyGate] = useState(null);

  const dirty = JSON.stringify(draft) !== baseline;
  // An entry line moved but not saved is unsaved work too.
  const [lineDirty, setLineDirty] = useState(false);
  useEffect(() => { dirtyRef.current = dirty || lineDirty; }, [dirty, lineDirty, dirtyRef]);

  // `?cam=` SELECTS WITHIN THE OPEN ZONE. It does not choose which zone opens
  // -- that is `?zone=` (which also accepts a monitorId and opens that camera
  // on its own view) and `?gate=`. A camera not in this zone is ignored here
  // rather than switching the page to it, which is correct for a rail
  // selection and is why a link that meant "open this camera" must not use
  // this parameter: it fails silently, landing on whatever zone was chosen.
  const activeCam = draft.cameras.includes(camParam) ? camParam : draft.cameras[0];
  // Same rule as the page's own `nameOfCam`, through the same helper: a camera
  // the lists cannot find is named from the zone that was saved on it, and
  // marked as removed rather than printed as a database key.
  const savedCams = useMemo(() => savedCameraNames(saved), [saved]);
  const nameOf = (m) => cameraLabel(m, cameras.find((c) => c.id === m)?.label || camByMonitor[m]?.name, savedCams[m]);
  const notCounting = cameras.find((c) => c.id === activeCam)?.counting === false;

  // WARM THE CHEAP PATH WHEN A CAMERA IS PICKED, before the Live tab is
  // touched. This sits on `activeCam` rather than on the rail's onCam, because
  // a camera is also picked by the URL on first render (`?cam=`) and by a zone
  // opening on its primary view -- hooking only the click would have warmed the
  // second camera an operator looked at and never the first.
  //
  // The status comes from the SHARED camera list, not from this page's
  // `cameras`: that one reports `offline` only for cameras already counting
  // (it is built from head-count streams), so it would read a camera nobody is
  // counting as online whatever the VMS says.
  const { data: allCameras } = useCameras();
  const camOnline = Array.isArray(allCameras)
    ? allCameras.find((c) => c.mid === activeCam)?.status === 'online'
    : undefined;
  useEffect(() => {
    if (!WARM_ON_PICK) return;
    warmOnPick({ monitorId: activeCam, online: camOnline });
  }, [activeCam, camOnline]);
  // Leaving the Live mode lets the next approach to the button warm again.
  useEffect(() => {
    if (canvasMode !== 'live') clearIntent(activeCam);
  }, [canvasMode, activeCam]);

  // The zones as they would be if this draft were saved: every other saved
  // zone, plus this one as it stands. The rail, the bar and the canvas all read
  // this one set, so an unsaved zone already shows up everywhere it will be.
  // The pause is the one field taken back off the draft: the rail can pause
  // THIS zone while it is open here, which writes the store and not the draft,
  // so a camera-tree row reading the draft would go on saying Live over a zone
  // that had just been stood down. The save path applies the same rule from
  // the other end (room-settings' saveRoom).
  const working = useMemo(
    () => ({ ...saved, [draft.id]: { ...draft, ...storedPause(saved[draft.id]) } }),
    [saved, draft],
  );
  const colors = colorsOnCamera(working, activeCam);
  const zonesHere = zonesOnCamera(working, activeCam).map((z) => ({ id: z.id, name: z.name, color: colors[z.id] }));
  const others = zonesHere
    .filter((z) => z.id !== draft.id)
    .map((z) => ({ ...z, points: boundaryOn(working[z.id], activeCam) }));
  const activeColor = colors[draft.id];
  const points = boundaryOn(draft, activeCam);
  // Shapes already SAVED on this view: listed in the console if its picture
  // turns out not to be 16:9, since they were drawn on the old 16:9 box.
  const legacyNote = useMemo(() => ({
    camera: nameOf(activeCam),
    zones: zonesOnCamera(saved, activeCam).filter((z) => hasShape(boundaryOn(z, activeCam))).map((z) => z.name),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nameOf reads the same lists
  }), [saved, activeCam, cameras, camByMonitor]);
  // A zone just made with "Add zone" and not drawn anywhere yet: the canvas is
  // the only thing that matters until it has a shape, so it is highlighted and
  // the secondary rules wait.
  const awaitingShape = isNew && !draft.cameras.some((m) => hasShape(draft.boundaries?.[m]));

  // Strict lockout is not a separate switch on the capacity side — it IS a
  // capacity of zero, and letting the two disagree is how a locked room ends up
  // quietly admitting three people.
  const access = draft.access || defaultAccess();
  const lockedOut = access.mode === 'lockout';

  // Still polled here: the Live canvas draws each detection against the rules.
  const { frame, error, running } = useZoneDetections({
    monitorId: activeCam,
    polygon: points,
    access,
    enabled: Boolean(activeCam),
  });

  // The live headcount: people inside this zone's boundary on the camera on
  // screen, re-counted every second -- and against the shape as drawn now, so
  // moving a corner shows what the zone would count before it is saved.
  const liveCount = frame && running !== false ? frame.insideBoxes.length : null;

  // Floors come from the camera groups the site is already organised by, plus
  // whatever this zone was saved with — so opening an old zone never silently
  // changes its floor to one of today's options.
  const floors = useMemo(() => {
    const out = new Set(regionZones.map((z) => z.floor).filter(Boolean));
    if (draft.floor) out.add(draft.floor);
    return [...out].sort();
  }, [regionZones, draft.floor]);

  // Names the whitelist can offer: whoever the cameras have recognised in this
  // frame, plus everyone enrolled in the ORGANISATION's watchlist, read from
  // the server. Both are real; neither is a staff directory, and the access
  // panel says so.
  //
  // The enrolled half used to be read from this browser's localStorage, which
  // the Known people page writes one upload at a time. That made the list a
  // record of what this browser had done: two hundred faces loaded by ZIP
  // wrote nothing to it, a colleague's enrolments were missing, and the same
  // operator on a second machine got an empty list and typed names from
  // memory. A name typed with one letter wrong is somebody who is not on the
  // whitelist and has no idea.
  const [faces, setFaces] = useState([]);
  const [facesFailure, setFacesFailure] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    aiService.listFaces({ signal: controller.signal })
      .then((data) => {
        setFaces(Array.isArray(data?.faces) ? data.faces : []);
        setFacesFailure('');
      })
      .catch((err) => {
        const failure = aiFailure(err);
        if (failure.kind === FAILURE.ABORTED) return;
        // Whoever the cameras can see is still offered, and a name can still
        // be typed — so this is a note beside the search, not a page error.
        // GET /ai/watchlist also needs a face feature, which an account that
        // only bought no-entry zones does not have: that is a 403, and it is
        // not an outage to wait out.
        setFaces([]);
        setFacesFailure(failure.kind === FAILURE.ACCESS ? 'access' : 'failed');
      });
    return () => controller.abort();
  }, []);

  const suggestions = useMemo(
    () => suggestPeople({ boxes: frame?.boxes, faces }),
    [frame, faces],
  );
  const suggestionsNote = useMemo(() => enrolledNote(facesFailure), [facesFailure]);

  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));

  const setBoundary = (pts) => {
    setDraft((d) => ({ ...d, boundaries: { ...d.boundaries, [activeCam]: pts } }));
    setBoundaryEdited(true);
  };

  const addCamera = (m) => {
    setDraft((d) => ({ ...d, cameras: [...d.cameras, m], boundaries: { ...d.boundaries, [m]: d.boundaries[m] || [] } }));
    // Straight to the new view: the next thing to do is draw this zone's
    // slice of it.
    onCam(m);
  };

  const removeCamera = (m) => {
    if (draft.cameras.length === 1) return;
    if (hasShape(draft.boundaries[m]) && !window.confirm(`Remove ${nameOf(m)} from this zone? The boundary drawn on it is discarded.`)) return;
    const rest = draft.cameras.filter((c) => c !== m);
    setDraft((d) => {
      const boundaries = { ...d.boundaries };
      delete boundaries[m];
      return { ...d, cameras: d.cameras.filter((c) => c !== m), boundaries };
    });
    if (m === activeCam) onCam(rest[0]);
  };

  // Shapes are per camera now, so changing the primary moves nothing -- it
  // only changes which view the intrusion rules run on.
  const makePrimary = (m) => setDraft((d) => ({ ...d, cameras: [m, ...d.cameras.filter((c) => c !== m)] }));

  // The AI camera row for the view whose rules are being edited. `camByMonitor`
  // is the GET /ai/cameras registry the page already polls, so this is the same
  // answer the rest of the page is working from.
  const activeAiCamera = camByMonitor[activeCam] || null;

  /**
   * Turn body detection on for this camera, from the access step.
   *
   * Refreshes the registry afterwards so the panel re-reads the camera and
   * the warning disappears, rather than leaving the operator looking at a
   * sentence that is no longer true.
   */
  const enableBody = async () => {
    setEnablingBody(true);
    setBodyNote('');
    const res = await enableBodyDetection({
      row: activeAiCamera,
      buildPayload: buildEnablePayload,
      enableCamera: (id, payload) => aiService.updateCameraAiLifecycle(id, payload),
    });
    setBodyNote(res.note);
    setEnablingBody(false);
    if (res.status === 'turned-on') await onRefreshRegistry?.();
  };

  const save = async ({ detectorChosen = false, privacyChosen = false, carried = [] } = {}) => {
    // Names, boundaries, and -- for a zone that ALARMS only -- whether a
    // detector could raise a breach on each of its cameras. Both halves live
    // in save-problems.js so they can be tested: a counting zone used to be
    // held back by the armed-zone detector check, which it has no need of.
    const problems = zoneSaveProblems({ draft, saved, nameOf, camByMonitor });
    if (problems.length) {
      setResult({ blocked: problems });
      return;
    }

    // The camera whose master AI switch is off is the one the check above
    // deliberately passes over -- AI off is the operator's own choice, not a
    // detector fault. But this save writes counting config to every camera the
    // zone is drawn on (room-settings' `pushCameras`), and that write is
    // refused for a camera with AI off. Until now it was refused one camera at
    // a time, after the zone itself had been stored, and came back as "a camera
    // still has the old boundary and limit".
    //
    // So it is asked here instead, once, for all of them -- and answering it
    // switches the master on, which is why the counting write afterwards is no
    // longer refused.
    //
    // Only the zone's OWN cameras. A camera being REMOVED from the zone is
    // written to as well (`touched` in saveRoom), but asking an operator to
    // switch AI on for a camera they are taking this zone off would be the
    // wrong question about the right event.
    //
    // And only for a zone that ALARMS on entry, because only that zone needs
    // to know WHO crossed the boundary. A zone that merely counts is fed by
    // the head-count detector, which needs neither producer -- so asking this
    // of a counting zone sent an operator to pick a detector that has no
    // effect on their zone, and the "Recognise faces" option there would have
    // spent a face licence for nothing. `zoneEntry` itself is untouched: its
    // copy and its options are right for the restricted zones it is still
    // raised for.
    if (!detectorChosen && alarmsOnEntry(draft)) {
      const gate = zoneEntry(
        (draft.cameras || []).map((m) => camByMonitor[m]).filter(Boolean),
        (row) => nameOf(row.monitorId),
        // An allow-list zone is excused the body-detection question, because
        // zone-guard's boxes carry no name and the engine could not excuse an
        // authorised person from one -- see zoneDetector for the whole of it.
        // Read from the DRAFT, so switching the mode in the rules drawer
        // changes which question the next save asks.
        { allowList: draft.access?.mode === 'restricted' },
      );
      if (gate) {
        setZoneGate(gate);
        return;
      }
    }

    // The same question for the OTHER kind of zone, in the words that fit it.
    //
    // A counting zone needs no producer, which is why it skips the gate above
    // -- but it does need the master switch. headcountCameras() selects
    // through `eligible()`, which filters on `isAiEnabled`, so a zone on an
    // AI-off camera is stored, shows a green tick, and counts nothing. Ever.
    //
    // Until the gate above became conditional this was caught by accident: an
    // AI-off camera has no producer either, so `zoneEntry` swept it up and
    // asked about detectors. Right outcome, wrong question. Now it is asked on
    // purpose, with head count's own consent copy -- which states what the
    // detector dialog could not, that faces are NOT matched.
    if (!detectorChosen) {
      const needAi = countingAiGate(draft, camByMonitor);
      if (needAi) {
        setCountingGate(needAi);
        return;
      }
    }

    // THE THIRD QUESTION, and the only one about what a camera does with the
    // people it already sees. The two above ask whether a camera runs AI at
    // all; this one asks whether it matches faces.
    //
    // It is asked LAST because the other two can switch a camera's master on,
    // and a camera whose master is off is deliberately not in this gate --
    // nothing is matching faces there, so there is nothing to stop and
    // starting it would be a decision this control does not get to take. A
    // camera switched on by the dialog above arrives face-off (COUNTING_ONLY_AI)
    // and is asked about on the next save, once the registry has caught up.
    //
    // It is asked AT ALL because the privacy mode on a zone stored before this
    // was wired came from a PROFILE DEFAULT -- three of the five seed
    // 'anonymous' -- so the value on disk is not evidence anybody chose it.
    // Applying it silently would switch face recognition off on live cameras
    // during a save made to rename a zone. Once answered the flags match the
    // mode and the question does not come back.
    //
    // `privacyChosen` and not `detectorChosen`: the dialogs above answer a
    // different question, so answering one must not be read as answering this.
    if (!privacyChosen) {
      const facing = privacyFaceGate({ draft, saved, camByMonitor });
      if (facing) {
        setPrivacyGate(facing);
        return;
      }
    }

    setSaving(true);
    setResult(null);
    const res = await saveRoom({
      ...draft,
      maxCapacity: lockedOut ? 0 : draft.maxCapacity,
      cameraId: camByMonitor[draft.cameras[0]]?.id || null,
    }, {
      registry: camByMonitor,
      clearBoundary: boundaryEdited,
      // So a camera the save could not reach is named in the result, not
      // counted. `nameOf` is the same resolution the rail and the canvas bar
      // use, and falls back to the monitor id only when nothing knows it.
      cameraName: nameOf,
    });
    setSaving(false);
    // Anything the detector dialog had to report comes out HERE, with the save
    // it interrupted, rather than in the drawer it was asked from -- a camera
    // whose flag saved but which the AI service did not start is a fact about
    // this save, and the drawer may well be shut by now.
    setResult(carried.length
      ? { ...res, error: [res.error, ...carried].filter(Boolean).join(' ') }
      : res);
    setBoundaryEdited(false);
    // Read from the POST-save rooms, so a camera this save has just taken the
    // last counting zone off is judged on what is true now rather than on
    // what was true when the operator opened the page.
    setCountingLeft(countingLeftOn({
      zone: res.rooms?.[draft.id] || draft, rooms: res.rooms || saved, camByMonitor, nameOf,
    }));
    // The server id comes back on the first save. Without it in the draft the
    // next save would create a second copy of this zone instead of updating it.
    const next = { ...draft, zoneId: res.rooms?.[draft.id]?.zoneId ?? draft.zoneId };
    setDraft(next);
    setBaseline(JSON.stringify(next));
    if (res.rooms) onSaved(res.rooms);
  };

  /**
   * Switch head counting off on one camera the converted zone left running.
   *
   * `{ enabled: false }` ALONE. The endpoint spreads the camera's previous
   * headcount block over what it is sent (ai.controller.js setCameraHeadcount
   * says so at length), so omitting the zones and the threshold keeps them --
   * and rebuilding them here would be a second copy of a payload that already
   * has one owner in pushCameras.
   *
   * On failure the row stays, with the message. A button that reports success
   * it did not have is worse than one that says it could not.
   */
  const stopCounting = async (entry) => {
    setStoppingCam(entry.cameraId);
    try {
      await aiService.setHeadcount(entry.cameraId, { enabled: false });
      setCountingLeft((prev) => {
        if (!prev) return prev;
        const stoppable = prev.stoppable.filter((e) => e.cameraId !== entry.cameraId);
        return stoppable.length || prev.kept.length ? { ...prev, stoppable } : null;
      });
      setResult({ message: `${entry.cameraName} has stopped counting.` });
      // So the rail and the access panel stop describing a camera that is no
      // longer counting. Without it the page keeps the row it polled before
      // the switch for up to one poll.
      onRefreshRegistry?.();
    } catch {
      setResult({ error: `${entry.cameraName} could not be switched off. It is still counting.` });
    } finally {
      setStoppingCam(null);
    }
  };

  const isSaved = Boolean(saved[draft.id]);

  // The header's delete goes through the page's one delete, same as the rail's
  // row menu. It passes the DRAFT's name and cameras rather than the stored
  // ones, so the confirm names the zone the operator is looking at even when
  // they have just renamed it or added a view.
  const remove = () => onAskDelete({ id: draft.id, name: draft.name || zone.label, cameras: draft.cameras });

  return (
    <>
    <OperationsPage>
      <SetupHeader
        onCancel={onCancel}
        right={
          <>
            {/* Step 2 lives behind this, and reports itself through it: the
                live capacity badge and a line of every rule in force, so the
                drawer does not have to be opened to know what it holds. */}
            <RulesDrawer
              access={access}
              bodyNote={bodyNote}
              camera={activeAiCamera}
              cameraName={nameOf(activeCam)}
              count={liveCount ?? zone.count ?? 0}
              dirty={dirty}
              draft={draft}
              enablingBody={enablingBody}
              isNew={isNew}
              onEnableBodyDetection={enableBody}
              live={liveCount != null}
              locked={awaitingShape}
              lockedOut={lockedOut}
              onPickZone={(id) => onPickZone(id, activeCam)}
              openSection={openSection}
              privacyNote={privacyEffectNote({ draft, saved, camByMonitor, nameOf })}
              set={set}
              suggestions={suggestions}
              suggestionsNote={suggestionsNote}
              zonesHere={zonesHere}
            />
            {isSaved ? (
              <PageAction aria-label="Delete zone" className="disabled:opacity-60" disabled={saving} onClick={remove} type="button">
                <Trash2 className="h-3.5 w-3.5 text-danger" strokeWidth={2} />
                <span className="hidden sm:inline">Delete zone</span>
              </PageAction>
            ) : null}
            {/* The dot is not decoration. Capacity and the rules are behind a
                drawer now, so an edit made in there and left unsaved has no
                other trace on the page once it closes -- and the guard that
                catches it only fires on the way OUT, which is late. */}
            <button
              className={`inline-flex h-9 shrink-0 items-center gap-2 rounded-lg bg-brand px-3.5 text-small font-semibold text-white shadow-sm transition hover:bg-brand-hover disabled:opacity-60 ${
                dirty ? 'ring-2 ring-brand/35 ring-offset-1 ring-offset-surface' : ''
              }`}
              disabled={saving}
              onClick={() => save()}
              title={dirty ? 'This zone has unsaved changes' : 'Everything on this zone is saved'}
              type="button"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" strokeWidth={2} />}
              <span className="hidden sm:inline">Save Zone Configuration</span>
              <span className="sm:hidden">Save</span>
              {dirty && !saving ? (
                <span aria-label="Unsaved changes" className="h-1.5 w-1.5 shrink-0 rounded-full bg-white/90" role="status" />
              ) : null}
            </button>
          </>
        }
      />

      <PageContent className="gap-3" scroll>
        <ResultNote
          flash={flash}
          result={result}
          savedText={savedSummary()}
        />

        <CountingLeftOnNote
          busyId={stoppingCam}
          note={countingLeft}
          onStop={stopCounting}
        />

        <SetupGrid
          rail={(
            <ZoneRail
              activeCam={activeCam}
              activeZoneId={draft.id}
              cameras={cameras}
              camByMonitor={camByMonitor}
              gates={gates}
              guardIntent={guardIntent}
              mode={group}
              onAddZone={onAddZone}
              onDeleteZone={onAskDelete}
              onMode={onGroup}
              onPick={onPickZone}
              onPickGate={onPickGate}
              onStopGate={onStopGate}
              onTogglePause={onTogglePause}
              pendingId={pendingId}
              ready={ready}
              regionZones={regionZones}
              saved={saved}
              zones={working}
            />
          )}
          center={(
            <Panel
              bodyClass="p-3 xl:overflow-y-auto"
              className={awaitingShape ? 'ring-2 ring-brand/50' : ''}
              icon={canvasMode === 'live' ? ScanEye : canvasMode === 'line' ? Waypoints : PenTool}
              right={
                <div className="inline-flex overflow-hidden rounded-lg border border-line">
                  {CANVAS_MODES.map(([id, label, tip]) => (
                    <button
                      aria-pressed={canvasMode === id}
                      className={`px-3 py-1.5 text-body font-semibold transition ${
                        canvasMode === id ? 'bg-brand-soft text-brand-ink' : 'text-fg-muted hover:bg-surface-sunken'
                      }`}
                      key={id}
                      onClick={() => setCanvasMode(id)}
                      // Intent, not arrival: the pointer reaching the Live
                      // button is a few hundred milliseconds of start-up the
                      // operator never sees. Only this button -- the other two
                      // mount no player at all -- and only when it is not
                      // already the mode, so re-entering costs nothing extra.
                      onFocus={id === 'live' && canvasMode !== 'live' ? () => warmOnIntent(activeCam) : undefined}
                      onMouseEnter={id === 'live' && canvasMode !== 'live' ? () => warmOnIntent(activeCam) : undefined}
                      title={tip}
                      type="button"
                    >
                      {label}
                    </button>
                  ))}
                </div>
              }
              title={<StepTitle n={1} text="Draw" />}
            >
                <CanvasBar
                  activeCam={activeCam}
                  cameras={cameras}
                  color={activeColor}
                  name={draft.name}
                  onAddCamera={addCamera}
                  onCam={onCam}
                  onMakePrimary={makePrimary}
                  onName={(v) => set({ name: v })}
                  onRemoveCamera={removeCamera}
                  zoneCameras={draft.cameras}
                >
                  <ZoneIdentityFields draft={draft} floors={floors} set={set} />
                </CanvasBar>

                <CanvasFrame>
                  {canvasMode === 'draw' ? (
                    <ZoneCanvas
                      color={activeColor}
                      footer={false}
                      // Remounted per view: the canvas picks its starting tool from
                      // whether a shape exists, and each view has its own.
                      key={activeCam}
                      legacyNote={legacyNote}
                      media={activeCam ? <CleanFeed monitorId={activeCam} /> : null}
                      onChange={setBoundary}
                      others={others}
                      points={points}
                    />
                  ) : canvasMode === 'live' ? (
                    <DetectionOverlay
                      color={activeColor}
                      error={error}
                      frame={frame}
                      monitorId={activeCam}
                      others={others}
                      polygon={points}
                      running={running}
                    />
                  ) : null}

                  <GateLineEditor
                    cameraName={nameOf(activeCam)}
                    footfallDown={footfallDown}
                    gate={gates[activeCam]}
                    gatesReady={gatesReady}
                    key={`line:${activeCam}`}
                    monitorId={activeCam}
                    onDirty={setLineDirty}
                    onSaved={onRefreshGates}
                    others={[...others, { id: draft.id, color: activeColor, points }]}
                    visible={canvasMode === 'line'}
                  />
                </CanvasFrame>

                <CanvasCaption
                  help={canvasMode === 'draw' ? (
                    <>
                      Drag a rectangle or click corner by corner. Only people inside the solid shape belong
                      to {draft.name || 'this zone'}; dashed outlines are the other zones on this view.
                      {draft.cameras.length > 1
                        ? ' This zone spans several cameras: draw its own slice on each, without overlapping, so nobody is counted twice.'
                        : (lockedOut ? ' With no shape drawn, the whole view is the zone.' : ' With no shape drawn, the whole view counts.')}
                      {notCounting && !lockedOut ? ` Head counting is not on for ${nameOf(activeCam)} yet: saving this zone turns it on.` : ''}
                    </>
                  ) : canvasMode === 'line' ? (
                    <>
                      Draw the line across the doorway, end to end, at whatever angle it has on the picture:
                      only people crossing between its ends are counted. Drag an end to turn it, drag the line
                      to move it, or focus an end and use the arrow keys. Crossing toward the arrowed side
                      counts IN, the other way OUT. The line is saved to the footfall service on its own
                      button, separately from the zone.
                    </>
                  ) : (
                    <>
                      Live detections judged against this zone&apos;s access rules (under More rules), including
                      edits you have not saved.
                    </>
                  )}
                >
                  {canvasMode === 'draw' && liveCount != null ? (
                    <span className="inline-flex items-center gap-1.5 font-semibold text-fg-secondary">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" />
                      {liveCount} inside now
                    </span>
                  ) : null}
                  {canvasMode === 'draw' ? (
                    <>
                      <span>
                        {draft.cameras.length > 1
                          ? `Spans ${draft.cameras.length} cameras`
                          : hasShape(points)
                            ? `Boundary · ${points.length} corners`
                            // A lockout over an empty boundary is the whole
                            // view GUARDED, not counted. Same shape, opposite
                            // sentence, and the counting one was printed for
                            // both.
                            : (lockedOut ? 'No boundary — the whole view is the zone' : 'No boundary — whole view counts')}
                      </span>
                      {/* A LOCKOUT DOES NOT COUNT, so promising that counting
                          starts on save is a promise about the wrong feature
                          -- and saveRoom deliberately does NOT switch head
                          counting on for an alarm-only zone, so the sentence
                          was describing something that was never going to
                          happen. */}
                      {notCounting && !lockedOut ? (
                        <span className="inline-flex items-center gap-1">
                          <span className="h-1.5 w-1.5 rounded-full bg-info" />
                          Counting starts on save
                        </span>
                      ) : null}
                    </>
                  ) : canvasMode === 'line' ? (
                    <span>Drag an end to turn the line · arrowed side is IN</span>
                  ) : (
                    <>
                      <LegendDot className="bg-success" label="Permitted" />
                      <LegendDot className="bg-danger" label="Breach" />
                      <LegendDot className="bg-line-strong" label="Outside" />
                    </>
                  )}
                </CanvasCaption>
            </Panel>
          )}
        />
      </PageContent>
    </OperationsPage>

    {/* Which detector should watch the cameras this zone is drawn on. Asked
        by the save, and the save finishes itself once it is answered -- the
        operator pressed Save, so the question is an interruption, not a
        replacement for what they asked for. */}
    <ZoneDetectorDialog
      entry={zoneGate}
      onChoose={async (option) => {
        const res = await applyZoneEntry({
          entry: zoneGate,
          option,
          buildPayload: buildEnablePayload,
          enableCamera: (id, payload) => aiService.updateCameraAiLifecycle(id, payload),
          nameOf: (row) => nameOf(row.monitorId),
        });
        // Thrown, because that is how the dialog stays open and shows why. A
        // camera that did not change is a camera whose half of the zone still
        // cannot fire, so saving the zone now would be saving a known lie.
        if (res.failed.length) throw new Error(res.note);
        // Re-read, so the editor's own warnings stop describing a camera that
        // has just changed underneath them.
        await onRefreshRegistry?.();
        setZoneGate(null);
        // The cameras were switched on a moment ago and the registry in this
        // closure is still the old one, so the gate is not asked again -- it
        // would ask about cameras it has already fixed.
        await save({ detectorChosen: true, carried: res.notices });
      }}
      onOpenChange={(open) => { if (!open) setZoneGate(null); }}
      open={Boolean(zoneGate)}
    />

    {/* Switch the master AI on so a COUNTING zone can actually count. Head
        count's own wording (consentCopy), because this is head count's
        question and the promise inside it -- faces are not matched -- is held
        to by contracts/headcount-camera-row.json at both ends. */}
    <ConfirmDialog
      cancelLabel="Leave AI off"
      confirmLabel={countingGate ? consentCopy(countingGate).confirmLabel : 'Switch AI on'}
      description={countingGate ? consentCopy(countingGate).body : null}
      onConfirm={async () => {
        // Sequential, not Promise.all: each one is a licence check and a
        // settings write, and a burst is how a batch half-lands.
        const cams = countingGate || [];
        const failed = [];
        for (const row of cams) {
          try {
            // COUNTING_ONLY_AI through buildEnablePayload: master on, faces
            // explicitly OFF, and every other stored choice preserved, so no
            // second detector is started. The payload is asserted against the
            // contract in save-problems.test.js.
            await aiService.updateCameraAiLifecycle(row.id, buildEnablePayload(row, COUNTING_ONLY_AI));
          } catch (err) {
            failed.push(`${nameOf(row.monitorId)}: ${
              err?.response?.data?.message || err?.message || 'the request was refused'}`);
          }
        }
        // THROWN, which is how ConfirmDialog stays open and shows why: it
        // closes itself the moment onConfirm resolves. A camera still switched
        // off is a camera this zone will never count on, so saving now would
        // be saving a known lie -- the same reason the detector dialog above
        // throws rather than returning.
        if (failed.length) {
          throw new Error(`Not switched on — ${failed.join('; ')}. The zone was not saved.`);
        }
        // Re-read first: the editor's own warnings are derived from the
        // registry and would otherwise describe cameras that just changed.
        await onRefreshRegistry?.();
        setCountingGate(null);
        // `detectorChosen` is the flag that skips BOTH gates, and the question
        // has been answered -- the registry in this closure is still the old
        // one, so asking again would ask about the cameras just fixed.
        await save({ detectorChosen: true });
      }}
      onOpenChange={(open) => { if (!open) setCountingGate(null); }}
      open={Boolean(countingGate?.length)}
      title={countingGate ? consentCopy(countingGate).title : ''}
      tone="warning"
    />

    {/* Apply the zone's privacy mode to the cameras it is drawn on. The one
        thing on this page that starts or stops faces being MATCHED, which is
        why it is asked rather than done: it is a privacy decision in one
        direction and a licence decision in the other. zone-privacy.js decides
        what would change and what is said about it. */}
    <ConfirmDialog
      cancelLabel="Leave the cameras as they are"
      confirmLabel={privacyGate ? privacyConsentCopy(privacyGate, nameOf).confirmLabel : 'Apply'}
      description={privacyGate ? privacyConsentCopy(privacyGate, nameOf).body : null}
      onConfirm={async () => {
        // Sequential, like the dialog above and for the same reason: each one
        // is a licence check and a settings write, and a burst is how a batch
        // half-lands.
        const changes = privacyGate || [];
        const failed = [];
        const done = [];
        const notices = [];
        for (const change of changes) {
          try {
            // Through buildEnablePayload, so every other stored choice on the
            // camera survives: this write is about ONE flag. `enabled: true`
            // is already true of every camera in this gate -- a master-off
            // camera is never in it -- so the payload does not switch
            // anything on that was off.
            //
            // `mode` is preserved rather than taking buildEnablePayload's
            // 'continuous'. This is not a save that is turning AI on, so it
            // has no business deciding how the camera runs it.
            const res = await aiService.updateCameraAiLifecycle(change.cameraId, buildEnablePayload(change.row, {
              faceRecognition: change.to,
              mode: change.row?.ai?.mode || 'continuous',
              // Only when the gate said so: an armed zone losing face
              // recognition has to keep a producer. Never sent as `false` --
              // buildEnablePayload already carries the camera's own value, so
              // omitting it leaves body detection exactly as it was.
              ...(change.body ? { zoneBodyDetection: true } : null),
            }));
            // The server says here when it had to force body detection on
            // itself, for an armed zone this browser did not know about.
            // Carried into the save's own result rather than dropped.
            if (Array.isArray(res?.notices)) notices.push(...res.notices.filter(Boolean));
            done.push(nameOf(change.monitorId));
          } catch (err) {
            failed.push(`${nameOf(change.monitorId)}: ${errorText(err)}`);
          }
        }
        // THROWN, which is how ConfirmDialog stays open and shows why -- it
        // closes itself the moment onConfirm resolves. A camera still matching
        // faces is a room whose privacy mode is not what the zone claims, so
        // saving the zone now would store that claim as if it were true. The
        // likeliest failure here is an exhausted face licence, and that is a
        // sentence the operator can act on.
        // NAMES WHAT DID CHANGE, not just what did not. The loop is
        // sequential, so a licence refused on the third camera leaves the
        // first two already switched -- and "the cameras were not changed"
        // would send the operator to look for two cameras that have changed.
        // There is no undo offered: silently reverting a camera is one more
        // unasked-for write, and the two that landed are the ones the
        // operator just said yes to.
        if (failed.length) {
          const also = done.length ? ` ${andList(done)} ${done.length === 1 ? 'was' : 'were'} changed.` : '';
          throw new Error(`${andList(failed.map((f) => f))} — the change was refused.${also} The zone was not saved.`);
        }
        await onRefreshRegistry?.();
        setPrivacyGate(null);
        await save({ privacyChosen: true, carried: notices });
      }}
      onOpenChange={(open) => { if (!open) setPrivacyGate(null); }}
      open={Boolean(privacyGate?.length)}
      title={privacyGate ? privacyConsentCopy(privacyGate, nameOf).title : ''}
      tone="warning"
    />
    </>
  );
}

/**
 * One quiet line under the canvas: what is on it now, on the left, and the
 * longer explanation behind "How it works" on the right. Plain text rather
 * than chips, because it is information, not an alert.
 */
function CanvasCaption({ children, help }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-body text-fg-subtle">
      {children}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            className="ml-auto inline-flex items-center gap-1 rounded px-1 font-semibold text-fg-muted transition hover:text-brand-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            type="button"
          >
            <CircleHelp className="h-3.5 w-3.5" strokeWidth={2} />
            How it works
          </button>
        </TooltipTrigger>
        <TooltipContent className="max-w-[20rem] text-small leading-relaxed" side="bottom" variant="card">
          {help}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

function LegendDot({ className, label }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className={`h-2 w-2 rounded-full ${className}`} />
      {label}
    </span>
  );
}

