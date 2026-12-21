import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, getActingFarmId, setActingFarmId } from '../api/client';
import { useAuth } from '../context/AuthContext';
import Spinner from '../components/Spinner';

const ROLE_LABEL = {
  listings: 'Manage listings',
  fulfillment: 'Fulfil orders',
  reports: 'View reports',
};

const s = {
  page:  { maxWidth: 800, margin: '0 auto', padding: 24 },
  title: { fontSize: 24, fontWeight: 700, color: '#2d6a4f', marginBottom: 4 },
  sub:   { color: '#666', fontSize: 14, marginBottom: 20 },
  card:  { background: '#fff', borderRadius: 12, padding: 20, boxShadow: '0 1px 8px #0001', marginBottom: 20 },
  input: { padding: '8px 10px', border: '1px solid #ccc', borderRadius: 6, fontSize: 14, width: '100%', boxSizing: 'border-box' },
  btn:   { padding: '8px 14px', border: 'none', borderRadius: 6, cursor: 'pointer', fontWeight: 600, background: '#2d6a4f', color: '#fff' },
  ghost: { padding: '5px 10px', border: '1px solid #ccc', borderRadius: 6, cursor: 'pointer', fontSize: 12, background: '#fff' },
  row:   { display: 'flex', justifyContent: 'space-between', gap: 12, padding: '12px 0', borderBottom: '1px solid #f0f0f0', flexWrap: 'wrap' },
  msg:   { padding: '10px 14px', borderRadius: 8, marginBottom: 12, fontSize: 14 },
};

function RoleBoxes({ value, onChange }) {
  const toggle = (role) => onChange(value.includes(role) ? value.filter((r) => r !== role) : [...value, role]);
  return (
    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
      {Object.entries(ROLE_LABEL).map(([role, label]) => (
        <label key={role} style={{ fontSize: 13 }}>
          <input type="checkbox" checked={value.includes(role)} onChange={() => toggle(role)} /> {label}
        </label>
      ))}
    </div>
  );
}

/** Staff view: farms this account can work for. */
function StaffPanel({ onMessage }) {
  const [farms, setFarms] = useState([]);
  const [acting, setActing] = useState(getActingFarmId());

  useEffect(() => {
    api.getMyFarmMemberships().then((r) => setFarms(r.data || [])).catch(() => {});
  }, []);

  if (farms.length === 0) return null;
  const choose = (id) => {
    setActingFarmId(id);
    setActing(id);
    onMessage({ type: 'ok', text: id ? 'Now working for the selected farm. Your actions are recorded under your own account.' : 'Back to your own account.' });
  };
  return (
    <div style={s.card}>
      <h2 style={{ fontSize: 16, marginTop: 0 }}>Farms you work for</h2>
      {farms.map((f) => (
        <div key={f.owner_id} style={s.row}>
          <div>
            <strong>{f.farm_name}</strong>
            <div style={{ fontSize: 12, color: '#666' }}>{f.roles.map((r) => ROLE_LABEL[r]).join(', ')}</div>
          </div>
          {String(acting) === String(f.owner_id)
            ? <button style={s.ghost} onClick={() => choose(null)}>Stop working for this farm</button>
            : <button style={s.btn} onClick={() => choose(f.owner_id)}>Work for this farm</button>}
        </div>
      ))}
      <p style={{ fontSize: 12, color: '#888', marginBottom: 0 }}>
        While you work for a farm you can only do what your roles allow. Payouts and staff settings stay with the owner.
      </p>
    </div>
  );
}

