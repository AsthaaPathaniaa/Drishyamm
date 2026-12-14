/**
 * Validate operator-drawn zones before they reach the AI service.
 *
 * Points are normalised 0..1 so a zone drawn on a preview keeps its meaning at
 * any resolution. Anything with fewer than 3 points cannot enclose an area and
 * is dropped rather than stored — a malformed zone that reached the counter
 * would either count nobody or everybody, both silently.
 *
 * REBUILT FROM A NAMED FIELD LIST, NOT SPREAD. Every zone that comes back is
 * made of exactly the fields below, so anything the client invented dies here
 * -- and so does any field somebody adds to the editor and forgets to name
 * here. That is the trade: an unknown field cannot reach the detector, and a
 * wanted one has to be let through on purpose.
 *
 * WHY THIS IS ITS OWN MODULE, with no requires at all.
 * ----------------------------------------------------
 * This function is one half of a write whose other half is the zone editor
 * (frontend cameraPayload). Every bug this feature has had lived in that
 * boundary -- two correct components disagreeing, invisible to a green suite
 * on either side -- so the contract is tested by putting the editor's real
 * output through this real function in one process
 * (frontend/src/modules/occupancy/zone-kind-contract.test.js).
 *
 * That test runs on the editor's side, under `node --test`, which cannot load
 * ai.controller.js: the controller reaches express, the models and the env.
 * So the rule lives here, in a file with nothing behind it, and the controller
 * requires it. A copy of the rule in the test would pin the copy, not the code
 * that runs.
 */

/** A zone that counts people. The historical default, and still the default. */
const COUNTING_KIND = 'counting';
/** A zone nobody may enter, so any presence is a breach. */
const GUARD_KIND = 'guard';

/**
 * The kinds that may be stored. Matches the editor's ids
 * (frontend .../zone-setup/zone-kind.js) -- the same two words the `?for=`
 * link carries -- so the field reads the same on both sides of the write.
 */
const ZONE_KINDS = new Set([COUNTING_KIND, GUARD_KIND]);

function sanitiseZones(input) {
  if (!Array.isArray(input)) return [];
  const clamp = (n) => Math.min(1, Math.max(0, Number(n) || 0));
  return input.slice(0, 8).map((z, i) => {
    const pts = Array.isArray(z?.points) ? z.points : [];
    const points = pts
      .map((p) => (Array.isArray(p)
        ? [clamp(p[0]), clamp(p[1])]
        : [clamp(p?.x), clamp(p?.y)]))
      .slice(0, 40);
    if (points.length < 3) return null;
    return {
      id: String(z?.id || `zone-${i + 1}`).slice(0, 40),
      name: String(z?.name || `Zone ${i + 1}`).slice(0, 60),
      enabled: z?.enabled !== false,
      points,
      // WHAT THIS ZONE IS FOR, carried so a reader does not have to look it up
      // by id from somewhere else. Without it the shape says only where it is,
      // and the Head Count page listed strict lockouts beside counting areas
      // because nothing it was handed told them apart.
      //
      // DISPLAY ONLY. THIS IS A COPY, AND IT MAY BE STALE.
      // ------------------------------------------------
      // The authority on whether a zone alarms is the server's own
      // `alertOnEntry` column (/restricted-zones), which zoneIntrusion.service
      // reads and must go on reading. This field is written as a side effect of
      // the editor's push, so a half-landed save can leave it disagreeing with
      // that row. Nothing may arm, disarm or alert on it. A stale copy must be
      // able to mislabel a row in a list and never to change what fires.
      //
      // ABSENT MEANS COUNTING, and that is the safe direction rather than an
      // afterthought: every zone already pushed carries no kind, and defaulting
      // to 'guard' would relabel every counting area in the product on deploy.
      // An unknown value, or one of the wrong type, is counting for the same
      // reason -- it is never passed through.
      kind: ZONE_KINDS.has(z?.kind) ? z.kind : COUNTING_KIND,
    };
  }).filter(Boolean);
}

module.exports = { sanitiseZones, ZONE_KINDS, COUNTING_KIND, GUARD_KIND };
