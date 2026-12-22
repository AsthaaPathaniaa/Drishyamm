// Level 1 of the results view: the whole search in four numbers.
//
// The card that was dropped, and why: this panel used to open with a header of
// its own -- a Timer badge, an h3 "Where this person was", and a line reading
// "3 stays across 2 cameras". The results page's own h1 ("Sightings") sits
// directly above it, with the face-quality chip and Generate stitched video
// beside it, so the page introduced one result twice: a heading, then a second
// heading for the same thing a few pixels below. The h1 is the one that was
// kept, because it is this page's title now that the form's header is hidden
// here, and because the chip and the CTA already hang off it -- keeping the h3
// instead would have meant moving both of those down into this panel, which is
// a bigger change for the same screen. The two things the dropped header said
// that nothing else does, the appearance/camera/site line and the Demo badge,
// moved up under that h1 as PresenceLine below; nothing was lost with the box
// around them. It is also most of this file's share of the vertical-space
// work: the first day of the result starts a header's height higher up.
//
// Four numbers, not six. "Locations" repeated the camera count from the line
// directly above it, and "Raw records" repeated the count on the records
// button directly below it -- the same number twice within one screen reads as
// two different numbers that happen to agree. What is left is two clock times
// and the two durations, which is the only part nothing else says.
//
// Two of them are durations of the same day and they are deliberately both
// here, side by side:
//
//   First -> last    09:02 to 18:37 is 9h 35m. How long the person was around.
//   Total time seen  the appearances added up, 1h 48m. How long a camera saw them.
//
// The gap between the two is the hours nothing was watching, which on a real
// day is most of them. They used to live in different places on the page --
// the span in the movement-timeline recap, the total here -- each unlabelled,
// one directly above the other, reading as the tool contradicting itself.
// Adjacent and labelled, they read as what they are: two questions. The
// "start to end" and "appearances added up" hints under them are the labels
// doing that work, so tightening this strip never means dropping them: without
// them the two durations are two unexplained numbers that disagree again.
//
// One vocabulary note for the whole results view: the operator reads
// "appearance", the code still says stay -- stayLabel, StayPanel, `block`, the
// /stay/:id address. Renaming those would be a migration (bookmarked links
// included) for no operator benefit, so the two words are deliberate and the
// rule is simply which side of the screen each lives on.
import { Info } from 'lucide-react';

import { secondsToHuman, shortDay, shortTime } from '../time-format';

/**
 * The id of the collapsible figures, so the control that collapses them can
 * name them with aria-controls. That control lives up in the page's h1 row,
 * where it stays visible with the figures hidden -- a toggle that scrolls away
 * with the thing it toggles cannot be used to bring it back.
 */
export const FIGURES_ID = 'presence-figures';

/**
 * The counts the dropped header carried, for the page's h1 row.
 *
 * Inline, so the face-quality chip can sit on the same line: both are one
 * short fact about the result, and stacking them spends a line each.
 */
export function PresenceLine({ summary, demoMode }) {
  if (!summary) return null;
  const { blockCount, locationCount, siteCount, firstSeenMs, lastSeenMs } = summary;
  const sameDay = new Date(firstSeenMs).toDateString() === new Date(lastSeenMs).toDateString();
  return (
    <>
      <p className="text-small text-fg-muted">
        {blockCount} appearance{blockCount === 1 ? '' : 's'} across {locationCount} camera{locationCount === 1 ? '' : 's'}
        {siteCount > 0 && ` · ${siteCount} site${siteCount === 1 ? '' : 's'}`}
        {!sameDay && ' · more than one day'}
      </p>
      {/* Never dropped with the rest of the old header: on the results page
          the form's "Showing demo data" banner is not rendered, so without
          this a presenter could show synthetic matches with nothing on screen
          saying so. */}
      {demoMode && (
        <span className="rounded-full bg-brand-soft px-2 py-0.5 text-micro font-bold uppercase tracking-wide text-brand-ink">
          Demo
        </span>
      )}
    </>
  );
}

/**
 * What "appearance" counts, said once.
 *
 * PresenceLine is the word's first operator-facing use on this page, so the
 * explanation hangs off it rather than being repeated at every later one. The
 * reading it exists to prevent is "3 appearances" as "came back three times":
 * a stretch ends when the face stops matching, so one camera watching one
 * person through one morning can report several, and two cameras on the same
 * room report one between them rather than one each.
 */
export function AppearanceNote() {
  return (
    <p className="mt-0.5 text-micro text-fg-subtle">
      An appearance is one continuous stretch of being seen, so one camera can have several in a day.
    </p>
  );
}

function Stat({ label, date, value, hint }) {
  return (
    <div className="bg-surface px-3 py-2 text-center">
      <div className="text-micro font-semibold uppercase tracking-wide text-fg-subtle">{label}</div>
      {date && <div className="text-micro font-medium text-fg-muted">{date}</div>}
      <div className="text-body font-bold leading-snug tabular-nums text-fg">{value}</div>
      {hint && <div className="text-micro leading-tight text-fg-subtle">{hint}</div>}
    </div>
  );
}

export default function PresenceSummary({ summary, edge = null, open = true }) {
  if (!summary) return null;
  const {
    firstSeenMs, lastSeenMs, spanSec, totalSeenSec,
  } = summary;
  const sameDay = new Date(firstSeenMs).toDateString() === new Date(lastSeenMs).toDateString();

  return (
    <div className="mb-3">
      {/* Collapsing slides the figures off to the right and then takes their
          height, so the days underneath rise into the space rather than
          appearing where the numbers blinked out. */}
      <div
        className={`overflow-hidden transition-all duration-200 ease-out ${
          open ? 'max-h-64 translate-x-0 opacity-100' : 'max-h-0 translate-x-10 opacity-0'
        }`}
      >
        <div
          id={FIGURES_ID}
          aria-hidden={!open}
          className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-surface-muted sm:grid-cols-4"
        >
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
          <Stat
            label="First to last"
            value={secondsToHuman(spanSec)}
            hint="start to end"
          />
          <Stat label="Total time seen" value={secondsToHuman(totalSeenSec)} hint="appearances added up" />
        </div>
      </div>

      {/* The window ends close enough to now that its last stretch may still be
          being written. Said as information, in the page's quiet style, not as
          a warning: nothing is wrong and no action is needed — the point is only
          that "Last seen 09:51" must not be read as "she left at 09:51" when
          the index has not finished catching up. Absent on an older window,
          which is almost every search.

          Outside the collapsible figures, and its own box rather than this
          card's footer, for two reasons: hiding the numbers must not hide the
          caveat about how complete they are, and a collapsed card with only a
          footer left in it is an empty frame the operator asked to be rid of. */}
      {edge && (
        <div className={`flex items-start gap-2 rounded-xl border border-line bg-surface-sunken/60 px-4 py-2.5 text-small text-fg-muted ${open ? 'mt-2' : ''}`}>
          <Info size={14} className="mt-0.5 shrink-0 text-fg-subtle" />
          <p>
            {edge.unsettledFromMs != null ? (
              <>
                Records in this result took up to {secondsToHuman(edge.worstDelaySec)} to become
                searchable, so sightings after{' '}
                <span className="font-semibold tabular-nums text-fg">
                  {shortTime(new Date(edge.unsettledFromMs).toISOString())}
                </span>{' '}
                may not be here yet.
              </>
            ) : (
              <>This window ends in the last few minutes, so the most recent sightings may not be
              searchable yet.</>
            )}{' '}
            Turn on Live tracking to watch for new ones.
          </p>
        </div>
      )}
    </div>
  );
}