/** Owner view: invite, edit and remove staff, and see their activity. */
function OwnerPanel({ onMessage }) {
  const [members, setMembers] = useState([]);
  const [activity, setActivity] = useState([]);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [roles, setRoles] = useState(['listings']);
  const [invite, setInvite] = useState(null);
  const [editing, setEditing] = useState(null); // { id, roles }

  const load = useCallback(async () => {
    try {
      const [team, log] = await Promise.all([api.getFarmTeam(), api.getFarmActivity()]);
      setMembers(team.data || []);
      setActivity(log.data || []);
    } catch (e) {
      onMessage({ type: 'error', text: e.message || 'Could not load your team' });
    } finally {
      setLoading(false);
    }
  }, [onMessage]);

  useEffect(() => { load(); }, [load]);

  const send = async (e) => {
    e.preventDefault();
    try {
      const res = await api.inviteFarmStaff(email, roles);
      setInvite(res.data);
      setEmail('');
      await load();
    } catch (err) {
      onMessage({ type: 'error', text: err.message || 'Could not send the invitation' });
    }
  };

  const act = async (fn, okText) => {
    try { await fn(); onMessage({ type: 'ok', text: okText }); await load(); }
    catch (err) { onMessage({ type: 'error', text: err.message || 'Something went wrong' }); }
  };

  if (loading) return <Spinner />;
  return (
    <>
      <form style={s.card} onSubmit={send}>
        <h2 style={{ fontSize: 16, marginTop: 0 }}>Invite staff</h2>
        <label style={{ fontSize: 12, color: '#555' }} htmlFor="staff-email">Their account email</label>
        <input id="staff-email" type="email" required style={s.input} value={email} onChange={(e) => setEmail(e.target.value)} />
        <div style={{ margin: '10px 0' }}><RoleBoxes value={roles} onChange={setRoles} /></div>
        <button type="submit" style={s.btn} disabled={roles.length === 0}>Create invitation</button>
        {invite && (
          <div style={{ ...s.msg, background: '#f8fdf9', border: '1px solid #b7e4c7', marginTop: 12 }}>
            Share this link with {invite.email}. It is shown only once, and only that account can use it:
            <div style={{ wordBreak: 'break-all', fontFamily: 'monospace', marginTop: 6 }}>
              {window.location.origin}{invite.accept_path}
            </div>
          </div>
        )}
      </form>

      <div style={s.card}>
        <h2 style={{ fontSize: 16, marginTop: 0 }}>Your team</h2>
        {members.length === 0 ? <p style={{ color: '#888' }}>No staff yet.</p> : members.map((m) => (
          <div key={m.id} style={s.row}>
            <div>
              <strong>{m.email}</strong> <span style={{ fontSize: 12, color: m.status === 'active' ? '#2d6a4f' : '#856404' }}>({m.status})</span>
              {editing && editing.id === m.id
                ? <div style={{ marginTop: 6 }}><RoleBoxes value={editing.roles} onChange={(r) => setEditing({ id: m.id, roles: r })} /></div>
                : <div style={{ fontSize: 12, color: '#666' }}>{m.roles.map((r) => ROLE_LABEL[r]).join(', ')}</div>}
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
              {editing && editing.id === m.id ? (
                <>
                  <button style={s.btn} disabled={editing.roles.length === 0}
                    onClick={() => act(() => api.updateFarmStaff(m.id, editing.roles), 'Roles updated').then(() => setEditing(null))}>Save</button>
                  <button style={s.ghost} onClick={() => setEditing(null)}>Cancel</button>
                </>
              ) : (
                <>
                  <button style={s.ghost} onClick={() => setEditing({ id: m.id, roles: m.roles })}>Change roles</button>
                  <button style={{ ...s.ghost, color: '#c0392b' }}
                    onClick={() => act(() => api.removeFarmStaff(m.id), m.status === 'invited' ? 'Invitation withdrawn' : 'Staff member removed')}>
                    {m.status === 'invited' ? 'Withdraw' : 'Remove'}
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>

      <div style={s.card}>
        <h2 style={{ fontSize: 16, marginTop: 0 }}>Staff activity</h2>
        {activity.length === 0 ? <p style={{ color: '#888' }}>No staff activity yet.</p> : activity.map((a) => (
          <div key={a.id} style={{ fontSize: 13, padding: '6px 0', borderBottom: '1px solid #f4f4f4' }}>
            <strong>{a.actor_name}</strong> ({a.actor_email}) {a.method} {a.path}
            <span style={{ color: '#888' }}> · {String(a.created_at).replace('T', ' ').slice(0, 19)}</span>
          </div>
        ))}
      </div>
    </>
  );
}

export default function Team() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [msg, setMsg] = useState(null);
  const token = params.get('token');

  // Accepting an invitation happens when the invited person opens the link.
  useEffect(() => {
    if (!token) return;
    api.acceptFarmInvitation(token)
      .then(() => setMsg({ type: 'ok', text: 'Invitation accepted. You can now work for this farm from the list below.' }))
      .catch((e) => setMsg({ type: 'error', text: e.message || 'This invitation could not be accepted' }))
      .finally(() => setParams({}, { replace: true }));
  }, [token, setParams]);

  return (
    <div style={s.page}>
      <h1 style={s.title}>Farm team</h1>
      <p style={s.sub}>
        Staff sign in with their own account and can only do what their role allows. Payouts and the team itself stay with the farm owner.
      </p>
      {msg && (
        <div role="status" style={{ ...s.msg, background: msg.type === 'ok' ? '#d8f3dc' : '#fee', color: msg.type === 'ok' ? '#2d6a4f' : '#c0392b' }}>
          {msg.text}
        </div>
      )}
      <StaffPanel onMessage={setMsg} />
      {user?.role === 'farmer' && <OwnerPanel onMessage={setMsg} />}
    </div>
  );
}
