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
 *   error      something did not save. Outranks everything: an operator whose
 *              work was refused must not read "Saved" in any form.
 *   notices    the save LANDED and is not fully in force. Today that is only
 *              "saved, but not guarding yet", when the intrusion pipeline
 *              cannot refresh its armed-zone list. It ranks over the cheerful
 *              default precisely because it looks like success: the row
 *              landed, so without this the operator gets a green tick for a
 *              zone that is watching nothing. The sentences open with "Saved,
 *              but", so they read as the whole message rather than a footnote.
 *   message    anything else the caller wants said verbatim.
 *   savedText  the clean save. A zone and a gate land in different places, so
 *              the caller supplies the wording.
 *
 * With no result at all, `flash` is whatever the page was already showing.
 *
 * Joined with a space, the way ZoneSetup already joins an error with what the
 * detector dialog carried -- one note under one button, not a stack.
 *
 * `tone` is 'warn' for the first two and 'ok' for the rest. Notices are amber
 * HERE, though the AI drawer shows its own in info-blue, and the difference is
 * the point: those report something the server already DID, while a zone's
 * notice reports something not yet true. Green belongs only to a save that is
 * complete and in force.
 */
export function resultNote({ result, flash = null, savedText = null } = {}) {
  if (!result) return { text: flash || null, tone: 'ok' };

  const notices = (Array.isArray(result.notices) ? result.notices : [])
    .filter(Boolean).join(' ') || null;
  const text = result.error || notices || result.message || savedText || null;
  const tone = result.error || notices ? 'warn' : 'ok';
  return { text, tone };
}

export default resultNote;
