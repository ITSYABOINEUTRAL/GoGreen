import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { showToast } from '../utils/toast';

const s = {
  page: { maxWidth: 860, margin: '0 auto', padding: 24 },
  title: { fontSize: 24, fontWeight: 700, color: '#2d6a4f', marginBottom: 6 },
  hint: { fontSize: 14, color: '#666', marginBottom: 20 },
  list: { display: 'flex', flexDirection: 'column', gap: 12 },
  card: { background: '#fff', borderRadius: 12, padding: 18, boxShadow: '0 1px 8px #0001', display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' },
  avatar: { width: 52, height: 52, borderRadius: '50%', objectFit: 'cover', background: '#d8f3dc', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24, flexShrink: 0 },
  details: { flex: 1, minWidth: 200 },
  name: { fontWeight: 700, fontSize: 16, color: '#2d6a4f' },
  meta: { fontSize: 13, color: '#777', marginTop: 4 },
  badge: { display: 'inline-block', fontSize: 11, background: '#d8f3dc', color: '#2d6a4f', borderRadius: 4, padding: '2px 7px', marginTop: 6 },
  actions: { display: 'flex', gap: 8, alignItems: 'center' },
  linkBtn: { background: 'none', border: 'none', color: '#2d6a4f', fontWeight: 600, cursor: 'pointer', minHeight: 44 },
  unfollowBtn: { background: '#fff', color: '#c0392b', border: '1px solid #c0392b', borderRadius: 8, padding: '8px 14px', cursor: 'pointer', fontWeight: 600, minHeight: 44 },
  empty: { color: '#aaa', fontSize: 14, padding: '32px 0', textAlign: 'center', background: '#fff', borderRadius: 12 },
  back: { fontSize: 13, color: '#2d6a4f', cursor: 'pointer', marginBottom: 16, display: 'inline-block' },
};

export default function FollowingFarmers() {
  const navigate = useNavigate();
  const { user } = useAuth() || {};
  const [farmers, setFarmers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);

  useEffect(() => {
    if (user?.role !== 'buyer') {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    api.getFollowingFarmers({ limit: 100 })
      .then(res => {
        if (active) setFarmers(res.data ?? []);
      })
      .catch(() => {
        if (active) setFarmers([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [user?.id, user?.role]);

  async function handleUnfollow(farmerId) {
    setBusyId(farmerId);
    try {
      await api.unfollowFarmer(farmerId);
      setFarmers(current => current.filter(farmer => Number(farmer.id ?? farmer.farmer_id) !== Number(farmerId)));
      showToast('You are no longer following this farmer.', 'success');
    } catch (e) {
      showToast(e.message || 'Could not unfollow farmer.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  if (user && user.role !== 'buyer') {
    return (
      <div style={s.page}>
        <div style={s.empty}>Only buyers can follow farmers.</div>
      </div>
    );
  }

  return (
    <div style={s.page}>
      <span style={s.back} onClick={() => navigate(-1)}>← Back</span>
      <div style={s.title}>Farmers you follow</div>
      <div style={s.hint}>Manage the farms whose new listings you want to hear about.</div>

      {loading ? (
        <div style={s.empty}>Loading…</div>
      ) : farmers.length === 0 ? (
        <div style={s.empty}>You are not following any farmers yet.</div>
      ) : (
        <div style={s.list}>
          {farmers.map(farmer => {
            const farmerId = farmer.id ?? farmer.farmer_id;
            return (
              <div key={farmerId} style={s.card}>
                {farmer.avatar_url
                  ? <img src={farmer.avatar_url} alt="" style={s.avatar} />
                  : <div style={s.avatar}>🌾</div>}
                <div style={s.details}>
                  <div style={s.name}>{farmer.name}</div>
                  {farmer.location && <div style={s.meta}>📍 {farmer.location}</div>}
                  {farmer.bio && <div style={s.meta}>{farmer.bio}</div>}
                  {(farmer.notifyListings ?? farmer.notify_listings) && (
                    <span style={s.badge}>New-listing alerts on</span>
                  )}
                </div>
                <div style={s.actions}>
                  <button type="button" style={s.linkBtn} onClick={() => navigate(`/farmer/${farmerId}`)}>
                    View profile
                  </button>
                  <button
                    type="button"
                    style={s.unfollowBtn}
                    onClick={() => handleUnfollow(farmerId)}
                    disabled={busyId === farmerId}
                    aria-label={`Unfollow ${farmer.name}`}
                  >
                    {busyId === farmerId ? 'Removing…' : 'Unfollow'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
