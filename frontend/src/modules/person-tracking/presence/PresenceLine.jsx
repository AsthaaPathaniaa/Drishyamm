/**
 * The counts line at the top of a result: how much was found, and of what.
 *
 * ── What this file is, and what it used to be ───────────────────────────
 *
 * It was PresenceSummary.jsx: a strip of four metric cards — First seen, Last
 * seen, First to last, Total time seen — for the WHOLE search, plus a Show
 * figures / Hide figures control to put them away again. The strip is gone.
 * On a one-day search it was right and redundant; on a three-day search it was
 * wrong in a way nobody could see: "first seen 09:02" was Monday's 09:02 and
 * "last seen 18:37" was Wednesday's, printed as one pair as if they described
 * one day. The two durations under them answered questions at an altitude
 * nobody asks at — and the control to hide the lot was the page admitting the
 * figures were in the way.
 *
 * First seen and Last seen now live in the day panel, on the day they are
 * actually true of. The day cards on the results page already carry
 * "09:02 – 18:34" under each date, which is the same fact per day in the form
 * an operator can scan down a column, so the page did not lose the
 * information — it lost the copy at the wrong altitude.
 *
 * The window-edge caveat that rode at the bottom of the old strip did NOT
 * leave with it. It is a correctness warning, not a figure, and it now stands
 * on its own: see WindowEdgeNotice.jsx.
 *
 * What is left here is the one line that was always right at this altitude:
 * N appearances across M cameras.
 *
 * ── One vocabulary note for the whole results view ──────────────────────
 *
 * The operator reads "appearance", the code still says stay — stayLabel,
 * StayPanel, `block`, the /stay/:id address. Renaming those would be a
 * migration (bookmarked links included) for no operator benefit, so the two
 * words are deliberate and the rule is simply which side of the screen each
 * lives on.
 */

/**
 * The counts, for the page's heading row.
 *
 * Inline rather than a block, so it sits on one line beside whatever else the
 * row holds: it is one short fact, and a block of its own would spend a line
 * on it.
 *
 * ── What is deliberately not said here ──────────────────────────────────
 *
 * There used to be a grey line under this reading "An appearance is one
 * continuous stretch of being seen, so one camera can have several in a day."
 * It was there to stop "3 appearances" being read as "came back three times",
 * and it was printed on every search for ever to do it. Nothing replaces it.
 * If that misreading turns out to matter, the home for the explanation is a
 * tooltip on the word itself, shown to the operator who wonders — not a
 * permanent line shown to the ones who do not.
 */
export default function PresenceLine({ summary, demoMode }) {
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
      {/* On the results page the form's "Showing demo data" banner is not
          rendered, so without this a presenter could show synthetic matches
          with nothing on screen saying so. */}
      {demoMode && (
        <span className="rounded-full bg-brand-soft px-2 py-0.5 text-micro font-bold uppercase tracking-wide text-brand-ink">
          Demo
        </span>
      )}
    </>
  );
}
