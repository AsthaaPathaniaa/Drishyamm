/**
 * Send to client — one sheet for sharing anything on the parking page with
 * people outside the control room: today's report, a ticket with its
 * evidence, or a vehicle's journey.
 *
 *   1. what they will see (a live preview of the message card)
 *   2. how: WhatsApp · Email · SMS · Link · PDF
 *   3. who: the site's client contacts, or any email / phone typed in
 *   4. options: evidence, hide number plates, link expiry, the message
 *
 * DEMO: WhatsApp / Email / SMS open the device's own app with the message
 * filled in (wa.me, mailto:, sms:), the link is copied to the clipboard and
 * the PDF is a print-ready page — nothing goes through a Drishyam server yet.
 */
import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check, CheckCircle2, Copy, Download, EyeOff, FileText, Film, Image as ImageIcon, Link2, Mail, MessageCircle,
  MessageSquareText, Plus, Send, Share2, X,
} from 'lucide-react';
import { cn } from '@/core/lib/utils';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/core/ui/sheet';
import { toast } from '@/core/store/toastStore';
import { EVIDENCE, LEVELS, SITE, ticketLabel, typeOf } from './parking-data';
import { useParkingStore } from './useParkingStore';
import { vehicleOf } from './parking-intel';
import { Plate, clockTime } from './parking-bits';
import { Btn, Seg } from './parking-ui';

const CONTACTS = [
  { id: 'owner', name: 'R. Desai', role: 'Facility owner', email: 'owner@client.example', phone: '+91 98250 00001' },
  { id: 'ops', name: 'Meera Iyer', role: 'Mall operations', email: 'ops@client.example', phone: '+91 98250 00002' },
  { id: 'sec', name: 'Vikram Singh', role: 'Security agency', email: 'security@agency.example', phone: '+91 98250 00003' },
  { id: 'police', name: 'Traffic desk', role: 'Traffic police liaison', email: 'traffic@police.example', phone: '+91 98250 00004' },
];

const CHANNELS = [
  { id: 'whatsapp', label: 'WhatsApp', Icon: MessageCircle, hint: 'Message + picture' },
  { id: 'email', label: 'Email', Icon: Mail, hint: 'Picture inline, GIF attached' },
  { id: 'sms', label: 'SMS', Icon: MessageSquareText, hint: 'Short text + link' },
  { id: 'link', label: 'Link', Icon: Link2, hint: 'Copy a view-only link' },
  { id: 'pdf', label: 'PDF', Icon: FileText, hint: 'Client-ready report' },
];

const OPEN = ['open', 'acknowledged', 'in_progress'];
const mask = (plate) => plate.replace(/^(\S+)\s+(\S+)\s+(\d{2})(\d{2})$/, (_, a, b, c, d) => `${a} •• ••${d}`);

