/**
 * Smart Parking UI kit — the controls every parking tab shares, so tabs,
 * buttons, segmented switches, accordions and live badges look and move the
 * same everywhere on the page.
 *
 *   SegTabs     section nav under the title; a pill slides to the active tab
 *   Seg         small segmented switch (3D / Diagram, Board / List …)
 *   Btn         primary (ink) · secondary (outline) · ghost · danger; sm / md
 *   Accordion   animated sections with icon, count and a summary on the right
 *   LiveBadge   pulsing dot + ticking clock
 *   CountUp     number that tweens to its new value
 *   Scroll      a pane with the thin parking scrollbar (parking.css)
 */
import { useEffect, useId, useRef, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from 'framer-motion';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/core/lib/utils';

const SPRING = { type: 'spring', stiffness: 520, damping: 40, mass: 0.7 };

/* ── Section tabs ───────────────────────────────────────────────────────── */
export function SegTabs({ tabs, active, onChange, className }) {
  const gid = useId();
  const refs = useRef({});
  const onKey = (e) => {
    const i = tabs.findIndex((t) => t.id === active);
    let n = null;
    if (e.key === 'ArrowRight') n = (i + 1) % tabs.length;
    if (e.key === 'ArrowLeft') n = (i - 1 + tabs.length) % tabs.length;
    if (n == null) return;
    e.preventDefault();
    onChange(tabs[n].id);
    refs.current[tabs[n].id]?.focus();
  };
  return (
    <LayoutGroup id={gid}>
      <nav
        role="tablist"
        aria-label="Sections"
        onKeyDown={onKey}
        className={cn('pk-scroll flex max-w-full items-center gap-1 overflow-x-auto rounded-xl border border-line bg-surface-sunken/70 p-1', className)}
      >
        {tabs.map(({ id, label, Icon, count, hot }) => {
          const on = id === active;
          return (
            <button
              key={id}
              ref={(el) => { refs.current[id] = el; }}
              role="tab"
              aria-selected={on}
              tabIndex={on ? 0 : -1}
              type="button"
              onClick={() => onChange(id)}
              className={cn(
                'relative inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3 text-[13px] outline-none transition-colors',
                'focus-visible:ring-2 focus-visible:ring-brand/40',
                on ? 'font-semibold text-fg' : 'font-medium text-fg-muted hover:text-fg',
              )}
            >
              {on ? (
                <motion.span
                  layoutId="pk-tab-pill"
                  transition={SPRING}
                  className="absolute inset-0 rounded-lg border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.06),0_2px_8px_-2px_rgb(0_0_0/0.08)]"
                />
              ) : null}
              {Icon ? <Icon className={cn('relative h-4 w-4', on ? 'text-brand' : 'text-fg-subtle')} strokeWidth={on ? 2.25 : 1.9} /> : null}
              <span className="relative">{label}</span>
              {count != null ? (
                <span className={cn(
                  'relative min-w-5 rounded-full px-1.5 text-center text-[10.5px] font-bold tabular-nums leading-[18px]',
                  hot ? 'bg-danger text-white' : on ? 'bg-fg text-surface' : 'bg-surface-muted text-fg-muted',
                )}
                >
                  {count}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>
    </LayoutGroup>
  );
}

/* ── Segmented switch ───────────────────────────────────────────────────── */
export function Seg({ options, value, onChange, size = 'sm', className, label }) {
  const gid = useId();
  return (
    <LayoutGroup id={gid}>
      <div role="radiogroup" aria-label={label} className={cn('inline-flex items-center gap-0.5 rounded-lg bg-surface-sunken p-0.5 ring-1 ring-inset ring-line', className)}>
        {options.map(({ id, label: l, Icon, title }) => {
          const on = id === value;
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={on}
              title={title}
              onClick={() => onChange(id)}
              className={cn(
                'relative inline-flex items-center gap-1.5 rounded-md font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-brand/40',
                size === 'sm' ? 'h-7 px-2.5 text-[11.5px]' : 'h-8 px-3 text-[12.5px]',
                on ? 'text-fg' : 'text-fg-muted hover:text-fg',
              )}
            >
              {on ? (
                <motion.span layoutId="pk-seg-thumb" transition={SPRING} className="absolute inset-0 rounded-md bg-surface shadow-sm ring-1 ring-line" />
              ) : null}
              {Icon ? <Icon className="relative h-3.5 w-3.5" strokeWidth={2} /> : null}
              {l ? <span className="relative">{l}</span> : null}
            </button>
          );
        })}
      </div>
    </LayoutGroup>
  );
}

/* ── Buttons ────────────────────────────────────────────────────────────── */
const BTN = {
  primary: 'pk-sheen bg-fg text-surface shadow-[0_1px_0_rgb(255_255_255/0.12)_inset,0_1px_2px_rgb(0_0_0/0.2)] hover:bg-fg/90',
  secondary: 'border border-line bg-surface text-fg-secondary shadow-[0_1px_2px_rgb(0_0_0/0.04)] hover:border-line-strong hover:bg-surface-sunken hover:text-fg',
  ghost: 'text-fg-muted hover:bg-surface-sunken hover:text-fg',
  danger: 'bg-danger text-white shadow-sm hover:bg-danger/90',
  soft: 'bg-brand-soft text-brand-ink ring-1 ring-inset ring-brand/25 hover:bg-brand-soft/70',
};
export function Btn({ variant = 'secondary', size = 'md', Icon, iconRight, children, className, busy, ...props }) {
  return (
    <motion.button
      type="button"
      whileTap={props.disabled ? undefined : { scale: 0.97 }}
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-semibold outline-none transition-[background-color,border-color,color,box-shadow]',
        'focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-1 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-55',
        size === 'sm' ? 'h-7 px-2.5 text-[11.5px]' : size === 'lg' ? 'h-10 px-4 text-[13.5px]' : 'h-9 px-3.5 text-[12.5px]',
        BTN[variant],
        className,
      )}
      {...props}
    >
      {Icon ? <Icon className={cn(size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4', busy && 'animate-pulse')} strokeWidth={2.1} /> : null}
      {children}
      {iconRight ?? null}
    </motion.button>
  );
}

/* ── Accordion ──────────────────────────────────────────────────────────── */
export function Accordion({ children, className }) {
  return <div className={cn('divide-y divide-line-subtle overflow-hidden rounded-xl border border-line bg-surface', className)}>{children}</div>;
}

export function AccordionItem({ title, sub, Icon, count, right, defaultOpen = false, children }) {
  const [open, setOpen] = useState(defaultOpen);
  const reduce = useReducedMotion();
  const id = useId();
  return (
    <section>
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((v) => !v)}
          className={cn(
            'group flex w-full items-center gap-3 px-4 py-3 text-left outline-none transition-colors hover:bg-surface-sunken/60 focus-visible:bg-surface-sunken',
            open && 'bg-surface-sunken/40',
          )}
        >
          {Icon ? (
            <span className={cn('grid h-8 w-8 shrink-0 place-items-center rounded-lg ring-1 ring-inset transition-colors', open ? 'bg-fg text-surface ring-fg' : 'bg-surface-sunken text-fg-muted ring-line')}>
              <Icon className="h-4 w-4" strokeWidth={2} />
            </span>
          ) : null}
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="truncate text-[13px] font-semibold text-fg">{title}</span>
              {count != null ? <span className="rounded-full bg-surface-muted px-1.5 text-[10.5px] font-bold tabular-nums text-fg-muted">{count}</span> : null}
            </span>
            {sub ? <span className="mt-0.5 block truncate text-[11.5px] text-fg-muted">{sub}</span> : null}
          </span>
          {right ? <span className="hidden shrink-0 sm:block">{right}</span> : null}
          <ChevronDown className={cn('h-4 w-4 shrink-0 text-fg-subtle transition-transform duration-300 group-hover:text-fg', open && 'rotate-180')} />
        </button>
      </h3>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={id}
            key="body"
            initial={reduce ? false : { height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={reduce ? undefined : { height: 0, opacity: 0 }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden"
          >
            <div className="px-4 pb-4 pt-1">{children}</div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  );
}

/* ── Live badge ─────────────────────────────────────────────────────────── */
export function LiveDot({ tone = 'ok', className }) {
  const c = tone === 'crit' ? 'bg-danger' : tone === 'warn' ? 'bg-warning' : 'bg-success';
  return (
    <span className={cn('relative inline-flex h-2 w-2', className)}>
      <span className={cn('pk-ping absolute inset-0 rounded-full', c)} />
      <span className={cn('relative inline-flex h-2 w-2 rounded-full', c)} />
    </span>
  );
}

export function LiveBadge({ label = 'Live' }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <span className="inline-flex h-9 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-[12px] font-semibold text-fg-secondary" title="The page updates by itself — no refresh needed">
      <LiveDot />
      {label}
      <span className="font-mono text-[11.5px] font-medium tabular-nums text-fg-muted">
        {now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
      </span>
    </span>
  );
}

/* ── Count-up number ────────────────────────────────────────────────────── */
export function CountUp({ value, format = (v) => Math.round(v).toLocaleString('en-IN'), ms = 700 }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  const reduce = useReducedMotion();
  useEffect(() => {
    if (reduce || typeof value !== 'number') { setShown(value); from.current = value; return undefined; }
    const a = from.current;
    const t0 = performance.now();
    let raf;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / ms);
      const e = 1 - (1 - k) ** 3;
      setShown(a + (value - a) * e);
      if (k < 1) raf = requestAnimationFrame(step);
      else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); from.current = value; };
  }, [value, ms, reduce]);
  return <>{typeof shown === 'number' ? format(shown) : shown}</>;
}

/* ── Scroll pane ────────────────────────────────────────────────────────── */
export function Scroll({ className, children, ...props }) {
  return <div className={cn('pk-scroll overflow-auto', className)} {...props}>{children}</div>;
}
