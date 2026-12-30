/**
 * One day, as a card.
 *
 * The default layout, because a day is something to look at before it is a row
 * to scan. The card leads with the two things an operator decides on — how
 * long this person was in front of a camera, and when it started and ended —
 * and then with the counts.
 *
 * ── The bar that used to be here ────────────────────────────────────────
 *
 * Every card drew a coloured timeline bar, and opening the day drew the same
 * bar again, larger, with hour ticks, in the panel. So the first page of a
 * result spent most of its height on a picture the operator was about to see
 * properly one click later. The bar is now the panel's alone — that is what
 * opening a day is for.
 *
 * The cost, stated rather than hidden: the card bars were all drawn on ONE
 * scale across the whole result, which is what let an operator see "Tuesday
 * was four times Monday" without opening anything. Day length is now readable
 * only as a figure ("2h 14m seen"). The shared-scale machinery is still in
 * presence-model.js (resultAxis, axisForDay), because whether to put the bar
 * back in the compact grid layout — where it is one thin inline row and costs
 * no extra height — is an open question, not a settled no.
 */
import { CalendarDays, Film } from 'lucide-react';

import { stayLabel } from './presence-model';
import { seriesClass } from './series-color';
import { secondsToHuman, shortDay, shortTime } from '../time-format';

export default function DayCard({ day, onOpenDay, onPlayDay, stitching, selected = false }) {
  const stays = day.blocks.length;
  const first = new Date(day.blocks[0].startMs).toISOString();
  const last = new Date(day.blocks[day.blocks.length - 1].endMs).toISOString();
  // Said on the card, because the times alone cannot say it: an appearance
  // listed as ending 00:20 under Monday ended on Tuesday.
  const crossing = [
    day.continuesFromPreviousDay && 'carries on from the day before',
    day.continuesIntoNextDay && 'runs past midnight',
  ].filter(Boolean).join(' · ');
  const meta = `${stays} appearance${stays === 1 ? '' : 's'} · ${day.cameras.length} camera${
    day.cameras.length === 1 ? '' : 's'
  } · ${secondsToHuman(day.seenSec)} seen · ${shortTime(first)} to ${shortTime(last)}`;

  return (
    // A card, not a <button> wrapping everything: Play this day sits inside it,
    // and a button inside a button is invalid markup that browsers resolve by
    // dropping one of the two click targets -- usually the inner one, the one
    // that was aimed at.
    <article
      className={`group relative flex flex-col gap-3 rounded-xl border bg-surface p-4 transition focus-within:border-brand-line hover:border-brand-line ${
        selected ? 'border-brand ring-2 ring-brand/30' : 'border-line'
      }`}
    >
      <header className="flex items-start gap-2">
        <CalendarDays size={15} className="mt-0.5 flex-none text-brand" aria-hidden />
        <div className="min-w-0">
          <h4 className="truncate text-body font-semibold text-fg">
            <button
              type="button"
              onClick={() => onOpenDay(day)}
              aria-current={selected ? 'true' : undefined}
              aria-label={`${selected ? 'Showing' : 'Open'} ${shortDay(day.startMs)} — ${meta}${crossing ? ` — ${crossing}` : ''}`}
              // Stretched over the card so the whole thing is the hit area,
              // while the real control stays one focusable link to one day.
              className="text-left after:absolute after:inset-0 after:rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              {shortDay(day.startMs)}
            </button>
          </h4>
          <p className="text-caption tabular-nums text-fg-muted">
            {shortTime(first)} – {shortTime(last)}
          </p>
        </div>
        <span className="ml-auto flex-none text-right">
          <span className="block text-section font-semibold tabular-nums text-fg">
            {secondsToHuman(day.seenSec)}
          </span>
          <span className="block text-micro text-fg-subtle">seen</span>
        </span>
      </header>

      <p className="text-caption text-fg-muted">
        {stays} appearance{stays === 1 ? '' : 's'} · {day.cameras.length} camera
        {day.cameras.length === 1 ? '' : 's'}
      </p>

      {/* Names, not only colours: past four cameras the colours repeat, and a
          colour has never identified anything on its own. */}
      <ul className="flex flex-wrap gap-x-3 gap-y-1">
        {day.cameras.slice(0, 4).map((c) => (
          <li key={c.cameraKey} className="flex items-center gap-1.5 text-micro text-fg-secondary">
            <span className={`h-2 w-2 flex-none rounded-sm ${seriesClass(c.colorIndex)}`} aria-hidden />
            <span className="max-w-[10rem] truncate">{stayLabel(c)}</span>
          </li>
        ))}
        {day.cameras.length > 4 && (
          <li className="text-micro text-fg-subtle">+{day.cameras.length - 4} more</li>
        )}
      </ul>

      <footer className="mt-auto flex flex-wrap items-center gap-2 pt-1">
        {crossing && (
          <span className="rounded-full bg-surface-sunken px-2 py-0.5 text-micro font-medium text-fg-muted">
            {crossing}
          </span>
        )}
        <button
          type="button"
          onClick={() => onPlayDay(day)}
          disabled={stitching}
          // Above the stretched hit area, or the card's own click would eat it.
          className="relative z-10 ml-auto inline-flex items-center gap-1.5 rounded-lg border border-brand-line bg-brand-soft px-2.5 py-1 text-caption font-semibold text-brand-ink transition hover:bg-brand-soft/70 disabled:opacity-50"
        >
          <Film size={12} /> {stitching ? 'Building…' : 'Play day'}
        </button>
      </footer>
    </article>
  );
}
