// The results, a day at a time.
//
// This replaces a site > camera > day nesting. That shape answered "how long
// at this door this week", which nobody was asking: the camera's own row
// showed 09:02 and 18:34 and nothing between, because the middle of the day
// lived on four other rows. Grouping by day instead puts every camera on one
// bar and lists the stays in the order they happened, so the next line down
// answers "where did they go after the gate".
//
// The bar is the part that earns its space: a stay is a block on an
// hour-aligned axis (presence-model.dayAxis), so position means a time of day
// and the shape of a day reads before any row is examined. A very short stay
// still gets a visible, clickable sliver rather than a zero-width nothing.
import { useState } from 'react';
import { CalendarDays, ChevronDown, ChevronRight, Film } from 'lucide-react';

import { NO_SITE } from './presence-model';
import { seriesClass } from './series-color';
import StayRow from './StayRow';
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

function blockGeometry(block, axis) {
  const span = axis.endMs - axis.startMs;
  return {
    left: `${((block.startMs - axis.startMs) / span) * 100}%`,
    // A three-second stay is still evidence: give it a sliver wide enough to
    // see and to hit, rather than rounding it out of existence.
    width: `max(4px, ${((block.endMs - block.startMs) / span) * 100}%)`,
  };
}

/** The day's bar. `compact` is the sparkline on a collapsed day. */
function DayBar({ day, onOpen, compact = false }) {
  if (compact) {
    return (
      <span className="relative block h-2.5 w-full overflow-hidden rounded-full border border-line-subtle bg-surface-sunken" aria-hidden>
        {day.blocks.map((b) => (
          <span
            key={b.id}
            className={`absolute top-0 h-full rounded-sm ${seriesClass(b.colorIndex)}`}
            style={blockGeometry(b, day.axis)}
          />
        ))}
      </span>
    );
  }

  return (
    <div>
      <div className="relative h-9 overflow-hidden rounded-lg border border-line bg-surface-sunken">
        {hourTicks(day.axis).map((t) => (
          <span key={t.ms} className="absolute top-0 h-full w-px bg-line" style={{ left: t.pct + '%' }} aria-hidden />
        ))}
        {day.blocks.map((b) => {
          const startIso = new Date(b.startMs).toISOString();
          const endIso = new Date(b.endMs).toISOString();
          return (
            <button
              key={b.id}
              type="button"
              onClick={() => onOpen(b)}
              title={`${b.cameraLabel} · ${shortTime(startIso)} – ${shortTime(endIso)} · ${
                b.durationSec > 0 ? secondsToHuman(b.durationSec) : 'single frame'
              }`}
              aria-label={`${b.cameraLabel}, ${shortTime(startIso)} to ${shortTime(endIso)}`}
              // The ring is the surface colour, so two stays that run back to
              // back read as two blocks instead of one long one.
              className={`absolute top-1.5 h-6 rounded-[4px] ring-2 ring-surface-sunken transition hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand ${seriesClass(
                b.colorIndex,
              )}`}
              style={blockGeometry(b, day.axis)}
            />
          );
        })}
      </div>
      <div className="mt-1 flex items-center justify-between text-micro tabular-nums text-fg-subtle">
        <span>{shortTime(new Date(day.axis.startMs).toISOString())}</span>
        <span>{shortTime(new Date(day.axis.endMs).toISOString())}</span>
      </div>
    </div>
  );
}

/** Which camera is which colour. Always shown: colour alone never identifies. */
function CameraLegend({ cameras }) {
  const shared = cameras.filter((c) => c.colorIndex < 0);
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5">
      {cameras.map((c) => (
        <li key={c.cameraKey} className="flex items-center gap-1.5 text-caption text-fg-secondary">
          <span className={`h-2.5 w-2.5 flex-none rounded-sm ${seriesClass(c.colorIndex)}`} aria-hidden />
          <span className="font-medium text-fg">{c.cameraLabel}</span>
          <span className="text-fg-muted">
            {c.stays} stay{c.stays === 1 ? '' : 's'} · {secondsToHuman(c.seenSec)}
          </span>
          {c.site === NO_SITE && <span className="text-fg-subtle">· no camera group</span>}
        </li>
      ))}
      {shared.length > 1 && (
        // Said out loud rather than left for the operator to discover: past the
        // fourth camera the colour stops telling them apart, so the name does.
        <li className="text-caption text-fg-subtle">
          the last {shared.length} share one colour — go by the name
        </li>
      )}
    </ul>
  );
}

function DaySection({ day, defaultOpen, onOpen, resolveCover, onPlayDay, stitching }) {
  const [open, setOpen] = useState(defaultOpen);
  const stays = day.blocks.length;
  const first = new Date(day.blocks[0].startMs).toISOString();
  const last = new Date(day.blocks[day.blocks.length - 1].endMs).toISOString();
  const meta = `${stays} stay${stays === 1 ? '' : 's'} · ${day.cameras.length} camera${
    day.cameras.length === 1 ? '' : 's'
  } · ${secondsToHuman(day.seenSec)} seen · ${shortTime(first)} to ${shortTime(last)}`;

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded={false}
        aria-label={`Open ${shortDay(day.startMs)} — ${meta}`}
        className="flex w-full items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-left transition hover:border-brand-line focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
      >
        <ChevronRight size={16} className="flex-none text-fg-subtle" />
        <span className="flex-none text-body font-semibold text-fg">{shortDay(day.startMs)}</span>
        <span className="truncate text-small text-fg-muted">{meta}</span>
        {/* The day's shape, without opening it. */}
        <span className="ml-auto hidden w-60 flex-none sm:block">
          <DayBar day={day} onOpen={onOpen} compact />
        </span>
      </button>
    );
  }

  return (
    <section className="rounded-xl border border-line bg-surface p-4">
      <header className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-expanded
          aria-label={`Collapse ${shortDay(day.startMs)}`}
          className="flex items-center gap-2 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          <ChevronDown size={16} className="text-fg-subtle" />
          <CalendarDays size={15} className="text-brand" />
          <h4 className="text-section font-semibold text-fg">{shortDay(day.startMs)}</h4>
        </button>
        <span className="text-small text-fg-muted">{meta}</span>
        <button
          type="button"
          onClick={() => onPlayDay(day)}
          disabled={stitching}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-brand-line bg-brand-soft px-3 py-1.5 text-small font-semibold text-brand-ink transition hover:bg-brand-soft/70 disabled:opacity-50"
        >
          <Film size={13} /> {stitching ? 'Building…' : 'Play this day'}
        </button>
      </header>

      <div className="space-y-3">
        <DayBar day={day} onOpen={onOpen} />
        <CameraLegend cameras={day.cameras} />
        <div className="space-y-2 pt-1">
          {day.blocks.map((b) => (
            <StayRow key={b.id} block={b} cover={resolveCover(b)} onOpen={onOpen} />
          ))}
        </div>
      </div>
    </section>
  );
}

export default function DayTimeline({ days, onOpen, resolveCover, onPlayDay, stitching }) {
  return (
    <div className="space-y-3">
      {days.map((day, i) => (
        <DaySection
          key={day.day}
          day={day}
          // One day open is enough to show the shape of the view; a week of
          // expanded days is the wall of cards this replaced.
          defaultOpen={days.length === 1 || i === 0}
          onOpen={onOpen}
          resolveCover={resolveCover}
          onPlayDay={onPlayDay}
          stitching={stitching}
        />
      ))}
    </div>
  );
}
