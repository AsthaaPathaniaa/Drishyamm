/**
 * How much of the estate was looking, beside how much of it saw the person --
 * and, when something was not looking, why.
 *
 * "Seen at 3 cameras" is not an answer on its own. Three of three is a person
 * who went everywhere; three of nine is a person who went to three places; and
 * three of nine where six cannot match a face is not a finding at all, it is
 * six cameras that could not have seen anything. The screen drew all three
 * identically, so a gap in coverage read as an absence, and an absence is the
 * thing an operator reports.
 *
 * Why the reason is named, not just counted
 * -----------------------------------------
 * "6 cameras were not looking" sends an operator to the settings page to work
 * out which switch. The reasons are different problems with different fixes --
 * a camera with face matching off needs a setting changed, one that is offline
 * needs someone to look at it -- so the line says which.
 *
 * Each named camera carries its monitorId, so the panel can link the name
 * straight to that camera's switches. `fixable` says whether such a link would
 * land on a control that CLEARS the reason: a setting would, being offline
 * would not, and a link that only lands near the problem is advice wearing a
 * button's clothes.
 *
 * What this module will and will not claim
 * ----------------------------------------
 * Two kinds of reason, and they are NOT equivalent:
 *
 *   certain   A setting: tracking off, face matching off, AI off. Settings do
 *             not change by themselves, so this is safe to state about the
 *             whole window. These are what makes a gap unreadable.
 *   current   Offline. /ai/cameras reports whether a camera is running NOW,
 *             and a result covering seven days cannot be described by a flag
 *             read this second: a camera offline now may have been up all
 *             week, and vice versa. Reported as "offline now", never as
 *             "was offline", and it does not on its own make a gap unreadable.
 *
 * For the same reason a camera that was tracking and returned no sighting is
 * reported as "returned nothing", never as "watched and saw nothing": the
 * second is a claim about uptime that this page is not entitled to make.
 *
 * Pure: no React, no fetching. The camera list arrives from the page, which
 * already loads it for the ON/OFF menu.
 */

/** Nothing to report, as a value rather than a null everyone must test for. */
const NOTHING = {
  known: false, total: 0, searched: 0, seen: 0, silent: 0,
  blind: 0, offlineNow: 0, reasons: [], unlisted: 0,
};

/**
 * Why a camera could not have answered, most certain first.
 *
 * Order is the whole point: a camera can be several of these at once, and it
 * is counted under the first that applies, so the figures sum to the number of
 * cameras rather than to the number of switches that are off. Face matching
 * before AI because it is the narrower, more surprising setting -- "AI off" on
 * a camera whose face matching is also off tells the operator the wrong thing
 * to go and fix.
 */
const REASONS = [
  {
    code: 'tracking-off',
    label: 'tracking off',
    certain: true,
    applies: (c) => c.enabled === false,
  },
  {
    code: 'face-off',
    label: 'face matching off',
    certain: true,
    // The person tracker matches faces. A camera with face recognition off
    // cannot produce a hit however else it is configured, which is exactly the
    // case that used to look like an absence.
    applies: (c) => c.faceOn === false,
  },
  {
    code: 'ai-off',
    label: 'AI switched off',
    certain: true,
    applies: (c) => c.aiOn === false,
  },
  {
    code: 'offline',
    label: 'offline now',
    certain: false,
    applies: (c) => c.running === false,
  },
];

const nameOf = (c) => c.name || c.code || 'Unnamed camera';

/** A camera as the panel needs it: something to read, and somewhere to go. */
const refOf = (c) => ({ name: nameOf(c), monitorId: c.monitorId ?? c.code ?? null });

/**
 * Compare the cameras that could have answered against the ones the person
 * turned up on.
 *
 * `cameras` is the page's own list: { id, name, enabled, faceOn, aiOn,
 * running }. Anything the payload did not carry is left undefined, which no
 * reason matches -- an unknown switch is never reported as an off one.
 * `seenKeys` are presence cameraKeys, which are camera ids as strings.
 */
