/**
 * Which rung of the live ladder gets which stream.
 *
 * The ladder is: the live relay (sub-stream first, main revealed when main's
 * own picture advances) -> WebRTC -> HLS. Each hand-off is one-way, so the two
 * engines cannot thrash against each other.
 *
 * Pure, so it runs under `node --test`: the rule below is one expression and
 * it was wrong for a year, which is the combination a test exists for.
 */

/**
 * What quality the HLS rung should be mounted with.
 *
 * THE DEFECT. The backend starts a camera's sub path only for `quality` 'low'
 * or 'auto' (stream.service.js). A surface asking for 'high' -- both zone
 * editors, and anything else that wants the main stream -- therefore gets no
 * `hlsSubUrl`, so no master playlist, so the HLS rung has NO bitrate
 * adaptation. That is the opposite of what a last resort should be: the rung
 * reached only because the link or the camera already failed is the one rung
 * that cannot drop its bitrate.
 *
 * So when the one-way hand-off to HLS fires, the HLS player is mounted at
 * 'auto' instead: it gets the master playlist and can switch between the main
 * and sub variants on measured bandwidth.
 *
 * Passing 'auto' from the start is NOT the answer. `wantMain` in RelayPlayer is
 * `quality === 'high'`, so the relay would play the sub-stream and never reveal
 * main -- a zone would be drawn and watched on a rough picture for ever. The
 * change belongs here, at the moment the ladder gives up on the relay.
 *
 * @param {string} quality  what the surface asked for
 * @param {boolean} fellBack  we are on HLS because a faster rung gave up
 * @returns {string} the quality to mount HLSPlayer with
 */
export function hlsRungQuality(quality, fellBack) {
  return fellBack && quality === 'high' ? 'auto' : quality;
}
