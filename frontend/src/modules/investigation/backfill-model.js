// "Analyse recordings" (I-1): which range is sent, and how a job reads back.
// Pure, so it is tested without a browser.

export const MAX_HOURS = 24;          // the longest range one run may cover
export const RECORDER_MAX_HOURS = 4;  // INVESTIGATE_NVR_MAX_HOURS: the recorder replays in about real time
export const DURATIONS = [0.5, 1, 2, 4];   // hours offered, ending at the end of the visible range

/**
 * The range to analyse: the last `hours` of the visible playback range, never
 * past now. Says when the visible range is longer than what is sent.
 * @returns {{ from: number, to: number, clipped: boolean } | null} null when nothing is in the past
 */
export function backfillRange(start, end, now, hours = MAX_HOURS) {
  const to = Math.min(Number(end), Number(now));
  const from = Number(start);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
  const maxMs = hours * 3600_000;
  if (to - from > maxMs) return { from: to - maxMs, to, clipped: true };
  return { from, to, clipped: false };
}

export const isActive = (job) => Boolean(job && ['checking', 'pulling', 'waiting', 'indexing'].includes(job.status));

export const mins = (s) => {
  if (s == null) return '';
  if (s >= 3600) return `${(s / 3600).toFixed(1).replace(/\.0$/, '')} h`;
  if (s >= 60) return `${Math.round(s / 60)} min`;
  return `${Math.round(s)} s`;
};

const peopleFound = (n) => `${n} ${n === 1 ? 'person or vehicle' : 'people and vehicles'} found`;

/** One line on where a job is, in words. */
export function jobLine(job) {
  if (!job) return '';
  const rec = job.from_recorder || {};
  switch (job.status) {
    case 'checking': return 'Checking what this server already has…';
    case 'waiting': return job.message || 'Waiting for the recorder to have a free session…';
    case 'pulling': return job.message
      || `Fetching from the recorder… ${mins(rec.pulled_s)} of ${mins(rec.planned_s)} (it replays in about real time)`;
    case 'indexing': return `Analysing… ${Math.round((job.progress || 0) * 100)}% · ${peopleFound(job.tracks || 0)}`;
    case 'ready': {
      const parts = [`Done: ${mins(job.footage_s)} of footage analysed, ${peopleFound(job.tracks || 0)}.`];
      if (rec.pulled_s) parts.push(`${mins(rec.pulled_s)} came from the recorder.`);
      if (rec.empty_s) parts.push(`The recorder had nothing for ${mins(rec.empty_s)}.`);
      if (job.skipped_live) parts.push(`${job.skipped_live} ${job.skipped_live === 1 ? 'stretch was' : 'stretches were'} already indexed live and skipped.`);
      return parts.join(' ');
    }
    case 'cancelled': return `Stopped. ${peopleFound(job.tracks || 0)} before stopping; they stay searchable.`;
    case 'failed': return `Failed: ${job.error || 'unknown error'}`;
    default: return job.status;
  }
}

/** The phase's own progress, 0..1, for the bar. */
export function phaseProgress(job) {
  if (!job) return 0;
  if (job.status === 'pulling' || job.status === 'waiting') {
    const r = job.from_recorder || {};
    return r.planned_s ? Math.min(1, (job.progress || 0)) : 0;
  }
  return job.progress || 0;
}
