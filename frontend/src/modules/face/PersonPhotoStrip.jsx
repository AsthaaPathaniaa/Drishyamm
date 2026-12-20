import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Plus, Trash2, Upload } from 'lucide-react';
import { Button } from '@/core/ui/button';
import { ConfirmDialog } from '@/core/ui/confirm-dialog';
import { aiService } from '@/core/services/ai';
import { forgetPerson } from './person-photo-cache';
import {
  MAX_PHOTOS, PHOTO_HINT, addPhotos, addPhotosOutcome, canRemovePhoto,
} from './photo-set';

/**
 * Every photo on file for one person, with the two things an administrator
 * needs to do to them: add another, and take a bad one out.
 *
 * Before this the edit screen showed ONE photo -- the best one -- and there was
 * no way to see the others or to remove any of them. A wrong photo could only
 * be got rid of by deleting the person, which threw away their category, their
 * watch level and the reason for it, their sightings and the date they were
 * added, and then needed every good photo uploaded again. People live with a
 * bad photo instead, and a bad photo in the gallery is a face the cameras will
 * answer with somebody's name for.
 *
 * THE LAST PHOTO CANNOT BE REMOVED, and the button is not offered for it. A
 * person with no photos stays in the list, stays in the reports and stays in
 * attendance, and is never recognised again -- an outcome nobody asks for on
 * purpose. The server refuses it too (409 LAST_PHOTO); this is so an operator
 * is not shown an action that is always refused.
 *
 * Non-administrators get the strip read-only. Seeing which faces are on file
 * is how they tell a person the cameras cannot match from one they can.
 */

/** One stored photo, fetched as a Blob because an <img> cannot send a header. */
function PhotoTile({ personId, photo, canRemove, onRemove, busy }) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    let made = null;
    aiService
      .personPhotoById(personId, photo.id)
      .then((blob) => {
        if (!live || !blob || blob.size === 0) { setFailed(true); return; }
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      // A row whose object has expired with its bucket answers 404. That is an
      // ordinary answer and not a failure: the photo is still enrolled and
      // still matched, there is simply no picture of it left to show.
      .catch(() => { if (live) setFailed(true); });
    return () => {
      live = false;
      // Owned by this tile, unlike the avatar's cached URL: this one is drawn
      // in one place, so revoking it on unmount blanks nothing else.
      if (made) URL.revokeObjectURL(made);
    };
  }, [personId, photo.id]);

  return (
    <div className="group relative aspect-square overflow-hidden rounded-md border border-line bg-surface-muted/30">
      {url ? (
        <img src={url} alt="" className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full items-center justify-center px-1 text-center text-micro text-fg-muted">
          {failed ? 'Image expired' : '…'}
        </div>
      )}
      {canRemove ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => onRemove(photo)}
          className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white opacity-0 transition hover:bg-danger focus-visible:opacity-100 group-hover:opacity-100 disabled:opacity-40"
          title="Remove this photo"
          aria-label="Remove this photo"
        >
          <Trash2 size={12} />
        </button>
      ) : null}
    </div>
  );
}

