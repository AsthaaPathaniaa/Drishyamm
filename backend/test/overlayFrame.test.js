/**
 * The overlay wire contract, tested across the boundary rather than on one
 * side of it.
 *
 * Both services were already tested and both suites were green while this was
 * broken, because each asserted its own shape against itself: the AI that it
 * writes correct compact rows, the backend that it handles the boxes it is
 * handed. Neither ever posted one to the other, and the shape is the whole
 * agreement between them.
 *
 * So the load-bearing test here is `the two shapes are the same frame` --
 * a v2 body and the legacy body carrying the same detections must decode to
 * identical boxes. That assertion fails on the day either side changes the
 * format alone, which is the day this defect was created.
 */

const { decodeOverlayFrame, overlayShape } = require('../src/utils/overlayFrame');

const HEAD = { userId: 'u1', monitorId: 'm1', ts: 1700, frameW: 1920, frameH: 1080 };

/** A v2 row exactly as backend_forwarder.py writes it. */
const row = (over = {}) => {
  const b = {
    trackId: 7, x1: 100, y1: 200, x2: 300, y2: 600, conf: 92,
    name: 'Asha', gender: 'female', state: 'c', ...over,
  };
  return [b.trackId, b.x1, b.y1, b.x2, b.y2, b.conf, b.name, b.gender, b.state];
};

/** The same detection in the shape the route used to be able to read. */
const legacyBox = (over = {}) => ({
  trackId: 7, bbox: [100, 200, 300, 600], conf: 0.92,
  name: 'Asha', gender: 'female', identityState: 'confirmed', ...over,
});

describe('which shape arrived', () => {
  test('compact when the rows are there', () => {
    expect(overlayShape({ ...HEAD, v: 2, b: [row()] })).toBe('compact');
  });

  test('legacy when the objects are there', () => {
    expect(overlayShape({ ...HEAD, boxes: [legacyBox()] })).toBe('legacy');
  });

  test('empty when neither is', () => {
    // The state every face-service frame was in for the whole of this defect.
    expect(overlayShape({ ...HEAD })).toBe('empty');
    expect(overlayShape(null)).toBe('empty');
  });

  test('compact wins when both are present', () => {
    // Not a shape anything sends today. Decided rather than left to whichever
    // branch happened to be written first.
    expect(overlayShape({ ...HEAD, b: [row()], boxes: [] })).toBe('compact');
  });

  test('the version marker is NOT what decides it', () => {
    // A v3 that still carries rows should decode as far as it can, rather
    // than falling off a version check into silence -- which is the exact
    // failure this module exists to end.
    expect(overlayShape({ ...HEAD, v: 3, b: [row()] })).toBe('compact');
  });
});

describe('THE CONTRACT: the two shapes are the same frame', () => {
  test('a v2 body and the legacy body decode to identical boxes', () => {
    const compact = decodeOverlayFrame({ ...HEAD, v: 2, b: [row()] });
    const legacy = decodeOverlayFrame({ ...HEAD, boxes: [legacyBox()] });
    expect(compact.boxes).toEqual(legacy.boxes);
  });

  test('and so do several of them, in order', () => {
    const over = [{ trackId: 1, name: 'A' }, { trackId: 2, name: 'B' }, { trackId: 3, name: null }];
    const compact = decodeOverlayFrame({ ...HEAD, v: 2, b: over.map(row) });
    const legacy = decodeOverlayFrame({
      ...HEAD,
      boxes: over.map((o) => legacyBox({ trackId: o.trackId, name: o.name })),
    });
    expect(compact.boxes).toEqual(legacy.boxes);
  });
});