/** Everything about the thing being shared, in one shape. */
function useSubject(share) {
  const tickets = useParkingStore((s) => s.tickets);
  const occupancy = useParkingStore((s) => s.occupancy);
  const entries = useParkingStore((s) => s.entriesToday);
  return useMemo(() => {
    if (!share) return null;
    if (share.kind === 'ticket') {
      const t = tickets.find((x) => x.id === share.id);
      if (!t) return null;
      const ev = t.scene ? EVIDENCE[t.scene] : null;
      return {
        kind: 'ticket', what: ticketLabel(t.number), title: typeOf(t.type).label,
        sub: `${t.level} · ${t.zone} · ${clockTime(t.createdAt)}`, body: t.reason,
        image: ev?.image || null, gif: ev?.gif || null, clip: ev?.clip || null, plate: t.plate || null,
        rows: [['Status', t.status.replace('_', ' ')], ['Priority', t.priority], ['Camera', t.camera], ['Vehicle', t.vehicle || '—']],
        path: `/parking?t=${t.id}`,
      };
    }
    if (share.kind === 'vehicle') {
      const v = vehicleOf(share.id);
      if (!v) return null;
      return {
        kind: 'vehicle', what: `journey of ${v.plate}`, title: `${v.colour} ${v.kind.toLowerCase()}`,
        sub: `In at ${clockTime(v.enteredAt)} by ${v.gate}`, body: v.exitedAt ? `Left at ${clockTime(v.exitedAt)}.` : `Parked now: ${v.bay}.`,
        plate: v.plate, image: null,
        rows: [['Permit', v.permit], ['Visits (30 days)', String(v.visits)], ['Earlier violations', String(v.violations.length)], ['Where', v.exitedAt ? 'Left the site' : v.bay]],
        path: `/parking?tab=vehicles&plate=${encodeURIComponent(v.plate)}`,
      };
    }
    let occ = 0;
    for (const l of LEVELS) occ += occupancy[l.code].occ;
    const open = tickets.filter((t) => OPEN.includes(t.status)).length;
    const closed = tickets.filter((t) => t.status === 'resolved' || t.status === 'false_alarm').length;
    const top = Object.entries(tickets.reduce((m, t) => ({ ...m, [t.type]: (m[t.type] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1])[0];
    return {
      kind: 'report', what: "today's parking report", title: 'Today at the car park',
      sub: `${SITE.name} · ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`,
      body: `${Math.round((occ / SITE.carBays) * 100)}% full, ${SITE.carBays - occ} bays free. ${tickets.length} tickets today, ${closed} closed, ${open} open. Most common: ${top ? typeOf(top[0]).label.toLowerCase() : '—'}.`,
      image: EVIDENCE.no_parking?.image || null,
      stats: [['Full now', `${Math.round((occ / SITE.carBays) * 100)}%`], ['Free bays', (SITE.carBays - occ).toLocaleString('en-IN')], ['Vehicles in', entries.toLocaleString('en-IN')], ['Tickets', String(tickets.length)]],
      rows: [['Open tickets', String(open)], ['Closed today', String(closed)], ['Cameras', String(SITE.cameras)], ['Levels', SITE.levels]],
      path: '/parking?tab=control',
    };
  }, [share, tickets, occupancy, entries]);
}

function messageFor(sub, opts) {
  if (!sub) return '';
  const plate = sub.plate ? (opts.hidePlates ? mask(sub.plate) : sub.plate) : null;
  const lines = [`Drishyam Parking · ${sub.title}`, sub.sub];
  if (plate) lines.push(`Vehicle: ${plate}`);
  lines.push('', sub.body);
  if (opts.withLink) lines.push('', `View: ${window.location.origin}${sub.path}`);
  return lines.join('\n');
}

export default function ShareSheet() {
  const share = useParkingStore((s) => s.share);
  const close = useParkingStore((s) => s.closeShare);
  return (
    <Sheet open={!!share} onOpenChange={(o) => { if (!o) close(); }}>
      <SheetContent side="right" className="pk-scroll w-[min(34rem,100vw)] max-w-[100vw] gap-0 overflow-y-auto bg-surface-app p-0 sm:max-w-[34rem]">
        {share ? <Body key={`${share.kind}-${share.id}`} share={share} onClose={close} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function Body({ share, onClose }) {
  const sub = useSubject(share);
  const recordShare = useParkingStore((s) => s.recordShare);
  const sentLog = useParkingStore((s) => s.sent);
  const [channel, setChannel] = useState('whatsapp');
  const [to, setTo] = useState(['owner']);
  const [extra, setExtra] = useState([]);
  const [typed, setTyped] = useState('');
  const [withEvidence, setWithEvidence] = useState(true);
  const [hidePlates, setHidePlates] = useState(true);
  const [expiry, setExpiry] = useState('7d');
  const [msgEdit, setMsg] = useState(null);
  const [done, setDone] = useState(null);

  const needsTo = ['whatsapp', 'email', 'sms'].includes(channel);
  const msg = msgEdit ?? messageFor(sub, { hidePlates, withLink: channel !== 'pdf' });

  if (!sub) return <div className="p-6 text-small text-fg-muted">Nothing to share.</div>;

  const people = [...CONTACTS.filter((c) => to.includes(c.id)), ...extra.map((x) => ({ id: x, name: x, role: 'Added', email: x.includes('@') ? x : '', phone: x.includes('@') ? '' : x }))];
  const expiryLabel = expiry === '24h' ? 'in 24 hours' : expiry === '7d' ? 'in 7 days' : 'never';
  const link = `${window.location.origin}${sub.path}`;

  const addTyped = () => {
    const v = typed.trim();
    if (!v) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && !/^\+?[\d\s-]{8,}$/.test(v)) { toast.error('Type an email address or a phone number'); return; }
    setExtra((e) => (e.includes(v) ? e : [...e, v]));
    setTyped('');
  };

  const send = async () => {
    const names = people.map((p) => p.name).join(', ') || 'a copied link';
    if (channel === 'link') {
      try { await navigator.clipboard.writeText(link); } catch { /* clipboard blocked: the link is shown below */ }
      recordShare({ what: sub.what, to: 'anyone with the link', channel: 'link', expires: expiryLabel });
      setDone({ channel, to: 'Anyone with the link (sign-in needed)', link });
      return;
    }
    if (channel === 'pdf') {
      printReport(sub, { hidePlates, withEvidence });
      recordShare({ what: sub.what, to: 'a PDF', channel: 'PDF' });
      setDone({ channel, to: 'Saved as PDF from the print window' });
      return;
    }
    if (!people.length) { toast.error('Pick at least one person'); return; }
    recordShare({ what: sub.what, to: names, channel: CHANNELS.find((c) => c.id === channel).label, expires: expiryLabel });
    setDone({ channel, to: names, people });
  };

  const openApp = () => {
    const text = encodeURIComponent(msg);
    if (channel === 'whatsapp') window.open(`https://wa.me/?text=${text}`, '_blank', 'noopener');
    if (channel === 'email') window.location.href = `mailto:${people.map((p) => p.email).filter(Boolean).join(',')}?subject=${encodeURIComponent(`Drishyam Parking · ${sub.title}`)}&body=${text}`;
    if (channel === 'sms') window.location.href = `sms:${people.map((p) => p.phone).filter(Boolean).join(',')}?&body=${text}`;
  };

  const chan = CHANNELS.find((c) => c.id === channel);

  return (
    <div className="flex min-h-full flex-col">
      <header className="border-b border-line bg-surface px-5 pb-4 pt-5">
        <div className="flex items-center gap-3 pr-8">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-fg text-surface"><Share2 className="h-5 w-5" /></span>
          <div className="min-w-0">
            <SheetTitle className="text-title font-bold text-fg">Send to client</SheetTitle>
            <SheetDescription className="truncate text-small text-fg-muted">Share {sub.what} with anyone, on any channel</SheetDescription>
          </div>
        </div>
      </header>

      <AnimatePresence mode="wait" initial={false}>
        {done ? (
          <motion.div key="done" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="flex flex-1 flex-col items-center px-6 py-10 text-center">
            <motion.span
              initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', stiffness: 380, damping: 18 }}
              className="grid h-16 w-16 place-items-center rounded-full bg-success-soft text-success-ink ring-8 ring-success-soft/40"
            >
              <Check className="h-8 w-8" strokeWidth={3} />
            </motion.span>
            <h3 className="mt-5 text-title font-bold text-fg">
              {done.channel === 'link' ? 'Link copied' : done.channel === 'pdf' ? 'Report ready' : `Ready to send by ${chan.label}`}
            </h3>
            <p className="mt-1 max-w-sm text-small text-fg-muted">{done.to}{done.channel !== 'pdf' && expiry !== 'never' ? ` · the link stops working ${expiryLabel}` : ''}</p>
            {done.link ? (
              <div className="mt-4 flex w-full max-w-sm items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2">
                <Link2 className="h-4 w-4 shrink-0 text-fg-subtle" />
                <span className="min-w-0 flex-1 truncate text-left font-mono text-[11.5px] text-fg-secondary">{done.link}</span>
                <Btn size="sm" variant="ghost" Icon={Copy} onClick={() => navigator.clipboard?.writeText(done.link).then(() => toast.success('Copied'))}>Copy</Btn>
              </div>
            ) : null}
            {['whatsapp', 'email', 'sms'].includes(done.channel) ? (
              <Btn variant="primary" size="lg" className="mt-5" Icon={chan.Icon} onClick={openApp}>Open {chan.label} with the message</Btn>
            ) : null}
            <div className="mt-3 flex gap-2">
              <Btn variant="secondary" onClick={() => setDone(null)}>Send to someone else</Btn>
              <Btn variant="ghost" onClick={onClose}>Done</Btn>
            </div>
            <p className="mt-6 text-[10.5px] text-fg-subtle">Demo: the message opens in your own app; nothing is sent from Drishyam servers yet.</p>
          </motion.div>
        ) : (
          <motion.div key="form" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="flex flex-1 flex-col gap-5 p-5">
            {/* 1 — preview */}
            <Step n={1} title="What they will see">
              <Preview sub={sub} hidePlates={hidePlates} withEvidence={withEvidence} channel={channel} />
            </Step>

            {/* 2 — channel */}
            <Step n={2} title="Send with">
              <div className="grid grid-cols-5 gap-1.5">
                {CHANNELS.map((c) => {
                  const on = c.id === channel;
                  return (
                    <button key={c.id} type="button" onClick={() => setChannel(c.id)} title={c.hint}
                      className={cn('flex flex-col items-center gap-1.5 rounded-xl border px-1 py-2.5 text-[11.5px] font-semibold outline-none transition focus-visible:ring-2 focus-visible:ring-brand/40',
                        on ? 'border-fg bg-fg text-surface shadow-sm' : 'border-line bg-surface text-fg-secondary hover:border-line-strong hover:bg-surface-sunken')}>
                      <c.Icon className="h-[18px] w-[18px]" strokeWidth={2} />
                      {c.label}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1.5 text-caption text-fg-subtle">{chan.hint}</p>
            </Step>

            {/* 3 — recipients */}
            {needsTo ? (
              <Step n={3} title="To">
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {CONTACTS.map((c) => {
                    const on = to.includes(c.id);
                    return (
                      <button key={c.id} type="button" onClick={() => setTo((x) => (on ? x.filter((i) => i !== c.id) : [...x, c.id]))}
                        className={cn('flex items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left transition',
                          on ? 'border-fg/70 bg-surface shadow-sm ring-1 ring-fg/10' : 'border-line bg-surface hover:border-line-strong')}>
                        <span className={cn('grid h-8 w-8 shrink-0 place-items-center rounded-full text-[11px] font-bold', on ? 'bg-fg text-surface' : 'bg-surface-muted text-fg-muted')}>
                          {on ? <Check className="h-4 w-4" strokeWidth={3} /> : c.name.split(' ').map((w) => w[0]).join('').slice(0, 2)}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-small font-semibold text-fg">{c.name}</span>
                          <span className="block truncate text-[10.5px] text-fg-muted">{c.role}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                {extra.length ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {extra.map((x) => (
                      <span key={x} className="inline-flex items-center gap-1 rounded-full bg-surface-muted py-0.5 pl-2.5 pr-1 text-caption font-medium text-fg-secondary">
                        {x}
                        <button type="button" aria-label={`Remove ${x}`} onClick={() => setExtra((e) => e.filter((i) => i !== x))} className="grid h-5 w-5 place-items-center rounded-full hover:bg-surface"><X className="h-3 w-3" /></button>
                      </span>
                    ))}
                  </div>
                ) : null}
                <div className="mt-2 flex gap-2">
                  <input value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTyped(); } }}
                    placeholder="Anyone else: email or phone number"
                    className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 text-small outline-none placeholder:text-fg-subtle focus:border-fg/50 focus:ring-2 focus:ring-fg/10" />
                  <Btn Icon={Plus} onClick={addTyped}>Add</Btn>
                </div>
              </Step>
            ) : null}

            {/* 4 — options */}
            <Step n={needsTo ? 4 : 3} title="Options">
              <div className="divide-y divide-line-subtle overflow-hidden rounded-xl border border-line bg-surface">
                {sub.image || sub.kind === 'ticket' ? (
                  <Toggle Icon={ImageIcon} label="Include the evidence" sub="Picture, a short GIF and the video clip" on={withEvidence} onChange={setWithEvidence} />
                ) : null}
                {sub.plate || sub.kind === 'report' ? (
                  <Toggle Icon={EyeOff} label="Hide number plates" sub="Message and PDF show GJ01 •• ••20, not the full plate" on={hidePlates} onChange={setHidePlates} />
                ) : null}
                {channel !== 'pdf' ? (
                  <div className="flex items-center gap-3 px-3.5 py-2.5">
                    <Link2 className="h-4 w-4 shrink-0 text-fg-muted" />
                    <div className="min-w-0 flex-1">
                      <p className="text-small font-semibold text-fg">Link stops working</p>
                      <p className="text-[10.5px] text-fg-muted">They see a view-only page; you can revoke it any time</p>
                    </div>
                    <Seg label="Link expiry" value={expiry} onChange={setExpiry} options={[{ id: '24h', label: '24 h' }, { id: '7d', label: '7 days' }, { id: 'never', label: 'Never' }]} />
                  </div>
                ) : null}
              </div>
              {needsTo ? (
                <label className="mt-3 block">
                  <span className="text-caption font-semibold text-fg-muted">Message</span>
                  <textarea value={msg} onChange={(e) => setMsg(e.target.value)} rows={6}
                    className="pk-scroll mt-1 w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 font-mono text-[11.5px] leading-relaxed text-fg-secondary outline-none focus:border-fg/50 focus:ring-2 focus:ring-fg/10" />
                </label>
              ) : null}
            </Step>

            {sentLog.length ? (
              <section>
                <h4 className="mb-1.5 text-caption font-semibold uppercase tracking-wide text-fg-subtle">Shared this session</h4>
                <ul className="flex flex-col gap-1">
                  {sentLog.slice(0, 4).map((s) => (
                    <li key={s.id} className="flex items-center gap-2 text-caption text-fg-muted">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success-ink" />
                      <span className="min-w-0 flex-1 truncate">{s.what} → {s.to} · {s.channel}</span>
                      <span className="shrink-0 tabular-nums text-fg-subtle">{clockTime(s.at)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </motion.div>
        )}
      </AnimatePresence>

      {!done ? (
        <footer className="sticky bottom-0 mt-auto flex items-center gap-2 border-t border-line bg-surface/95 px-5 py-3 backdrop-blur">
          <p className="min-w-0 flex-1 truncate text-caption text-fg-muted">
            {needsTo ? (people.length ? `To ${people.map((p) => p.name).join(', ')}` : 'Pick who gets it') : channel === 'link' ? 'Anyone with the link, after sign-in' : 'Opens the print window; choose “Save as PDF”'}
          </p>
          <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
          <Btn variant="primary" Icon={channel === 'pdf' ? Download : channel === 'link' ? Copy : Send} onClick={send}>
            {channel === 'pdf' ? 'Download PDF' : channel === 'link' ? 'Copy link' : `Send by ${chan.label}`}
          </Btn>
        </footer>
      ) : null}
    </div>
  );
}

function Step({ n, title, children }) {
  return (
    <section>
      <h4 className="mb-2 flex items-center gap-2 text-small font-semibold text-fg">
        <span className="grid h-5 w-5 place-items-center rounded-full bg-fg text-[10.5px] font-bold text-surface">{n}</span>
        {title}
      </h4>
      {children}
    </section>
  );
}

function Toggle({ Icon, label, sub, on, onChange }) {
  return (
    <div className="flex items-center gap-3 px-3.5 py-2.5">
      <Icon className="h-4 w-4 shrink-0 text-fg-muted" />
      <div className="min-w-0 flex-1">
        <p className="text-small font-semibold text-fg">{label}</p>
        <p className="text-[10.5px] text-fg-muted">{sub}</p>
      </div>
      <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
        className={cn('relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition', on ? 'bg-fg' : 'bg-line-strong')}>
        <span className={cn('inline-block h-4 w-4 rounded-full bg-white shadow transition', on ? 'translate-x-4' : 'translate-x-0.5')} />
      </button>
    </div>
  );
}

/** The message card as the client will receive it. */
function Preview({ sub, hidePlates, withEvidence, channel }) {
  const chat = channel === 'whatsapp' || channel === 'sms';
  return (
    <div className={cn('rounded-2xl p-3', chat ? 'bg-[color-mix(in_oklab,var(--success)_10%,var(--surface-sunken))]' : 'bg-surface-sunken')}>
      <div className={cn('overflow-hidden rounded-xl border border-line bg-surface shadow-sm', chat && 'max-w-[85%] rounded-tl-sm')}>
        {withEvidence && sub.image ? (
          <div className="relative">
            <img src={sub.image} alt="" className="aspect-[16/8] w-full object-cover" />
            {sub.kind === 'ticket' ? <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white"><Film className="h-3 w-3" />GIF + clip</span> : null}
          </div>
        ) : null}
        <div className="p-3">
          <p className="text-[10.5px] font-semibold uppercase tracking-wide text-fg-subtle">Drishyam Parking</p>
          <p className="mt-0.5 text-body font-bold text-fg">{sub.title}</p>
          <p className="text-caption text-fg-muted">{sub.sub}</p>
          {sub.plate ? <div className="mt-2"><Plate plate={hidePlates ? mask(sub.plate) : sub.plate} /></div> : null}
          {sub.stats ? (
            <div className="mt-2.5 grid grid-cols-4 gap-1.5">
              {sub.stats.map(([k, v]) => (
                <div key={k} className="rounded-lg bg-surface-sunken px-2 py-1.5">
                  <p className="text-[14px] font-extrabold leading-none tabular-nums text-fg">{v}</p>
                  <p className="mt-0.5 truncate text-[9.5px] text-fg-muted">{k}</p>
                </div>
              ))}
            </div>
          ) : null}
          <p className="mt-2 text-small leading-snug text-fg-secondary">{sub.body}</p>
          {channel !== 'pdf' ? (
            <p className="mt-2 inline-flex items-center gap-1 text-caption font-semibold text-fg"><Link2 className="h-3 w-3" />Open the live view</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/* ── PDF: a print-ready page in a new window ─────────────────────────────── */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function printReport(sub, { hidePlates, withEvidence }) {
  const w = window.open('', '_blank', 'width=900,height=1100');
  if (!w) { toast.error('Allow pop-ups to download the PDF'); return; }
  const img = withEvidence && sub.image ? new URL(sub.image, window.location.origin).href : null;
  const plate = sub.plate ? (hidePlates ? mask(sub.plate) : sub.plate) : null;
  const when = new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Drishyam Parking · ${esc(sub.title)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  * { box-sizing: border-box; }
  body { font: 13px/1.5 Inter, system-ui, -apple-system, Segoe UI, sans-serif; color: #0f172a; margin: 0; }
  .top { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #0f172a; padding-bottom: 10px; }
  .brand { font-weight: 800; font-size: 15px; letter-spacing: -.01em; }
  .brand span { color: #f97316; }
  .muted { color: #64748b; font-size: 11.5px; }
  h1 { font-size: 24px; margin: 18px 0 2px; letter-spacing: -.02em; }
  .plate { display: inline-flex; border: 1.5px solid #0f172a; border-radius: 4px; font: 700 14px ui-monospace, monospace; margin-top: 10px; }
  .plate b { background: #1e40af; color: #fff; font: 700 8px sans-serif; padding: 4px; display: flex; align-items: center; }
  .plate i { font-style: normal; padding: 4px 8px; letter-spacing: .08em; }
  img { width: 100%; border-radius: 8px; margin: 16px 0 4px; border: 1px solid #e2e8f0; }
  .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 16px 0; }
  .stat { border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px; }
  .stat b { display: block; font-size: 20px; letter-spacing: -.02em; }
  p.body { font-size: 14px; margin: 14px 0; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  td { padding: 8px 0; border-bottom: 1px solid #e2e8f0; }
  td:first-child { color: #64748b; width: 40%; }
  .foot { margin-top: 28px; padding-top: 10px; border-top: 1px solid #e2e8f0; }
</style></head><body>
  <div class="top"><div class="brand">Drishyam<span>.</span> Parking</div><div class="muted">${esc(SITE.name)} · ${esc(when)}</div></div>
  <h1>${esc(sub.title)}</h1>
  <div class="muted">${esc(sub.sub)}</div>
  ${plate ? `<div class="plate"><b>IND</b><i>${esc(plate)}</i></div>` : ''}
  ${img ? `<img src="${esc(img)}" alt="Evidence">` : ''}
  ${sub.stats ? `<div class="stats">${sub.stats.map(([k, v]) => `<div class="stat"><b>${esc(v)}</b><span class="muted">${esc(k)}</span></div>`).join('')}</div>` : ''}
  <p class="body">${esc(sub.body)}</p>
  <table>${(sub.rows || []).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
  <div class="foot muted">Generated by the Drishyam parking agent. ${hidePlates ? 'Number plates are partly hidden. ' : ''}Sample data (demo).</div>
  <script>window.onload = function () { setTimeout(function () { window.print(); }, 300); };${'<'}/script>
</body></html>`);
  w.document.close();
}
