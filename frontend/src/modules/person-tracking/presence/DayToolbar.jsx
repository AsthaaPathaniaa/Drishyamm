/**
 * The strip above the days: which layout, which dates, and how much is hidden.
 *
 * The count is the part that is not decoration. A From–To left set from twenty
 * minutes ago hides days silently, and an operator reports what they can see,
 * so "4 of 7 days shown" sits beside the control that caused it and Clear is
 * always one click away. The rules themselves live in day-filter.js, which is
 * covered by node --test; this file only wires controls to them.
 */
import { LayoutGrid, Rows3, X } from 'lucide-react';

import { CARDS, DAY_VIEW_MODES, GRID } from '../day-view-mode.js';
import { isFiltering, shownLabel } from '../day-filter.js';

const MODE_ICON = { [CARDS]: LayoutGrid, [GRID]: Rows3 };

export default function DayToolbar({
  mode, onMode, offersModes, range, onRange, bounds, total, shown,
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
