/**
 * One line about what was looking, with the breakdown behind an info control.
 *
 * Sits under the five numbers because it qualifies them: "seen at 3 cameras"
 * means one thing when three could answer and another when nine could. The
 * rules, and the careful wording about what the page is entitled to claim,
 * live in camera-coverage.js under node --test; this file only draws them.
 *
 * One line, not a banner. The breakdown is what an operator reads when the
 * headline makes them ask a question, not something to read past on every
 * search that went fine. But the headline itself is never hidden behind the
 * icon: an operator who finishes reading a result must not be able to do so
 * without learning that some cameras could not have answered. Hiding that is
 * the defect this component was written to fix, in a tidier shape.
 */
import { ChevronDown, Info, TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';

/**
 * A named camera, as a link to its own switches when a switch is what is
 * wrong with it.
 *
 * /ai-feed?camera=<monitorId> opens that camera with its AI controls, which is
 * where face matching and tracking are turned back on. The param is honoured
 * there (see the first-load effect in AiFeed.jsx); without that this would
 * open the page on whichever camera sorts first, which is advice dressed as a
 * fix -- the operator arrives at a switch, just not the one they came for.
 *
 * Plain text when the reason is not a setting. Being offline is not cleared by
 * anything on that page, and a link that cannot clear what it is offered for
 * is worse than no link: it spends the one click an operator was willing to
 * give the problem.
 */
function CameraRef({ camera, fixable }) {
  if (!fixable || !camera.monitorId) return <span className="font-medium">{camera.name}</span>;
  return (
    <Link
      to={`/ai-feed?camera=${encodeURIComponent(camera.monitorId)}`}
      className="font-medium underline decoration-dotted underline-offset-2 transition hover:decoration-solid focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
    >
      {camera.name}
    </Link>
  );
}

export default function CoverageNotice({ notice }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  if (!notice) return null;

  const warn = notice.tone === 'warn';
  const Icon = warn ? TriangleAlert : Info;

  return (
    <div className="mb-3">
      <div
        className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2.5 py-1.5 text-caption ${
          warn ? 'bg-warning-soft text-warning-ink' : 'text-fg-muted'
        }`}
      >
        <Icon size={13} className="flex-none" aria-hidden />
        <span className={warn ? 'font-semibold' : 'font-medium text-fg-secondary'}>
          {notice.headline}
        </span>
        {/* The reason, on the line itself, when there is only one kind of it.
            The commonest case is then answered without a click. */}
        {notice.aside && <span className="text-fg-muted">· {notice.aside}</span>}
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={panelId}
          // Named, not "more": a screen reader announcing "button, more" in a
          // results page full of expandable things says nothing about which.
          aria-label={open ? 'Hide which cameras, and why' : 'Show which cameras, and why'}
          className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-medium underline-offset-2 transition hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
        >
          Which
          <ChevronDown size={12} className={`transition ${open ? 'rotate-180' : ''}`} aria-hidden />
        </button>
      </div>

      {open && (
        <div
          id={panelId}
          className="mt-1 rounded-lg border border-line bg-surface-sunken px-3 py-2"
        >
          <ul className="space-y-1.5">
            {notice.detail.map((line) => (
              <li key={line.key} className="text-caption text-fg-secondary">
                {line.lead}
                {line.cameras.length > 0 && (
                  <>
                    {' '}
                    {line.cameras.map((c, i) => (
                      <span key={c.name}>
                        {i > 0 && ', '}
                        <CameraRef camera={c} fixable={line.fixable} />
                      </span>
                    ))}
                    {line.more > 0 && ` and ${line.more} more`}
                    .
                  </>
                )}
                {line.tail && <span className="text-fg-muted"> {line.tail}</span>}
              </li>
            ))}
          </ul>
          {/* Said once, under the list, rather than on every row: the names
              above are the links, and a button repeating them would be a
              second route to the same place with a vaguer destination. */}
          {notice.detail.some((d) => d.fixable) && (
            <p className="mt-1.5 text-micro text-fg-subtle">
              Camera names link to that camera&rsquo;s AI settings.
            </p>
          )}
          {notice.caveat && (
            // The sentence the module exists for. Inside the panel as well as
            // implied by the headline's tone, because this is where an
            // operator is when they are deciding what to write down.
            <p className="mt-1.5 text-caption font-semibold text-warning-ink">{notice.caveat}</p>
          )}
        </div>
      )}
    </div>
  );
}
