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
// ── Where the bar went ────────────────────────────────────────────────
//
// Every closed day used to draw a coloured timeline bar here, on one scale
// shared across the whole result, under a line of text explaining that scale.
// Opening a day then drew the same bar again, larger, on the day's own axis
// with hour ticks -- so the page the operator lands on spent most of its
// height on a smaller copy of the picture they were one click from seeing
// properly. The bar is the panel's alone now, and the line explaining the
// shared scale went with the bars it was about: an explanation of a scale no
// bar is drawn on is worse than no explanation.
//
// What that costs is said out loud in DayCard.jsx and in the brief: the
// shared scale is what let an operator see "Tuesday was four times Monday"
// without opening anything, and day length is now a figure ("2h 14m seen")
// rather than a shape. resultAxis and axisForDay are still in
// presence-model.js, under test, because putting the bar back into the
// compact grid row -- where it costs no extra height -- is an open question.
import { SearchX } from 'lucide-react';
import { useState } from 'react';

import DayCard from './DayCard';
import DayGridRow, { DayGridHeader } from './DayGrid';
import DayToolbar from './DayToolbar';
import { clampRange, dayBounds, emptyFilterNotice, filterDays } from '../day-filter.js';
import { DEFAULT_SORT, nextSort, sortDays } from '../day-sort.js';
import { CARDS, GRID, offersViewChoice, readViewMode, writeViewMode } from '../day-view-mode.js';

export default function DayTimeline({
  days, openDay, onToggleDay, onPlayDay, stitching,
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
