// One stay, as a row in the day it happened on.
//
// This was a card in a per-camera grid. Once the results are ordered by day
// across every camera, the camera's name has to travel with each stay rather
// than sit in a section heading above it — and a row fits the name, the clock
// time, the length and the breaks on one line, where a card cannot. Reading
// down the rows walks the day.
import { useState } from 'react';
import { Camera as CameraIcon, ChevronRight, Images, PauseCircle } from 'lucide-react';

import { seriesClass } from './series-color';
import { NO_SITE, saveDelaySec, stayLabel } from './presence-model';
import { secondsToHuman, shortTime } from '../time-format';

export default function StayRow({ block, cover, onOpen }) {
  const [imgState, setImgState] = useState(cover ? 'loading' : 'none');
  const pct = Math.round((block.bestSimilarity || 0) * 100);
  // Always a list, even of one: buildPresence gives every stay a `cameras`
  // array, and the fallback is only for a block built elsewhere.
  const cameras = block.cameras?.length
    ? block.cameras
    : [{ cameraKey: block.cameraKey, cameraLabel: block.cameraLabel, site: block.site }];
  // One site said once when the cameras share it; each named when they do not,
  // because then the site is the thing that distinguishes them.
  const sites = [...new Set(cameras.map((c) => c.site))];
  const siteLine = sites.length === 1
    ? (sites[0] === NO_SITE ? 'not in a camera group' : sites[0])
    : sites.map((x) => (x === NO_SITE ? 'no group' : x)).join(' + ');
  const startIso = new Date(block.startMs).toISOString();
  const endIso = new Date(block.endMs).toISOString();
  // A stay built from one frame has no measurable length. Saying "0s" invites
  // the reader to think the camera recorded nothing; saying what it is does not.
  const length = block.durationSec > 0 ? secondsToHuman(block.durationSec) : 'single frame';
  // Shown only when the index lagged the camera enough to matter: a stay the
  // operator could not have found at the time it happened. Silent otherwise, so
  // the common case stays one time rather than two identical ones.
  const delaySec = saveDelaySec(block);
  const savedIso = delaySec != null ? new Date(block.savedAtMs).toISOString() : null;

  return (
    <button
      type="button"
      onClick={() => onOpen(block)}
      aria-label={
        `${stayLabel(block)}, ${shortTime(startIso)} to ${shortTime(endIso)}, ${length}.`
        + (savedIso ? ` Captured ${shortTime(startIso)}, searchable from ${shortTime(savedIso)}.` : '')
        + ' Open the frames for this appearance.'
      }
      className="group flex w-full items-center gap-4 rounded-xl border border-line bg-surface px-3.5 py-3 text-left transition hover:border-brand-line hover:bg-brand-soft/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
    >
      {/* when */}
      <span className="w-20 flex-none tabular-nums">
        <span className="block text-body font-semibold text-fg">{shortTime(startIso)}</span>
        <span className="block text-caption text-fg-muted">
          {block.durationSec > 0 ? `to ${shortTime(endIso)}` : 'one frame'}
        </span>
      </span>

      {/* the best crop of the stay */}
      <span className="relative h-14 w-14 flex-none overflow-hidden rounded-lg border border-line bg-surface-sunken">
        {cover && imgState !== 'error' ? (
          <>
            <img
              src={cover}
              alt={`Best match on ${block.cameraLabel}`}
              loading="lazy"
              onLoad={() => setImgState('ok')}
              onError={() => setImgState('error')}
              className={`h-full w-full object-cover transition duration-300 ${imgState === 'ok' ? 'opacity-100' : 'opacity-0'}`}
            />
            {imgState === 'loading' && <span className="absolute inset-0 animate-pulse bg-surface-muted" />}
          </>
        ) : (
          <span className="flex h-full w-full items-center justify-center text-fg-subtle">
            <CameraIcon size={18} />
          </span>
        )}
      </span>

      {/* where */}
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className={`h-2.5 w-2.5 flex-none rounded-sm ${seriesClass(block.colorIndex)}`} aria-hidden />
          {/* Every camera that saw this visit, not just the one whose crop is
              on the left. A merged stay naming one camera would hide that the
              other one's frames are in the drawer. */}
          <span className="truncate text-body font-semibold text-fg">
            {cameras.map((c) => c.cameraLabel).join(' + ')}
          </span>
          {cameras.length > 1 && (
            <span
              className="flex-none rounded-full border border-line bg-surface-sunken px-1.5 py-0.5 text-micro font-semibold text-fg-muted"
              title={'Two or more cameras saw this person at the same time, so this is one visit '
                   + 'rather than one appearance each. Their frames are pooled in the drawer.'}
            >
              {cameras.length} cameras
            </span>
          )}
        </span>
        <span className="mt-0.5 block truncate text-caption text-fg-muted">
          {siteLine} · {pct}% match
        </span>
        {savedIso && (
          <span
            className="mt-0.5 block truncate text-caption text-warning-ink"
            title={`This appearance reached the search index ${secondsToHuman(delaySec)} after the camera saw it, `
                 + 'so a search run in between could not have found it.'}
          >
            captured {shortTime(startIso)} · appeared {shortTime(savedIso)}
          </span>
        )}
      </span>

      {/* how long, and what is hidden inside it */}
      <span className="flex flex-none items-center gap-2">
        <span className="rounded-md bg-surface-muted px-2 py-1 text-caption font-semibold tabular-nums text-fg">
          {length}
        </span>
        {block.breaks > 0 && (
          <span className="inline-flex items-center gap-1 rounded-md border border-brand-line bg-brand-soft px-2 py-1 text-caption font-medium text-brand-ink">
            <PauseCircle size={11} />
            {block.breaks} break{block.breaks === 1 ? '' : 's'} over a minute
          </span>
        )}
        {block.records.length > 1 && (
          <span className="inline-flex items-center gap-1 rounded-md border border-line-subtle bg-surface-sunken px-2 py-1 text-caption text-fg-secondary">
            <Images size={11} />
            {block.records.length} frames
          </span>
        )}
      </span>

      <ChevronRight size={16} className="flex-none text-fg-subtle transition group-hover:translate-x-0.5 group-hover:text-brand-ink" />
    </button>
  );
}
