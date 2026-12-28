// The stay level of the results panel: the frames behind one stay.
//
// The body only -- the Sheet itself belongs to DayPanel, which hosts this and
// the day level in ONE panel. It used to open its own Sheet on top of the
// day's, and two stacked dialogs is how an operator ends up pressing Escape
// twice, or closing the wrong one and losing the day they were reading.
//
// The filmstrip is sampled, not complete: first frame, last frame, and the
// best-matching frame of each ten-minute slice (see sampleFilmstrip). A stay of
// two hours is about a dozen frames instead of a thousand, and the first and
// last are always among them because they are the evidence of when the stay
// began and ended.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Camera as CameraIcon, MapPin, PauseCircle, PlayCircle } from 'lucide-react';

import { SheetDescription, SheetTitle } from '@/core/ui/sheet';
import { needsSiteNote, sampleFilmstrip, saveDelaySec, stayLabel } from './presence-model';
import { NO_SITE_SET } from '../camera-ref';
import { formatTime, secondsToHuman, shortDay, shortTime } from '../time-format';


function Frame({ record, src, label, onZoom }) {
  const [failed, setFailed] = useState(false);
  const pct = Math.round((record.similarity || 0) * 100);
  return (
    <figure className="w-28 shrink-0">
      <div className="relative aspect-[3/4] overflow-hidden rounded-lg border border-line bg-slate-900">
        {src && !failed ? (
          <img
            src={src}
            alt={`Frame at ${shortTime(record.occurred_at)}`}
            loading="lazy"
            onError={() => setFailed(true)}
            onClick={() => onZoom(src)}
            className="h-full w-full cursor-zoom-in object-cover"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-fg-muted">
            <CameraIcon size={18} />
          </div>
        )}
        {label && (
          <span className="absolute left-1 top-1 rounded bg-black/70 px-1.5 py-0.5 text-micro font-bold uppercase tracking-wide text-white">
            {label}
          </span>
        )}
      </div>
      <figcaption className="mt-1 text-center text-micro tabular-nums text-fg-muted">
        {shortTime(record.occurred_at)} · {pct}%
      </figcaption>
    </figure>
  );
}