export function cameraCoverage(cameras, seenKeys) {
  const list = Array.isArray(cameras) ? cameras.filter((c) => c?.id != null) : [];
  // The list failing to load is NOT "nothing was watching". The dropdown
  // treats that as a non-fatal empty; saying "seen at 3 of 0" would invent a
  // finding out of a failed request.
  if (list.length === 0) return NOTHING;

  const seen = new Set([...(seenKeys || [])].map(String));

  const firstReason = (c) => REASONS.find((r) => r.applies(c)) ?? null;
  const tagged = list.map((c) => ({ camera: c, reason: firstReason(c) }));

  // "Could not have answered" is the certain reasons only. Offline-now is a
  // reason the line reports but not one it draws a conclusion from.
  const blindSet = new Set(
    tagged.filter((t) => t.reason?.certain).map((t) => String(t.camera.id)),
  );
  const able = list.filter((c) => !blindSet.has(String(c.id)));
  const ableIds = new Set(able.map((c) => String(c.id)));
  const seenAble = [...seen].filter((k) => ableIds.has(k));

  const reasons = REASONS
    .map((r) => {
      const hit = tagged.filter((t) => t.reason?.code === r.code).map((t) => t.camera);
      return hit.length === 0 ? null : {
        code: r.code,
        label: r.label,
        certain: r.certain,
        count: hit.length,
        // A setting can be switched back on; being offline cannot. Only the
        // first kind gets a link, or the panel offers a fix that fixes nothing.
        fixable: r.certain,
        // Named, not just counted: four is where a sentence stops being
        // readable, and the rest become "and N more".
        cameras: hit.slice(0, 4).map(refOf),
        more: Math.max(hit.length - 4, 0),
      };
    })
    .filter(Boolean);

  return {
    known: true,
    total: list.length,
    searched: able.length,
    seen: seenAble.length,
    silent: Math.max(able.length - seenAble.length, 0),
    blind: blindSet.size,
    offlineNow: reasons.find((r) => r.code === 'offline')?.count ?? 0,
    reasons,
    // A camera the person was seen at that is not in the list at all --
    // deleted, or outside this operator's scope. Counted, never dropped: the
    // sighting happened whatever the list says now, and a count that quietly
    // omitted it would contradict the bars drawn right below.
    unlisted: [...seen].filter((k) => !list.some((c) => String(c.id) === k)).length,
  };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The coverage as a headline plus detail, or null when there is nothing honest
 * to add.
 *
 * The headline is one line and always on screen. The detail sits behind an
 * info control, because the breakdown is what an operator reads when the
 * headline makes them ask a question -- not something to read past on every
 * search that went fine.
 *
 * `tone` is 'warn' only when some camera could not have answered at all. With
 * every camera able, a gap IS evidence, and a caveat there would throw away a
 * real finding.
 */
export function coverageNotice(cov) {
  if (!cov?.known || cov.total === 0) return null;
  // The bar for appearing at all, and it is deliberately high.
  //
  // A camera that could answer and saw nothing is the NORMAL case: a person at
  // three of nine cameras means six returned nothing, and nothing is wrong. An
  // earlier draft reported that, which put this line on screen after every
  // search -- and a notice that is always there is furniture. The operator
  // stops reading it, including on the one search where it says something.
  //
  // Offline-now does not qualify either. It describes this second, not the
  // window, so it says nothing about whether THIS result can be trusted, and
  // the AI feed already shows a camera that is down.
  //
  // What qualifies is a camera that could not have answered at all, and a
  // sighting on a camera no longer in the list. Both mean the result on screen
  // is not what it appears to be, which is the only thing worth interrupting
  // for. The rest is still in the panel, as context, for the operator who
  // opens it.
  if (cov.blind === 0 && cov.unlisted === 0) return null;

  const headline = `Seen at ${cov.seen} of ${plural(cov.searched, 'camera')} that could answer`;

  // The reason on the headline itself, so the common case needs no click. Only
  // when there is one kind of reason; past that the summary goes to the icon
  // rather than growing a sentence nobody reads to the end of.
  const certain = cov.reasons.filter((r) => r.certain);
  const only = certain.length === 1 ? certain[0] : null;
  const aside = only
    ? `${plural(only.count, 'camera')} with ${only.label}`
    : (cov.blind > 0 ? `${plural(cov.blind, 'camera')} could not answer` : null);

  // Structured rather than sentences, because the camera names in them are
  // links and a string cannot hold one. `lead` is read before the names,
  // `tail` after.
  const detail = [];
  if (cov.silent > 0) {
    // "Returned nothing", not "saw nothing": see the note at the top of this
    // file about what the page is entitled to claim.
    detail.push({
      key: 'silent',
      lead: `${plural(cov.silent, 'camera')} could answer and returned nothing for this search.`,
      cameras: [], more: 0, fixable: false, tail: null,
    });
  }
  for (const r of cov.reasons) {
    detail.push({
      key: r.code,
      lead: r.certain
        ? `${plural(r.count, 'camera')} with ${r.label}:`
        : `${plural(r.count, 'camera')} ${r.label}:`,
      cameras: r.cameras,
      more: r.more,
      fixable: r.fixable,
      tail: r.certain
        ? 'Nothing there could have been found.'
        : 'Whether it was up during the window is not something this page knows.',
    });
  }
  if (cov.unlisted > 0) {
    detail.push({
      key: 'unlisted',
      lead: `${plural(cov.unlisted, 'camera')} in the result is no longer in your camera list.`,
      cameras: [], more: 0, fixable: false, tail: null,
    });
  }

  return {
    tone: cov.blind > 0 ? 'warn' : 'plain',
    headline,
    aside,
    detail,
    // The sentence this whole module exists for. Only said when it is true.
    caveat: cov.blind > 0 ? 'A gap in those places is not an absence.' : null,
  };
}
