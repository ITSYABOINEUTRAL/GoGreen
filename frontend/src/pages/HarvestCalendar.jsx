import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import Spinner from '../components/Spinner';

const s = {
  page:   { maxWidth: 900, margin: '0 auto', padding: 24 },
  title:  { fontSize: 24, fontWeight: 700, color: '#2d6a4f', marginBottom: 4 },
  sub:    { color: '#666', fontSize: 14, marginBottom: 20 },
  card:   { background: '#fff', borderRadius: 12, padding: 20, boxShadow: '0 1px 8px #0001', marginBottom: 20 },
  grid:   { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 },
  input:  { padding: '8px 10px', border: '1px solid #ccc', borderRadius: 6, fontSize: 14, width: '100%', boxSizing: 'border-box' },
  label:  { fontSize: 12, color: '#555', display: 'block', marginBottom: 3 },
  btn:    { padding: '8px 14px', border: 'none', borderRadius: 6, cursor: 'pointer', fontWeight: 600, background: '#2d6a4f', color: '#fff' },
  ghost:  { padding: '5px 10px', border: '1px solid #ccc', borderRadius: 6, cursor: 'pointer', fontSize: 12, background: '#fff' },
  month:  { fontWeight: 700, color: '#2d6a4f', margin: '18px 0 8px' },
  row:    { display: 'flex', justifyContent: 'space-between', gap: 12, padding: '12px 0', borderBottom: '1px solid #f0f0f0', flexWrap: 'wrap' },
  badge:  { fontSize: 11, padding: '2px 8px', borderRadius: 12, fontWeight: 600 },
  msg:    { padding: '10px 14px', borderRadius: 8, marginBottom: 12, fontSize: 14 },
};

const STATUS_STYLE = {
  planned:   { background: '#fff3cd', color: '#856404' },
  harvested: { background: '#d8f3dc', color: '#2d6a4f' },
  cancelled: { background: '#fee', color: '#c0392b' },
};

const EMPTY_FORM = { crop: '', unit: 'kg', expected_start: '', expected_end: '', estimated_quantity: '', notes: '' };

function monthKey(date) {
  return String(date).slice(0, 7);
}

