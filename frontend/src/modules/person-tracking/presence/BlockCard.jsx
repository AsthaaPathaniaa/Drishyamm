// Level 3 of the results view: one stay, one picture.
//
// This card replaces the old one-card-per-sighting grid, where a person who
// stood in a doorway all day produced hundreds of near-identical crops. One
// card now stands for the whole stay: its best crop, when it ran, how long,
// and how many quiet spells are hidden inside it. The records behind it are
// one click away in the drawer rather than spread across the page.
import { useState } from 'react';
import { Camera as CameraIcon, Clock3, Images, PauseCircle } from 'lucide-react';

import { secondsToHuman, shortTime } from '../time-format';

// Match strength, read at a glance. Same thresholds as the rest of the page.
function matchTone(pct) {
  if (pct >= 80) return 'bg-success';
  if (pct >= 60) return 'bg-warning';
  return 'bg-slate-500';
}

export default function BlockCard({ block, cover, onOpen }) {
  const [imgState, setImgState] = useState(cover ? 'loading' : 'none');
  const pct = Math.round((block.bestSimilarity || 0) * 100);
  // A stay built from one frame has no measurable length. Saying "0s" invites
  // the reader to think the camera recorded nothing; saying what it is does not.
  const length = block.durationSec > 0 ? secondsToHuman(block.durationSec) : 'single frame';

  return (
    <button
      type="button"
      onClick={() => onOpen(block)}
      className="group block overflow-hidden rounded-xl border border-line bg-surface text-left shadow-sm transition duration-200 hover:-translate-y-0.5 hover:border-brand-line hover:shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
      aria-label={`${block.cameraLabel}, ${shortTime(new Date(block.startMs).toISOString())} to ${shortTime(new Date(block.endMs).toISOString())}. Open the frames for this stay.`}
    >
      <div className="relative aspect-video overflow-hidden bg-slate-900">
        {cover && imgState !== 'error' ? (
          <>
            <img
              src={cover}
              alt={`Best match on ${block.cameraLabel}`}
              loading="lazy"
              onLoad={() => setImgState('ok')}
              onError={() => setImgState('error')}
              className={`h-full w-full object-cover transition duration-300 group-hover:scale-[1.03] ${
                imgState === 'ok' ? 'opacity-100' : 'opacity-0'
              }`}
            />
            {imgState === 'loading' && <div className="absolute inset-0 animate-pulse bg-slate-800" />}
          </>
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-br from-slate-800 to-slate-900 text-fg-muted">
            <CameraIcon size={22} className="mb-1" />
            <span className="text-small">No snapshot</span>
          </div>
        )}

        <span
          className={`absolute right-2 top-2 inline-flex items-center rounded-full ${matchTone(pct)} px-2 py-0.5 text-caption font-bold text-white shadow-md ring-1 ring-white/25`}
        >
          {pct}% match
        </span>

        {/* How many frames sit behind this one picture. */}
        {block.records.length > 1 && (
          <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-caption font-semibold text-white ring-1 ring-white/20">
            <Images size={11} /> {block.records.length}
          </span>
        )}

        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent px-2.5 pb-2 pt-6">
          <span className="inline-flex items-center gap-1.5 text-small font-semibold text-white drop-shadow">
            <CameraIcon size={12} /> {block.cameraLabel}
          </span>
        </div>
      </div>

      <div className="space-y-1 px-3 py-2.5">
        <div className="flex items-center justify-between text-small">
          <span className="inline-flex items-center gap-1.5 tabular-nums text-fg-secondary">
            <Clock3 size={12} className="text-fg-subtle" />
            {shortTime(new Date(block.startMs).toISOString())}
            {block.durationSec > 0 && ` → ${shortTime(new Date(block.endMs).toISOString())}`}
          </span>
          <span className="font-medium text-fg-subtle">{length}</span>
        </div>
        {block.breaks > 0 && (
          <div className="inline-flex items-center gap-1.5 text-caption text-fg-muted">
            <PauseCircle size={11} className="text-fg-subtle" />
            {block.breaks} break{block.breaks === 1 ? '' : 's'} over a minute
          </div>
        )}
      </div>
    </button>
  );
}
