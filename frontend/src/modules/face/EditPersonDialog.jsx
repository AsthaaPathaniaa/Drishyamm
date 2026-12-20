import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, Lock } from 'lucide-react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/core/ui/dialog';
import { Button } from '@/core/ui/button';
import { Input } from '@/core/ui/input';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/core/ui/select';
import { aiService } from '@/core/services/ai';
import PersonAvatar from './PersonAvatar';
import PersonPhotoStrip from './PersonPhotoStrip';
import {
  CATEGORIES, WATCH_LEVELS,
  categoryLabel, changedFields, hasChanges, noteRequired, saveOutcome, savedSomething,
  watchBadge,
} from './known-people';

/**
 * One enrolled person, opened for reading or for editing.
 *
 * Before this there was no way to change anybody. A person enrolled as a
 * student was stored with no category at all, a person who needed watching had
 * to be deleted and re-enrolled, and the only reason anyone was ever flagged
 * lived in somebody's head. The three things this dialog can change — the
 * category, the watch level, and the reason for that level — are the three
 * that an operator previously had to ask an engineer for.
 *
 * Everything the dialog DECIDES lives in known-people.js, which is pure and
 * tested: which fields to send, who may edit, and what a refused save means.
 * This file is the arrangement of it on screen.
 */

const fmtDate = (value) => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};

function Field({ label, hint, required, children }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label className="text-small font-semibold uppercase tracking-wider text-fg-muted">{label}</label>
        {required ? <span className="text-micro font-medium text-danger-ink">Required</span> : null}
      </div>
      {children}
      {hint ? <p className="text-micro text-fg-muted">{hint}</p> : null}
    </div>
  );
}

