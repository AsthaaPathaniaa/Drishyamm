// Level 2 of the results view: site > camera > day, each day drawn as a bar.
//
// The bar is what makes a day readable at a glance: a stay is a block on it,
// so the shape of the day — one long presence, or three visits with gaps —
// reads before any card is examined. The axis is hour-aligned (see
// presence-model.dayAxis) so a block's position means a time of day, and very
// short stays still get a visible sliver rather than disappearing.
import { useState } from 'react';
import { Building2, Camera as CameraIcon, ChevronDown, ChevronRight } from 'lucide-react';

import { NO_SITE } from './presence-model';
import BlockCard from './BlockCard';
import { secondsToHuman, shortDay, shortTime } from '../time-format';

const HOUR_MS = 3600_000;

// Hour ticks across the axis, thinned so a long day's labels do not collide.
function hourTicks(axis) {
  const hours = Math.round((axis.endMs - axis.startMs) / HOUR_MS);
  const step = hours <= 6 ? 1 : hours <= 14 ? 2 : 3;
  const ticks = [];
  for (let h = 0; h <= hours; h += step) {
    const t = new Date(axis.startMs);
    t.setHours(t.getHours() + h);
    ticks.push({ ms: t.getTime(), pct: ((t.getTime() - axis.startMs) / (axis.endMs - axis.startMs)) * 100 });
  }
  return ticks;
}

function DayBar({ day, onOpen }) {
  const { axis, blocks } = day;
  const span = axis.endMs - axis.startMs;
  return (
    <div className="mb-3">
      <div className="relative h-9 rounded-lg border border-line bg-surface-sunken">
        {/* hour gridlines */}
        {hourTicks(axis).map((t) => (
          <span
            key={t.ms}
            className="absolute top-0 h-full w-px bg-line"
            style={{ left: `${t.pct}%` }}
            aria-hidden
          />
        ))}
        {/* one block per stay */}
        {blocks.map((b) => {
          const left = ((b.startMs - axis.startMs) / span) * 100;
          const width = ((b.endMs - b.startMs) / span) * 100;
          return (
            <button
              key={b.id}
              type="button"
              onClick={() => onOpen(b)}
              title={`${shortTime(new Date(b.startMs).toISOString())} – ${shortTime(new Date(b.endMs).toISOString())} · ${
                b.durationSec > 0 ? secondsToHuman(b.durationSec) : 'single frame'
              }`}
              aria-label={`Stay from ${shortTime(new Date(b.startMs).toISOString())} to ${shortTime(new Date(b.endMs).toISOString())}`}
              className="absolute top-1.5 h-6 rounded-md bg-brand transition hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
              // A three-second stay is still evidence: give it a sliver wide
              // enough to see and to click, rather than a zero-width nothing.
              style={{ left: `${left}%`, width: `max(4px, ${width}%)` }}
            />
          );
        })}
      </div>
      <div className="mt-1 flex items-center justify-between text-micro tabular-nums text-fg-subtle">
        <span>{shortTime(new Date(axis.startMs).toISOString())}</span>
        <span>{shortTime(new Date(axis.endMs).toISOString())}</span>
      </div>
    </div>
  );
}

function CameraSection({ camera, onOpen, resolveCover }) {
  const [open, setOpen] = useState(true);
  const stays = camera.days.reduce((n, d) => n + d.blocks.length, 0);
  const seen = camera.days.reduce((n, d) => n + d.seenSec, 0);
  return (
    <div className="border-t border-line-subtle first:border-t-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-4 py-2.5 text-left hover:bg-surface-sunken/60"
      >
        {open ? <ChevronDown size={14} className="text-fg-subtle" /> : <ChevronRight size={14} className="text-fg-subtle" />}
        <CameraIcon size={14} className="text-brand" />
        <span className="text-body font-semibold text-fg">{camera.cameraLabel}</span>
        <span className="text-small text-fg-muted">
          {stays} stay{stays === 1 ? '' : 's'} · {secondsToHuman(seen)} seen
        </span>
      </button>

      {open && (
        <div className="px-4 pb-4">
          {camera.days.map((day) => (
            <div key={day.day} className="mt-2">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-caption font-semibold uppercase tracking-wide text-fg-subtle">
                  {shortDay(day.blocks[0].startMs)}
                </span>
                <span className="text-caption text-fg-muted">
                  {day.blocks.length} stay{day.blocks.length === 1 ? '' : 's'} · {secondsToHuman(day.seenSec)}
                </span>
              </div>
              <DayBar day={day} onOpen={onOpen} />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {day.blocks.map((b) => (
                  <BlockCard key={b.id} block={b} cover={resolveCover(b)} onOpen={onOpen} />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function LocationTimeline({ sites, onOpen, resolveCover }) {
  return (
    <div className="space-y-4">
      {sites.map((site) => (
        <section key={site.site} className="overflow-hidden rounded-xl border border-line bg-surface">
          <header className="flex flex-wrap items-center gap-2 border-b border-line-subtle bg-surface-sunken/70 px-4 py-2.5">
            <Building2 size={15} className="text-fg-subtle" />
            <h4 className="text-body font-semibold text-fg">{site.site}</h4>
            <span className="text-small text-fg-muted">
              {site.cameras.length} camera{site.cameras.length === 1 ? '' : 's'}
            </span>
            {site.site === NO_SITE && (
              // Stated, not offered as a fix: the site lives on the camera's
              // group in Camera setup, and nothing on this page can set it.
              <span className="ml-auto text-caption text-fg-subtle">
                these cameras are not in a camera group
              </span>
            )}
          </header>
          {site.cameras.map((camera) => (
            <CameraSection key={camera.cameraKey} camera={camera} onOpen={onOpen} resolveCover={resolveCover} />
          ))}
        </section>
      ))}
    </div>
  );
}
