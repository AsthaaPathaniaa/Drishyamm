import { Info, AlertTriangle, Lightbulb, BookOpen } from 'lucide-react';
import { SECTION_ICON } from './helpLook';
import { useHelpNav } from './useHelpNav';

// Building blocks of the guide pages (guideSections.jsx).

export function SectionLink({ id, children }) {
  const { openSection } = useHelpNav();
  return (
    <a
      href={`?section=${id}`}
      onClick={(e) => { e.preventDefault(); openSection(id); }}
      className="font-medium text-brand-ink underline"
    >
      {children}
    </a>
  );
}

// ─── Prose primitives ─────────────────────────────────────────────────────────
//
// Same look as the help home above (core/help/HelpCentre.jsx): white rounded
// cards, Drishyam orange (brand tokens) for icons and accents, green only for
// tips. Tokens re-theme under .dark, so no dark: classes are needed.


export function H2({ id, children }) {
  const Icon = SECTION_ICON[id] || BookOpen;
  return (
    <h2 id={id} className="mb-5 flex items-center gap-3 text-section font-semibold leading-snug text-fg scroll-mt-20">
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand-ink">
        <Icon className="h-5 w-5" strokeWidth={1.75} />
      </span>
      {children}
    </h2>
  );
}

export function H3({ id, children }) {
  return (
    <h3 id={id} className="mt-7 mb-3 text-heading font-semibold text-fg scroll-mt-20">
      {children}
    </h3>
  );
}

export function P({ children }) {
  return <p className="mb-4 text-body leading-relaxed text-fg-muted">{children}</p>;
}

export function B({ children }) {
  return <strong className="font-semibold text-fg">{children}</strong>;
}


const NOTE_STYLES = {
  info:    { box: 'bg-brand-soft border-brand-line text-fg', Icon: Info, icon: 'text-brand-ink', label: 'Note' },
  warning: { box: 'bg-warning-soft border-warning-line text-warning-ink', Icon: AlertTriangle, icon: 'text-warning-ink', label: 'Warning' },
  tip:     { box: 'bg-success-soft border-success-line text-success-ink', Icon: Lightbulb, icon: 'text-success-ink', label: 'Tip' },
};

export function Note({ children, type = 'info' }) {
  const { box, Icon, icon, label } = NOTE_STYLES[type];
  return (
    <div className={`mb-5 flex gap-3 rounded-2xl border px-5 py-4 text-body leading-relaxed ${box}`}>
      <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${icon}`} strokeWidth={1.9} />
      <div>
        <span className="mr-1.5 font-semibold">{label}:</span>
        {children}
      </div>
    </div>
  );
}

export function StepList({ steps }) {
  return (
    <ol className="mb-5 space-y-2.5">
      {steps.map((s, i) => (
        <li key={i} className="flex items-start gap-3 rounded-2xl border border-line bg-surface px-4 py-3.5">
          <span className="mt-px grid h-7 w-7 shrink-0 place-items-center rounded-full bg-brand-soft text-small font-bold text-brand-ink">
            {i + 1}
          </span>
          <span className="text-body leading-relaxed text-fg-muted">{s}</span>
        </li>
      ))}
    </ol>
  );
}

export function BulletList({ items }) {
  return (
    <ul className="mb-5 space-y-2">
      {items.map((item, i) => (
        <li key={i} className="flex gap-3 text-body leading-relaxed text-fg-muted">
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-brand" />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

export function Table({ head, rows }) {
  return (
    <div className="mb-6 overflow-x-auto rounded-2xl border border-line bg-surface">
      <table className="w-full text-body">
        <thead>
          <tr className="bg-brand-soft/60">
            {head.map((h) => (
              <th key={h} className="border-b border-brand-line px-5 py-3 text-left text-small font-semibold uppercase tracking-wide text-brand-ink">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line-subtle">
          {rows.map((row, i) => (
            <tr key={i} className="transition-colors hover:bg-surface-muted/50">
              {row.map((cell, j) => (
                <td key={j} className={`px-5 py-3.5 align-top ${j === 0 ? 'whitespace-nowrap font-semibold text-fg' : 'text-fg-muted'}`}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

