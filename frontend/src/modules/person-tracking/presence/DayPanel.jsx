/**
 * The panel the results open into: one day, and one stay inside it.
 *
 * ── Why one panel and not two ───────────────────────────────────────────
 *
 * A stay used to open its own Sheet on top of the expanded day. Two stacked
 * dialogs means two Escapes, two overlays, and a focus trap handing off to
 * another focus trap — and the operator who presses Escape once and sees the
 * screen change has no way to tell which of the two closed. Here the day and
 * the stay are two LEVELS of the same panel: going into a stay replaces the
 * day's contents and leaves a back arrow, and Escape always means "close this
 * panel", once.
 *
 * ── Why the levels are still two addresses ──────────────────────────────
 *
 * Which level is showing is read from the URL, not from state in here:
 * /results/day/2026-12-12 is the day, /results/day/2026-12-12/stay/<id> is the
 * stay. So Back is the back arrow, a reload reopens what was being read, and a
 * stay can be sent to a colleague as a link. A useState here would be a second
 * answer to the same question and the two would drift the first time a stay
 * was reached any way other than by clicking it.
 */
import { ArrowLeft, CalendarDays, Film } from 'lucide-react';

import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/core/ui/sheet';
import DayBar from './DayBar';
import StayPanel from './StayPanel';
import StayRow from './StayRow';
import { stayLabel } from './presence-model';
import { seriesClass } from './series-color';
import { secondsToHuman, shortDay, shortTime } from '../time-format';

/**
 * Which camera is which colour. Always shown: colour alone never identifies.
 *
 * A camera nobody has placed says nothing here. This is a list of every
 * camera that saw the person that day, and the old "· no camera group" note
 * rode on each unplaced one -- on an estate where most cameras are on no
 * recorder, that is the same phrase repeated down the whole legend, which is
 * read as decoration rather than as a thing to fix. It is said once instead,
 * on the stay that is open, where there is a link that clears it.
 */
function CameraLegend({ cameras }) {
  const shared = cameras.filter((c) => c.colorIndex < 0);
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5">
      {cameras.map((c) => (
        <li key={c.cameraKey} className="flex items-center gap-1.5 text-caption text-fg-secondary">
          <span className={`h-2.5 w-2.5 flex-none rounded-sm ${seriesClass(c.colorIndex)}`} aria-hidden />
          <span className="font-medium text-fg">{stayLabel(c)}</span>
          <span className="text-fg-muted">
            {c.stays} appearance{c.stays === 1 ? '' : 's'} · {secondsToHuman(c.seenSec)}
          </span>
        </li>
      ))}
      {shared.length > 1 && (
        // Said out loud rather than left for the operator to discover: past the
        // fourth camera the colour stops telling them apart, so the name does.
        <li className="text-caption text-fg-subtle">
          the last {shared.length} share one colour — go by the name
        </li>
      )}
    </ul>
  );
}

/**
 * One labelled clock time: First seen, or Last seen.
 *
 * The date is printed above the time only when this day's appearances cross
 * midnight — then "00:20" is Tuesday's 00:20 under Monday's heading, and the
 * time alone is a lie. On an ordinary day the date is the panel's own title a
 * few pixels above, and repeating it is noise.
 */
function Edge({ label, date, time }) {
  return (
    <div>
      <dt className="text-micro font-semibold uppercase tracking-wide text-fg-subtle">{label}</dt>
      {date && <dd className="text-micro font-medium text-fg-muted">{date}</dd>}
      <dd className="text-body font-bold leading-snug tabular-nums text-fg">{time}</dd>
    </div>
  );
}

/**
 * The day level.
 *
 * ── Why First seen and Last seen are HERE ───────────────────────────────
 *
 * They used to be two of four metric cards on the results page, describing the
 * whole search. On a three-day search that is a pair of times belonging to no
 * day: the first was Monday's and the last was Wednesday's, printed side by
 * side as if they were one person's one day. This panel is the one place a
 * person asks "when did she arrive, when did she leave" and expects an answer
 * in words rather than a range, so this is where the labelled pair lives, and
 * it is true of the day on screen. The results page keeps the same fact per
 * day in scannable form — "09:02 – 18:34" under each date on the cards.
 *
 * Only those two. The two durations that stood beside them on the old strip
 * (first-to-last, and the appearances added up) were questions at an altitude
 * nobody was asking at; "seen" in the line above is the one that survived.
 *
 * ── Why the bar is still here ───────────────────────────────────────────
 *
 * Its bar is drawn on the day's OWN axis, with its own hour ticks. This is the
 * only bar left in the results view: the cards and rows behind it dropped
 * theirs, because they were a smaller copy of this one. An open day is being
 * read, not compared, so the space it takes is the space it was opened for.
 */