export default function EditPersonDialog({ person, open, onOpenChange, canEdit = false, onSaved }) {
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  // How many photos the strip currently shows. The person row carries a count
  // from the last list load, and adding or removing a photo inside this dialog
  // makes that count wrong while the dialog is still open -- "1 photo" under a
  // name with three thumbnails beneath it reads as a bug.
  const [photoCount, setPhotoCount] = useState(null);

  // Re-seeded every time a person is opened. Without this the form kept the
  // last person's half-typed reason, which on a watch level is somebody else's
  // accusation attached to the wrong name.
  useEffect(() => {
    if (!open || !person) return;
    setDraft({
      name: person.name,
      role: person.role || 'unknown',
      externalId: person.externalId || '',
      watchLevel: person.watchLevel || 'none',
      watchNote: person.watchNote || '',
    });
    setNotice(null);
    setBusy(false);
    setPhotoCount(null);
  }, [open, person]);

  const fields = useMemo(() => (person && draft ? changedFields(person, draft) : {}), [person, draft]);
  const dirty = hasChanges(fields);
  const needsNote = draft ? noteRequired(draft.watchLevel) : false;
  const noteMissing = needsNote && !String(draft?.watchNote || '').trim();
  const badge = watchBadge(draft?.watchLevel);

  if (!person) return null;

  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));

  const save = async () => {
    if (!dirty || noteMissing) return;
    setBusy(true);
    setNotice(null);
    try {
      await aiService.updatePerson(person.id, fields);
      onSaved?.({ kind: 'saved', message: `Saved changes to ${person.name}.` });
      onOpenChange?.(false);
    } catch (err) {
      const outcome = saveOutcome(err, Object.keys(fields));
      // A refused RENAME is the case that looks like a failure and is not:
      // everything except the name went through. Closing the dialog on it and
      // reloading the list is the honest thing to do — leaving it open with
      // the old name in the box suggests nothing saved.
      if (savedSomething(outcome)) {
        onSaved?.({ kind: 'partial', message: outcome.message });
        onOpenChange?.(false);
      } else {
        setNotice({ kind: 'error', message: outcome.message });
      }
    } finally {
      setBusy(false);
    }
  };

  const shown = photoCount ?? person.images;
  const photos = shown === 1 ? '1 photo' : `${shown} photos`;
  const added = fmtDate(person.addedAt);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{canEdit ? 'Edit person' : person.name}</DialogTitle>
          <DialogDescription>
            {canEdit
              ? 'Change the category, the watch level, or the reason for that level.'
              : 'You can see this person’s details. Changing them needs an administrator.'}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[60vh] space-y-5 overflow-y-auto px-1 py-1">

          {/* Who, with the photo — shown to every user, admin or not. */}
          <div className="flex items-center gap-4">
            <PersonAvatar personId={person.id} name={person.name} images={shown} size="h-16 w-16" eager />
            <div className="min-w-0 flex-1">
              <p className="truncate text-base font-semibold text-fg">{person.name}</p>
              <p className="mt-0.5 text-small text-fg-muted">
                {categoryLabel(person.role)}
                <span className="mx-1.5 text-fg-disabled">·</span>
                {photos}
                {added ? <><span className="mx-1.5 text-fg-disabled">·</span>Added {added}</> : null}
              </p>
              {badge ? (
                <span
                  className={`mt-1.5 inline-flex items-center rounded-full border px-2 py-0.5 text-micro font-semibold ${
                    badge.tone === 'warning'
                      ? 'border-warning-line bg-warning-soft text-warning-ink'
                      : 'border-danger-line bg-danger-soft text-danger-ink'
                  }`}
                >
                  {badge.label}
                </span>
              ) : null}
            </div>
          </div>

          {/* Every photo on file, not just the best one.
              This is where a bad photo gets removed. Until now the only way to
              be rid of one was to delete the person, which threw away their
              category, their watch level and the reason for it, their
              sightings and the date they were added -- so people lived with
              the bad photo instead, and a bad photo in the gallery is a face
              the cameras answer with this person's name for.

              Read-only for everybody else, deliberately: seeing WHICH faces
              are on file is how an operator tells a person the cameras cannot
              match from one they can. */}
          <PersonPhotoStrip
            personId={person.id}
            canEdit={canEdit}
            onCount={setPhotoCount}
            onChanged={() => {
              // The list behind this dialog counts photos per person, and it
              // has just become wrong. Told through the same callback as a
              // save, so the page re-reads the gallery rather than being
              // handed a number this dialog invented.
              onSaved?.({ kind: 'photos', message: null });
            }}
          />

          <Field
            label="Full name"
            hint={canEdit ? 'A name can be changed once a day, and renaming is not switched on yet.' : null}
          >
            <Input
              value={draft?.name ?? ''}
              onChange={(e) => set({ name: e.target.value })}
              disabled={!canEdit || busy}
              className="h-10"
            />
          </Field>

          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Category">
              <Select
                value={draft?.role ?? 'unknown'}
                onValueChange={(role) => set({ role })}
                disabled={!canEdit || busy}
              >
                <SelectTrigger className="h-10 text-small"><SelectValue /></SelectTrigger>
                <SelectContent position="popper" className="z-[260]">
                  {CATEGORIES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>

            <Field label="Employee ID">
              <Input
                value={draft?.externalId ?? ''}
                onChange={(e) => set({ externalId: e.target.value })}
                placeholder="optional"
                disabled={!canEdit || busy}
                className="h-10"
              />
            </Field>
          </div>

          <Field label="Watch level">
            <Select
              value={draft?.watchLevel ?? 'none'}
              onValueChange={(watchLevel) => set({ watchLevel })}
              disabled={!canEdit || busy}
            >
              <SelectTrigger className="h-10 text-small"><SelectValue /></SelectTrigger>
              <SelectContent position="popper" className="z-[260]">
                {WATCH_LEVELS.map((l) => <SelectItem key={l.value} value={l.value}>{l.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>

          {/* The reason is required the moment a level is set, and it is
              required BY THE SERVICE as well: a flagged person with no reason
              on file is a decision nobody can answer for later. */}
          {needsNote || String(draft?.watchNote || '') ? (
            <Field
              label="Reason"
              required={needsNote && canEdit}
              hint="Kept inside the system. It is never put in a push notification, an email or a printed report."
            >
              <textarea
                value={draft?.watchNote ?? ''}
                onChange={(e) => set({ watchNote: e.target.value })}
                rows={3}
                disabled={!canEdit || busy}
                placeholder="Why is this person on this list?"
                className="w-full resize-none rounded-md border border-line bg-surface px-3 py-2 text-small text-fg outline-none placeholder:text-fg-muted focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:opacity-60"
              />
            </Field>
          ) : null}

          {!canEdit ? (
            <p className="flex items-start gap-2 rounded-lg border border-line bg-surface-sunken px-3 py-2 text-small text-fg-muted">
              <Lock size={14} className="mt-0.5 shrink-0" />
              Only an administrator or manager can change a person.
            </p>
          ) : null}

          {noteMissing && canEdit ? (
            <p className="flex items-start gap-2 rounded-lg border border-warning-line bg-warning-soft px-3 py-2 text-small font-medium text-warning-ink">
              <Info size={14} className="mt-0.5 shrink-0" />
              Give a reason before putting someone on a watch list.
            </p>
          ) : null}

          {notice ? (
            <p
              role="alert"
              className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-small font-medium ${
                notice.kind === 'error'
                  ? 'border-danger-line bg-danger-soft text-danger-ink'
                  : 'border-success-line bg-success-soft text-success-ink'
              }`}
            >
              {notice.kind === 'error'
                ? <AlertCircle size={14} className="mt-0.5 shrink-0" />
                : <CheckCircle2 size={14} className="mt-0.5 shrink-0" />}
              {notice.message}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange?.(false)} disabled={busy}>
            {canEdit ? 'Cancel' : 'Close'}
          </Button>
          {canEdit ? (
            <Button onClick={save} disabled={!dirty || noteMissing || busy}>
              {busy ? 'Saving…' : 'Save changes'}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
