import { useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/core/ui/dialog';
import { Button } from '@/core/ui/button';
import { toneClass } from '@/core/ui/tone';

/**
 * The one confirm dialog for every destructive action in the app.
 *
 * Before this, "delete" was implemented three different ways in Camera Setup
 * alone — a bare `window.confirm()` in Sites, and two independently
 * copy-pasted dialog components in Devices and Cameras with near-identical
 * markup. A destructive action should look and behave the same everywhere,
 * so an operator's caution transfers from one page to the next instead of
 * resetting.
 *
 *   <ConfirmDialog
 *     open={confirming} onOpenChange={setConfirming}
 *     title="Delete camera"
 *     description={<>Delete <b>{camera.name}</b>? This stops its stream and cannot be undone.</>}
 *     confirmLabel="Delete"
 *     onConfirm={() => deleteCamera(camera.id)}
 *   />
 *
 * `onConfirm` may return a promise — the dialog shows a busy state on the
 * confirm button and stays open until it resolves, closing itself on
 * success. A thrown/rejected `onConfirm` leaves the dialog open with the
 * error message shown inline, so the operator doesn't lose their place.
 *
 * `alternative` is an OPTIONAL third button: `{ label, onSelect, title }`,
 * for the case where the destructive action has a reversible cousin that
 * does most of what the operator came for — deleting a restricted zone when
 * pausing it would do (ZoneSetup's delete confirm). It behaves exactly like
 * the confirm button, errors and busy state included, and it is the only
 * addition to this component: the destructive button keeps its words, its
 * colour and its place, because an escape hatch that demotes the action the
 * operator asked for is a dialog that argues with them.
 *
 * It sits between Cancel and the destructive button, and is `secondary`
 * rather than outline, so three buttons still read as one row with one
 * dangerous end rather than as two cancels.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  // Anything the question needs beyond a sentence -- a list of the things the
  // operator can act on, typically. Optional, and every existing caller passes
  // nothing, so a dialog without it is unchanged.
  children,
  confirmLabel = 'Delete',
  cancelLabel = 'Cancel',
  tone = 'danger',
  alternative = null,
  onConfirm,
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  /**
   * One runner for both buttons, so the alternative cannot grow its own idea
   * of what a failure looks like: busy while it runs, closed when it
   * resolves, and left open with the reason when it does not.
   */
  const run = (action) => async () => {
    setError(null);
    setBusy(true);
    try {
      await action?.();
      onOpenChange?.(false);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirm = run(onConfirm);

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!busy) onOpenChange?.(v); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${toneClass(tone, 'soft')}`}>
              <TriangleAlert className="h-5 w-5" strokeWidth={2} />
            </span>
            <div className="min-w-0 pt-0.5">
              <DialogTitle>{title}</DialogTitle>
              {description && <DialogDescription className="mt-1">{description}</DialogDescription>}
            </div>
          </div>
        </DialogHeader>

        {children}

        {error && (
          <p className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-small font-medium text-danger-ink">
            {error}
          </p>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange?.(false)} disabled={busy}>
            {cancelLabel}
          </Button>
          {alternative ? (
            <Button
              disabled={busy}
              onClick={run(alternative.onSelect)}
              title={alternative.title}
              type="button"
              variant="secondary"
            >
              {alternative.label}
            </Button>
          ) : null}
          <Button
            type="button"
            variant={tone === 'danger' ? 'destructive' : 'default'}
            onClick={handleConfirm}
            disabled={busy}
          >
            {busy ? 'Working…' : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default ConfirmDialog;
