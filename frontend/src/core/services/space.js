/**
 * space.js — REST client for areas (rooms), the unit occupancy is counted in.
 *
 * `spaces` server-side, "areas" on screen. The table is named for the
 * occupancy feature it was built for; an operator placing cameras is describing
 * a reception or a loading bay, and calling that a space asks them to learn a
 * word to do the thing. The word changes at this boundary and nowhere deeper,
 * so no migration and no endpoint is renamed to follow the copy.
 *
 * Every call answers `{ success, data }`; these return `data` directly, as the
 * other services here do.
 */

import api from '@/core/services/api';

export const spaceService = {
  list() { return api.get('/spaces').then((r) => r.data?.data ?? []); },

  /**
   * This tenant's cameras that are in no area at all — the editor's picker.
   *
   * A camera in no area is counted on its own, which is correct for a camera
   * nothing overlaps, so an empty answer here is a finished estate rather than
   * a problem to report.
   */
  unassignedCameras() { return api.get('/spaces/unassigned').then((r) => r.data?.data ?? []); },

  live() { return api.get('/spaces/live').then((r) => r.data?.data ?? []); },

  create(payload) { return api.post('/spaces', payload).then((r) => r.data?.data); },

  /**
   * Membership is REPLACED, not patched: `cameras` is the whole set, which is
   * what the controller expects ("the editor sends the full set" — it destroys
   * the rows and re-adds them). So a caller must send every camera it wants to
   * keep, including the ones it did not change. Sending a partial set silently
   * removes the rest from the area.
   */
  update(id, patch) { return api.put(`/spaces/${id}`, patch).then((r) => r.data?.data); },

  remove(id) { return api.delete(`/spaces/${id}`).then((r) => r.data); },
};

export default spaceService;
