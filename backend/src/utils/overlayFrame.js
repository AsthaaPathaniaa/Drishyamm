/**
 * The wire shapes of an overlay frame, and the one place that reads them.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `POST /api/internal/ai/overlay` read exactly one field:
 *
 *     const boxes = Array.isArray(f.boxes) ? f.boxes : [];
 *
 * The face service stopped sending that field when compact frames became its
 * default (`overlay_compact_frames = True`). It now posts `v: 2` with the
 * boxes as positional rows under `b`. So every face-service frame was
 * accepted with a 202, emitted on the bus, and carried ZERO boxes --
 * thousands of them, each one indistinguishable in the log from a frame that
 * worked.
 *
 * The cost of that was not the overlay. AI_LIVE_OVERLAY is the restricted-zone
 * engine's ONLY input, and its first line is `if (!boxes.length) return`. A
 * correctly armed no-entry zone on a face-only camera could not fire, at all,
 * for as long as this was true. The browser's own overlay was getting the same
 * empty frames; nobody noticed, because every page that draws boxes polls the
 * AI service directly and never travels this road.
 *
 * THE SHAPE IS A CONTRACT BETWEEN TWO SERVICES AND IT HAD NO OWNER. Each side
 * was tested, both suites green, because each tested its own shape against
 * itself. This module is the owner, and `overlayFrame.test.js` holds the
 * contract test that spans the two -- a v2 body and the equivalent legacy body
 * must decode to identical boxes, which is the assertion that would have
 * failed on the day compact frames shipped.
 *
 * WHAT IT DOES NOT DO: throw. This is a high-frequency ingest boundary, and an
 * exception on one malformed frame risks the stream rather than the frame. An
 * unreadable body decodes to no boxes, which is exactly what the caller would
 * have done with it anyway.
 */

/** v2 identity-latch codes, as the forwarder writes them. */
const STATE = Object.freeze({ u: 'unknown', p: 'provisional', c: 'confirmed' });

/**
 * One compact row -> one box, or null when the row cannot be read.
 *
 * `[trackId, x1, y1, x2, y2, conf, name, gender, state]`, mirroring the
 * forwarder's writer and AIOverlay.jsx's reader. Confidence travels as a whole
 * percent and comes back as the 0..1 fraction every other box carries, so a
 * consumer never has to know which road the box came down.
 */
function boxFromRow(row) {
  if (!Array.isArray(row) || row.length < 5) return null;
  const [trackId, x1, y1, x2, y2, conf, name, gender, state] = row;
  const bbox = [x1, y1, x2, y2].map(Number);
  // A box whose geometry is not four numbers is not a box. Dropped rather
  // than passed on: the zone test would read NaN as "outside", which is a
  // silent wrong answer where no answer is the honest one.
  if (bbox.some((n) => !Number.isFinite(n))) return null;
  return {
    trackId: trackId ?? null,
    bbox,
    conf: conf == null ? null : Number(conf) / 100,
    name: name ?? null,
    gender: gender ?? null,
    identityState: STATE[state] || 'unknown',
  };
}

/**
 * Which wire shape this body is in: 'compact' | 'legacy' | 'empty'.
 *
 * Reported rather than inferred at each call site, because the ROUTE wants to
 * say which producer is speaking which dialect -- the fact nobody had when
 * this broke. `v` is not tested: a future v3 that still sends `b` should
 * decode as far as it can rather than fall off a version check.
 */
function overlayShape(body) {
  const f = body || {};
  if (Array.isArray(f.b)) return 'compact';
  if (Array.isArray(f.boxes)) return 'legacy';
  return 'empty';
}

/**
 * A posted body -> the frame the engine and the socket read.
 *
 * Returns `{ monitorId, ts, frameW, frameH, boxes, shape, b }`.
 *
 * `boxes` is always a real array, whichever shape arrived. `b` is the RAW
 * compact rows, carried through untouched when they were sent -- see
 * ws.service, which forwards them to the browser rather than the decoded
 * boxes. That is deliberate and is where the compact format earns its keep:
 * the saving was measured on AI -> backend, two containers on one host, while
 * the hop that actually costs is backend -> browser, over the internet, once
 * per viewer. Decoding here and re-sending the long shape would have thrown
 * the saving away at the only point it was worth having.
 *
 * Legacy boxes are passed through AS THEY ARE, not rebuilt. zone-guard's boxes
 * carry fields this module has no business knowing about -- `snap`, the base64
 * crop the intrusion alert attaches as evidence -- and a decoder that rebuilt
 * them from a known field list would quietly drop the evidence.
 */
function decodeOverlayFrame(body) {
  const f = body || {};
  const shape = overlayShape(f);
  const boxes = shape === 'compact'
    ? f.b.map(boxFromRow).filter(Boolean)
    : (shape === 'legacy' ? f.boxes : []);

  const frame = {
    monitorId: f.monitorId,
    ts: f.ts || Date.now(),
    frameW: Number(f.frameW) || 0,
    frameH: Number(f.frameH) || 0,
    boxes,
    shape,
  };
  if (shape === 'compact') frame.b = f.b;
  return frame;
}

module.exports = { decodeOverlayFrame, overlayShape, boxFromRow, STATE };
