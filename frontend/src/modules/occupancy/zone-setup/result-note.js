/**
 * What the note under Zone Setup's save button says, and in which colour.
 *
 * Pure and on its own, because the ORDER of these cases is the whole decision
 * and it is not obvious: a save can land on the server, be reported as
 * successful, and still not be in force. Reading that order off four chained
 * `||`s inside a component is how the quiet case gets lost the next time
 * somebody adds a fifth.
 *
 * No imports, so it runs under `node --test`; the JSX around it cannot.
 */

/**
 * The note for the last save, as `{ text, tone }` -- or `{ text: null }` when
 * there is nothing to say.
 *
 * Precedence, most serious first:
 *
 *   error        something did not save. Outranks everything: an operator
 *                whose work was refused must not read "Saved" in any form.
 *   notArmedYet  the zone IS saved and is not guarding yet, because the
 *                intrusion pipeline cannot refresh its armed-zone list. Ranks
 *                over the cheerful default precisely because it looks like
 *                success: the row landed, so without this the operator gets a
 *                green tick for a zone that is watching nothing. Its sentence
 *                opens with "Saved, but", so it reads as the whole message.
 *   message      anything else the caller wants said verbatim.
 *   savedText    the clean save. A zone and a gate land in different places,
 *                so the caller supplies the wording.
 *
 * With no result at all, `flash` is whatever the page was already showing.
 *
 * `tone` is 'warn' for the first two and 'ok' for the rest -- amber for
 * anything that asks the operator to do or to wait for something, green only
 * when the save is complete AND in force.
 */
export function resultNote({ result, flash = null, savedText = null } = {}) {
  if (!result) return { text: flash || null, tone: 'ok' };

  const text = result.error || result.notArmedYet || result.message || savedText || null;
  const tone = result.error || result.notArmedYet ? 'warn' : 'ok';
  return { text, tone };
}

export default resultNote;
