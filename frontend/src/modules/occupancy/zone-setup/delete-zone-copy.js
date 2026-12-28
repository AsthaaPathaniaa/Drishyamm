/**
 * What the delete confirm says, and whether it offers a pause instead.
 *
 * THE DIALOG ASKED A QUESTION IT HAD NOT PRICED. "Delete this zone? Its
 * boundary, capacity and rules are removed" named three of the seven things
 * that go, and the three it named are the three an operator could redraw in a
 * minute. What it did not say is that the shape is deleted from EVERY camera
 * the zone spans, and that the row the intrusion engine reads is deleted with
 * it -- so the zone stops guarding, which is usually the whole of what the
 * operator wanted, and takes the half hour of configuration with it as a side
 * effect they did not ask for.
 *
 * That is why a pause is offered BESIDE delete, not in front of it:
 *
 *   - DELETE STAYS A REAL CHOICE. It keeps the destructive button, the same
 *     words and the same place in the footer. A dialog that argues with the
 *     person who opened it is a dialog they learn to click through, and the
 *     next one -- the one that mattered -- goes the same way.
 *   - The pause is an ALTERNATIVE, stated once, in a sentence of fact rather
 *     than advice: pausing stops the zone guarding and keeps all of it. There
 *     is no second prompt, no "are you sure", and no reordering of the
 *     buttons to make delete harder to reach.
 *
 * It is offered only where it would do something: on a saved zone that alarms
 * on entry and is not already paused (zone-pause.js `pauseApplies` says why a
 * counting area is not in that set).
 *
 * THE UNSAVED PATH IS UNTOUCHED, word for word. Nothing was created, so there
 * is no server row to delete, nothing is armed on any camera, and there is
 * nothing to pause -- a warning there would be a dialog inventing a cost to
 * sound careful.
 *
 * Pure, so the words can be read under `node --test` rather than by opening a
 * dialog: the sentences are the product here, and they are the thing most
 * likely to drift. Same reason room-messages.js and counting-left-on.js are
 * their own modules.
 */

/**
 * The cameras, as a phrase a sentence can use.
 *
 * COUNTED, not just listed. A zone drawn on four views is four boundaries and
 * the operator may be picturing one of them, so the number goes in front of
 * the names.
 */
export function camerasPhrase(names = []) {
  const cams = names.filter(Boolean);
  if (cams.length > 1) return `its ${cams.length} cameras (${cams.join(', ')})`;
  return cams.length === 1 ? cams[0] : 'its camera';
}

/**
 * @param target  what the page knows when the confirm opens:
 *                `{ name, unsaved, cameraNames, paused, canPause }`.
 *                `canPause` is pauseApplies() on the stored record -- asked
 *                there, not re-derived here, so the dialog cannot offer a
 *                pause the rail would not.
 */
export function deleteZoneCopy(target) {
  const cams = (target?.cameraNames || []).filter(Boolean);
  const where = camerasPhrase(cams);

  if (target?.unsaved) {
    return {
      verb: 'Discard',
      title: 'Discard unsaved zone',
      confirmLabel: 'Discard zone',
      offersPause: false,
      sentences: [
        'It has never been saved, so nothing is armed on any camera \u2014 but the boundary '
        + `drawn on ${where} is lost, and so is anything typed against it.`,
      ],
    };
  }

  const guard = Boolean(target?.canPause);
  const paused = Boolean(target?.paused);
  const offersPause = guard && !paused;

  return {
    verb: 'Delete',
    title: 'Delete zone',
    confirmLabel: 'Delete zone',
    offersPause,
    sentences: [
      // WHAT IT IS DOING RIGHT NOW, first. A guard zone and a counting area
      // are deleted the same way and lose the same things, but only one of
      // them is watching a room while the dialog is open.
      guard
        ? (paused
          ? 'It is paused, so nothing is guarding right now.'
          : 'It is guarding now.')
        : null,
      // THE PRICE, in the order an operator would miss it: the drawing, the
      // numbers, the rules, and the fact that it is gone from the server too
      // -- which is the part that cannot be redone from this screen.
      'Everything it holds goes with it: the shape drawn on '
      + `${where}, the limit on how many people may be inside, who is allowed in, how long `
      + 'somebody may stand there before it alarms, and the hours it is armed \u2014 from this '
      + 'browser and from the server.',
      cams.length > 1
        ? 'The cameras keep counting and are not removed \u2014 only this zone is.'
        : 'The camera keeps counting and is not removed \u2014 only this zone is.',
      // Said once, as a fact. Not "are you sure", and not a question.
      offersPause ? 'Pausing stops it guarding and keeps all of that.' : null,
    ].filter(Boolean),
  };
}
