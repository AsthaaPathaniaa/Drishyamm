/**
 * Which colour a camera wears on a day's timeline bar.
 *
 * The slots come from the model (presence-model.SERIES_SLOTS): a camera keeps
 * its slot for the whole result, so the same door is the same colour on every
 * day. A camera past the last slot carries colorIndex -1 and shares the
 * neutral fill — the legend still names it, and every stay shows its camera as
 * text, so identity never rests on colour alone.
 *
 * The class names are written out in full rather than built from a template:
 * Tailwind finds classes by scanning source text, and `bg-series-${i}` is
 * invisible to it.
 */
const SERIES_CLASS = ['bg-series-1', 'bg-series-2', 'bg-series-3', 'bg-series-4'];

export function seriesClass(colorIndex) {
  return SERIES_CLASS[colorIndex] ?? 'bg-series-other';
}