describe('decoding a compact frame', () => {
  test('confidence comes back as a fraction, not a percent', () => {
    // The forwarder sends whole percent to save bytes. Every other box in the
    // system carries 0..1, and a consumer must not have to know which road a
    // box came down.
    const { boxes } = decodeOverlayFrame({ ...HEAD, v: 2, b: [row({ conf: 92 })] });
    expect(boxes[0].conf).toBeCloseTo(0.92);
  });

  test('a null confidence stays null rather than becoming 0', () => {
    // 0 is a real confidence and means "certainly not". Absent means unknown.
    const { boxes } = decodeOverlayFrame({ ...HEAD, v: 2, b: [row({ conf: null })] });
    expect(boxes[0].conf).toBeNull();
  });

  test('the identity codes expand to the words the rest of the system uses', () => {
    const b = [row({ state: 'u' }), row({ state: 'p' }), row({ state: 'c' })];
    const { boxes } = decodeOverlayFrame({ ...HEAD, v: 2, b });
    expect(boxes.map((x) => x.identityState)).toEqual(['unknown', 'provisional', 'confirmed']);
  });

  test('an unknown code degrades to unknown, it does not crash the frame', () => {
    const { boxes } = decodeOverlayFrame({ ...HEAD, v: 2, b: [row({ state: 'z' })] });
    expect(boxes[0].identityState).toBe('unknown');
  });

  test('the raw rows are carried through for the browser', () => {
    // The compact format's saving was measured on AI -> backend, which is two
    // containers on one host. The hop that costs is backend -> browser, once
    // per viewer. ws.service forwards these rows rather than the long shape.
    const b = [row()];
    expect(decodeOverlayFrame({ ...HEAD, v: 2, b }).b).toBe(b);
  });

  test('a legacy frame carries no rows to forward', () => {
    expect(decodeOverlayFrame({ ...HEAD, boxes: [legacyBox()] }).b).toBeUndefined();
  });
});

describe('what a legacy frame keeps', () => {
  test('boxes are passed through as they are, never rebuilt', () => {
    // zone-guard attaches `snap`, the base64 crop the intrusion alert files as
    // evidence. A decoder that rebuilt boxes from a known field list would
    // drop it, and the alert would arrive with no picture.
    const boxes = [{ bbox: [1, 2, 3, 4], name: 'X', snap: 'data:image/jpeg;base64,AAA' }];
    expect(decodeOverlayFrame({ ...HEAD, boxes }).boxes).toBe(boxes);
  });
});

describe('a malformed frame costs the frame, never the stream', () => {
  test('a row with no geometry is dropped, the rest of the frame survives', () => {
    // NaN geometry read by the zone test means "outside" -- a silent wrong
    // answer where no answer is the honest one.
    const b = [row(), ['x', 'nope'], row({ trackId: 9 })];
    const { boxes } = decodeOverlayFrame({ ...HEAD, v: 2, b });
    expect(boxes).toHaveLength(2);
    expect(boxes.map((x) => x.trackId)).toEqual([7, 9]);
  });

  test('non-numeric coordinates are dropped', () => {
    const { boxes } = decodeOverlayFrame({ ...HEAD, v: 2, b: [row({ x2: 'wide' })] });
    expect(boxes).toEqual([]);
  });

  test('a body with no boxes of any kind decodes to an empty frame', () => {
    const f = decodeOverlayFrame({ ...HEAD });
    expect(f.boxes).toEqual([]);
    expect(f.shape).toBe('empty');
  });

  test('null and nonsense do not throw', () => {
    // An ingest boundary that throws on one bad frame risks the stream.
    expect(() => decodeOverlayFrame(null)).not.toThrow();
    expect(() => decodeOverlayFrame({ b: 'not an array' })).not.toThrow();
    expect(decodeOverlayFrame({ b: 'not an array' }).boxes).toEqual([]);
  });
});

describe('the frame around the boxes', () => {
  test('the dimensions and the id travel unchanged', () => {
    const f = decodeOverlayFrame({ ...HEAD, v: 2, b: [row()] });
    expect(f.monitorId).toBe('m1');
    expect(f.frameW).toBe(1920);
    expect(f.frameH).toBe(1080);
    expect(f.ts).toBe(1700);
  });

  test('missing dimensions become 0, which the engine already refuses', () => {
    // zoneIntrusion returns on a frame with no dimensions: percentages cannot
    // be computed from it. Keeping 0 lets that check stay where it is.
    const f = decodeOverlayFrame({ monitorId: 'm1', v: 2, b: [row()] });
    expect(f.frameW).toBe(0);
    expect(f.frameH).toBe(0);
  });

  test('a missing timestamp is filled in rather than left undefined', () => {
    const before = Date.now();
    expect(decodeOverlayFrame({ monitorId: 'm1' }).ts).toBeGreaterThanOrEqual(before);
  });
});
