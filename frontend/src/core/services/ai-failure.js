/**
 * What a failed AI call means to the person reading the page.
 *
 * Every AI page used to collapse all failures into one sentence — "AI search
 * service is not reachable right now. Retrying every 5s." An operator told
 * that waits for the service to come back. But the service answers 403 when it
 * is perfectly healthy and this organisation simply does not have the feature
 * switched on, and 401 when the login behind the request has expired: neither
 * is waited out, and no amount of retrying clears either. Reading one as the
 * other costs a support call and an afternoon.
 *
 * So the failure is sorted into what the reader can do about it:
 *
 *   aborted      a newer request replaced this one. Not a failure; say nothing.
 *   access       the service answered, and refused this account (401 / 403).
 *                Retrying changes nothing — an administrator switches the
 *                feature on, or the operator signs in again.
 *   unreachable  nothing usable answered: no response at all (the browser
 *                could not connect), or the gateway could not reach the AI
 *                (502/503/504). Retrying is exactly the right thing, and the
 *                pages keep polling.
 *   failed       the service answered and refused the REQUEST — a person that
 *                is not there (404), a parameter it would not take (422).
 *                Neither waiting nor an administrator helps; the message from
 *                the server is the useful part.
 *
 * Pure, with no imports, so it runs under `node --test`.
 */

export const FAILURE = {
  ABORTED: 'aborted',
  ACCESS: 'access',
  UNREACHABLE: 'unreachable',
  FAILED: 'failed',
};

/**
 * What an operator is told when the AI refuses their account. Deliberately
 * about ACCESS and not about the service: this is the one failure the page
 * must not describe as an outage.
 */
export const NO_ACCESS_MESSAGE = 'You do not have access to this';

/**
 * A request that was replaced, not one that failed.
 *
 * axios rejects a cancelled request with a CanceledError, while a bare
 * `fetch` rejects with a DOMException named AbortError. Both pages were
 * written against fetch and tested only `err.name === 'AbortError'`, so
 * moving them onto axios would have turned every debounce keystroke and
 * every unmount into a visible error banner.
 */
export function isAborted(err) {
  if (!err) return false;
  return err.name === 'AbortError'
    || err.name === 'CanceledError'
    || err.code === 'ERR_CANCELED'
    || err.__CANCEL__ === true;
}

/**
 * The HTTP status behind an error, or null when nothing answered.
 *
 * `Number(null)` is 0 and 0 is finite, so the absent case is checked for
 * itself: coerced, "nothing answered" would arrive as status 0 and fall
 * through every status branch below into the wrong message.
 */
export function statusOf(err) {
  const status = err?.response?.status ?? err?.status;
  if (status === undefined || status === null || status === '') return null;
  return Number.isFinite(Number(status)) ? Number(status) : null;
}

/**
 * Sort a rejected AI call into one of FAILURE's kinds and the sentence that
 * goes with it.
 *
 * @param err          the rejection from services/ai.js
 * @param unreachable  the page's own wording for an outage — it is the one
 *                     message that differs per page ("AI search service…" vs
 *                     "Journey service…"), so the caller supplies it rather
 *                     than this file inventing a generic one.
 */
export function aiFailure(err, unreachable = 'The AI service is not reachable right now.') {
  if (isAborted(err)) return { kind: FAILURE.ABORTED, message: '' };

  const status = statusOf(err);
  if (status === 401 || status === 403) {
    return { kind: FAILURE.ACCESS, message: NO_ACCESS_MESSAGE, status };
  }
  // No status at all means the request never got an answer — DNS, a refused
  // connection, a dropped network. 502/503/504 mean our own gateway got no
  // usable answer from the AI, which is the same thing one hop further in.
  if (status === null || status === 502 || status === 503 || status === 504) {
    return { kind: FAILURE.UNREACHABLE, message: unreachable, status };
  }
  // The server's own words, when it gave any. `message` from axios would be
  // "Request failed with status code 404", which tells the operator nothing.
  const detail = err?.response?.data?.message || err?.response?.data?.detail;
  return {
    kind: FAILURE.FAILED,
    message: typeof detail === 'string' && detail ? detail : 'That request was refused.',
    status,
  };
}
