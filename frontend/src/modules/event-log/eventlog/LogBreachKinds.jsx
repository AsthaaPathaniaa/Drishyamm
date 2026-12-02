import { Ban, Users } from 'lucide-react';
import { cn } from '@/core/lib/utils';
import { BREACH_KINDS } from './no-entry';

/**
 * The two things a zone reports, as a switch over the No-entry table.
 *
 * It sits exactly where Activity history's quick views sit, and it is the same
 * kind of control: a PLACE, not a filter. Picking one swaps which event type
 * the page asks the server for -- `zone.intrusion` or `occupancy.threshold` --
 * so the rows, the count in the header, the page numbers, the trends panel and
 * both exports all move together.
 *
 * WHY TWO LISTS AND NOT ONE WITH BOTH IN IT
 * -----------------------------------------
 * They are different questions and they take different actions. An entry
 * breach is somebody who should not be in there: send somebody, see who it
 * was, resolve it. Over capacity is too many people in a space nobody has done
 * anything wrong in: hold the queue, open another counter. Interleaved, every
 * row would have to be read to find out which of the two it is, and the number
 * beside the title would answer neither question.
 *
 * No counts on the pills. A count per kind is a second query over the same
 * range for a number nobody asked for, and the count that matters -- the one
 * for the list on screen -- is already in the page header.
 */

const ICONS = { entry: Ban, capacity: Users };

export default function LogBreachKinds({ kind, onKind }) {
  return (
    <div className="flex max-w-full flex-wrap items-center gap-1.5" role="group" aria-label="Which breaches">
      {BREACH_KINDS.map(({ id, label }) => {
        const Icon = ICONS[id] || Ban;
        const selected = kind === id;
        return (
          <button
            key={id}
            type="button"
            aria-pressed={selected}
            onClick={() => onKind(id)}
            className={cn(
              'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-small transition',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40',
              selected
                ? 'border-brand/50 bg-brand-soft font-semibold text-brand-ink'
                : 'border-line bg-surface font-medium text-fg-muted hover:border-line-strong hover:text-fg',
            )}
          >
            <Icon className={cn('h-3.5 w-3.5', selected && 'text-brand')} strokeWidth={selected ? 2.25 : 1.85} />
            {label}
          </button>
        );
      })}
    </div>
  );
}
