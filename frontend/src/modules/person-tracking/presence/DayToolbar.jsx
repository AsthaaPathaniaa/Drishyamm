/**
 * The strip above the days: which layout, which dates, and how much is hidden.
 *
 * The count is the part that is not decoration. A From–To left set from twenty
 * minutes ago hides days silently, and an operator reports what they can see,
 * so "4 of 7 days shown" sits beside the control that caused it and Clear is
 * always one click away. The rules themselves live in day-filter.js, which is
 * covered by node --test; this file only wires controls to them.
 *
 * Sorting lives here rather than only on the grid's column headings, for two
 * reasons. The headings are hidden below `sm`, and a phone must not have fewer
 * controls than a desktop. And the cards are the default layout, where there
 * are no headings to click at all -- "which day was longest" is the same
 * question whichever way the days are drawn.
 */
import { ArrowDown, ArrowUp, LayoutGrid, Rows3, X } from 'lucide-react';

import { CARDS, DAY_VIEW_MODES, GRID } from '../day-view-mode.js';
import { isFiltering, shownLabel } from '../day-filter.js';
import { ASC, SORT_COLUMNS, sortSummary } from '../day-sort.js';

const MODE_ICON = { [CARDS]: LayoutGrid, [GRID]: Rows3 };

export default function DayToolbar({
  mode, onMode, offersModes, range, onRange, bounds, total, shown,
  sort, onSort, offersSort,
}) {
  const filtering = isFiltering(range);
  const label = shownLabel(total, shown);

  // The searched window is the only range this result can answer about, so the
  // pickers refuse the rest rather than accepting a date and finding nothing.
  const limits = bounds ? { min: bounds.first, max: bounds.last } : {};

  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-surface-sunken px-3 py-2">
      <div className="flex items-center gap-2">
        <label className="text-micro uppercase tracking-wide text-fg-subtle" htmlFor="day-from">
          From
        </label>
        <input
          id="day-from"
          type="date"
          value={range.from ?? ''}
          {...limits}
          onChange={(e) => onRange({ ...range, from: e.target.value || null })}
          className="rounded-lg border border-line bg-surface px-2 py-1 text-caption tabular-nums text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
        />
        <label className="text-micro uppercase tracking-wide text-fg-subtle" htmlFor="day-to">
          To
        </label>
        <input
          id="day-to"
          type="date"
          value={range.to ?? ''}
          {...limits}
          onChange={(e) => onRange({ ...range, to: e.target.value || null })}
          className="rounded-lg border border-line bg-surface px-2 py-1 text-caption tabular-nums text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
        />
        {filtering && (
          <button
            type="button"
            onClick={() => onRange({ from: null, to: null })}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-caption font-medium text-fg-muted transition hover:bg-surface hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
          >
            <X size={12} /> Clear dates
          </button>
        )}
      </div>

      {label && (
        <span
          className={`text-caption tabular-nums ${filtering ? 'font-semibold text-fg' : 'text-fg-subtle'}`}
        >
          {label}
        </span>
      )}

      {offersSort && (
        <div className="flex items-center gap-1" role="group" aria-label="Sort the days">
          <span className="text-micro uppercase tracking-wide text-fg-subtle">Sort</span>
          {SORT_COLUMNS.map(({ key, label: text, asking }) => {
            const active = sort?.key === key;
            const dir = active ? sort.dir : null;
            const Arrow = dir === ASC ? ArrowUp : ArrowDown;
            return (
              <button
                key={key}
                type="button"
                onClick={() => onSort(key)}
                // Not aria-pressed: three of these are off and one is on, and a
                // pressed toggle says nothing about which way it points. The
                // label carries both, so the state is heard, not inferred from
                // an arrow nobody announces.
                aria-label={
                  active
                    ? `Sorted by ${text.toLowerCase()}, ${asking[dir]}. Sort ${asking[dir === ASC ? 'desc' : 'asc']}.`
                    : `Sort by ${text.toLowerCase()}, ${asking[SORT_COLUMNS.find((c) => c.key === key).firstDir]}`
                }
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-caption font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand ${
                  active ? 'bg-brand-soft font-semibold text-brand-ink' : 'text-fg-muted hover:bg-surface hover:text-fg'
                }`}
              >
                {text}
                {active && <Arrow size={11} aria-hidden />}
              </button>
            );
          })}
          {/* The state as a sentence, for the operator who looked away: an
              arrow on a button says which column, never what it means. */}
          <span className="sr-only" aria-live="polite">{sortSummary(sort)}</span>
        </div>
      )}

      {offersModes && (
        <div className="ml-auto flex items-center gap-1 rounded-lg border border-line bg-surface p-0.5" role="group" aria-label="Day layout">
          {DAY_VIEW_MODES.map(({ mode: m, label: text }) => {
            const Icon = MODE_ICON[m];
            const active = m === mode;
            return (
              <button
                key={m}
                type="button"
                onClick={() => onMode(m)}
                aria-pressed={active}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-caption font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand ${
                  active ? 'bg-brand-soft text-brand-ink' : 'text-fg-muted hover:text-fg'
                }`}
              >
                {Icon && <Icon size={13} />} {text}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
