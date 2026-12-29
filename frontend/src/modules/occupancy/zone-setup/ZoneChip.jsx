/**
 * The small label over a zone surface's picture or video.
 *
 * One component for both surfaces on purpose. The drawing surface says what
 * the picture is and when it was taken ("Reference picture · 14 Nov, 21:40");
 * the Live mode says what live is doing ("Connecting…", "Live · reduced
 * quality", "Live unavailable"). Written twice they drift -- different
 * padding, a different dot, a different idea of what "stale" looks like -- and
 * an operator reading two chips in one session learns two vocabularies for one
 * thing.
 *
 * The dot carries the tone so the words do not have to: white for fine, amber
 * for "working, but not at its best", red for "not working". Colour is never
 * the only signal -- the label says it too, and the title says it at length.
 */
const TONE = {
  ok: 'bg-white/50',
  wait: 'bg-warning',
  bad: 'bg-danger',
};

export default function ZoneChip({ label, title, tone = 'ok' }) {
  if (!label) return null;
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-md bg-black/70 px-2 py-1 text-small font-semibold text-white ring-1 ring-white/15 backdrop-blur-sm"
      title={title}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${TONE[tone] || TONE.ok}`} />
      {label}
    </span>
  );
}
