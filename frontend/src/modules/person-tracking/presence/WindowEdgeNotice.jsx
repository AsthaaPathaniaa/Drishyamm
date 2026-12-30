/**
 * "The last part of this window may not be searchable yet."
 *
 * ── Why this is its own file ────────────────────────────────────────────
 *
 * It used to be the footer of PresenceSummary, the strip of four figures that
 * sat above the days. That strip was removed (see PresenceLine.jsx for what it
 * said and why it went), and this had to survive the removal, because it is
 * not one of the figures: it is the sentence that says how much the result can
 * be trusted at its newest end.
 *
 * A result whose last hour is still being indexed, with nothing on screen
 * saying so, is how "last seen 09:51" gets read out in a meeting as "she left
 * at 09:51". That is the defect. It is unrelated to how many figures the page
 * shows, so it does not live inside anything that can be collapsed, hidden or
 * cut for height — it is its own line, above the days.
 *
 * Said as information, in the page's quiet style, not as a warning: nothing is
 * wrong and no action is required. It is absent on an older window, which is
 * almost every search — the rule for when it appears at all lives in
 * presence-model.js's `windowEdge`, under node --test.
 */
import { Info } from 'lucide-react';

import { secondsToHuman, shortTime } from '../time-format';

export default function WindowEdgeNotice({ edge }) {
  if (!edge) return null;
  return (
    <div className="mb-3 flex items-start gap-2 rounded-xl border border-line bg-surface-sunken/60 px-4 py-2.5 text-small text-fg-muted">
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
  );
}
