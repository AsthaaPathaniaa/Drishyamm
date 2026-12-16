/**
 * The face on a stop, with somewhere to fall back to and a way back from a
 * failed load.
 *
 * ── What this replaces ──────────────────────────────────────────────────
 *
 *   onError={(e) => {
 *     e.currentTarget.style.display = 'none';
 *     if (e.currentTarget.nextSibling) e.currentTarget.nextSibling.style.display = 'flex';
 *   }}
 *
 * That hides the <img> by writing to the DOM behind React's back, and React
 * does not know to undo it. The live view re-searches every few seconds and
 * re-renders this element in place, so the inline display:none outlives the
 * failure that caused it: once a snapshot 404s -- the crop is still being
 * written, the proxy blinked, the token refreshed -- that circle stays an
 * orange camera icon for the rest of the session, however many working URLs
 * arrive afterwards. Poking nextSibling makes it worse, because it depends on
 * two elements staying adjacent in the output.
 *
 * ── What it does instead ────────────────────────────────────────────────
 *
 * The failure is state, held per URL rather than per element, so React knows
 * about it and can undo it.
 *
 * And it is not final. The commonest reason a live crop 404s is that it has
 * not finished uploading: the address is written before the bytes arrive, so
 * the SAME url works a few seconds later. A failed URL therefore cools down
 * rather than dying, and is tried again when the cooldown ends, up to
 * RETRY_LIMIT attempts.
 *
 * A stop also carries SEVERAL candidate crops, tried best first. While the
 * best one is cooling down the next-best frame of the same visit is shown
 * rather than an icon: the operator is identifying a person, and the
 * second-best photograph of them beats a symbol.
 */
import { useEffect, useRef, useState } from 'react';
import { Camera as CameraIcon } from 'lucide-react';

// Long enough that a crop still being written has time to land, short enough
// that the operator does not read the icon as "no photo exists".
const RETRY_AFTER_MS = 5000;
// Bounded, because a URL that is genuinely gone -- dropped from the upload
// queue, deleted by retention -- must not be requested for the whole session.
const RETRY_LIMIT = 3;

export default function StopPhoto({
  sources, alt, className = '', fallbackClassName = '', fallbackStyle = null,
  iconSize = 18, onZoom = null,
}) {
  // url -> { attempts, cooling }. In state rather than a ref, because a
  // failure has to cause the re-render that shows the next candidate, and the
  // end of a cooldown has to cause the one that tries this URL again.
  const [missed, setMissed] = useState(() => new Map());

  // The cooldown is a timer rather than a clock read during render: reading
  // the clock while rendering makes the output depend on when React happened
  // to re-render, which is exactly the kind of state this component exists to
  // stop. Cleared on unmount so a closed panel schedules nothing.
  const timers = useRef([]);
  useEffect(() => () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  }, []);

  const usable = (url) => {
    if (!url) return false;
    const miss = missed.get(url);
    return !miss || (!miss.cooling && miss.attempts < RETRY_LIMIT);
  };
  const src = (sources || []).find(usable) ?? null;

  function failed(url) {
    // Counted from this render's map, which is the one that produced the URL
    // that just failed; one <img> cannot report two failures for one src.
    const attempts = (missed.get(url)?.attempts ?? 0) + 1;
    const cooling = attempts < RETRY_LIMIT;
    setMissed((prev) => new Map(prev).set(url, { attempts, cooling }));
    if (!cooling) return;
    timers.current.push(setTimeout(() => {
      setMissed((prev) => {
        const miss = prev.get(url);
        if (!miss) return prev;
        return new Map(prev).set(url, { ...miss, cooling: false });
      });
    }, RETRY_AFTER_MS));
  }

  if (!src) {
    return (
      <span className={fallbackClassName} style={fallbackStyle} aria-hidden>
        <CameraIcon size={iconSize} />
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      onClick={onZoom ? () => onZoom(src) : undefined}
      onError={() => failed(src)}
      className={className}
    />
  );
}