export default function PersonPhotoStrip({ personId, canEdit = false, onChanged, onCount }) {
  // null = still loading, [] = loaded and genuinely empty. The two are NOT the
  // same thing, and neither is `failed`: "no photos on file -- the cameras
  // cannot recognise this person" is an alarming sentence, and saying it
  // because the LIST could not be read would send an operator to re-enrol
  // somebody whose gallery is perfectly intact.
  const [photos, setPhotos] = useState(null);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(null);
  // A photo the server says may not be this person. Holds the file so "add
  // anyway" can re-send the very same bytes rather than ask for it again.
  const [mismatch, setMismatch] = useState(null);
  const fileRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const data = await aiService.personPhotos(personId);
      const list = Array.isArray(data?.photos) ? data.photos : [];
      setPhotos(list);
      setFailed(false);
      // The row behind this dialog carries a photo count from the last list
      // load, and it is the one on the header right above this strip. Left
      // alone it reads "3 photos" over a strip showing one, which looks like a
      // bug in whichever of the two the operator decides to believe.
      onCount?.(list.length);
    } catch (err) {
      setPhotos([]);
      setFailed(true);
      setNotice({ kind: 'error', message: addPhotosOutcome(err, 'Could not load this person’s photos.').message });
    }
  }, [personId, onCount]);

  useEffect(() => { setPhotos(null); setFailed(false); setNotice(null); load(); }, [load]);

  const total = photos?.length ?? 0;

  const sendOne = async (file, { confirmDifferent = false } = {}) => {
    setBusy(true);
    setNotice(null);
    try {
      await aiService.addPersonPhoto(personId, file, { confirmDifferent });
      // The avatar beside the name caches the BEST photo, and a sharper new
      // one can become it. Forgetting it is what makes the circle agree with
      // the strip without a page reload.
      await forgetPerson(personId);
      await load();
      setNotice({ kind: 'success', message: `Added ${file.name || 'the photo'}.` });
      onChanged?.();
    } catch (err) {
      const outcome = addPhotosOutcome(err, 'This photo could not be added.');
      if (outcome.kind === 'different-person') {
        setMismatch({ file, ...outcome });
        return;
      }
      setNotice({ kind: 'error', message: outcome.message });
    } finally {
      setBusy(false);
    }
  };

  /**
   * Picked files, one request each.
   *
   * One at a time and not as a batch, because the route that adds to an
   * existing person judges each photo against the gallery that is ALREADY
   * there -- so each has its own verdict, and a refusal on the third must not
   * undo the two that went in.
   */
  const onPick = async (list) => {
    const room = Math.max(0, MAX_PHOTOS - total);
    const { photos: picked, rejected } = addPhotos([], list, { max: room });
    if (fileRef.current) fileRef.current.value = '';
    if (rejected.length) setNotice({ kind: 'error', message: rejected[0].message });
    for (const entry of picked) {
      // eslint-disable-next-line no-await-in-loop
      await sendOne(entry.file);
    }
  };

  const remove = async (photo) => {
    setBusy(true);
    setNotice(null);
    try {
      await aiService.deletePersonPhoto(personId, photo.id);
      await forgetPerson(personId);
      await load();
      setNotice({ kind: 'success', message: 'Photo removed. The cameras stop matching it within a minute.' });
      onChanged?.();
    } catch (err) {
      const outcome = addPhotosOutcome(err, 'Could not remove this photo.');
      setNotice({
        kind: 'error',
        message: outcome.kind === 'last-photo'
          ? 'This is the only photo on file. Remove the person instead, or add another photo first.'
          : outcome.message,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <label className="text-small font-semibold uppercase tracking-wider text-fg-muted">
          Photos on file
        </label>
        <span className="text-micro text-fg-muted">
          {photos === null || failed ? '…' : `${total}/${MAX_PHOTOS}`}
        </span>
      </div>

      {photos === null ? (
        <p className="text-small text-fg-muted">Loading photos…</p>
      ) : failed ? (
        <p className="flex items-start gap-2 rounded-lg border border-line bg-surface-sunken px-3 py-2 text-small text-fg-muted">
          <AlertCircle size={14} className="mt-0.5 shrink-0" />
          The photo list could not be loaded. This says nothing about what is on file —
          close and reopen to try again.
        </p>
      ) : total === 0 ? (
        <p className="flex items-start gap-2 rounded-lg border border-warning-line bg-warning-soft px-3 py-2 text-small font-medium text-warning-ink">
          <AlertCircle size={14} className="mt-0.5 shrink-0" />
          No photos on file — the cameras cannot recognise this person.
        </p>
      ) : (
        <div className="grid grid-cols-5 gap-2">
          {photos.map((photo) => (
            <PhotoTile
              key={photo.id}
              personId={personId}
              photo={photo}
              busy={busy}
              canRemove={canRemovePhoto({ canEdit, total })}
              onRemove={setConfirmRemove}
            />
          ))}
        </div>
      )}

      {canEdit ? (
        <>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => onPick(e.target.files)}
          />
          <div className="flex items-center justify-between gap-2">
            <p className="text-micro text-fg-muted">{PHOTO_HINT}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || failed || total >= MAX_PHOTOS}
              onClick={() => fileRef.current?.click()}
              className="gap-1.5"
            >
              {busy ? <Upload size={13} /> : <Plus size={13} />}
              {busy ? 'Adding…' : 'Add photo'}
            </Button>
          </div>
          {/* Said where the button is, not in a tooltip: an operator who cannot
              remove the only photo needs to know why the bin is missing. */}
          {total === 1 && !failed ? (
            <p className="text-micro text-fg-muted">
              The only photo cannot be removed — add another first, or remove the person.
            </p>
          ) : null}
        </>
      ) : null}

      {notice ? (
        <p
          role="alert"
          className={`rounded-lg border px-3 py-2 text-small font-medium ${
            notice.kind === 'error'
              ? 'border-danger-line bg-danger-soft text-danger-ink'
              : 'border-success-line bg-success-soft text-success-ink'
          }`}
        >
          {notice.message}
        </p>
      ) : null}

      <ConfirmDialog
        open={!!confirmRemove}
        onOpenChange={(o) => { if (!o) setConfirmRemove(null); }}
        title="Remove this photo"
        description="The person stays. Only this photo, and the face the cameras match from it, are removed."
        confirmLabel="Remove this photo"
        onConfirm={() => remove(confirmRemove)}
      />

      {/* The same question the add form asks, for the same reason: the service
          can measure how far apart two faces are, but only a person can say
          whether this is the same human in different light. */}
      <ConfirmDialog
        open={!!mismatch}
        onOpenChange={(o) => { if (!o) { setMismatch(null); setBusy(false); } }}
        title="This may be a different person"
        description="Add anyway?"
        tone="warning"
        confirmLabel="Yes, add anyway"
        cancelLabel="Go back and check"
        onConfirm={() => {
          const pending = mismatch;
          setMismatch(null);
          return sendOne(pending.file, { confirmDifferent: true });
        }}
      >
        {mismatch?.similarity != null ? (
          <p className="rounded-lg border border-line bg-surface-muted/30 px-4 py-3 text-center">
            <span className="block text-xl font-semibold tabular-nums text-fg">
              {Math.round(mismatch.similarity * 100)}% alike
            </span>
            {mismatch.threshold != null ? (
              <span className="mt-0.5 block text-small text-fg-muted">
                {Math.round(mismatch.threshold * 100)}% or more is treated as the same person
              </span>
            ) : null}
          </p>
        ) : null}
        <p className="text-small text-fg-muted">
          Adding somebody else’s face here makes the cameras answer with this person’s
          name when they see that other face.
        </p>
      </ConfirmDialog>
    </div>
  );
}
