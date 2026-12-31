import api from '@/core/services/api';

/**
 * The vehicle watchlist — the plates an ANPR read is compared against.
 *
 * Until this existed the ANPR screen read its rows from a fixture file, so a
 * plate "added" on screen was never stored and a plate driving past a camera
 * could not be matched against anything. A blacklisted PERSON already alerted;
 * a blacklisted vehicle could not.
 *
 * The API normalises the plate on write, so "MH 12 AB 1234", "mh12ab1234" and
 * "MH-12-AB-1234" are one row. The browser does NOT normalise before sending:
 * one definition of what a plate is, on the server, where the comparison also
 * happens — two would be how the screen comes to show a plate the matcher
 * cannot find.
 */
export const vehicleWatchlistService = {
  /** The account's whole list, newest first. Optional { watchLevel, q }. */
  list: (params = {}) =>
    api.get('/vehicle-watchlist', { params }).then((r) => r.data.data),

  /** { plate, watchLevel, reason, ownerNote? } → the stored row. */
  create: (entry) =>
    api.post('/vehicle-watchlist', entry).then((r) => r.data.data),

  update: (id, fields) =>
    api.patch(`/vehicle-watchlist/${id}`, fields).then((r) => r.data.data),

  remove: (id) =>
    api.delete(`/vehicle-watchlist/${id}`).then((r) => r.data.data),
};

/**
 * The four levels, and what each one tells the person at the gate to DO.
 *
 * The words are the API's (`watchLevel`), spelled for a screen here and only
 * here. The old screen filed vehicles under "Criminal", "Warrant", "Traffic"
 * and "Police Interest", which described why a plate was listed rather than
 * how to react to it — and only one of the four is a value the backend holds.
 */
export const VEHICLE_WATCH_LEVELS = [
  { id: 'blacklist', label: 'Blacklisted', tone: 'danger', risk: 'Critical' },
  { id: 'stolen', label: 'Stolen', tone: 'danger', risk: 'Critical' },
  { id: 'vip', label: 'VIP', tone: 'violet', risk: 'Normal' },
  { id: 'police_interest', label: 'Police Interest', tone: 'info', risk: 'High' },
];

export const vehicleWatchLevel = (id) =>
  VEHICLE_WATCH_LEVELS.find((l) => l.id === id) || VEHICLE_WATCH_LEVELS[0];
