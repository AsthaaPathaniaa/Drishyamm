// Level 1 of the results view: the whole search in six numbers.
//
// Two of them are durations of the same day and they are deliberately both
// here, side by side:
//
//   First → last     09:02 to 18:37 is 9h 35m. How long the person was around.
//   Total time seen  the stays added up, 1h 48m. How long a camera saw them.
//
// The gap between the two is the hours nothing was watching, which on a real
// day is most of them. They used to live in different places on the page —
// the span in the movement-timeline recap, the total here — each unlabelled,
// one directly above the other, reading as the tool contradicting itself.
// Adjacent and labelled, they read as what they are: two questions.
import { Timer } from 'lucide-react';

import { secondsToHuman, shortDay, shortTime } from '../time-format';

function Stat({ label, date, value, hint }) {
  return (
    <div className="bg-surface px-3 py-2.5 text-center">
      <div className="text-micro font-semibold uppercase tracking-wide text-fg-subtle">{label}</div>
      {date && <div className="mt-0.5 text-micro font-medium text-fg-muted">{date}</div>}
      <div className={`${date ? '' : 'mt-0.5'} text-body font-bold tabular-nums text-fg`}>{value}</div>
      {hint && <div className="mt-0.5 text-micro text-fg-subtle">{hint}</div>}
    </div>
  );
}

export default function PresenceSummary({ summary, demoMode }) {
  if (!summary) return null;
  const {
    firstSeenMs, lastSeenMs, locationCount, siteCount, spanSec, totalSeenSec,
    blockCount, recordCount,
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

      <div className="grid grid-cols-2 gap-px bg-surface-muted sm:grid-cols-3 lg:grid-cols-6">
        {/* firstSeenMs and lastSeenMs are the min and max across the WHOLE result,
            not one day, so on a Monday-to-Wednesday search a bare "09:02" and
            "18:37" read as one person's single day. The date goes above the time
            whenever the result spans more than one calendar day; a one-day
            result is left alone, where the clock time is the whole answer. */}
        <Stat
          label="First seen"
          date={sameDay ? null : shortDay(firstSeenMs)}
          value={shortTime(new Date(firstSeenMs).toISOString())}
        />
        <Stat
          label="Last seen"
          date={sameDay ? null : shortDay(lastSeenMs)}
          value={shortTime(new Date(lastSeenMs).toISOString())}
        />
        <Stat label="Locations" value={locationCount} />
        <Stat
          label="First to last"
          value={secondsToHuman(spanSec)}
          hint="start to end"
        />
        <Stat label="Total time seen" value={secondsToHuman(totalSeenSec)} hint="stays added up" />
        <Stat label="Raw records" value={recordCount} />
      </div>
    </div>
  );
}
