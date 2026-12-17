// The raw records, behind a button and a modal, paged.
//
// Every match the search returned, one row each, the way the page used to show
// them by default. They are still the ground truth an investigator sometimes
// needs — but thousands of rows is not a view of a day.
//
// It used to be a disclosure: a bar that unfolded a table into the page. Open,
// it pushed the day view off the screen and made the page scroll past its own
// answer; closed, it was one more frame in a stack of frames. A log is a thing
// you consult and put down, not a section of the report, so it opens over the
// page and closes back to exactly where you were. The shared Dialog gives it
// focus trapping, Escape-to-close and scroll locking.
import { useMemo, useState } from 'react';
import { Table2 } from 'lucide-react';

import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from '@/core/ui/dialog';
import { RECORDS_PAGE_SIZE } from './presence-model';
import { formatTime } from '../time-format';

export default function RawRecords({ records, capped, trimmed = false, totalMatched = 0 }) {
  const [page, setPage] = useState(0);

  const pages = Math.max(1, Math.ceil(records.length / RECORDS_PAGE_SIZE));
  // Clamp rather than trust the stored index. A second, narrower search can
  // leave fewer pages than the one being read, and an out-of-range index shows
  // an empty table under "Page 8 of 2" — which reads as "this search found
  // nothing", the opposite of what happened.
  const safePage = Math.min(page, pages - 1);
  const slice = useMemo(
    () => records.slice(safePage * RECORDS_PAGE_SIZE, safePage * RECORDS_PAGE_SIZE + RECORDS_PAGE_SIZE),
    [records, safePage],
  );

  if (!records.length) return null;

  const countLabel = trimmed && totalMatched > records.length
    ? `${records.length.toLocaleString()} of ${totalMatched.toLocaleString()} raw matches`
    : `${records.length.toLocaleString()} raw match${records.length === 1 ? '' : 'es'}`;

  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          className="mt-4 inline-flex items-center gap-2 rounded-lg border border-line-strong bg-surface px-3.5 py-2 text-body font-medium text-fg-secondary transition hover:border-brand-line hover:bg-brand-soft hover:text-brand-ink focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand/25"
        >
          <Table2 size={14} className="text-fg-subtle" />
          <span className="font-semibold">Show all records</span>
          {/* Say "500 of 46,112" rather than "500", so the count on the button
              is not read as the whole window. */}
          <span className="text-small font-normal text-fg-muted">{countLabel}</span>
        </button>
      </DialogTrigger>

      <DialogContent className="flex max-h-[calc(var(--app-vh)*0.9)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="border-b border-line-subtle px-5 py-4 pr-12">
          <DialogTitle className="flex items-center gap-2">
            <Table2 size={16} className="text-fg-subtle" /> All records
          </DialogTitle>
          <DialogDescription>
            Every frame this search matched, in the order they happened — the rows the appearances
            on the page were built from. {countLabel}.
          </DialogDescription>
        </DialogHeader>

        {/* Two different shortfalls, and an investigator needs to tell them
            apart. `capped` means the window was not fully searched, so an
            appearance could be missing from the timeline on the page.
            `trimmed` means every appearance is there and only these
            frame-level rows were sampled down — nothing is missing, so it
            must not read like a warning. */}
        {capped && (
          <p className="border-b border-warning-line bg-warning-soft px-5 py-2 text-small text-warning-ink">
            The search hit its limit, so these {records.length.toLocaleString()} records are the
            best matches it reached — not every record in the window. Lower-scoring sightings were
            left out.
          </p>
        )}
        {!capped && trimmed && (
          <p className="border-b border-line-subtle bg-surface-sunken px-5 py-2 text-small text-fg-muted">
            Showing {records.length.toLocaleString()} of {totalMatched.toLocaleString()} records,
            spread evenly across each appearance. Every appearance on the page is complete — only this
            frame-by-frame list is a sample. Search a single day to see all of its records.
          </p>
        )}

        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full text-small">
            <thead className="sticky top-0 bg-surface-sunken">
              <tr className="text-left text-micro font-semibold uppercase tracking-wide text-fg-subtle">
                <th className="px-5 py-2">Time</th>
                <th className="px-5 py-2">Camera</th>
                <th className="px-5 py-2 text-right">Match</th>
              </tr>
            </thead>
            <tbody>
              {slice.map((r, i) => (
                <tr key={r.appearance_id ?? `${safePage}-${i}`} className="border-t border-line-subtle">
                  <td className="whitespace-nowrap px-5 py-1.5 tabular-nums text-fg-secondary">{formatTime(r.occurred_at)}</td>
                  <td className="px-5 py-1.5 text-fg-secondary">{r.camera_name || r.camera_code || 'Unnamed camera'}</td>
                  <td className="px-5 py-1.5 text-right tabular-nums text-fg-secondary">
                    {Math.round((r.similarity || 0) * 100)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {pages > 1 && (
          <div className="flex items-center justify-between gap-3 border-t border-line-subtle px-5 py-2.5">
            <button
              type="button"
              onClick={() => setPage(Math.max(0, safePage - 1))}
              disabled={safePage === 0}
              className="rounded-lg border border-line-strong bg-surface px-3 py-1 text-small font-medium text-fg-secondary disabled:opacity-40"
            >
              Previous
            </button>
            <span className="text-small tabular-nums text-fg-muted">Page {safePage + 1} of {pages}</span>
            <button
              type="button"
              onClick={() => setPage(Math.min(pages - 1, safePage + 1))}
              disabled={safePage >= pages - 1}
              className="rounded-lg border border-line-strong bg-surface px-3 py-1 text-small font-medium text-fg-secondary disabled:opacity-40"
            >
              Next
            </button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
