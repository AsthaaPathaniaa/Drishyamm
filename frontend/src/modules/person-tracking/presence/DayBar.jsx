/**
 * The day's bar: every camera on one hour-aligned axis, stays drawn on it.
 *
 * Its own file because two layouts need it now. The cards view draws one of
 * these per card and the list view draws one per row, and a bar that lived
 * inside either of them would be copied into the other -- at which point the
 * two drift and the same day is a different shape depending on which switch
 * the operator last pressed.
 */
import { seriesClass } from './series-color';
import { axisForDay, stayLabel } from './presence-model';
import { secondsToHuman, shortTime } from '../time-format';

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

/**
 * The day's bar. `compact` is the sparkline on a collapsed day, drawn on the
 * shared axis so its length means something next to the day above it.
 */
export default function DayBar({ day, onOpen, compact = false, sharedAxis = null }) {
  if (compact) {
    // Falls back to the day's own axis when no shared one was passed, so a bar
    // is never drawn on an axis that does not contain it.
    const axis = sharedAxis ? axisForDay(day, sharedAxis) : day.axis;
    return (
      <span className="relative block h-2.5 w-full overflow-hidden rounded-full border border-line-subtle bg-surface-sunken" aria-hidden>
        {day.blocks.map((b) => (
          <span
            key={b.id}
            className={`absolute top-0 h-full rounded-sm ${seriesClass(b.colorIndex)}`}
            style={blockGeometry(b, axis)}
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
              title={`${stayLabel(b)} · ${shortTime(startIso)} – ${shortTime(endIso)} · ${
                b.durationSec > 0 ? secondsToHuman(b.durationSec) : 'single frame'
              }`}
              aria-label={`${stayLabel(b)}, ${shortTime(startIso)} to ${shortTime(endIso)}`}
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

