// Level 1 of the results view: the whole search in five numbers.
//
// "Total time seen" is the one that needs care. It adds the stays up, so it
// answers "how long were they actually on camera" — not "how long between the
// first and last sighting", which would count the hours they were away as
// presence. The span is shown separately, as first seen → last seen.
import { Timer } from 'lucide-react';

import { secondsToHuman, shortTime } from '../time-format';

function Stat({ label, value, hint }) {
  return (
    <div className="bg-surface px-3 py-2.5 text-center">
      <div className="text-micro font-semibold uppercase tracking-wide text-fg-subtle">{label}</div>
      <div className="mt-0.5 text-body font-bold tabular-nums text-fg">{value}</div>
      {hint && <div className="mt-0.5 text-micro text-fg-subtle">{hint}</div>}
    </div>
  );
}

export default function PresenceSummary({ summary, demoMode }) {
  if (!summary) return null;
  const {
    firstSeenMs, lastSeenMs, locationCount, siteCount, totalSeenSec, blockCount, recordCount,
  } = summary;
  const sameDay = new Date(firstSeenMs).toDateString() === new Date(lastSeenMs).toDateString();

  return (
    <div className="mb-4 overflow-hidden rounded-xl border border-line bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle bg-surface-sunken/70 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-soft text-brand-ink">
            <Timer size={16} />
          </span>
          <div>
            <h3 className="text-body font-semibold tracking-tight text-fg">Where this person was</h3>
            <p className="text-small text-fg-muted">
              {blockCount} stay{blockCount === 1 ? '' : 's'} across {locationCount} camera{locationCount === 1 ? '' : 's'}
              {siteCount > 0 && ` · ${siteCount} site${siteCount === 1 ? '' : 's'}`}
              {!sameDay && ' · more than one day'}
            </p>
          </div>
        </div>
        {demoMode && (
          <span className="rounded-full bg-brand-soft px-2 py-0.5 text-micro font-bold uppercase tracking-wide text-brand-ink">
            Demo
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 gap-px bg-surface-muted sm:grid-cols-5">
        <Stat label="First seen" value={shortTime(new Date(firstSeenMs).toISOString())} />
        <Stat label="Last seen" value={shortTime(new Date(lastSeenMs).toISOString())} />
        <Stat label="Locations" value={locationCount} />
        <Stat label="Total time seen" value={secondsToHuman(totalSeenSec)} hint="stays added up" />
        <Stat label="Raw records" value={recordCount} />
      </div>
    </div>
  );
}
