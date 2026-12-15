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
// hour-aligned axis, so position means a time of day and the shape of a day
// reads before any row is examined. A very short stay still gets a visible,
// clickable sliver rather than a zero-width nothing.
//
// Two axes, because the bar answers two different questions:
//
//   collapsed  resultAxis — one scale across the whole result. A day occupies
//              its true slice of it, so three days of different lengths look
//              different before anything is opened. On dayAxis they could not:
//              every day was scaled to fill its own row, which drew the
//              shortest day the same size as the longest.
//   open       dayAxis — the day's own range, with its own hour ticks. An open
//              day is being read, not compared, and shrinking it into the
//              shared range would waste the space it was opened for.
import { CalendarDays, ChevronDown, ChevronRight, Film } from 'lucide-react';

import { NO_SITE, axisForDay, placeLabel } from './presence-model';
import { seriesClass } from './series-color';
import StayRow from './StayRow';
import { secondsToHuman, shortDay, shortTime } from '../time-format';

const HOUR_MS = 3600_000;

const stopLabel = (b) => placeLabel(b.site, b.cameraLabel);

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
function DayBar({ day, onOpen, compact = false, sharedAxis = null }) {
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
              title={`${stopLabel(b)} · ${shortTime(startIso)} – ${shortTime(endIso)} · ${
                b.durationSec > 0 ? secondsToHuman(b.durationSec) : 'single frame'
              }`}
              aria-label={`${stopLabel(b)}, ${shortTime(startIso)} to ${shortTime(endIso)}`}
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
          <span className="font-medium text-fg">{stopLabel(c)}</span>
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

// `open` is a prop rather than this component's own state because which day is
// open is an address now — /person-tracker/day/2026-12-12 — so the back button
// closes a day, a reload reopens the one that was being read, and "look at the
// 12th" can be sent as a link. A useState here would be a second, private
// answer to the same question, and the two would drift the first time a day
// was opened any way other than by clicking this row.
function DaySection({ day, open, onToggle, onOpen, resolveCover, onPlayDay, stitching, sharedAxis }) {
  const stays = day.blocks.length;
  const first = new Date(day.blocks[0].startMs).toISOString();
  const last = new Date(day.blocks[day.blocks.length - 1].endMs).toISOString();
  const meta = `${stays} stay${stays === 1 ? '' : 's'} · ${day.cameras.length} camera${
    day.cameras.length === 1 ? '' : 's'
  } · ${secondsToHuman(day.seenSec)} seen · ${shortTime(first)} to ${shortTime(last)}`;
  // Said on the row, because the times alone cannot say it: a stay listed as
  // ending 00:20 under Monday ended on Tuesday, and one starting 00:00 is the
  // middle of a visit, not an arrival.
  const crossing = [
    day.continuesFromPreviousDay && 'a stay carries on from the day before',
    day.continuesIntoNextDay && 'a stay runs past midnight',
  ].filter(Boolean).join(' · ');

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => onToggle(true)}
        aria-expanded={false}
        aria-label={`Open ${shortDay(day.startMs)} — ${meta}${crossing ? ` — ${crossing}` : ''}`}
        className="flex w-full items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-left transition hover:border-brand-line focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
      >
        <ChevronRight size={16} className="flex-none text-fg-subtle" />
        <span className="flex-none text-body font-semibold text-fg">{shortDay(day.startMs)}</span>
        <span className="truncate text-small text-fg-muted">{meta}</span>
        {crossing && (
          <span className="flex-none rounded-full bg-surface-sunken px-2 py-0.5 text-micro font-medium text-fg-muted">
            {crossing}
          </span>
        )}
        {/* The day's shape, without opening it — on the shared scale, so its
            length can be read against the other days in the stack. */}
        <span className="ml-auto hidden w-60 flex-none sm:block">
          <DayBar day={day} onOpen={onOpen} compact sharedAxis={sharedAxis} />
        </span>
      </button>
    );
  }

  return (
    <section className="rounded-xl border border-line bg-surface p-4">
      <header className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <button
          type="button"
          onClick={() => onToggle(false)}
          aria-expanded
          aria-label={`Collapse ${shortDay(day.startMs)}`}
          className="flex items-center gap-2 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          <ChevronDown size={16} className="text-fg-subtle" />
          <CalendarDays size={15} className="text-brand" />
          <h4 className="text-section font-semibold text-fg">{shortDay(day.startMs)}</h4>
        </button>
        <span className="text-small text-fg-muted">{meta}</span>
        {crossing && (
          <span className="rounded-full bg-surface-sunken px-2 py-0.5 text-micro font-medium text-fg-muted">
            {crossing}
          </span>
        )}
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

/**
 * The shared range, named once above the stack rather than under every bar.
 *
 * Per-row labels would repeat the same two times down the page and, worse,
 * would read as each row's own range — the thing the shared axis exists to stop
 * anyone believing. Only shown when there is more than one day: with one row
 * there is nothing to compare and the open day carries its own ticks.
 */
function SharedScale({ day, axis }) {
  const bounds = axisForDay(day, axis);
  const endsNextDay = axis.endHour > 24;
  return (
    <div className="hidden items-center gap-3 px-4 sm:flex">
      <span className="text-micro text-fg-subtle">
        Collapsed days share one scale, so a short day looks short
      </span>
      <span className="ml-auto flex w-60 flex-none items-center justify-between text-micro tabular-nums text-fg-subtle">
        <span>{shortTime(new Date(bounds.startMs).toISOString())}</span>
        <span>
          {shortTime(new Date(bounds.endMs).toISOString())}
          {/* A result with a stay past midnight runs the scale past 24:00. Said
              plainly, or the right-hand label reads as an earlier time than the
              left-hand one. */}
          {endsNextDay && ' next day'}
        </span>
      </span>
    </div>
  );
}

export default function DayTimeline({
  days, resultAxis, openDay, onToggleDay, onOpen, resolveCover, onPlayDay, stitching,
}) {
  return (
    <div className="space-y-3">
      {resultAxis && days.length > 1 && <SharedScale day={days[0]} axis={resultAxis} />}
      {days.map((day) => (
        <DaySection
          key={day.day}
          day={day}
          // One at a time, and the URL says which. One day open is enough to
          // show the shape of the view — a week of expanded days is the wall
          // of cards this replaced — and one is also all an address can name,
          // so the two agree instead of the URL describing a part of what is
          // on screen.
          open={day.day === openDay}
          onToggle={(next) => onToggleDay(next ? day.day : null)}
          onOpen={onOpen}
          resolveCover={resolveCover}
          onPlayDay={onPlayDay}
          stitching={stitching}
          sharedAxis={resultAxis}
        />
      ))}
    </div>
  );
}
