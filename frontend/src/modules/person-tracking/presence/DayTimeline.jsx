// The results, a day at a time.
//
// This replaces a site > camera > day nesting. That shape answered "how long
// at this door this week", which nobody was asking: the camera's own row
// showed 09:02 and 18:34 and nothing between, because the middle of the day
// lived on four other rows. Grouping by day instead puts every camera on one
// bar, and opening one lists its stays in the order they happened, so the next
// line down answers "where did they go after the gate".
//
// This file is the container: it picks the layout, applies the date filter and
// says how much is hidden. The day itself is drawn by DayCard or DayGridRow,
// and opening one opens DayPanel -- it is not expanded in place. A day holds
// its hour ticks, its camera legend and every stay in it, none of which fit a
// third of a row, and expanding one pushed the days below it off the screen
// the operator was comparing them on.
//
// The bar is the part that earns its space: a stay is a block on an
// hour-aligned axis, so position means a time of day and the shape of a day
// reads before any figure is. A very short stay still gets a visible sliver
// rather than a zero-width nothing.
//
// Two axes, because the bar answers two different questions:
//
//   in the list  resultAxis -- one scale across the whole result. A day
//                occupies its true slice of it, so three days of different
//                lengths look different before anything is opened. On dayAxis
//                they could not: every day would be stretched to fill its own
//                card, drawing the shortest day the same size as the longest.
//   in the panel dayAxis -- the day's own range, with its own hour ticks. An
//                open day is being read, not compared.
import { SearchX } from 'lucide-react';
import { useState } from 'react';

import DayCard from './DayCard';
import DayGridRow, { DayGridHeader } from './DayGrid';
import DayToolbar from './DayToolbar';
import { axisForDay } from './presence-model';
import { clampRange, dayBounds, emptyFilterNotice, filterDays } from '../day-filter.js';
import { DEFAULT_SORT, nextSort, sortDays } from '../day-sort.js';
import { CARDS, GRID, offersViewChoice, readViewMode, writeViewMode } from '../day-view-mode.js';
import { shortTime } from '../time-format';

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
  days, resultAxis, openDay, onToggleDay, onPlayDay, stitching,
}) {
  // Read once, on the first render, rather than on every one: localStorage is
  // synchronous and this component re-renders on every day that is opened.
  const [mode, setMode] = useState(readViewMode);
  const [range, setRange] = useState({ from: null, to: null });
  // Not persisted, unlike the layout: the order is a question about this
  // result ("which of these days was longest"), and the next search is a
  // different set of days that the last question need not be asked of.
  const [sort, setSort] = useState(DEFAULT_SORT);

  const bounds = dayBounds(days);
  // Filter, then order: the count beside the control says how many days are
  // shown, and ordering cannot change that number.
  const shownDays = sortDays(filterDays(days, range), sort);
  const empty = shownDays.length === 0 ? emptyFilterNotice(range, bounds) : null;

  function changeMode(next) {
    setMode(next);
    // Best effort. A browser that refuses storage still gets the layout it was
    // just asked for; it only forgets it tomorrow.
    writeViewMode(next);
  }

  // The open day stays open and simply moves: the order is how the list is
  // read, not what is in it, so re-ordering must never close what is being
  // looked at the way filtering has to.
  function changeSort(key) {
    setSort((now) => nextSort(now, key));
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
    // Marked rather than removed or expanded: the panel covers part of the
    // list, and without this the operator closing it cannot tell which card
    // they were just reading.
    selected: day.day === openDay,
    sharedAxis: resultAxis,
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
        sort={sort}
        onSort={changeSort}
        offersSort={days.length > 1}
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
          {/* Anchored on the result's first day, not the list's: the sort
              decides which day is drawn first, and the scale it is drawn on
              must not move when the operator reorders the list. Only the clock
              times are shown, which are the same for any day on this axis. */}
          {resultAxis && shownDays.length > 1 && <SharedScale day={days[0]} axis={resultAxis} />}

          {mode === GRID && (
            <div className="space-y-1.5">
              {shownDays.length > 1 && <DayGridHeader sort={sort} />}
              {shownDays.map((day) => <DayGridRow {...dayProps(day)} />)}
            </div>
          )}

          {mode === CARDS && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {shownDays.map((day) => (
                <DayCard {...dayProps(day)} onPlayDay={onPlayDay} stitching={stitching} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
