/**
 * Step 3 — Access authorisation & whitelist.
 *
 * The whole step hangs off one radio: a Public zone has no whitelist to write,
 * and a Strict-lockout zone has one that would never be consulted. Both hide
 * the selectors rather than disabling them, because a greyed-out list of names
 * invites an operator to believe the names still mean something.
 *
 * The honest limitation, stated in the UI and not just here: there is no
 * directory service behind this app. A "role" is a label attached to a name on
 * this screen, not something looked up and verified. So the individual
 * whitelist is the part that actually decides access, and roles are a way to
 * organise it.
 */
import { useMemo, useState } from 'react';
import {
  AlertTriangle, Check, CircleAlert, Clock, Info, Plus, ShieldCheck, UserPlus, Users, X,
} from 'lucide-react';
import { Field, InfoTip, Segmented } from '../components/bits';
import {
  ACCESS_MODES, DEFAULT_ROLES, SCHEDULE_MODES,
  SELECTABLE_ACCESS_MODES, accessModeUnavailable, entryAlertNote,
} from './access-data';
import { zoneCoverage } from '@/core/services/zoneDetector';

const INPUT = 'mt-1 w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-body text-fg placeholder:text-fg-subtle focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/25';

export default function StepAccess({
  access, onChange, suggestions = [], suggestionsNote = '', severity, alertAfterSec, onRule,
  camera = null, onEnableBodyDetection, enablingBody = false, bodyNote = '',
}) {
  const [query, setQuery] = useState('');
  const [newRole, setNewRole] = useState('');

  const set = (patch) => onChange({ ...access, ...patch });

  const roles = useMemo(
    () => Array.from(new Set([...DEFAULT_ROLES, ...(access.roles || [])])),
    [access.roles],
  );

  // Names the cameras have actually recognised, or that are enrolled in the
  // organisation's watchlist — minus whoever is already on the list.
  // Suggesting a name that is already whitelisted is just a way to create
  // duplicates.
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const already = new Set((access.people || []).map((p) => p.name.toLowerCase()));
    return suggestions
      .filter((s) => !already.has(s.name.toLowerCase()))
      .filter((s) => !q || s.name.toLowerCase().includes(q) || String(s.id || '').toLowerCase().includes(q))
      .slice(0, 6);
  }, [query, suggestions, access.people]);

  const addPerson = (person) => {
    if (!person?.name?.trim()) return;
    const exists = (access.people || []).some((p) => p.name.toLowerCase() === person.name.trim().toLowerCase());
    if (exists) return;
    set({ people: [...(access.people || []), { id: person.id || '', name: person.name.trim(), role: person.role || '' }] });
    setQuery('');
  };

  const restricted = access.mode === 'restricted';
  // Set when this zone is in a mode that is no longer offered -- today only
  // 'restricted', whose allow-list the engine cannot enforce. Existing zones
  // keep the mode and gain an explanation; new zones cannot pick it.
  const unavailableReason = accessModeUnavailable(access.mode);

  // What this zone will and will not catch on THIS camera, given which
  // detectors are running on it. Null when there is nothing worth saying --
  // a public zone, or a lockout already covered by body detection.
  const coverage = camera ? zoneCoverage(camera, access.mode) : null;

  // Which of the modes on offer actually alarms. Derived in access-data.js
  // from the same list the radio renders, so the sentence cannot outlive the
  // mode set it describes -- null when it would no longer be true.
  const entryAlert = entryAlertNote();

  return (
    <div className="flex flex-col gap-3">
      <Group icon={ShieldCheck} title="Who may enter">
        {/* A zone already saved in an unavailable mode keeps showing that mode,
            so the operator sees what the zone IS, not a silently different
            thing. It just cannot be chosen, and the reason is stated below. */}
        <Segmented
          compact
          name="Who may enter"
          onChange={(v) => set({ mode: v })}
          options={unavailableReason ? ACCESS_MODES : SELECTABLE_ACCESS_MODES}
          value={access.mode}
        />

        {/* The other half of what this list means. The reason the THIRD mode
            is missing has always been shown (below); that of the two left,
            only one alarms, was not -- so Counting only read as a neutral
            default rather than as "this zone will never raise an entry
            alert". Quiet grey: it is a fact about the choices, not a warning
            about this zone, which is what the lines under it are for. */}
        {entryAlert ? (
          <p className="mt-1.5 text-small leading-relaxed text-fg-subtle">{entryAlert}</p>
        ) : null}

        {unavailableReason ? (
          <p className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-warning-line bg-warning-soft px-2.5 py-2 text-small leading-relaxed text-warning-ink">
            <CircleAlert className="mt-px h-3.5 w-3.5 shrink-0" strokeWidth={2.25} />
            <span>
              <strong>This zone behaves as a strict lockout.</strong> {unavailableReason}
              {' '}Everyone who enters raises a breach, including the roles listed below.
            </span>
          </p>
        ) : null}

        {access.mode === 'lockout' ? (
          <p className="mt-1.5 flex items-center gap-1.5 text-small font-semibold text-danger-ink">
            <CircleAlert className="h-3.5 w-3.5 shrink-0" strokeWidth={2.25} />
            Capacity held at 0 — any presence is a breach.
          </p>
        ) : null}

        {/* What the zone actually catches, and the switch that changes it.
            Off is a legitimate choice; a SILENT off on a security control is
            not -- a lockout zone with face-only detection misses the intruder
            who knows where the camera is, which is the one it was drawn for. */}
        {coverage ? (
          <Coverage
            busy={enablingBody}
            coverage={coverage}
            note={bodyNote}
            onEnable={onEnableBodyDetection}
          />
        ) : null}
      </Group>

      {/* How loud, and how soon. Both are armed on the server alongside the
          whitelist, so they sit with it rather than with the capacity numbers
          -- an intrusion severity has nothing to do with how full a room is. */}
      {access.mode !== 'public' ? (
        <Group icon={AlertTriangle} title="Alert behaviour">
          <div className="grid grid-cols-2 gap-2">
            <Field
              hintAs="tooltip"
              hint="Sets the tone of the breach row and how hard the alert pushes."
              htmlFor="z-sev"
              label="Breach severity"
            >
              <select className={INPUT} id="z-sev" onChange={(e) => onRule({ severity: e.target.value })} value={severity}>
                <option value="critical">Critical</option>
                <option value="warn">Warning</option>
                <option value="info">Info</option>
              </select>
            </Field>
            <Field
              hintAs="tooltip"
              hint="A debounce, not the loitering ceiling: how long someone must be inside before it counts as an intrusion."
              htmlFor="z-delay"
              label="Alert after"
            >
              <select className={INPUT} id="z-delay" onChange={(e) => onRule({ alertAfterSec: Number(e.target.value) })} value={alertAfterSec}>
                <option value={0}>Instantly</option>
                <option value={3}>3 seconds</option>
                <option value={5}>5 seconds</option>
                <option value={10}>10 seconds</option>
                <option value={30}>30 seconds</option>
              </select>
            </Field>
          </div>
        </Group>
      ) : null}

      {/* Hidden, not disabled: a greyed-out whitelist still reads as a rule that
          is in force somewhere. */}
      {restricted ? (
        <>
          <Group
            icon={Users}
            info="There is no staff directory wired to this app yet, so a role only grants access to people you tag with it in the whitelist below. The individual list is what the detector actually checks."
            title="Authorized roles"
          >
            <div className="flex flex-wrap gap-1.5">
              {roles.map((r) => {
                const on = (access.roles || []).includes(r);
                return (
                  <button
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-body font-semibold transition ${
                      on ? 'border-brand bg-brand-soft text-brand-ink' : 'border-line bg-surface text-fg-muted hover:border-brand/40 hover:text-fg'
                    }`}
                    key={r}
                    onClick={() => set({
                      roles: on ? access.roles.filter((x) => x !== r) : [...(access.roles || []), r],
                    })}
                    type="button"
                  >
                    {on ? <Check className="h-3 w-3" strokeWidth={3} /> : <Plus className="h-3 w-3" strokeWidth={2.5} />}
                    {r}
                  </button>
                );
              })}
            </div>

            <div className="mt-2 flex gap-2">
              <input
                className={`${INPUT} mt-0 flex-1`}
                onChange={(e) => setNewRole(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || !newRole.trim()) return;
                  e.preventDefault();
                  set({ roles: [...(access.roles || []), newRole.trim()] });
                  setNewRole('');
                }}
                placeholder="Add another role…"
                value={newRole}
              />
              <button
                className="shrink-0 rounded-lg border border-line px-3 text-body font-semibold text-fg-secondary transition hover:bg-surface-sunken disabled:opacity-40"
                disabled={!newRole.trim()}
                onClick={() => { set({ roles: [...(access.roles || []), newRole.trim()] }); setNewRole(''); }}
                type="button"
              >
                Add
              </button>
            </div>

          </Group>

          <Group icon={UserPlus} title="Individual whitelist">
            <Field
              hintAs="tooltip"
              hint="Search the people enrolled under Known people and anyone these cameras have recognised, or type any name or employee ID and press Enter."
              htmlFor="wl-search"
              label="Add a person"
            >
              <input
                className={INPUT}
                id="wl-search"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && query.trim()) {
                    e.preventDefault();
                    addPerson({ name: query, id: '' });
                  }
                }}
                placeholder="Name or employee ID…"
                value={query}
              />
            </Field>

            {/* The enrolled half of the list is missing. Said here, beside the
                search it affects, because the risk is specific: a short list
                reads as "they are not enrolled", and the operator types a
                name from memory instead. */}
            {suggestionsNote ? (
              <p className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-warning-line bg-warning-soft px-2.5 py-1.5 text-small font-semibold text-warning-ink" role="status">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={2.25} />
                <span>{suggestionsNote}</span>
              </p>
            ) : null}

            {matches.length ? (
              <ul className="mt-1.5 flex flex-col gap-1 rounded-lg border border-line bg-surface-sunken p-1">
                {matches.map((s) => (
                  <li key={s.name}>
                    <button
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-body text-fg-secondary transition hover:bg-brand-soft hover:text-brand-ink"
                      onClick={() => addPerson(s)}
                      type="button"
                    >
                      <Plus className="h-3 w-3 shrink-0" strokeWidth={2.5} />
                      <span className="flex-1 truncate font-semibold">{s.name}</span>
                      <span className="shrink-0 text-small text-fg-subtle">{s.source}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}

            {access.people?.length ? (
              <ul className="mt-2 flex flex-col gap-1">
                {access.people.map((p) => (
                  <li
                    className="flex items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5"
                    key={p.name}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-semibold text-fg">{p.name}</span>
                      {p.id ? <span className="block truncate text-small text-fg-subtle">ID {p.id}</span> : null}
                    </span>
                    <select
                      className="h-7 shrink-0 rounded-md border border-line bg-surface px-1.5 text-small text-fg-secondary focus:border-brand focus:outline-none"
                      onChange={(e) => set({
                        people: access.people.map((q) => (q.name === p.name ? { ...q, role: e.target.value } : q)),
                      })}
                      value={p.role || ''}
                    >
                      <option value="">No role</option>
                      {roles.map((r) => <option key={r} value={r}>{r}</option>)}
                    </select>
                    <button
                      aria-label={`Remove ${p.name}`}
                      className="shrink-0 rounded p-1 text-fg-subtle transition hover:bg-danger-soft hover:text-danger-ink"
                      onClick={() => set({ people: access.people.filter((q) => q.name !== p.name) })}
                      type="button"
                    >
                      <X className="h-3.5 w-3.5" strokeWidth={2.5} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-small font-semibold text-warning-ink">
                Nobody whitelisted — everyone inside is a breach.
              </p>
            )}
          </Group>

          <Group icon={Clock} title="Access schedule">
            <Segmented compact name="Access schedule" onChange={(v) => set({ scheduleMode: v })} options={SCHEDULE_MODES} value={access.scheduleMode} />

            {access.scheduleMode === 'hours' ? (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <Field htmlFor="acc-start" label="Access from">
                  <input
                    className={INPUT}
                    id="acc-start"
                    onChange={(e) => set({ scheduleHours: [e.target.value, access.scheduleHours?.[1] || '17:00'] })}
                    type="time"
                    value={access.scheduleHours?.[0] || '09:00'}
                  />
                </Field>
                <Field htmlFor="acc-end" label="Access until">
                  <input
                    className={INPUT}
                    id="acc-end"
                    onChange={(e) => set({ scheduleHours: [access.scheduleHours?.[0] || '09:00', e.target.value] })}
                    type="time"
                    value={access.scheduleHours?.[1] || '17:00'}
                  />
                </Field>
              </div>
            ) : null}
          </Group>
        </>
      ) : null}
    </div>
  );
}

/**
 * What this zone catches, what it misses, and the one switch that changes it.
 *
 * Written as two lists rather than a paragraph because the operator's question
 * is not "is this configured correctly" but "will this catch the person I am
 * worried about" -- and that is answered by reading the misses.
 *
 * `blocked` is a zone that cannot work at all (no detector on the camera);
 * `warning` is a face-only lockout, which works but has a hole in it. Both
 * offer the switch inline: making the operator leave the editor, find Camera
 * Setup and come back is how a security control ends up left as it was.
 */
function Coverage({
  coverage, onEnable, busy = false, note = '',
}) {
  const blocked = coverage.level === 'blocked';
  const tone = blocked
    ? 'border-danger-line bg-danger-soft text-danger-ink'
    : 'border-warning-line bg-warning-soft text-warning-ink';

  return (
    <div className={`mt-1.5 rounded-lg border px-2.5 py-2 text-small leading-relaxed ${tone}`}>
      <p className="flex items-start gap-1.5 font-semibold">
        <CircleAlert className="mt-px h-3.5 w-3.5 shrink-0" strokeWidth={2.25} />
        <span>{coverage.headline}</span>
      </p>

      {coverage.catches.length ? (
        <>
          <p className="mt-1.5 font-semibold">Catches</p>
          <ul className="list-disc pl-4">
            {coverage.catches.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </>
      ) : null}

      <p className="mt-1.5 font-semibold">Does not catch</p>
      <ul className="list-disc pl-4">
        {coverage.misses.map((line) => <li key={line}>{line}</li>)}
      </ul>

      <p className="mt-1.5">{coverage.reason}</p>

      {/* The switch, where the problem is one a switch fixes. A camera whose
          AI is off entirely does not get it: it would save and change nothing. */}
      {coverage.offer && onEnable ? (
        <button
          className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-lg border border-current bg-surface px-2.5 font-semibold transition hover:bg-surface-sunken disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          disabled={busy}
          onClick={onEnable}
          type="button"
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" strokeWidth={2.25} />
          {busy ? 'Turning on…' : 'Catch people with no visible face'}
        </button>
      ) : null}

      {note ? <p className="mt-1.5 font-semibold">{note}</p> : null}
    </div>
  );
}

function Group({
  icon: Icon, title, info, children,
}) {
  return (
    <section>
      <p className="flex items-center gap-1.5 text-body font-semibold text-fg-secondary">
        <Icon className="h-3.5 w-3.5 shrink-0 text-brand" strokeWidth={2.25} />
        {title}
        {info ? <InfoTip label={`About ${title}`}>{info}</InfoTip> : null}
      </p>
      <div className="pt-1.5">{children}</div>
    </section>
  );
}
