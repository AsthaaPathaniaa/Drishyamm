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
import { CalendarDays, ChevronDown, Film, SearchX } from 'lucide-react';
import { useState } from 'react';

import { NO_SITE, axisForDay, stayLabel } from './presence-model';
import DayBar from './DayBar';
import DayCard from './DayCard';
import DayGridRow, { DayGridHeader } from './DayGrid';
import DayToolbar from './DayToolbar';
import { seriesClass } from './series-color';
import StayRow from './StayRow';
import { clampRange, dayBounds, emptyFilterNotice, filterDays } from '../day-filter.js';
import { CARDS, GRID, offersViewChoice, readViewMode, writeViewMode } from '../day-view-mode.js';
import { secondsToHuman, shortDay, shortTime } from '../time-format';

/** Which camera is which colour. Always shown: colour alone never identifies. */
function CameraLegend({ cameras }) {
  const shared = cameras.filter((c) => c.colorIndex < 0);
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5">
      {cameras.map((c) => (
        <li key={c.cameraKey} className="flex items-center gap-1.5 text-caption text-fg-secondary">
          <span className={`h-2.5 w-2.5 flex-none rounded-sm ${seriesClass(c.colorIndex)}`} aria-hidden />
          <span className="font-medium text-fg">{stayLabel(c)}</span>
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

// The one open day, expanded in place where its card or its row was.
//
// Which day is open is a prop rather than this component's own state because
// it is an address — /person-tracker/results/day/2026-12-12 — so the back
// button closes a day, a reload reopens the one that was being read, and "look
// at the 12th" can be sent as a link. A useState here would be a second,
// private answer to the same question, and the two would drift the first time
// a day was opened any way other than by clicking a card.
//
// It draws its bar on the day's OWN axis, unlike the cards and rows above it.
// An open day is being read, not compared, and shrinking it into the shared
// range would waste the space it was opened for.
function OpenDay({ day, onToggle, onOpen, resolveCover, onPlayDay, stitching }) {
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
  return (
    <p className="px-1 text-micro text-fg-subtle">
      Every closed day is drawn on one scale,{' '}
      <span className="tabular-nums">
        {shortTime(new Date(bounds.startMs).toISOString())} to{' '}
        {shortTime(new Date(bounds.endMs).toISOString())}
        {/* A result with a stay past midnight runs the scale past 24:00. Said
            plainly, or the second time reads as earlier than the first. */}
        {axis.endHour > 24 && ' next day'}
      </span>
      , so a short day looks short.
    </p>
  );
}

export default function DayTimeline({
  days, resultAxis, openDay, onToggleDay, onOpen, resolveCover, onPlayDay, stitching,
}) {
  // Read once, on the first render, rather than on every one: localStorage is
  // synchronous and this component re-renders on every day that is opened.
  const [mode, setMode] = useState(readViewMode);
  const [range, setRange] = useState({ from: null, to: null });

  const bounds = dayBounds(days);
  const shownDays = filterDays(days, range);
  const empty = shownDays.length === 0 ? emptyFilterNotice(range, bounds) : null;

  function changeMode(next) {
    setMode(next);
    // Best effort. A browser that refuses storage still gets the layout it was
    // just asked for; it only forgets it tomorrow.
    writeViewMode(next);
  }

  function changeRange(next) {
    const clamped = clampRange(next, bounds);
    setRange(clamped);
    // Closed here, in the same gesture, rather than in an effect watching the
    // range: filtering away the day you are reading must not leave the address
    // pointing at a day that is no longer on the page.
    if (openDay && !filterDays(days, clamped).some((d) => d.day === openDay)) onToggleDay(null);
  }

  const dayProps = (day) => ({
    key: day.day,
    day,
    // One at a time, and the URL says which. One day open is enough to show
    // the shape of the view, and one is also all an address can name, so the
    // two agree instead of the URL describing a part of what is on screen.
    onOpenDay: () => onToggleDay(day.day),
    sharedAxis: resultAxis,
  });
  const openDayProps = (day) => ({
    key: day.day,
    day,
    onToggle: () => onToggleDay(null),
    onOpen,
    resolveCover,
    onPlayDay,
    stitching,
  });

  return (
    <div>
      <DayToolbar
        mode={mode}
        onMode={changeMode}
        offersModes={offersViewChoice(days.length)}
        range={range}
        onRange={changeRange}
        bounds={bounds}
        total={days.length}
        shown={shownDays.length}
      />

      {empty ? (
        <div className="rounded-xl border border-line bg-surface px-4 py-6 text-center">
          <SearchX size={18} className="mx-auto mb-2 text-fg-subtle" aria-hidden />
          <p className="text-small font-semibold text-fg">No days in that range</p>
          {/* Never "nothing found": this search did find days, just not these.
              The difference decides whether the operator searches again or
              reports that the person was not there. */}
          <p className="mt-1 text-caption text-fg-muted">
            This search covers {empty.searched.from} to {empty.searched.to}
            {empty.reach === 'outside'
              ? ' and never looked at the dates you asked for. Widen the look-back window and search again.'
              : ', and found nothing between the dates you asked for.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {resultAxis && shownDays.length > 1 && <SharedScale day={shownDays[0]} axis={resultAxis} />}

          {mode === GRID && (
            <div className="space-y-1.5">
              {shownDays.length > 1 && <DayGridHeader />}
              {shownDays.map((day) => (day.day === openDay
                ? <OpenDay {...openDayProps(day)} />
                : <DayGridRow {...dayProps(day)} />))}
            </div>
          )}

          {mode === CARDS && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {shownDays.map((day) => (day.day === openDay
                // The open day takes the full width of the grid rather than
                // one cell: it holds the hour ticks, the legend and every stay
                // in the day, none of which fit a third of a row.
                ? <div key={day.day} className="sm:col-span-2 xl:col-span-3"><OpenDay {...openDayProps(day)} /></div>
                : <DayCard {...dayProps(day)} onPlayDay={onPlayDay} stitching={stitching} />))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