function monthLabel(key) {
  const d = new Date(`${key}-01T00:00:00Z`);
  return d.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function isoDate(d) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function parseIso(iso) {
  return new Date(`${iso}T00:00:00Z`);
}

function addDays(iso, n) {
  const d = parseIso(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return isoDate(d);
}

function addMonths(key, n) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function longDate(iso) {
  return parseIso(iso).toLocaleDateString(undefined, {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
}

/** Monday-first grid of ISO dates covering the given month key (YYYY-MM). */
function monthGrid(key) {
  const [y, m] = key.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const offset = (first.getUTCDay() + 6) % 7; // Monday = 0
  const start = new Date(Date.UTC(y, m - 1, 1 - offset));
  const cells = [];
  for (let i = 0; i < 42; i += 1) {
    const d = new Date(start.getTime());
    d.setUTCDate(start.getUTCDate() + i);
    cells.push(isoDate(d));
  }
  return cells;
}

export default function HarvestCalendar() {
  const [plans, setPlans] = useState([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState(null);
  const [filters, setFilters] = useState({ from: '', to: '', crop: '', showCancelled: false });
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState(null);
  // Inline action panel: { id, kind: 'confirm' | 'draft', value }
  const [action, setAction] = useState(null);
  // Keyboard-navigable month view state
  const [viewMonth, setViewMonth] = useState(() => isoDate(new Date()).slice(0, 7));
  const [activeDate, setActiveDate] = useState(() => isoDate(new Date()));
  const [rangeStart, setRangeStart] = useState('');
  const [rangeEnd, setRangeEnd] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const dayRefs = useRef(new Map());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const query = {};
      if (filters.from) query.from = filters.from;
      if (filters.to) query.to = filters.to;
      if (filters.crop.trim()) query.crop = filters.crop.trim();
      const res = await api.getHarvestPlans(query);
      let data = res.data || [];
      if (filters.showCancelled) {
        const cancelled = await api.getHarvestPlans({ ...query, status: 'cancelled' });
        data = [...data, ...(cancelled.data || [])];
      }
      setPlans(data.sort((a, b) => a.expected_start.localeCompare(b.expected_start)));
    } catch (e) {
      setMsg({ type: 'error', text: e.message || 'Could not load harvest plans' });
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => { load(); }, [load]);

  const byMonth = useMemo(() => {
    const groups = new Map();
    for (const p of plans) {
      const key = monthKey(p.expected_start);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(p);
    }
    return [...groups.entries()];
  }, [plans]);

  const plansByDate = useMemo(() => {
    const map = new Map();
    for (const p of plans) {
      const start = p.expected_start.slice(0, 10);
      const end = p.expected_end.slice(0, 10);
      let cursor = start;
      let guard = 0;
      while (cursor <= end && guard < 400) {
        if (!map.has(cursor)) map.set(cursor, []);
        map.get(cursor).push(p);
        cursor = addDays(cursor, 1);
        guard += 1;
      }
    }
    return map;
  }, [plans]);

  const grid = useMemo(() => monthGrid(viewMonth), [viewMonth]);

  const focusDay = (iso) => {
    const el = dayRefs.current.get(iso);
    if (el) el.focus();
  };

  const goToDate = (iso, { announce = true } = {}) => {
    setActiveDate(iso);
    setViewMonth(iso.slice(0, 7));
    if (announce) setAnnouncement(longDate(iso));
    // Focus after the month view has re-rendered with the new roving tabindex.
    requestAnimationFrame(() => focusDay(iso));
  };

  const changeMonth = (delta) => {
    const nextMonth = addMonths(viewMonth, delta);
    const day = activeDate.slice(8, 10);
    const [y, m] = nextMonth.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const nextDate = `${nextMonth}-${String(Math.min(Number(day), lastDay)).padStart(2, '0')}`;
    setViewMonth(nextMonth);
    setActiveDate(nextDate);
    setAnnouncement(monthLabel(nextMonth));
    requestAnimationFrame(() => focusDay(nextDate));
  };

  const selectDate = (iso) => {
    setActiveDate(iso);
    if (!rangeStart || (rangeStart && rangeEnd)) {
      setRangeStart(iso);
      setRangeEnd('');
      setAnnouncement(`Range start ${longDate(iso)}`);
      return;
    }
    if (iso < rangeStart) {
      setRangeEnd(rangeStart);
      setRangeStart(iso);
      setAnnouncement(`Range ${longDate(iso)} to ${longDate(rangeStart)}`);
    } else {
      setRangeEnd(iso);
      setAnnouncement(`Range ${longDate(rangeStart)} to ${longDate(iso)}`);
    }
  };

  const onDayKeyDown = (e, iso) => {
    let handled = true;
    switch (e.key) {
      case 'ArrowLeft': goToDate(addDays(iso, -1)); break;
      case 'ArrowRight': goToDate(addDays(iso, 1)); break;
      case 'ArrowUp': goToDate(addDays(iso, -7)); break;
      case 'ArrowDown': goToDate(addDays(iso, 7)); break;
      case 'Home': goToDate(`${viewMonth}-01`); break;
      case 'End': {
        const [y, m] = viewMonth.split('-').map(Number);
        const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
        goToDate(`${viewMonth}-${String(lastDay).padStart(2, '0')}`);
        break;
      }
      case 'PageUp': changeMonth(-1); break;
      case 'PageDown': changeMonth(1); break;
      case 'Enter':
      case ' ':
        selectDate(iso);
        break;
      default:
        handled = false;
    }
    if (handled) e.preventDefault();
  };

  const run = async (fn, okText) => {
    setMsg(null);
    try {
      await fn();
      setMsg({ type: 'ok', text: okText });
      await load();
      return true;
    } catch (e) {
      setMsg({ type: 'error', text: e.message || 'Something went wrong' });
      return false;
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    const body = { ...form, estimated_quantity: Number(form.estimated_quantity) };
    const ok = await run(
      () => (editingId ? api.updateHarvestPlan(editingId, body) : api.createHarvestPlan(body)),
      editingId ? 'Plan updated' : 'Plan added',
    );
    if (ok) {
      setForm(EMPTY_FORM);
      setEditingId(null);
    }
  };

  const startEdit = (p) => {
    setEditingId(p.id);
    setForm({
      crop: p.crop, unit: p.unit, expected_start: p.expected_start.slice(0, 10), expected_end: p.expected_end.slice(0, 10),
      estimated_quantity: String(p.estimated_quantity), notes: p.notes || '',
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const submitAction = async () => {
    const { id, kind, value } = action;
    const ok = kind === 'confirm'
      ? await run(() => api.confirmHarvest(id, Number(value)), 'Harvest confirmed')
      : await run(() => api.createDraftListingFromPlan(id, Number(value)), 'Draft listing created. Publish it from your dashboard when you are ready.');
    if (ok) setAction(null);
  };

  return (
    <div style={s.page}>
      <h1 style={s.title}>Harvest calendar</h1>
      <p style={s.sub}>
        Plan upcoming harvests. Planned quantities are forecasts only: they are <strong>not</strong> counted as
        stock on any listing until you confirm the harvested amount.
      </p>

      {msg && (
        <div role="status" style={{ ...s.msg, background: msg.type === 'ok' ? '#d8f3dc' : '#fee', color: msg.type === 'ok' ? '#2d6a4f' : '#c0392b' }}>
          {msg.text}
        </div>
      )}

      <form style={s.card} onSubmit={submit}>
        <h2 style={{ fontSize: 16, marginTop: 0 }}>{editingId ? 'Edit plan' : 'Add a harvest plan'}</h2>
        <div style={s.grid}>
          <div><label style={s.label} htmlFor="hp-crop">Crop</label>
            <input id="hp-crop" style={s.input} required value={form.crop} onChange={(e) => setForm({ ...form, crop: e.target.value })} /></div>
          <div><label style={s.label} htmlFor="hp-start">Expected from</label>
            <input id="hp-start" type="date" style={s.input} required value={form.expected_start} onChange={(e) => setForm({ ...form, expected_start: e.target.value })} /></div>
          <div><label style={s.label} htmlFor="hp-end">Expected until</label>
            <input id="hp-end" type="date" style={s.input} required value={form.expected_end} onChange={(e) => setForm({ ...form, expected_end: e.target.value })} /></div>
          <div><label style={s.label} htmlFor="hp-qty">Estimated quantity</label>
            <input id="hp-qty" type="number" min="1" step="1" style={s.input} required value={form.estimated_quantity} onChange={(e) => setForm({ ...form, estimated_quantity: e.target.value })} /></div>
          <div><label style={s.label} htmlFor="hp-unit">Unit</label>
            <input id="hp-unit" style={s.input} value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} /></div>
        </div>
        <div style={{ marginTop: 10 }}>
          <label style={s.label} htmlFor="hp-notes">Notes (optional)</label>
          <input id="hp-notes" style={s.input} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
        </div>
        <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
          <button type="submit" style={s.btn}>{editingId ? 'Save changes' : 'Add plan'}</button>
          {editingId && <button type="button" style={s.ghost} onClick={() => { setEditingId(null); setForm(EMPTY_FORM); }}>Cancel edit</button>}
        </div>
      </form>

      <div style={s.card}>
        <div style={s.grid}>
          <div><label style={s.label} htmlFor="f-from">From</label>
            <input id="f-from" type="date" style={s.input} value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} /></div>
          <div><label style={s.label} htmlFor="f-to">To</label>
            <input id="f-to" type="date" style={s.input} value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} /></div>
          <div><label style={s.label} htmlFor="f-crop">Crop</label>
            <input id="f-crop" style={s.input} placeholder="Filter by crop" value={filters.crop} onChange={(e) => setFilters({ ...filters, crop: e.target.value })} /></div>
          <div style={{ display: 'flex', alignItems: 'flex-end' }}>
            <label style={{ fontSize: 13 }}><input type="checkbox" checked={filters.showCancelled} onChange={(e) => setFilters({ ...filters, showCancelled: e.target.checked })} /> Show cancelled</label>
          </div>
        </div>

        {loading ? <Spinner /> : byMonth.length === 0 ? (
          <p style={{ color: '#888' }}>No harvest plans in this range.</p>
        ) : byMonth.map(([key, items]) => (
          <section key={key}>
            <div style={s.month}>{monthLabel(key)}</div>
            {items.map((p) => (
              <div key={p.id} style={s.row}>
                <div>
                  <div style={{ fontWeight: 600 }}>
                    {p.crop} <span style={{ ...s.badge, ...STATUS_STYLE[p.status] }}>{p.status}</span>
                  </div>
                  <div style={{ fontSize: 13, color: '#666' }}>{p.expected_start.slice(0, 10)} to {p.expected_end.slice(0, 10)}</div>
                  <div style={{ fontSize: 13 }}>
                    {p.status === 'harvested'
                      ? <>Confirmed stock: <strong>{p.confirmed_quantity} {p.unit}</strong></>
                      : <>Planned: <strong>{p.estimated_quantity} {p.unit}</strong> <em style={{ color: '#888' }}>(forecast, not for sale)</em></>}
                  </div>
                  {p.draft_product_id && <div style={{ fontSize: 12, color: '#666' }}>Draft listing #{p.draft_product_id} (unpublished)</div>}
                  {p.notes && <div style={{ fontSize: 12, color: '#888' }}>{p.notes}</div>}
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                  {p.status === 'planned' && <button style={s.ghost} onClick={() => startEdit(p)}>Edit</button>}
                  {p.status === 'planned' && <button style={s.ghost} onClick={() => setAction({ id: p.id, kind: 'confirm', value: String(p.estimated_quantity) })}>Confirm harvest</button>}
                  {p.status !== 'cancelled' && !p.draft_product_id && <button style={s.ghost} onClick={() => setAction({ id: p.id, kind: 'draft', value: '' })}>Create draft listing</button>}
                  {p.status === 'planned' && <button style={{ ...s.ghost, color: '#c0392b' }} onClick={() => run(() => api.cancelHarvestPlan(p.id), 'Plan cancelled')}>Cancel plan</button>}
                </div>
                {action && action.id === p.id && (
                  <div style={{ flexBasis: '100%', display: 'flex', gap: 8, alignItems: 'center' }}>
                    <label style={{ fontSize: 13 }} htmlFor={`act-${p.id}`}>
                      {action.kind === 'confirm' ? `Harvested quantity (${p.unit})` : 'Price per unit (XLM)'}
                    </label>
                    <input id={`act-${p.id}`} type="number" min="0" step={action.kind === 'confirm' ? '1' : 'any'} style={{ ...s.input, width: 120 }}
                      value={action.value} onChange={(e) => setAction({ ...action, value: e.target.value })} />
                    <button style={s.btn} onClick={submitAction}>{action.kind === 'confirm' ? 'Confirm' : 'Create draft'}</button>
                    <button style={s.ghost} onClick={() => setAction(null)}>Close</button>
                  </div>
                )}
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