function DayLevel({ day, onOpen, resolveCover, onPlayDay, stitching }) {
  const stays = day.blocks.length;
  const firstMs = day.blocks[0].startMs;
  const lastMs = day.blocks[day.blocks.length - 1].endMs;
  const first = new Date(firstMs).toISOString();
  const last = new Date(lastMs).toISOString();
  // Said on the header, because the times alone cannot say it: an appearance
  // listed as ending 00:20 under Monday ended on Tuesday, and one starting
  // 00:00 is the middle of a visit, not an arrival.
  const crossesMidnight = Boolean(day.continuesFromPreviousDay || day.continuesIntoNextDay);
  const crossing = [
    day.continuesFromPreviousDay && 'an appearance carries on from the day before',
    day.continuesIntoNextDay && 'an appearance runs past midnight',
  ].filter(Boolean).join(' · ');

  return (
    <>
      <header className="border-b border-line bg-surface-sunken/70 px-5 py-4 pr-12">
        <SheetTitle className="flex items-center gap-2 text-fg">
          <CalendarDays size={16} className="flex-none text-brand" /> {shortDay(day.startMs)}
        </SheetTitle>
        {/* The counts only. The two times that used to close this line are the
            labelled pair below it now — unlabelled and run together with three
            other figures, "09:02 to 18:34" was a range to read past rather
            than the arrival and the departure. */}
        <SheetDescription className="mt-1">
          {stays} appearance{stays === 1 ? '' : 's'} · {day.cameras.length} camera
          {day.cameras.length === 1 ? '' : 's'} · {secondsToHuman(day.seenSec)} seen
        </SheetDescription>
        <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2">
          <Edge
            label="First seen"
            date={crossesMidnight ? shortDay(firstMs) : null}
            time={shortTime(first)}
          />
          <Edge
            label="Last seen"
            date={crossesMidnight ? shortDay(lastMs) : null}
            time={shortTime(last)}
          />
        </dl>
        {crossing && (
          <p className="mt-2 inline-block rounded-full bg-surface px-2 py-0.5 text-micro font-medium text-fg-muted">
            {crossing}
          </p>
        )}
      </header>

      <div className="space-y-3 px-5 py-4">
        <DayBar day={day} onOpen={onOpen} />
        <CameraLegend cameras={day.cameras} />
        <div className="space-y-2 pt-1">
          {day.blocks.map((b) => (
            <StayRow key={b.id} block={b} cover={resolveCover(b)} onOpen={onOpen} />
          ))}
        </div>
        <button
          type="button"
          onClick={() => onPlayDay(day)}
          disabled={stitching}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-brand-line bg-brand-soft px-4 py-2.5 text-body font-semibold text-brand-ink transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Film size={15} /> {stitching ? 'Rendering a clip…' : 'Play this whole day'}
        </button>
        <p className="text-caption text-fg-subtle">
          Every appearance of this day, in order, as one clip.
        </p>
      </div>
    </>
  );
}

export default function DayPanel({
  day, block, onClose, onBackToDay, onOpenStay,
  resolveCover, resolveFrame, onPlayDay, onPlayClip, stitching,
}) {
  // The stay is the level only when the day it belongs to is open too. A stay
  // without its day would have nothing to go back to, and the back arrow would
  // be a button that closes the panel while claiming to step inside it.
  const onStay = Boolean(day && block);

  return (
    <Sheet open={Boolean(day)} onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent
        side="right"
        className="w-[560px] max-w-[calc(var(--app-vw)*0.95)] gap-0 overflow-y-auto p-0"
      >
        {onStay ? (
          <>
            <div className="flex items-center border-b border-line-subtle bg-surface px-3 py-1.5 pr-12">
              <button
                type="button"
                onClick={onBackToDay}
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-caption font-medium text-fg-muted transition hover:bg-surface-sunken hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
              >
                <ArrowLeft size={14} /> {shortDay(day.startMs)}
              </button>
            </div>
            <StayPanel
              block={block}
              resolveCover={resolveCover}
              resolveFrame={resolveFrame}
              onPlayClip={onPlayClip}
              stitching={stitching}
            />
          </>
        ) : (
          day && (
            <DayLevel
              day={day}
              onOpen={onOpenStay}
              resolveCover={resolveCover}
              onPlayDay={onPlayDay}
              stitching={stitching}
            />
          )
        )}
      </SheetContent>
    </Sheet>
  );
}
