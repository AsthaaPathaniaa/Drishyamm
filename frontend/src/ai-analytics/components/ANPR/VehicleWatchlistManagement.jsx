import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from '@/core/store/toastStore';
import {
  VEHICLE_WATCH_LEVELS, vehicleWatchLevel, vehicleWatchlistService,
} from '@/core/services/vehicleWatchlist';

/**
 * The watchlist rows are the ACCOUNT'S OWN, from the API. They used to come
 * from a fixture file, which meant a plate added here was never stored and a
 * plate read by a camera had nothing to be compared against — the screen
 * looked complete and did nothing.
 *
 * What is still demo data, and is labelled as such on screen: the metric strip
 * at the top (vehicles detected today and so on) and the evidence imagery.
 * Neither has an API behind it yet. A stored row carries no picture, so it
 * shows none rather than borrowing a stranger's: a fixture photograph beside a
 * real plate is evidence of something that never happened.
 */

/** One API row, in the shape this screen's table and modal already read. */
function asProfile(row) {
  const level = vehicleWatchLevel(row.watchLevel);
  return {
    id: row.id,
    plate: row.plate,
    watchLevel: row.watchLevel,
    reason: row.reason,
    category: level.label,
    risk: level.risk,
    riskLevel: level.tone === 'danger' ? 'critical' : 'warning',
    addedDate: String(row.createdAt || '').slice(0, 10),
    // Nothing below is stored against a watchlist plate. Shown as unknown
    // rather than invented, so the table never states a make or a keeper the
    // account never entered.
    make: 'Not recorded',
    color: '—',
    type: 'Vehicle',
    ownerName: row.ownerNote || 'Unknown',
    ownerPhoto: '',
    notes: row.ownerNote || 'No operational notes added.',
    lastSeen: 'Shown on Alerts when this plate is read',
    source: 'Watchlist',
    evidenceImage: null,
    evidenceVideo: null,
  };
}

// Exactly what the API stores, and nothing else. The old form asked for a
// make, a colour, a vehicle type, an owner name and an owner photo URL, none
// of which is kept anywhere — so every one of them was typed and discarded.
const emptyDraft = {
  plate: '',
  watchLevel: 'blacklist',
  reason: '',
  ownerNote: '',
};

function isDateInRange(value, from, to) {
  if (!value) return !from && !to;
  if (from && value < from) return false;
  if (to && value > to) return false;
  return true;
}

function RiskBadge({ risk }) {
  return <span className={`anpr-risk ${String(risk).toLowerCase()}`}>{risk}</span>;
}

// Still fixture numbers: nothing counts plate reads per day yet. Marked on
// screen rather than quietly left beside a table that is now real — a demo
// figure an operator mistakes for their own is worse than no figure.
const metricCards = [
  { label: 'Vehicles Detected', value: '1,842', delta: '+18% vs yesterday', icon: 'directions_car', tone: 'info' },
  { label: 'Unique Vehicles', value: '1,240', delta: '+16% vs yesterday', icon: 'car_rental', tone: 'violet' },
  { label: 'Blacklisted', value: '7', delta: '+27% vs yesterday', icon: 'block', tone: 'danger' },
  { label: 'Entry Count', value: '950', delta: '+14% vs yesterday', icon: 'login', tone: 'success' },
  { label: 'Exit Count', value: '892', delta: '+13% vs yesterday', icon: 'logout', tone: 'navy' },
];

// Counted from the account's own list, not from the fixture's four numbers.
// A summary that disagrees with the table under it is how somebody concludes
// the page is broken and stops trusting the rest of it.
const SUMMARY_ICONS = {
  blacklist: 'block', stolen: 'car_crash', vip: 'star', police_interest: 'verified_user',
};
const summaryOf = (vehicles) => VEHICLE_WATCH_LEVELS.map((level) => ({
  label: level.label,
  value: vehicles.filter((v) => v.watchLevel === level.id).length,
  icon: SUMMARY_ICONS[level.id],
  tone: level.tone,
}));