export default function StayPanel({ block, resolveFrame, resolveCover, onPlayClip, stitching }) {
  const [zoom, setZoom] = useState(null);
  if (!block) return null;

  const frames = sampleFilmstrip(block.records);
  const lastIndex = frames.length - 1;

  return (
    <>
        <header className="border-b border-line bg-surface-sunken/70 px-5 py-4">
          <SheetTitle className="flex items-center gap-2 text-fg">
            <CameraIcon size={16} className="flex-none text-brand" /> {stayLabel(block)}
          </SheetTitle>
          <SheetDescription className="mt-1">
            {shortDay(block.startMs)} ·{' '}
            {block.durationSec > 0
              ? `${shortTime(new Date(block.startMs).toISOString())} → ${shortTime(new Date(block.endMs).toISOString())} · ${secondsToHuman(block.durationSec)}`
              : `${shortTime(new Date(block.startMs).toISOString())} · a single frame`}
          </SheetDescription>
          {saveDelaySec(block) != null && (
            // The drawer has room to say why two times are shown, where the row
            // only has room to show them.
            <p className="mt-2 rounded-md border border-warning-line bg-warning-soft px-2.5 py-1.5 text-caption text-warning-ink">
              captured {shortTime(new Date(block.startMs).toISOString())} ·
              {' '}appeared {shortTime(new Date(block.savedAtMs).toISOString())} — the index was
              {' '}{secondsToHuman(saveDelaySec(block))} behind the camera, so a search run in
              {' '}between would not have found this appearance.
            </p>
          )}
          {needsSiteNote(block) && (
            // Said here and nowhere else in this screen -- see needsSiteNote.
            // It LINKS, because a camera's place is the recorder it is a
            // channel of and the site that recorder sits under, and both are
            // added and named on Camera setup. That is a control which clears
            // this line, so the link is an offer of a fix rather than advice
            // wearing a button's clothes.
            <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-caption text-fg-muted">
              <MapPin size={13} className="flex-none text-fg-subtle" />
              <span className="italic">{NO_SITE_SET}</span>
              <Link
                className="font-semibold text-brand-ink underline underline-offset-2 hover:text-brand"
                title="This camera is not on a recorder, so there is no site to show. Add or name one under Camera setup."
                to="/camera-setup?tab=devices"
              >
                Set it up
              </Link>
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-fg-muted">
            <span>{Math.round((block.bestSimilarity || 0) * 100)}% best match</span>
            {block.records.length > 0 && (
              <>
                <span>·</span>
                <span>{block.records.length} record{block.records.length === 1 ? '' : 's'}</span>
              </>
            )}
            {/* The service counted more records for this stay than reached the
                browser: the search cap cut the tail. Say so rather than let the
                smaller number read as the whole truth. */}
            {block.candidateCount > block.records.length && block.records.length > 0 && (
              <>
                <span>·</span>
                <span className="text-warning-ink">
                  {block.candidateCount} matched, {block.records.length} returned
                </span>
              </>
            )}
          </div>
        </header>

        <div className="px-5 py-4">
          {block.breaks > 0 && (
            <p className="mb-3 flex items-start gap-2 rounded-lg border border-info-line bg-info-soft px-3 py-2 text-small text-info-ink">
              <PauseCircle size={14} className="mt-0.5 shrink-0" />
              <span>
                {block.breaks} gap{block.breaks === 1 ? '' : 's'} longer than a minute inside this appearance.
                The face stopped matching then — turned away, too far, or out of frame. It is one
                appearance, not {block.breaks + 1}, because nothing says they left.
              </span>
            </p>
          )}

          <h5 className="mb-2 text-caption font-semibold uppercase tracking-wide text-fg-subtle">
            Frames {frames.length > 0 && `(${frames.length} of ${block.records.length})`}
          </h5>

          {frames.length > 0 ? (
            <div className="flex gap-2 overflow-x-auto pb-2">
              {frames.map((r, i) => (
                <Frame
                  key={r.appearance_id ?? i}
                  record={r}
                  src={resolveFrame(r)}
                  label={i === 0 ? 'First' : i === lastIndex ? 'Last' : null}
                  onZoom={setZoom}
                />
              ))}
            </div>
          ) : (
            // Demo sightings, and live stops whose records were thinned, carry
            // the cover crop but no raw frames. Show the cover and say why.
            <div className="flex items-start gap-3 rounded-lg border border-line bg-surface-sunken/60 p-3">
              {resolveCover(block) ? (
                <img
                  src={resolveCover(block)}
                  alt="Best match"
                  className="h-24 w-20 rounded-lg border border-line object-cover"
                />
              ) : null}
              <p className="text-small text-fg-muted">
                No individual frames came back with this appearance — only its best match.
              </p>
            </div>
          )}

          <button
            type="button"
            onClick={() => onPlayClip(block)}
            disabled={stitching}
            className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-brand-line bg-brand-soft px-4 py-2.5 text-body font-semibold text-brand-ink transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <PlayCircle size={16} />
            {stitching ? 'Rendering a clip…' : 'Play the clip for this appearance'}
          </button>
          <p className="mt-1.5 text-caption text-fg-subtle">
            Renders just this appearance — not the whole journey.
          </p>

          <dl className="mt-4 space-y-1 border-t border-line-subtle pt-3 text-caption text-fg-muted">
            <div className="flex justify-between gap-3">
              <dt>Started</dt>
              <dd className="tabular-nums text-fg-secondary">{formatTime(new Date(block.startMs).toISOString())}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>Ended</dt>
              <dd className="tabular-nums text-fg-secondary">{formatTime(new Date(block.endMs).toISOString())}</dd>
            </div>
          </dl>
        </div>

        {zoom && (
          <div
            className="fixed inset-0 z-[130] flex items-center justify-center bg-black/90 p-4"
            onClick={() => setZoom(null)}
            role="dialog"
            aria-label="Frame viewer"
          >
            <img src={zoom} alt="Frame, full size" className="max-h-[90%] max-w-[94%] rounded-lg object-contain shadow-2xl" />
          </div>
        )}
    </>
  );
}
