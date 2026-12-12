// The raw records, behind a disclosure and paged.
//
// Every match the search returned, one row each, the way the page used to show
// them by default. They are still the ground truth an investigator sometimes
// needs — but thousands of rows is not a view of a day, so they start closed
// and arrive a hundred at a time.
import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Table2 } from 'lucide-react';

import { RECORDS_PAGE_SIZE } from './presence-model';
import { formatTime } from '../time-format';

export default function RawRecords({ records, capped }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);

  const pages = Math.max(1, Math.ceil(records.length / RECORDS_PAGE_SIZE));
  const slice = useMemo(
    () => records.slice(page * RECORDS_PAGE_SIZE, page * RECORDS_PAGE_SIZE + RECORDS_PAGE_SIZE),
    [records, page],
  );

  if (!records.length) return null;

  return (
    <div className="mt-4 overflow-hidden rounded-xl border border-line bg-surface">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-4 py-2.5 text-left hover:bg-surface-sunken/60"
      >
        {open ? <ChevronDown size={14} className="text-fg-subtle" /> : <ChevronRight size={14} className="text-fg-subtle" />}
        <Table2 size={14} className="text-fg-subtle" />
        <span className="text-body font-semibold text-fg">Show all records</span>
        <span className="text-small text-fg-muted">{records.length} raw match{records.length === 1 ? '' : 'es'}</span>
      </button>

      {open && (
        <div className="border-t border-line-subtle">
          {capped && (
            <p className="border-b border-warning-line bg-warning-soft px-4 py-2 text-small text-warning-ink">
              The search hit its limit, so these {records.length} records are the best matches it
              reached — not every record in the window. Lower-scoring sightings were left out.
            </p>
          )}
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-small">
              <thead className="sticky top-0 bg-surface-sunken">
                <tr className="text-left text-micro font-semibold uppercase tracking-wide text-fg-subtle">
                  <th className="px-4 py-2">Time</th>
                  <th className="px-4 py-2">Camera</th>
                  <th className="px-4 py-2 text-right">Match</th>
                </tr>
              </thead>
              <tbody>
                {slice.map((r, i) => (
                  <tr key={r.appearance_id ?? `${page}-${i}`} className="border-t border-line-subtle">
                    <td className="whitespace-nowrap px-4 py-1.5 tabular-nums text-fg-secondary">{formatTime(r.occurred_at)}</td>
                    <td className="px-4 py-1.5 text-fg-secondary">{r.camera_name || r.camera_code || 'Unnamed camera'}</td>
                    <td className="px-4 py-1.5 text-right tabular-nums text-fg-secondary">
                      {Math.round((r.similarity || 0) * 100)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {pages > 1 && (
            <div className="flex items-center justify-between gap-3 border-t border-line-subtle px-4 py-2">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                disabled={page === 0}
                className="rounded-lg border border-line-strong bg-surface px-3 py-1 text-small font-medium text-fg-secondary disabled:opacity-40"
              >
                Previous
              </button>
              <span className="text-small tabular-nums text-fg-muted">Page {page + 1} of {pages}</span>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}
                disabled={page >= pages - 1}
                className="rounded-lg border border-line-strong bg-surface px-3 py-1 text-small font-medium text-fg-secondary disabled:opacity-40"
              >
                Next
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