function VehicleModal({ vehicle, onClose, onJourney, onRelationship }) {
  if (!vehicle) return null;
  return (
    <div className="modal-overlay" onClick={onClose}>
      <section className="modal-box anpr-vehicle-modal" onClick={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2>{vehicle.plate}</h2>
            <p>{vehicle.make} / {vehicle.color} / {vehicle.type}</p>
          </div>
          <button className="icon-btn btn btn-ghost" onClick={onClose} aria-label="Close vehicle profile">
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>
        <div className="modal-body anpr-profile-body">
          {vehicle.evidenceImage && (
            <div className="anpr-modal-footage">
              {vehicle.evidenceVideo ? (
                <video src={vehicle.evidenceVideo} poster={vehicle.evidenceImage} controls muted playsInline preload="metadata" />
              ) : (
                <img
                  src={vehicle.evidenceImage}
                  alt={`${vehicle.plate} ANPR footage`}
                  loading="lazy"
                  decoding="async"
                  width={1280}
                  height={720}
                />
              )}
              <span className="mono">{vehicle.lastSeen}</span>
            </div>
          )}
          <div className="anpr-owner-card">
            <div className="anpr-owner-photo">
              {vehicle.ownerPhoto ? <img src={vehicle.ownerPhoto} alt={vehicle.ownerName} /> : <span className="material-symbols-outlined">person</span>}
            </div>
            <div>
              <span>Registered owner</span>
              <strong>{vehicle.ownerName || 'Unknown'}</strong>
              <small>{vehicle.source} / {vehicle.category}</small>
            </div>
          </div>
          <div className="anpr-profile-grid">
            {[
              ['Risk', vehicle.risk],
              ['Reason', vehicle.reason],
              ['Last Seen', vehicle.lastSeen],
              ['Added / Detected', vehicle.addedDate],
              ['Owner Name', vehicle.ownerName || 'Unknown'],
              ['Notes', vehicle.notes],
            ].map(([label, value]) => (
              <div key={label}>
                <span>{label}</span>
                <strong>{value}</strong>
              </div>
            ))}
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-ghost" onClick={onRelationship}>
            <span className="material-symbols-outlined icon-sm">hub</span>
            Relationship Graph
          </button>
          <button className="btn btn-primary" onClick={onJourney}>
            <span className="material-symbols-outlined icon-sm">route</span>
            Open Journey
          </button>
        </div>
      </section>
    </div>
  );
}

function AddVehicleModal({ draft, setDraft, onClose, onSave, saving }) {
  return (
    <div className="modal-overlay" onClick={onClose}>
      <section className="modal-box anpr-vehicle-modal" onClick={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2>Add Vehicle Profile</h2>
            <p>Add a detected or watchlisted vehicle with optional owner identity.</p>
          </div>
          <button className="icon-btn btn btn-ghost" onClick={onClose} aria-label="Close add vehicle">
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>
        <div className="modal-body">
          <div className="anpr-form-grid">
            <label>
              <span>Plate number</span>
              <input
                value={draft.plate}
                onChange={(event) => setDraft({ ...draft, plate: event.target.value })}
                placeholder="MH 12 AB 1234"
              />
              {/* Spacing and hyphens are the server's to strip, so the screen
                  and the matcher cannot disagree about what a plate is. */}
              <small>Spaces and hyphens are ignored.</small>
            </label>
            <label>
              <span>Watch level</span>
              <select value={draft.watchLevel} onChange={(event) => setDraft({ ...draft, watchLevel: event.target.value })}>
                {VEHICLE_WATCH_LEVELS.map((level) => (
                  <option key={level.id} value={level.id}>{level.label}</option>
                ))}
              </select>
            </label>
            <label className="wide">
              <span>Watch reason</span>
              <textarea
                value={draft.reason}
                onChange={(event) => setDraft({ ...draft, reason: event.target.value.slice(0, 500) })}
                placeholder="Why is this vehicle watched? The guard walking to the gate reads this."
              />
              <small>{draft.reason.length}/500 — required.</small>
            </label>
            <label className="wide">
              <span>Owner note (optional)</span>
              <textarea
                value={draft.ownerNote}
                onChange={(event) => setDraft({ ...draft, ownerNote: event.target.value.slice(0, 500) })}
                placeholder="A keeper's name or a case reference. Not sent with the alert."
              />
            </label>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={onSave} disabled={saving}>
            {saving ? 'Saving…' : 'Add Vehicle'}
          </button>
        </div>
      </section>
    </div>
  );
}

export default function VehicleWatchlistManagement() {
  const navigate = useNavigate();
  const [vehicles, setVehicles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [risk, setRisk] = useState('All');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [showSummary, setShowSummary] = useState(true);
  const [selected, setSelected] = useState(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState(emptyDraft);

  const load = useCallback(async () => {
    setLoading(true); setLoadError(null);
    try {
      const rows = await vehicleWatchlistService.list();
      setVehicles((Array.isArray(rows) ? rows : []).map(asProfile));
    } catch (err) {
      // An empty table and an unreachable one look identical, and the
      // difference matters: one means no plates are watched, the other means
      // nobody knows which are.
      setLoadError(err?.response?.data?.message || err?.message || 'Could not load the vehicle watchlist.');
      setVehicles([]);
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return vehicles.filter((vehicle) => {
      if (risk !== 'All' && vehicle.risk !== risk) return false;
      if (!isDateInRange(vehicle.addedDate, dateFrom, dateTo)) return false;
      if (!query) return true;
      return [vehicle.plate, vehicle.make, vehicle.color, vehicle.type, vehicle.risk, vehicle.ownerName, vehicle.lastSeen, vehicle.notes, vehicle.reason]
        .some((value) => String(value).toLowerCase().includes(query));
    });
  }, [dateFrom, dateTo, risk, search, vehicles]);

  const saveDraft = async () => {
    if (saving) return;
    const plate = draft.plate.trim();
    const reason = draft.reason.trim();
    // Checked here so the operator is told before the request is, but the
    // server checks the same two things: this is a convenience, not the rule.
    if (!plate || !reason) {
      toast.error('A plate and a reason are both required', 'The reason is what the guard at the gate is told.');
      return;
    }
    setSaving(true);
    try {
      const row = await vehicleWatchlistService.create({
        plate, watchLevel: draft.watchLevel, reason, ownerNote: draft.ownerNote.trim() || null,
      });
      setVehicles((prev) => [asProfile(row), ...prev]);
      setDraft(emptyDraft);
      setAdding(false);
      toast.success(`${row.plate} is on the watchlist`, 'A read of this plate now raises an alert.');
    } catch (err) {
      // 409 is the per-account unique plate: it is already listed, which is
      // not a failure the operator needs to fix, only to know about.
      toast.error('Could not add the vehicle', err?.response?.data?.message || err?.message);
    } finally { setSaving(false); }
  };

  const removeVehicle = async (vehicle) => {
    if (saving) return;
    setSaving(true);
    try {
      await vehicleWatchlistService.remove(vehicle.id);
      setVehicles((prev) => prev.filter((v) => v.id !== vehicle.id));
      toast.success(`${vehicle.plate} removed`, 'Reads of this plate no longer raise an alert.');
    } catch (err) {
      toast.error('Could not remove the vehicle', err?.response?.data?.message || err?.message);
    } finally { setSaving(false); }
  };

  return (
    <main className="anpr-watchlist-page">
      <div className="anpr-section-head">
        <div>
          <h2>Vehicle Watchlist</h2>
          <p>All detected vehicle profiles retained for investigation and future policy-driven retention.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setAdding(true)}>
          <span className="material-symbols-outlined icon-sm">add</span>
          Add Vehicle
        </button>
      </div>

      <section className="anpr-watchlist-intel">
        <div className="anpr-watch-metrics">
          <p className="anpr-demo-note">
            Sample figures — daily vehicle counts are not recorded yet. The watchlist below is your account’s own.
          </p>
          {metricCards.map((metric) => (
            <article className={`anpr-watch-metric ${metric.tone}`} key={metric.label}>
              <span className="material-symbols-outlined">{metric.icon}</span>
              <div>
                <small>{metric.label}</small>
                <strong>{metric.value}</strong>
                <em>{metric.delta}</em>
              </div>
            </article>
          ))}
        </div>

        <aside className={`card anpr-watch-summary ${showSummary ? '' : 'is-collapsed'}`}>
          <div className="anpr-watch-summary-head">
            <div>
              <h3>Watchlist Summary</h3>
              <p>Category counts for retained vehicle profiles.</p>
            </div>
            <button className="btn btn-ghost icon-btn" onClick={() => setShowSummary(!showSummary)} aria-label="Toggle watchlist summary">
              <span className="material-symbols-outlined">{showSummary ? 'visibility_off' : 'visibility'}</span>
            </button>
          </div>
          {showSummary && (
            <div className="anpr-watch-summary-grid">
              {summaryOf(vehicles).map((item) => (
                <div className={`anpr-watch-summary-card ${item.tone}`} key={item.label}>
                  <span className="material-symbols-outlined">{item.icon}</span>
                  <div>
                    <strong>{item.value}</strong>
                    <small>{item.label}</small>
                  </div>
                </div>
              ))}
            </div>
          )}
        </aside>
      </section>

      <div className="anpr-watch-toolbar">
        <label className="search-box">
          <span className="material-symbols-outlined icon-sm">search</span>
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search plate, owner, make, location, notes..." />
        </label>
        <select value={risk} onChange={(event) => setRisk(event.target.value)}>
          <option>All</option>
          <option>Critical</option>
          <option>High</option>
          <option>Normal</option>
        </select>
        <label className="anpr-date-filter">
          <span>From</span>
          <input type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} />
        </label>
        <label className="anpr-date-filter">
          <span>To</span>
          <input type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} />
        </label>
        {(dateFrom || dateTo) && (
          <button className="btn btn-ghost" type="button" onClick={() => { setDateFrom(''); setDateTo(''); }}>
            Clear Dates
          </button>
        )}
      </div>

      <section className="card anpr-watch-table">
        <table className="data-table">
          <thead>
            <tr>
              <th>Vehicle</th>
              <th>Risk</th>
              <th>Owner</th>
              <th>Retained Date</th>
              <th>Last Seen</th>
              <th>Source</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7}>Loading the vehicle watchlist…</td></tr>
            ) : loadError ? (
              // Not "no vehicles": an empty table and an unreachable one mean
              // opposite things, and only one of them is safe to act on.
              <tr><td colSpan={7}>
                {loadError}{' '}
                <button className="btn btn-ghost" type="button" onClick={load}>Try again</button>
              </td></tr>
            ) : !filtered.length ? (
              <tr><td colSpan={7}>
                {vehicles.length
                  ? 'No vehicles match these filters.'
                  : 'No vehicles are watched yet. Add a plate and a read of it will raise an alert.'}
              </td></tr>
            ) : null}
            {filtered.map((vehicle) => (
              <tr key={vehicle.id}>
                <td>
                  <strong className="mono">{vehicle.plate}</strong>
                  <small>{vehicle.make} / {vehicle.color} / {vehicle.type}</small>
                </td>
                <td><RiskBadge risk={vehicle.risk} /></td>
                <td>{vehicle.ownerName || 'Unknown'}</td>
                <td>{vehicle.addedDate}</td>
                <td>{vehicle.lastSeen}</td>
                <td>{vehicle.source}</td>
                <td>
                  <div className="anpr-inline-actions">
                    <button className="btn btn-ghost" onClick={() => setSelected(vehicle)}>Profile</button>
                    <button className="btn btn-primary" onClick={() => navigate(`/ai-analytics/vehicle/journey?plate=${vehicle.plate}`)}>Journey</button>
                    {/* Removing the plate is what stops the alerts, so the
                        control that stops them is on the row that causes
                        them. */}
                    <button
                      className="btn btn-ghost"
                      type="button"
                      disabled={saving}
                      onClick={() => removeVehicle(vehicle)}
                    >
                      Remove
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <VehicleModal
        vehicle={selected}
        onClose={() => setSelected(null)}
        onJourney={() => navigate(`/ai-analytics/vehicle/journey?plate=${selected?.plate}`)}
        onRelationship={() => navigate(`/ai-analytics/vehicle/relationship?plate=${selected?.plate}`)}
      />
      {adding && (
        <AddVehicleModal
          draft={draft}
          setDraft={setDraft}
          onClose={() => setAdding(false)}
          onSave={saveDraft}
          saving={saving}
        />
      )}
    </main>
  );
}
