/**
 * Areas — the places cameras watch, and which of them overlap.
 *
 * Why this tab exists: `space_cameras.overlap_group` has been in the schema
 * since migration 031 and the occupancy maths has always honoured it
 * (services/occupancy/fuse.js takes the MAX within a group, SUMS across
 * groups), but no screen ever set it. So it is NULL everywhere, NULL means
 * "its own group", and a hall watched by two cameras reading 12 and 14 is
 * reported as 26 people. Capacity alerts read that number, so a room set to
 * hold 30 warns at 15. The maths was right and unreachable.
 *
 * The one question this tab asks is whether two cameras can see the same
 * person at the same moment. Everything else here is in service of asking it
 * once, in the operator's words, about a place they can picture.
 *
 * ── Why the operator is asked instead of the software guessing ──────────
 *
 * Overlap could be inferred — from names, from counts that rise together,
 * from sightings that coincide. SpaceCamera's own rule says not to: "never
 * inferred; always declared by the operator, because getting it wrong
 * silently doubles every number in the report." The failure is asymmetric. A
 * wrong "they overlap" HIDES people, because the room then reports the larger
 * of two cameras and ignores the rest. A wrong "they do not" only counts some
 * people twice. Only one of those empties a room on paper that is full in
 * fact, so the safe default is the one that never hides anybody, and the
 * screen says as much where the choice is made.
 *
 * ── The copy ────────────────────────────────────────────────────────────
 *
 * "Area" on screen, `spaces` in the API: an operator placing cameras is
 * describing a reception or a loading bay, not a space. The word changes at
 * the service boundary (core/services/space.js) and nowhere deeper, so nothing
 * is renamed to follow the wording. "Overlap" is the word used throughout and
 * "overlap group" is never shown — the grouping is drawn, not named.
 */
import { useCallback, useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Plus, LayoutGrid, Search, RefreshCw, Check, AlertCircle, Camera as CameraIcon,
} from 'lucide-react';

import { Button } from '@/core/ui/button';
import { Input } from '@/core/ui/input';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/core/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/core/ui/select';
import { EmptyState } from '@/core/ui/states';
import { SetupErrorState } from '@/core/components/SetupState';
import { PageAttention, PageToolbar } from '@/core/layout/OperationsPage';
import { spaceService } from '@/core/services/space';
import { useGroups } from '@/core/hooks/useQueries';
import { cn } from '@/core/lib/utils';

import {
  COUNTING, areaCoverage, isSolo, membershipPayload, needsReview,
} from './areas/coverage';

const SPACES_KEY = ['spaces'];
const UNASSIGNED_KEY = ['spaces', 'unassigned'];

/** A fresh overlap-group key, short enough for overlap_group's STRING(32). */
const newGroupKey = () => `g:${Math.random().toString(16).slice(2, 10)}`;

/**
 * What the counting column says, and the word it says it in.
 *
 * NOT_REVIEWED is the only one that reads as a problem, because it is the only
 * one where the number on the occupancy page may be wrong. NO_OVERLAP and
 * NOT_NEEDED both add their cameras up, which is correct — a screen that
 * flagged them would be asking the operator to fix an answer that is already
 * right, and a warning that cries wolf is ignored where it matters.
 */
const COUNTING_LABEL = {
  [COUNTING.COUNTED_ONCE]: { text: 'Counted once', tone: 'ok' },
  [COUNTING.NO_OVERLAP]: { text: 'Added up', tone: 'quiet' },
  [COUNTING.NOT_NEEDED]: { text: 'Not needed', tone: 'quiet' },
  [COUNTING.NOT_REVIEWED]: { text: 'May double-count', tone: 'warn' },
};

function CountingBadge({ state }) {
  const { text, tone } = COUNTING_LABEL[state] || COUNTING_LABEL[COUNTING.NOT_NEEDED];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-small font-semibold',
        tone === 'ok' && 'border-success-line bg-success-soft text-success-ink',
        tone === 'warn' && 'border-warning-line bg-warning-soft text-warning-ink',
        tone === 'quiet' && 'border-line bg-surface-sunken text-fg-muted',
      )}
    >
      {tone === 'ok' ? <Check className="h-3.5 w-3.5" strokeWidth={2.6} /> : null}
      {tone === 'warn' ? <AlertCircle className="h-3.5 w-3.5" strokeWidth={2.2} /> : null}
      {text}
    </span>
  );
}

