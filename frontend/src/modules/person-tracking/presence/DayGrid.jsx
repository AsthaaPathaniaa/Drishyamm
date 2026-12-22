/**
 * One day, as a row in a grid.
 *
 * The other layout, for the search that came back with three weeks in it. The
 * cards say more per day; this says more days per screen, and its columns line
 * up so "which day was the longest" is answered by running an eye down one
 * column instead of comparing six cards.
 *
 * Built from one shared column template rather than a <table> so the open day
 * can expand in place, in the flow, without a colspan or a second scroll
 * container. The column headings are decoration, hidden from assistive tech,
 * because each row is one button whose aria-label already names every figure
 * in it -- a screen reader reading the headings as well would hear the column
 * names once and then no longer know which cell it was in.
 */
import { ArrowDown, ArrowUp } from 'lucide-react';

import DayBar from './DayBar';
import { ASC, BY_CAMERAS, BY_DAY, BY_SEEN, BY_STAYS } from '../day-sort.js';
import { seriesClass } from './series-color';
import { secondsToHuman, shortDay, shortTime } from '../time-format';

// Named once: the header and every row must use the same template or the
// columns drift apart, which is the only thing this layout is for.
const COLS = 'grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 sm:grid-cols-[minmax(7rem,1.1fr)_5rem_4rem_5rem_minmax(8rem,1.3fr)] sm:gap-x-4';

/**
 * The headings mark which column the list is ordered by; they are not the
 * control that orders it. That lives in the toolbar, which is reachable at
 * every width and in both layouts -- these headings disappear below `sm`, and
 * a focusable button inside an aria-hidden row is hidden from a screen reader
 * while still catching its Tab key, which is worse than having no button.
 */
function Marker({ sort, col }) {
  if (sort?.key !== col) return null;
  const Arrow = sort.dir === ASC ? ArrowUp : ArrowDown;
  return <Arrow size={10} className="ml-0.5 inline-block align-middle text-brand" />;
}

export function DayGridHeader({ sort }) {
  const on = (col) => (sort?.key === col ? 'text-brand' : undefined);
  return (
    <div aria-hidden className={`${COLS} px-4 pb-1 text-micro uppercase tracking-wide text-fg-subtle`}>
      <span className={on(BY_DAY)}>Day<Marker sort={sort} col={BY_DAY} /></span>
      <span className={`hidden text-right sm:block ${on(BY_SEEN) ?? ''}`}>
        Seen<Marker sort={sort} col={BY_SEEN} />
      </span>
      <span className={`hidden text-right sm:block ${on(BY_STAYS) ?? ''}`}>
        Appearances<Marker sort={sort} col={BY_STAYS} />
      </span>
      <span className={`hidden text-right sm:block ${on(BY_CAMERAS) ?? ''}`}>
        Cameras<Marker sort={sort} col={BY_CAMERAS} />
      </span>
      <span className="hidden sm:block">When, on the shared scale</span>
      <span className="sm:hidden" aria-hidden />
    </div>
  );
}

export default function DayGridRow({ day, onOpenDay, sharedAxis, selected = false }) {
  const stays = day.blocks.length;
  const first = new Date(day.blocks[0].startMs).toISOString();
  const last = new Date(day.blocks[day.blocks.length - 1].endMs).toISOString();
  const crossing = [
    day.continuesFromPreviousDay && 'from the day before',
    day.continuesIntoNextDay && 'past midnight',
  ].filter(Boolean).join(' · ');
  const meta = `${stays} appearance${stays === 1 ? '' : 's'} · ${day.cameras.length} camera${
    day.cameras.length === 1 ? '' : 's'
  } · ${secondsToHuman(day.seenSec)} seen · ${shortTime(first)} to ${shortTime(last)}`;

  return (
    <button
      type="button"
      onClick={() => onOpenDay(day)}
      aria-current={selected ? 'true' : undefined}
      aria-label={`${selected ? 'Showing' : 'Open'} ${shortDay(day.startMs)} — ${meta}${crossing ? ` — ${crossing}` : ''}`}
      className={`${COLS} w-full items-center rounded-lg border bg-surface px-4 py-2.5 text-left transition hover:border-brand-line focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
        selected ? 'border-brand ring-2 ring-brand/30' : 'border-line'
      }`}
    >
      <span className="min-w-0">
        <span className="block truncate text-small font-semibold text-fg">{shortDay(day.startMs)}</span>
        <span className="block truncate text-micro tabular-nums text-fg-subtle">
          {shortTime(first)} – {shortTime(last)}
          {crossing && <span className="text-fg-muted"> · {crossing}</span>}
        </span>
        {/* The columns the row drops on a narrow screen, said in words rather
            than hidden: a phone must not show fewer facts than a desktop. */}
        <span className="block truncate text-micro text-fg-muted sm:hidden">
          {secondsToHuman(day.seenSec)} seen · {stays} appearance{stays === 1 ? '' : 's'} · {day.cameras.length} camera
          {day.cameras.length === 1 ? '' : 's'}
        </span>
      </span>
      <span className="hidden text-right text-small font-semibold tabular-nums text-fg sm:block">
        {secondsToHuman(day.seenSec)}
      </span>
      <span className="hidden text-right text-small tabular-nums text-fg-muted sm:block">
        {stays}
      </span>
      <span className="hidden text-right text-small tabular-nums text-fg-muted sm:block">
        {day.cameras.length}
      </span>
      <span className="hidden min-w-0 sm:block">
        <DayBar day={day} compact sharedAxis={sharedAxis} />
        <span className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5">
          {day.cameras.slice(0, 3).map((c) => (
            <span key={c.cameraKey} className="flex items-center gap-1 text-micro text-fg-subtle">
              <span className={`h-1.5 w-1.5 flex-none rounded-sm ${seriesClass(c.colorIndex)}`} aria-hidden />
              <span className="max-w-[7rem] truncate">{c.cameraLabel}</span>
            </span>
          ))}
          {day.cameras.length > 3 && (
            <span className="text-micro text-fg-subtle">+{day.cameras.length - 3}</span>
          )}
        </span>
      </span>
      {/* The bar on a narrow screen, where the column it lives in is gone. */}
      <span className="w-24 flex-none sm:hidden">
        <DayBar day={day} compact sharedAxis={sharedAxis} />
      </span>
    </button>
  );
}
