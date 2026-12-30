/**
 * The day's bar: every camera on one hour-aligned axis, stays drawn on it.
 *
 * Drawn in one place only -- the open day, in DayPanel. It used to be drawn in
 * three: a sparkline on every day card and every day row as well, on one scale
 * shared across the result, and then this full-size one again the moment a day
 * was opened. The first page of a result therefore spent most of its height on
 * a small copy of a picture the operator was one click from seeing properly,
 * which is why the sparkline variant and its `compact` / `sharedAxis` props
 * are gone from this file. See DayCard.jsx for what that costs.
 *
 * This bar is on the DAY's own axis, with its own hour ticks, because an open
 * day is being read rather than compared. That was always true of this
 * variant; it is now the only variant, so there is nothing left in here that
 * has to agree with anything drawn elsewhere.
 */
import { seriesClass } from './series-color';
import { stayLabel } from './presence-model';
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

export default function DayBar({ day, onOpen }) {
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

