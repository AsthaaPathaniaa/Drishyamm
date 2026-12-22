// "Analyse recordings" (I-1) on playback: indexes the last part of the visible
// range of a camera, so people and vehicles in it can be found by Smart
// Search, Click to track and Smart Skim, like a camera indexed live. Uses this
// server's recordings and fetches the rest from the camera's NVR, one session
// at a time, giving way to anyone watching recordings (backend nvrIndex).
import { useEffect, useState } from 'react';
import { Loader2, ScanSearch, Square } from 'lucide-react';

import { Button } from '@/core/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/core/ui/dialog';
import { backfillService } from '@/core/services/investigate';
import { DURATIONS, backfillRange, isActive, jobLine, mins, phaseProgress } from './backfill-model';

const fmt = (ms) => new Date(ms).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const errText = (e) => e?.response?.data?.message || e?.message || 'Something went wrong';

/** @param {{ open, onOpenChange, camera: { monitorId, name }, from: number, to: number, onIndexed?: () => void }} props */
export default function BackfillDialog({ open, onOpenChange, camera, from, to, onIndexed }) {
  const [job, setJob] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [hours, setHours] = useState(1);
  const range = backfillRange(from, to, Date.now(), hours);

  // A job already running on this camera (started earlier, or from another tab) is shown instead of a new one.
  useEffect(() => {
    if (!open || !camera) return undefined;
    let live = true;
    setJob(null);
    setError(null);
    backfillService.list(camera.monitorId)
      .then((jobs) => { if (live) setJob(jobs.find(isActive) || null); })
      .catch(() => {});
    return () => { live = false; };
  }, [open, camera]);

  // Poll while the job runs; stops by itself when it ends (activeId turns null).
  const activeId = isActive(job) ? job.job_id : null;
  useEffect(() => {
    if (!activeId) return undefined;
    const t = setInterval(() => {
      backfillService.status(activeId).then((j) => {
        setJob(j);
        if (j.status === 'ready' || j.status === 'cancelled') onIndexed?.();
      }).catch(() => {});
    }, 2000);
    return () => clearInterval(t);
  }, [activeId, onIndexed]);

  const start = async () => {
    if (!range) return;
    setBusy(true);
    setError(null);
    try {
      setJob(await backfillService.start({
        monitorId: camera.monitorId, from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString(),
      }));
    } catch (e) {
      if (e?.response?.status === 409 && e.response.data?.job) setJob(e.response.data.job);
      else setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    try { setJob(await backfillService.cancel(job.job_id)); } catch (e) { setError(errText(e)); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><ScanSearch className="h-5 w-5 text-brand" /> Analyse recordings · {camera?.name}</DialogTitle>
          <DialogDescription>
            Finds the people and vehicles in this camera&apos;s past footage so Smart Search, Click to track and Play only activity work
            here too. Uses the recordings on this server and fetches the rest from the camera&apos;s recorder (NVR), giving way to anyone
            watching its recordings. Stretches already indexed live are skipped.
          </DialogDescription>
        </DialogHeader>

        {job ? (
          <div className="space-y-3">
            <p className="text-small text-fg-muted">{fmt(Date.parse(job.since))} to {fmt(Date.parse(job.until))}</p>
            <p className="flex items-center gap-2 text-small">
              {isActive(job) ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-brand" /> : null}
              <span className={job.status === 'failed' ? 'text-danger' : ''}>{jobLine(job)}</span>
            </p>
            {isActive(job) ? (
              <div className="h-1.5 overflow-hidden rounded-full bg-surface-sunken">
                <div className="h-full bg-brand transition-all" style={{ width: `${Math.round(phaseProgress(job) * 100)}%` }} />
              </div>
            ) : null}
            <div className="flex justify-end gap-2">
              {isActive(job) ? (
                <Button variant="outline" size="sm" onClick={stop}><Square className="mr-1.5 h-3.5 w-3.5" /> Stop</Button>
              ) : (
                <Button variant="outline" size="sm" onClick={() => setJob(null)}>Analyse again</Button>
              )}
            </div>
          </div>
        ) : range ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5 text-small">
              <span className="text-fg-muted">Analyse the last</span>
              {DURATIONS.map((h) => (
                <button key={h} type="button" onClick={() => setHours(h)}
                  className={`rounded-md border px-2 py-0.5 ${hours === h ? 'border-brand bg-brand/10 font-semibold text-fg' : 'border-border text-fg-muted'}`}>
                  {mins(h * 3600)}
                </button>
              ))}
              <span className="text-fg-muted">of this range</span>
            </div>
            <p className="text-small">
              <b>{fmt(range.from)}</b> to <b>{fmt(range.to)}</b>
            </p>
            <p className="text-small text-fg-muted">
              Footage not on this server is fetched from the recorder in about real time, so an hour takes roughly an hour, then it is
              analysed. Runs in the background; you can close this window and come back to it.
            </p>
            <div className="flex justify-end">
              <Button size="sm" onClick={start} disabled={busy}>
                {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <ScanSearch className="mr-1.5 h-4 w-4" />} Analyse
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-small text-fg-muted">Nothing to analyse: this range hasn&apos;t happened yet.</p>
        )}
        {error ? <p className="text-small text-danger">{error}</p> : null}
      </DialogContent>
    </Dialog>
  );
}