/** A camera chip: the name an operator reads, never an id. */
function CameraChip({ label }) {
  return (
    <span className="inline-flex items-center rounded-full border border-line bg-surface-sunken px-2.5 py-0.5 text-small font-medium text-fg-secondary">
      {label}
    </span>
  );
}

export default function Areas({ onNavigate }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null);     // the area whose coverage is open
  const [creating, setCreating] = useState(false);

  const areas = useQuery({ queryKey: SPACES_KEY, queryFn: () => spaceService.list() });
  const unassigned = useQuery({
    queryKey: UNASSIGNED_KEY,
    queryFn: () => spaceService.unassignedCameras(),
  });
  const { data: groups } = useGroups();

  // monitorId → the camera's configured name. An area member carries a
  // monitorId and a cameraId but no name, and a row headed by a monitor id is
  // a row nobody can check against the wall.
  const nameByMonitor = useMemo(() => {
    const m = new Map();
    for (const g of groups || []) {
      for (const c of g.cameras || []) {
        if (c.monitorId) m.set(String(c.monitorId), c.name || null);
      }
    }
    return m;
  }, [groups]);

  // A member carries a monitorId and no name. Falling back to the monitorId is
  // deliberate rather than "Unnamed camera": a row an operator cannot match to
  // the wall is worse than one showing a code they can look up.
  const nameOfMember = useCallback(
    (member) => nameByMonitor.get(String(member.monitorId))
      || (member.monitorId ? `Camera ${member.monitorId}` : 'Unnamed camera'),
    [nameByMonitor],
  );

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    const all = areas.data || [];
    if (!q) return all;
    return all.filter((a) => {
      if (String(a.name || '').toLowerCase().includes(q)) return true;
      return (a.members || []).some((m) => nameOfMember(m).toLowerCase().includes(q));
    });
  }, [areas.data, search, nameOfMember]);

  const review = useMemo(() => needsReview(areas.data), [areas.data]);

  if (areas.isError) {
    return (
      <SetupErrorState
        title="Areas could not be loaded"
        description="The rooms list did not answer. Nothing has changed — try again."
        onRetry={() => areas.refetch()}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <PageToolbar
        actions={(
          <>
            <Button
              variant="outline"
              onClick={() => {
                areas.refetch();
                unassigned.refetch();
              }}
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              Refresh
            </Button>
            <Button onClick={() => setCreating(true)}>
              <Plus className="mr-2 h-4 w-4" />
              New area
            </Button>
          </>
        )}
      >
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search areas or cameras"
            aria-label="Search areas or cameras"
            className="pl-9"
          />
        </div>
      </PageToolbar>

      {/* Only areas with a question outstanding. An area reviewed and found to
          have no overlap is correct, not pending, and must not appear here. */}
      <PageAttention
        items={review.length ? [{
          key: 'coverage',
          label: `${review.length} area${review.length === 1 ? '' : 's'} may be double-counting people`,
          onClick: () => setEditing(review[0]),
        }] : []}
      />

      <p className="text-small leading-relaxed text-fg-muted">
        An <strong className="font-semibold text-fg">area</strong> is a real place — a room, a hall,
        an entrance. Say which of its cameras <strong className="font-semibold text-fg">overlap</strong>,
        and a person both of them can see is counted once instead of twice. This changes what the
        counts and capacity alerts report; it never changes what a camera records.
      </p>

      {areas.isLoading ? (
        <p className="py-8 text-center text-small text-fg-muted">Loading areas…</p>
      ) : null}

      {!areas.isLoading && (areas.data || []).length === 0 ? (
        <EmptyState
          icon={LayoutGrid}
          title="No areas yet"
          description="Group the cameras that watch one place, so a person two of them can see is counted once."
          action={<Button onClick={() => setCreating(true)}><Plus className="mr-2 h-4 w-4" />New area</Button>}
        />
      ) : null}

      {list.map((area) => {
        const coverage = areaCoverage(area.members);
        return (
          <div key={area.id} className="rounded-xl border border-line bg-surface p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-body font-semibold text-fg">{area.name}</h3>
                <p className="mt-0.5 text-small text-fg-muted">
                  {coverage.cameraCount} camera{coverage.cameraCount === 1 ? '' : 's'}
                  {area.capacity ? ` · holds ${area.capacity}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <CountingBadge state={coverage.state} />
                <Button variant="outline" size="sm" onClick={() => setEditing(area)}>
                  {coverage.state === COUNTING.NOT_REVIEWED ? 'Set overlap' : 'Edit overlap'}
                </Button>
              </div>
            </div>

            <div className="mt-3 flex flex-col gap-2">
              {coverage.groups.map((g, i) => (
                <div key={g.key || `pending-${i}`} className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 text-micro font-bold uppercase tracking-wide',
                      g.overlapping && 'bg-success-soft text-success-ink',
                      !g.overlapping && g.reviewed && 'bg-surface-sunken text-fg-muted',
                      !g.reviewed && 'bg-warning-soft text-warning-ink',
                    )}
                  >
                    {g.overlapping ? 'Overlapping' : (g.reviewed ? 'No overlap' : 'Not said yet')}
                  </span>
                  {g.cameraIds.map((id) => {
                    const member = (area.members || []).find((m) => String(m.cameraId) === id);
                    return <CameraChip key={id} label={member ? nameOfMember(member) : 'Unnamed camera'} />;
                  })}
                </div>
              ))}
            </div>
          </div>
        );
      })}

      {editing ? (
        <CoverageDialog
          area={editing}
          nameOfMember={nameOfMember}
          onClose={() => setEditing(null)}
          onSaved={() => {
            queryClient.invalidateQueries({ queryKey: SPACES_KEY });
            setEditing(null);
          }}
        />
      ) : null}

      {creating ? (
        <CreateAreaDialog
          cameras={unassigned.data || []}
          onClose={() => setCreating(false)}
          onSaved={() => {
            queryClient.invalidateQueries({ queryKey: SPACES_KEY });
            queryClient.invalidateQueries({ queryKey: UNASSIGNED_KEY });
            setCreating(false);
          }}
          onNavigate={onNavigate}
        />
      ) : null}
    </div>
  );
}

/**
 * The one question, asked per camera.
 *
 * Each camera picks the patch of ground it watches. Two cameras on the same
 * patch overlap; a camera on its own does not. The groups are shown as "View 1",
 * "View 2" rather than by their stored keys, because the key is a database
 * detail and the operator is describing a place.
 *
 * Saving writes a group for EVERY camera, including the ones left alone — that
 * is what separates "reviewed, nothing overlaps" from "nobody has looked",
 * which the column could not otherwise tell apart (see areas/coverage.js).
 */
function CoverageDialog({ area, nameOfMember, onClose, onSaved }) {
  const members = useMemo(
    () => (area.members || []).filter((m) => m.enabled !== false),
    [area],
  );

  // cameraId → group key, seeded from what is stored. A solo key reads as
  // "on its own"; NULL reads as unanswered, which is why it stays NULL here
  // rather than being quietly defaulted to its own group.
  const [draft, setDraft] = useState(() => {
    const d = {};
    for (const m of members) {
      const key = m.overlapGroup;
      d[String(m.cameraId)] = key && !isSolo(key) ? String(key) : null;
    }
    return d;
  });
  const [error, setError] = useState(null);

  // The shared groups in play, in the order cameras were put in them, so the
  // list does not reorder itself while someone is using it.
  const sharedKeys = useMemo(() => {
    const seen = [];
    for (const m of members) {
      const k = draft[String(m.cameraId)];
      if (k && !seen.includes(k)) seen.push(k);
    }
    return seen;
  }, [draft, members]);

  const save = useMutation({
    mutationFn: () => spaceService.update(area.id, {
      cameras: membershipPayload(draft, members),
    }),
    onSuccess: onSaved,
    onError: (e) => setError(e?.response?.data?.message || e.message || 'Could not save'),
  });

  const preview = areaCoverage(
    members.map((m) => ({ ...m, overlapGroup: draft[String(m.cameraId)] ?? `solo:${m.cameraId}` })),
  );

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Which cameras in {area.name} overlap?</DialogTitle>
        </DialogHeader>

        <p className="text-small leading-relaxed text-fg-muted">
          Two cameras overlap when a person standing in one spot can be seen by both. Different
          angles on one room overlap. Two ends of a corridor do not — someone walking between them
          really did move.
        </p>

        <div className="flex flex-col divide-y divide-line-subtle rounded-xl border border-line">
          {members.map((m) => {
            const id = String(m.cameraId);
            const value = draft[id] ?? 'none';
            return (
              <div key={id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <CameraIcon className="h-4 w-4 shrink-0 text-fg-subtle" />
                <div className="min-w-[160px] flex-1">
                  <div className="text-small font-semibold text-fg">{nameOfMember(m)}</div>
                  <div className="text-micro text-fg-subtle">Channel {m.monitorId}</div>
                </div>
                <Select
                  value={value}
                  onValueChange={(next) => setDraft((d) => ({
                    ...d,
                    [id]: next === 'none' ? null
                      : (next === 'new' ? newGroupKey() : next),
                  }))}
                >
                  <SelectTrigger className="w-[210px]" aria-label={`What ${nameOfMember(m)} watches`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sharedKeys.map((k, i) => (
                      <SelectItem key={k} value={k}>View {i + 1}</SelectItem>
                    ))}
                    <SelectItem value="new">A view of its own…</SelectItem>
                    <SelectItem value="none">Overlaps nothing</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            );
          })}
        </div>

        {/* What saving will do, in a sentence, before it is done. */}
        <div className="rounded-xl border-l-4 border-l-brand border-y border-r border-line bg-surface-sunken px-4 py-3">
          <p className="text-small text-fg-secondary">
            {preview.groups.filter((g) => g.overlapping).length > 0 ? (
              <>
                People in {area.name} will be counted as{' '}
                <strong className="font-semibold text-fg">the busiest camera of each overlapping
                set</strong>, added across the sets — so nobody is counted twice.
              </>
            ) : (
              <>
                Nothing here overlaps, so every camera is added up. That is the right answer when
                each one watches its own patch of ground.
              </>
            )}
          </p>
        </div>

        <p className="text-small text-fg-muted">
          Not sure about a camera? Leave it on <strong className="font-semibold text-fg-secondary">overlaps
          nothing</strong>. That answer never hides anyone — at worst it counts a person twice, which
          is what happens today.
        </p>

        {error ? <p className="text-small font-medium text-danger-ink">{error}</p> : null}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button onClick={() => { setError(null); save.mutate(); }} disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save overlap'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A new area, and the cameras that watch it.
 *
 * Only cameras in no other area are offered: a camera belongs to one place, and
 * a picker that listed every camera would let an operator build two areas that
 * each claim the same lens and then disagree about who is in which room.
 *
 * Overlap is NOT asked here. Placing cameras and declaring overlap are two
 * questions, and asking both in one dialog means answering the second about
 * cameras the operator has only just finished choosing. The area is created
 * unreviewed, which the list then says plainly.
 */
function CreateAreaDialog({ cameras, onClose, onSaved, onNavigate }) {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState([]);
  const [error, setError] = useState(null);

  const create = useMutation({
    mutationFn: () => spaceService.create({
      name: name.trim(),
      type: 'room',
      cameras: picked.map((cameraId) => ({ cameraId })),
    }),
    onSuccess: onSaved,
    onError: (e) => setError(e?.response?.data?.message || e.message || 'Could not create the area'),
  });

  const toggle = (id) => setPicked(
    (p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]),
  );

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>New area</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-2">
          <label htmlFor="area-name" className="text-small font-semibold text-fg-secondary">
            What is this place called?
          </label>
          <Input
            id="area-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Reception"
          />
          <p className="text-micro text-fg-subtle">
            The name an operator would use for it out loud.
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-small font-semibold text-fg-secondary">
            Which cameras watch it?
          </span>
          {cameras.length === 0 ? (
            <p className="rounded-lg border border-line bg-surface-sunken px-3 py-2.5 text-small text-fg-muted">
              Every camera is already in an area. Add a camera first, or move one out of the area
              it is in.
              {onNavigate ? (
                <>
                  {' '}
                  <button
                    type="button"
                    className="font-semibold underline underline-offset-4"
                    onClick={() => onNavigate('cameras')}
                  >
                    Go to Cameras
                  </button>
                </>
              ) : null}
            </p>
          ) : (
            <div className="flex max-h-64 flex-col gap-1 overflow-auto rounded-xl border border-line p-2">
              {cameras.map((c) => (
                <label
                  key={c.id}
                  htmlFor={`cam-${c.id}`}
                  className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-surface-sunken"
                >
                  <input
                    id={`cam-${c.id}`}
                    type="checkbox"
                    checked={picked.includes(c.id)}
                    onChange={() => toggle(c.id)}
                    className="h-4 w-4 accent-brand"
                  />
                  <span className="flex-1 text-small font-medium text-fg">{c.name || 'Unnamed camera'}</span>
                  <span className="text-micro text-fg-subtle">{c.group?.name || 'No device'}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        {error ? <p className="text-small font-medium text-danger-ink">{error}</p> : null}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={create.isPending}>Cancel</Button>
          <Button
            onClick={() => { setError(null); create.mutate(); }}
            disabled={create.isPending || !name.trim()}
          >
            {create.isPending ? 'Creating…' : 'Create area'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
