import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Search, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, ArrowRight, X, Loader2, HelpCircle,
  Camera, Wifi, Mail, UserPlus, MapPin, BookOpen, Clock, LifeBuoy, Sparkles, Check,
} from 'lucide-react';
import { POPULAR_IDS, STARTER_QUERIES, searchAnswers } from './helpContent';
import { TOPIC_ICON, SECTION_ICON } from './helpLook';
import { GUIDE } from './guideSections';
import { useSetupChecklist } from './useSetupChecklist';
import { useHelpNav } from './useHelpNav';

// The help pages, three views (see core/pages/Help.jsx):
//   HelpHome     search, Getting started, topics, popular, contact
//   TopicView    one topic: its answers and its guide sections
//   SectionView  one guide section, its questions, previous / next
//   ContactView  how to reach us (?section=support)
//
// One look throughout: white rounded cards, Drishyam orange (brand tokens) for
// icons and accents, green only for "done". Tokens re-theme under .dark.

const STEP_ICON = { cameras: Camera, online: Wifi, emails: Mail, team: UserPlus, counting: MapPin };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const PILL = 'inline-flex items-center rounded-full border border-line bg-surface px-4 py-2 text-small font-semibold text-fg transition hover:border-brand-line hover:bg-brand-soft hover:text-brand-ink';
const CARD = 'rounded-3xl border border-line bg-surface';
const TILE = 'flex flex-col rounded-2xl border border-line bg-surface p-6 text-left transition hover:-translate-y-0.5 hover:border-brand-line hover:shadow-md';

function RoundIcon({ Icon, done = false }) {
  return (
    <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-full ${done ? 'bg-success-soft text-success' : 'bg-brand-soft text-brand-ink'}`}>
      {done ? <CheckCircle2 className="h-5 w-5" /> : <Icon className="h-5 w-5" strokeWidth={1.75} />}
    </span>
  );
}

function SquareIcon({ Icon, small = false }) {
  return (
    <span className={`grid shrink-0 place-items-center rounded-lg bg-brand-soft text-brand-ink ${small ? 'h-9 w-9' : 'h-11 w-11'}`}>
      <Icon className={small ? 'h-4.5 w-4.5' : 'h-5 w-5'} strokeWidth={1.75} />
    </span>
  );
}

function SectionHeading({ id, title, sub, aside }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 id={id} className="text-section font-semibold text-fg scroll-mt-20">{title}</h2>
        {sub && <p className="mt-1 text-body text-fg-muted">{sub}</p>}
      </div>
      {aside}
    </div>
  );
}

function SectionLinkText({ id, children = 'Read the whole answer' }) {
  const { openSection } = useHelpNav();
  return (
    <a
      href={`?section=${id}`}
      onClick={(e) => { e.preventDefault(); openSection(id); }}
      className="mt-2 inline-block text-small font-semibold text-fg underline decoration-line-strong underline-offset-4 hover:text-brand-ink hover:decoration-brand"
    >
      {children}
    </a>
  );
}

function BackLink({ onClick, children = 'Help home' }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-1 text-small font-semibold text-fg-muted hover:text-brand-ink">
      <ChevronLeft className="h-4 w-4" />
      {children}
    </button>
  );
}

// ─── Search ───────────────────────────────────────────────────────────────────

function HelpSearch({ answers }) {
  const { openSection } = useHelpNav();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef(null);
  const listId = useId();
  const results = useMemo(() => searchAnswers(answers, query), [answers, query]);
  const showList = open && query.trim().length > 0;

  // "/" focuses the search from anywhere on the page, unless you are typing.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const pick = (ans) => { setOpen(false); openSection(ans.guide); };
  const run = (q) => { setQuery(q); setCursor(0); setOpen(true); };

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setCursor((c) => Math.min(c + 1, results.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    else if (e.key === 'Enter' && results[cursor]) { e.preventDefault(); pick(results[cursor]); }
    else if (e.key === 'Escape') { setOpen(false); inputRef.current?.blur(); }
  };

  return (
    <section className="rounded-3xl border border-brand-line bg-brand-soft px-6 py-14 text-center sm:px-12">
      <h1 className="text-title font-bold tracking-tight text-fg">How can we help?</h1>
      <p className="mt-2 text-heading text-fg-muted">Search the answers, or browse them by topic.</p>

      <div className="relative mx-auto mt-8 max-w-3xl text-left">
        <Search className="pointer-events-none absolute left-5 top-1/2 h-5 w-5 -translate-y-1/2 text-fg-muted" />
        <input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={showList && results[cursor] ? `${listId}-${results[cursor].id}` : undefined}
          aria-label="Search help"
          value={query}
          onChange={(e) => run(e.target.value)}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={onKeyDown}
          placeholder="How do I…"
          className="w-full rounded-2xl border border-line bg-surface py-5 pl-14 pr-14 text-heading text-fg shadow-sm outline-none transition placeholder:text-fg-muted focus:border-brand focus:ring-4 focus:ring-brand/15"
        />
        {query ? (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => { run(''); inputRef.current?.focus(); }}
            className="absolute right-4 top-1/2 -translate-y-1/2 rounded-md p-1 text-fg-subtle hover:bg-surface-muted hover:text-fg"
          >
            <X className="h-4 w-4" />
          </button>
        ) : (
          <kbd className="pointer-events-none absolute right-5 top-1/2 hidden -translate-y-1/2 rounded-md border border-line bg-surface-muted px-2 py-0.5 font-mono text-caption text-fg-subtle sm:block">/</kbd>
        )}

        {showList && (
          <ul id={listId} role="listbox" className="absolute z-20 mt-2 w-full overflow-hidden rounded-2xl border border-line bg-surface shadow-xl">
            {results.length ? results.map((ans, i) => (
              <li
                key={ans.id}
                id={`${listId}-${ans.id}`}
                role="option"
                aria-selected={i === cursor}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setCursor(i)}
                onClick={() => pick(ans)}
                className={`cursor-pointer border-b border-line-subtle px-5 py-3 last:border-b-0 ${i === cursor ? 'bg-brand-soft' : ''}`}
              >
                <p className="text-body font-medium text-fg">{ans.q}</p>
                <p className="mt-0.5 line-clamp-1 text-small text-fg-muted">{ans.a}</p>
              </li>
            )) : (
              <li className="px-5 py-4 text-body text-fg-muted">
                No answer for “{query}”. Try other words, or{' '}
                <a
                  href="?section=support"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => { e.preventDefault(); openSection('support'); }}
                  className="font-medium text-brand-ink underline"
                >
                  contact us
                </a>.
              </li>
            )}
          </ul>
        )}
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
        <span className="mr-1 text-body text-fg-muted">Try:</span>
        {STARTER_QUERIES.map((q) => (
          <button key={q} type="button" onClick={() => { run(q); inputRef.current?.focus(); }} className={PILL}>
            {q}
          </button>
        ))}
      </div>

      <button type="button" onClick={() => openSection('introduction')} className="mt-8 text-body font-semibold text-fg hover:text-brand-ink hover:underline">
        See everything Drishyam can do for you
      </button>
    </section>
  );
}

// ─── Getting started ──────────────────────────────────────────────────────────

function GettingStarted() {
  const { steps, doneCount, next, loading } = useSetupChecklist();
  if (!steps.length) return null;
  const pct = (doneCount / steps.length) * 100;
  const cols = { 1: 'lg:grid-cols-1', 2: 'lg:grid-cols-2', 3: 'lg:grid-cols-3', 4: 'lg:grid-cols-4' }[steps.length] || 'lg:grid-cols-5';

  return (
    <section className={`${CARD} p-6 sm:p-8`}>
      <SectionHeading
        id="help-start"
        title="Getting started"
        sub={`${plural(steps.length, 'first step')}. Each one ticks itself when it’s done.`}
        aside={<p className="text-body font-semibold text-fg">{loading ? 'Checking…' : `${doneCount} of ${steps.length} done`}</p>}
      />

      <div className="h-1.5 overflow-hidden rounded-full bg-surface-muted">
        <div className="h-full rounded-full bg-brand transition-all duration-700" style={{ width: `${pct}%` }} />
      </div>

      <ol className={`mt-6 grid gap-3 sm:grid-cols-2 ${cols}`}>
        {steps.map((s) => {
          const done = s.done === true;
          return (
            <li key={s.id} className={`flex flex-col rounded-2xl border p-5 transition ${done ? 'border-success-line bg-success-soft/40' : 'border-line bg-surface hover:shadow-sm'}`}>
              <RoundIcon Icon={STEP_ICON[s.id] || HelpCircle} done={done} />
              <p className="mt-4 text-heading font-semibold text-fg">{s.title}</p>
              <p className="mt-1.5 flex-1 text-body leading-relaxed text-fg-muted">{s.why}</p>
              <div className="mt-4 flex items-center gap-2">
                {s.done === null ? (
                  <Loader2 className="h-4 w-4 animate-spin text-fg-subtle" aria-label="Checking" />
                ) : (
                  <Link to={s.href} className={PILL}>{done ? 'View' : s.action}</Link>
                )}
                {done && <span className="text-small font-medium text-success-ink">Done</span>}
              </div>
            </li>
          );
        })}
      </ol>

      {next && (
        <Link to={next.href} className="mt-6 inline-block text-body font-semibold text-fg hover:text-brand-ink hover:underline">
          Continue setup
        </Link>
      )}
    </section>
  );
}

// "In your Drishyam now": one line from the checklist's live numbers.
function LiveStatus() {
  const { steps, next } = useSetupChecklist();
  const facts = steps.map((s) => s.status).filter(Boolean);
  if (!facts.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="text-small font-medium text-fg-muted">In your Drishyam now</span>
      <span className="inline-flex flex-wrap items-center gap-3 rounded-full border border-line bg-surface py-1 pl-4 pr-1 text-body text-fg">
        {facts.join(' · ')}
        {next ? (
          <Link to={next.href} className="rounded-full bg-brand px-3 py-1.5 text-small font-semibold text-white hover:bg-brand-hover">
            {next.action}
          </Link>
        ) : (
          <span className="rounded-full bg-success-soft px-3 py-1.5 text-small font-semibold text-success-ink">All set</span>
        )}
      </span>
    </div>
  );
}

// ─── Topics ───────────────────────────────────────────────────────────────────

function BrowseTopics({ topics }) {
  const { openTopic } = useHelpNav();
  return (
    <section>
      <SectionHeading id="help-topics" title="Browse by topic" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {topics.map((t) => (
          <button key={t.id} type="button" onClick={() => openTopic(t.id)} className={`group ${TILE}`}>
            <SquareIcon Icon={TOPIC_ICON[t.id] || HelpCircle} />
            <p className="mt-5 text-heading font-semibold text-fg group-hover:text-brand-ink">{t.label}</p>
            <p className="mt-1.5 flex-1 text-body leading-relaxed text-fg-muted">{t.summary}</p>
            <p className="mt-4 text-small text-fg-muted">{plural(t.answers.length, 'answer')}</p>
          </button>
        ))}
      </div>
    </section>
  );
}

// ─── Questions (Popular, and the list on Topic / Section pages) ───────────────

function QuestionList({ items, columns = 2, initiallyOpen = null }) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <div className={`grid items-start gap-3 ${columns === 2 ? 'lg:grid-cols-2' : ''}`}>
      {items.map((a) => {
        const isOpen = open === a.id;
        return (
          <div key={a.id} className={`rounded-2xl border bg-surface transition ${isOpen ? 'border-line-strong shadow-sm' : 'border-line hover:border-line-strong'}`}>
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => setOpen((v) => (v === a.id ? null : a.id))}
              className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left"
            >
              <span className="text-heading font-medium text-fg">{a.q}</span>
              <ChevronDown className={`h-4 w-4 shrink-0 text-fg-muted transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
            </button>
            {isOpen && (
              <div className="animate-in fade-in -mt-1 px-6 pb-5 duration-200">
                <p className="text-body leading-relaxed text-fg-muted">{a.a}</p>
                <SectionLinkText id={a.guide} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function PopularQuestions({ answers }) {
  const popular = POPULAR_IDS.map((id) => answers.find((a) => a.id === id)).filter(Boolean);
  if (!popular.length) return null;
  return (
    <section>
      <SectionHeading id="help-popular" title="Popular" />
      <QuestionList items={popular} />
    </section>
  );
}

// ─── Guide page card (topic pages) ────────────────────────────────────────────

function GuideTile({ id }) {
  const { openSection } = useHelpNav();
  return (
    <button type="button" onClick={() => openSection(id)} className="group flex items-center gap-3 rounded-2xl border border-line bg-surface p-4 text-left transition hover:-translate-y-0.5 hover:border-brand-line hover:shadow-md">
      <SquareIcon Icon={SECTION_ICON[id] || BookOpen} small />
      <span className="flex-1 text-body font-semibold text-fg group-hover:text-brand-ink">{GUIDE[id].title}</span>
      <ChevronRight className="h-4 w-4 shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-brand-ink" />
    </button>
  );
}

// ─── Views ────────────────────────────────────────────────────────────────────

function StillNeedHelp() {
  const { openSection } = useHelpNav();
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-line bg-surface px-6 py-5 sm:px-8">
      <div>
        <p className="text-heading font-semibold text-fg">Still need help?</p>
        <p className="mt-0.5 text-body text-fg-muted">Real people, Monday to Friday, 9 AM to 6 PM IST.</p>
      </div>
      <button type="button" onClick={() => openSection('support')} className={PILL}>Contact us</button>
    </div>
  );
}

export function HelpHome({ answers, topics }) {
  return (
    <div className="space-y-12">
      <HelpSearch answers={answers} />
      <GettingStarted />
      <LiveStatus />
      <BrowseTopics topics={topics} />
      <PopularQuestions answers={answers} />
      <StillNeedHelp />
    </div>
  );
}

export function TopicView({ topic, sectionIds }) {
  const { home } = useHelpNav();
  const shown = new Set(sectionIds);
  const guides = [...new Set(topic.answers.map((a) => a.guide))].filter((id) => shown.has(id) && GUIDE[id]);
  return (
    <div className="space-y-10">
      <BackLink onClick={home} />

      <header className="flex items-start gap-4 rounded-3xl border border-brand-line bg-brand-soft p-6 sm:p-8">
        <SquareIcon Icon={TOPIC_ICON[topic.id] || HelpCircle} />
        <div>
          <h1 className="text-title font-bold tracking-tight text-fg">{topic.label}</h1>
          <p className="mt-1 text-heading text-fg-muted">{topic.summary}</p>
          <p className="mt-2 text-small text-fg-muted">{plural(topic.answers.length, 'answer')}</p>
        </div>
      </header>

      <section>
        <SectionHeading title="Questions" />
        <QuestionList items={topic.answers} initiallyOpen={topic.answers[0]?.id} />
      </section>

      {guides.length > 0 && (
        <section>
          <SectionHeading title="Read more in the guide" />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {guides.map((id) => <GuideTile key={id} id={id} />)}
          </div>
        </section>
      )}
    </div>
  );
}

export function SectionView({ id, answers, sectionIds }) {
  const { home, openSection } = useHelpNav();
  const at = sectionIds.indexOf(id);
  const prev = at > 0 ? sectionIds[at - 1] : null;
  const next = at >= 0 && at < sectionIds.length - 1 ? sectionIds[at + 1] : null;
  const related = answers.filter((a) => a.guide === id);

  return (
    <div className="space-y-10">
      <nav className="flex flex-wrap items-center gap-1 text-small font-semibold text-fg-muted">
        <BackLink onClick={home} />
        <ChevronRight className="h-3.5 w-3.5" />
        <span className="text-fg">{GUIDE[id].title}</span>
      </nav>

      <article className={`${CARD} p-6 sm:p-10`}>
        <div className="max-w-3xl [&>*:last-child]:mb-0">{GUIDE[id].body}</div>
      </article>

      {related.length > 0 && (
        <section>
          <SectionHeading title="Questions about this" />
          <QuestionList items={related} />
        </section>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {prev ? (
          <button type="button" onClick={() => openSection(prev)} className={`group ${TILE} p-5`}>
            <span className="inline-flex items-center gap-1 text-small text-fg-muted"><ChevronLeft className="h-4 w-4" />Previous</span>
            <span className="mt-1 text-heading font-semibold text-fg group-hover:text-brand-ink">{GUIDE[prev].title}</span>
          </button>
        ) : <span />}
        {next && (
          <button type="button" onClick={() => openSection(next)} className={`group ${TILE} items-end p-5 text-right`}>
            <span className="inline-flex items-center gap-1 text-small text-fg-muted">Next<ArrowRight className="h-4 w-4" /></span>
            <span className="mt-1 text-heading font-semibold text-fg group-hover:text-brand-ink">{GUIDE[next].title}</span>
          </button>
        )}
      </div>
    </div>
  );
}

// ─── Contact ──────────────────────────────────────────────────────────────────

const CONTACTS = [
  { email: 'hello@drishyam.ai', Icon: LifeBuoy, title: 'Help with your account', sub: 'A camera is offline, a recording is missing, or you cannot log in.' },
  { email: 'sales@drishyam.ai', Icon: Sparkles, title: 'More cameras or features', sub: 'Add cameras, grow your plan or switch on smart features.' },
];

const INCLUDE = [
  'The email you log in with',
  'Which camera or page the problem is on',
  'What you see, and when it started',
  'A screenshot, if you can',
];

const SELF_HELP_IDS = ['camera-offline', 'slow-video', 'forgot-password', 'find-recording'];

export function ContactView({ answers }) {
  const { home } = useHelpNav();
  const selfHelp = SELF_HELP_IDS.map((id) => answers.find((a) => a.id === id)).filter(Boolean);
  return (
    <div className="space-y-10">
      <BackLink onClick={home} />

      <header className="rounded-3xl border border-brand-line bg-brand-soft px-6 py-10 text-center sm:px-12">
        <h1 className="text-title font-bold tracking-tight text-fg">Still need help?</h1>
        <p className="mt-2 text-heading text-fg-muted">Write to us. Real people read every email.</p>
        <p className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-brand-line bg-surface px-4 py-1.5 text-small font-semibold text-fg">
          <Clock className="h-4 w-4 text-brand-ink" />
          Monday to Friday, 9 AM to 6 PM IST
        </p>
      </header>

      <div className="grid gap-4 md:grid-cols-2">
        {CONTACTS.map(({ email, Icon, title, sub }) => (
          <a key={email} href={`mailto:${email}`} className={`group ${TILE} p-8`}>
            <RoundIcon Icon={Icon} />
            <span className="mt-5 text-heading font-semibold text-fg group-hover:text-brand-ink">{title}</span>
            <span className="mt-1.5 flex-1 text-body leading-relaxed text-fg-muted">{sub}</span>
            <span className={`${PILL} mt-6 w-fit gap-1.5 group-hover:border-brand-line group-hover:bg-brand-soft group-hover:text-brand-ink`}>
              <Mail className="h-4 w-4" />
              {email}
              <ArrowRight className="h-3.5 w-3.5" />
            </span>
          </a>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className={`${CARD} p-6 sm:p-8`}>
          <SectionHeading title="Help us help you faster" sub="Put these in your email and we can usually fix it in one reply." />
          <ul className="space-y-3">
            {INCLUDE.map((t) => (
              <li key={t} className="flex items-center gap-3 text-body text-fg">
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-brand-soft text-brand-ink">
                  <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                </span>
                {t}
              </li>
            ))}
          </ul>
        </section>

        {selfHelp.length > 0 && (
          <section className={`${CARD} p-6 sm:p-8`}>
            <SectionHeading title="Before you write" sub="These fix most problems in a minute." />
            <QuestionList items={selfHelp} columns={1} />
          </section>
        )}
      </div>
    </div>
  );
}
