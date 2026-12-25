// src/Logs.js
// CloudOps Rota — Activity Logs & Login Diagnostics
//
// Extracted out of App.js into its own file. Two jobs:
//   1. A structured, append-only event log (auth attempts, and anything else
//      that calls addLog()), written to Drive as events_log.json, viewable
//      across every device/user on the manager's "Activity Logs" page.
//   2. A login-issue breakdown that's reusable from BOTH that manager page
//      AND a button right on the login screen — so someone who can't get in
//      (or the manager helping them remotely) can see exactly why, without
//      needing to already be logged in.
//
// Self-contained Drive helpers (same pattern as Payroll.js/Dashboard.js) —
// deliberately no dependency on App.js, to avoid a circular import.


import React, { useState, useEffect, useCallback } from 'react';
import { driveRead, driveWrite } from './hooks/useGoogleDrive';

// Storage: the log is one encrypted file (events_log.json) inside the 3D Drive folder.
// It is never sent to Google. Only the manager's Activity Logs page displays it.
// (The Google `driveToken` arguments below are kept only so existing call sites still work.)
const LOG_KEY = 'eventsLog';
const MAX_LOG_ENTRIES = 1500; // oldest entries drop off past this so the file doesn't grow forever

// Set to true to also record each sign-in's public IP address and approximate city. This
// calls a third-party lookup service (ipapi.co) from every user's browser, so it is OFF
// until you decide you are happy with that.
const LOG_IP_LOOKUP = false;

// ── Device identity ──────────────────────────────────────────────────────────
// A random ID stored in this browser the first time it is used. It lets the manager see
// "which browser/computer" a sign-in came from, spot a user appearing on a new device,
// and spot one device being used for several accounts. It is not tied to a person and
// can be cleared by clearing site data, so treat it as a signal, not proof.
export function deviceId() {
  try {
    let id = localStorage.getItem('cro_device_id');
    if (!id) { id = Array.from(crypto.getRandomValues(new Uint8Array(8))).map(b => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('cro_device_id', id); }
    return id;
  } catch (_) { return ''; }
}
export function deviceLabel() {
  try {
    const ua = navigator.userAgent || '';
    const isMobile = /Mobile|Android|iPhone/i.test(ua);
    let browser = 'Unknown browser';
    if (ua.includes('Edg/'))          browser = 'Edge';
    else if (ua.includes('OPR/'))     browser = 'Opera';
    else if (ua.includes('Chrome/'))  browser = 'Chrome';
    else if (ua.includes('Firefox/')) browser = 'Firefox';
    else if (ua.includes('Safari/'))  browser = 'Safari';
    let os = 'Unknown OS';
    if (ua.includes('Windows'))                        os = 'Windows';
    else if (ua.includes('Mac OS'))                     os = 'macOS';
    else if (ua.includes('Android'))                    os = 'Android';
    else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';
    else if (ua.includes('Linux'))                      os = 'Linux';
    return `${browser} · ${os}${isMobile ? ' · mobile' : ''}`;
  } catch (_) { return 'Unknown device'; }
}
function envInfo() {
  try {
    return {
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
      lang: navigator.language || '',
      screen: `${window.screen.width}x${window.screen.height}`,
    };
  } catch (_) { return {}; }
}
let _net = null;
async function netInfo() {
  if (!LOG_IP_LOOKUP) return {};
  if (_net) return _net;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 2500);
    const r = await fetch('https://ipapi.co/json/', { signal: ctl.signal }).then(x => x.json()); clearTimeout(t);
    _net = { ip: r.ip || '', loc: [r.city, r.region, r.country_name].filter(Boolean).join(', '), org: r.org || '' };
  } catch (_) { _net = {}; }
  return _net;
}

// ── Read / write the encrypted log ───────────────────────────────────────────
let _chain = Promise.resolve();            // this browser's writes happen one at a time
async function readList() {
  const d = await driveRead(null, LOG_KEY);
  return Array.isArray(d) ? d : [];
}
async function appendRecord(record) {
  const run = async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      let list = [];
      try { list = await readList(); } catch (_) { /* start from empty only if the file is genuinely unreadable */ }
      try { await driveWrite(null, LOG_KEY, [...list, record].slice(-MAX_LOG_ENTRIES)); return; }
      catch (e) { if (attempt === 1) throw e; }
    }
  };
  const p = _chain.then(run, run); _chain = p.catch(() => {}); return p;
}

// ── Write a log entry ─────────────────────────────────────────────────────────
// Signature: createLogWriter(driveToken, uid, users)({ action, section, detail, level?, uid?, user? })
// Fire-and-forget by convention at every call site (.catch(()=>{})) — a log
// write failing should never block or break the action being logged.
// Best-effort append (read-modify-write): an occasional entry can be lost if two
// machines write in the same moment or the folder is not connected.
export function createLogWriter(_driveToken, uid, users) {
  return async (entry) => {
    const effectiveUid = entry.uid || uid || null;
    const user = (users || []).find(u => u.id === effectiveUid);
    const net = await netInfo();
    const record = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      uid: effectiveUid,
      userName: entry.user || user?.name || effectiveUid || 'Unknown',
      section: entry.section || 'general',
      level: entry.level || 'info', // 'info' | 'warn' | 'error'
      action: entry.action || '',
      detail: entry.detail || '',
      device: deviceLabel(),
      deviceId: deviceId(),
      ...envInfo(),
      ...net,
    };
    await appendRecord(record);
  };
}

// ── Read all logs ─────────────────────────────────────────────────────────────
export async function readLogs() {
  try { return await readList(); } catch (_) { return []; }
}

// ── Sign-in analysis ──────────────────────────────────────────────────────────
// Looks only at records that carry a deviceId (entries from before this version don't).
export function analyseSignins(logs) {
  const ok = (logs || []).filter(l => l.section === 'auth' && l.level === 'info' && l.action === 'User login' && l.deviceId)
    .slice().sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));
  const perUser = {};          // uid -> { devices: { id -> {...} } }
  const byDevice = {};         // deviceId -> Set(uid)
  const alerts = [];
  ok.forEach(l => {
    const u = l.uid || l.userName || '?';
    const pu = perUser[u] || (perUser[u] = { devices: {}, count: 0 });
    const isFirstEver = pu.count === 0;
    let d = pu.devices[l.deviceId];
    if (!d) {
      d = pu.devices[l.deviceId] = { id: l.deviceId, label: l.device, first: l.timestamp, last: l.timestamp, count: 0, tzs: new Set(), locs: new Set(), ips: new Set() };
      if (!isFirstEver) alerts.push({ kind: 'new-device', uid: u, at: l.timestamp, text: `signed in from a NEW device: ${l.device} (${l.deviceId.slice(0, 6)})${l.loc ? ' · ' + l.loc : ''}${l.tz ? ' · ' + l.tz : ''}`, critical: u === 'MBA47' });
    }
    d.last = l.timestamp; d.count++; pu.count++;
    if (l.tz) d.tzs.add(l.tz); if (l.loc) d.locs.add(l.loc); if (l.ip) d.ips.add(l.ip);
    (byDevice[l.deviceId] || (byDevice[l.deviceId] = new Set())).add(u);
  });
  const shared = Object.entries(byDevice).filter(([, s]) => s.size > 1).map(([id, s]) => {
    const sample = ok.find(l => l.deviceId === id);
    return { id, users: [...s], label: sample?.device || '' };
  });
  shared.forEach(s => alerts.push({ kind: 'shared-device', uid: s.users.join(', '), at: '', text: `accounts used on the same browser/computer (${s.label}, ${s.id.slice(0, 6)})`, critical: s.users.includes('MBA47') }));
  // failed attempts against specific accounts, incl. the manager's 2FA
  (logs || []).filter(l => l.section === 'auth' && l.level !== 'info' && (l.uid === 'MBA47' || /2FA/i.test(l.action)))
    .slice(-10).forEach(l => alerts.push({ kind: 'manager-fail', uid: l.uid || 'MBA47', at: l.timestamp, text: `${l.action}${l.detail ? ' — ' + l.detail : ''} · ${l.device || ''} (${(l.deviceId || '').slice(0, 6)})`, critical: true }));
  alerts.sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  return { perUser, shared, alerts };
}

// ── Login issue breakdown ─────────────────────────────────────────────────────
// Reusable component: the manager's full Activity Logs page AND the login
// screen's diagnostics button both render this against the same log data.
export function LoginIssuesBreakdown({ logs, highlightUid }) {
  const authLogs = (logs || []).filter(l => l.section === 'auth');
  const successes = authLogs.filter(l => l.level === 'info');
  const failures  = authLogs.filter(l => l.level !== 'info');

  const byReason = {};
  failures.forEach(l => { byReason[l.action] = (byReason[l.action] || 0) + 1; });
  const reasonRows = Object.entries(byReason).sort((a, b) => b[1] - a[1]);

  const byUser = {};
  failures.forEach(l => { const k = l.userName || l.uid || 'Unknown'; byUser[k] = (byUser[k] || 0) + 1; });
  const userRows = Object.entries(byUser).sort((a, b) => b[1] - a[1]);

  const byDevice = {};
  failures.forEach(l => { const k = l.device || 'Unknown device'; byDevice[k] = (byDevice[k] || 0) + 1; });
  const deviceRows = Object.entries(byDevice).sort((a, b) => b[1] - a[1]);

  const recentFailures = failures
    .slice().sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
    .slice(0, 25);

  return (
    <div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
        {[
          ['Login attempts', authLogs.length, '#38bdf8'],
          ['Successful',     successes.length, '#22c55e'],
          ['Failed',         failures.length,  failures.length > 0 ? '#ef4444' : '#22c55e'],
        ].map(([label, val, color]) => (
          <div key={label} style={{ flex: '1 1 140px', padding: '12px 14px', borderRadius: 10, background: 'var(--bg-card, #161b22)', border: '1px solid var(--border, #30363d)' }}>
            <div style={{ fontSize: 22, fontWeight: 800, color, fontFamily: 'DM Mono, monospace' }}>{val}</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted, #8b949e)', marginTop: 2 }}>{label}</div>
          </div>
        ))}
      </div>

      {failures.length === 0 ? (
        <div style={{ padding: '18px 16px', textAlign: 'center', color: '#22c55e', fontSize: 13, border: '1px dashed var(--border, #30363d)', borderRadius: 10 }}>
          ✅ No failed login attempts recorded.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: 16 }}>
          <div style={{ padding: '12px 14px', borderRadius: 10, background: 'var(--bg-card, #161b22)', border: '1px solid var(--border, #30363d)' }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted, #8b949e)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 }}>By reason</div>
            {reasonRows.map(([reason, count]) => (
              <div key={reason} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '4px 0' }}>
                <span style={{ color: '#f87171' }}>{reason}</span>
                <span style={{ fontFamily: 'DM Mono, monospace', fontWeight: 700 }}>{count}</span>
              </div>
            ))}
          </div>
          <div style={{ padding: '12px 14px', borderRadius: 10, background: 'var(--bg-card, #161b22)', border: '1px solid var(--border, #30363d)' }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted, #8b949e)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 }}>By engineer</div>
            {userRows.map(([u, count]) => (
              <div key={u} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '4px 0' }}>
                <span style={{ color: u === highlightUid ? '#fbbf24' : 'var(--text-secondary, #c9d1d9)', fontWeight: u === highlightUid ? 700 : 400 }}>{u}</span>
                <span style={{ fontFamily: 'DM Mono, monospace', fontWeight: 700 }}>{count}</span>
              </div>
            ))}
          </div>
          <div style={{ padding: '12px 14px', borderRadius: 10, background: 'var(--bg-card, #161b22)', border: '1px solid var(--border, #30363d)' }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted, #8b949e)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 }}>By device</div>
            {deviceRows.map(([d, count]) => (
              <div key={d} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '4px 0' }}>
                <span style={{ color: 'var(--text-secondary, #c9d1d9)' }}>{d}</span>
                <span style={{ fontFamily: 'DM Mono, monospace', fontWeight: 700 }}>{count}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {recentFailures.length > 0 && (
        <div style={{ borderRadius: 10, border: '1px solid var(--border, #30363d)', overflow: 'hidden' }}>
          <div style={{ padding: '10px 14px', fontSize: 11, fontWeight: 700, color: 'var(--text-muted, #8b949e)', textTransform: 'uppercase', letterSpacing: 1, background: 'rgba(255,255,255,0.03)' }}>
            Recent failed attempts
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '6px 14px', fontSize: 10, color: 'var(--text-muted, #8b949e)' }}>Time</th>
                <th style={{ textAlign: 'left', padding: '6px 14px', fontSize: 10, color: 'var(--text-muted, #8b949e)' }}>User</th>
                <th style={{ textAlign: 'left', padding: '6px 14px', fontSize: 10, color: 'var(--text-muted, #8b949e)' }}>Reason</th>
                <th style={{ textAlign: 'left', padding: '6px 14px', fontSize: 10, color: 'var(--text-muted, #8b949e)' }}>Device</th>
              </tr>
            </thead>
            <tbody>
              {recentFailures.map(l => (
                <tr key={l.id}>
                  <td style={{ padding: '6px 14px', fontSize: 11, fontFamily: 'DM Mono, monospace', whiteSpace: 'nowrap' }}>
                    {l.timestamp ? new Date(l.timestamp).toLocaleString('en-GB') : '—'}
                  </td>
                  <td style={{ padding: '6px 14px', fontSize: 12 }}>{l.userName || l.uid || '—'}</td>
                  <td style={{ padding: '6px 14px', fontSize: 12, color: '#f87171' }}>{l.action}{l.detail ? ` — ${l.detail}` : ''}</td>
                  <td style={{ padding: '6px 14px', fontSize: 11, color: 'var(--text-muted, #8b949e)' }}>{l.device || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── Sign-ins view (manager) ───────────────────────────────────────────────────
function SigninsView({ logs, users }) {
  const { perUser, shared, alerts } = analyseSignins(logs);
  const nameOf = id => (users || []).find(u => u.id === id)?.name || id;
  const fmt = t => (t ? new Date(t).toLocaleString('en-GB') : '—');
  const card = { padding: '12px 14px', borderRadius: 10, background: 'var(--bg-card, #161b22)', border: '1px solid var(--border, #30363d)', marginBottom: 14 };
  const h = { fontSize: 11, fontWeight: 700, color: 'var(--text-muted, #8b949e)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 };
  const uids = Object.keys(perUser).sort((a, b) => (a === 'MBA47' ? -1 : b === 'MBA47' ? 1 : a.localeCompare(b)));
  return (
    <div>
      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
        Each browser gets a random device ID the first time it is used. A user appearing on a new device, or several accounts on one device, are the signs of someone using another person's login. These are signals to check with the person, not proof.
        {!LOG_IP_LOOKUP && ' IP address / city is not being recorded (switch LOG_IP_LOOKUP on in Logs.js to add it).'}
      </div>
      <div style={card}>
        <div style={h}>Needs a look ({alerts.length})</div>
        {alerts.length === 0 && <div style={{ fontSize: 12, color: '#22c55e' }}>✅ Nothing unusual recorded.</div>}
        {alerts.slice(0, 40).map((a, i) => (
          <div key={i} style={{ fontSize: 12, padding: '4px 0', color: a.critical ? '#f87171' : '#fbbf24' }}>
            {a.critical ? '🚨' : '⚠'} <b>{nameOf(a.uid)}</b> {a.text}{a.at ? <span style={{ color: 'var(--text-muted)' }}> · {fmt(a.at)}</span> : null}
          </div>
        ))}
      </div>
      {uids.length === 0 && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No sign-ins with device details have been recorded yet. They appear from the next time people sign in.</div>}
      {uids.map(u => (
        <div key={u} style={card}>
          <div style={h}>{nameOf(u)} ({u}) — {Object.keys(perUser[u].devices).length} device{Object.keys(perUser[u].devices).length !== 1 ? 's' : ''}, {perUser[u].count} sign-ins</div>
          {Object.values(perUser[u].devices).sort((a, b) => (b.last || '').localeCompare(a.last || '')).map(d => (
            <div key={d.id} style={{ fontSize: 12, padding: '3px 0', display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ fontFamily: 'DM Mono, monospace', color: 'var(--text-muted)' }}>{d.id.slice(0, 6)}</span>
              <span>{d.label}</span>
              <span style={{ color: 'var(--text-muted)' }}>×{d.count} · first {fmt(d.first)} · last {fmt(d.last)}</span>
              {d.tzs.size > 0 && <span style={{ color: 'var(--text-muted)' }}>{[...d.tzs].join(', ')}</span>}
              {d.locs.size > 0 && <span>{[...d.locs].join(' / ')}</span>}
              {d.ips.size > 0 && <span style={{ fontFamily: 'DM Mono, monospace' }}>{[...d.ips].join(', ')}</span>}
              {shared.some(s => s.id === d.id) && <span style={{ color: '#fbbf24' }}>shared device</span>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// ── Full Activity Logs page (manager-only) ────────────────────────────────────
export default function Logs({ isManager, driveToken, users, currentUser }) {
  const [logs, setLogs]         = useState([]);
  const [loading, setLoading]   = useState(true);
  const [section, setSection]   = useState('all'); // 'all' | 'auth' | 'general' | ...
  const [level, setLevel]       = useState('all');  // 'all' | 'info' | 'warn' | 'error'
  const [view, setView]         = useState('signins'); // 'signins' | 'issues' | 'all'

  const load = useCallback(async () => {
    setLoading(true);
    const data = await readLogs();
    setLogs(data);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  if (!isManager) {
    return (
      <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
        Activity Logs are only available to managers.
      </div>
    );
  }

  const sections = ['all', ...new Set(logs.map(l => l.section).filter(Boolean))];
  const filtered = logs
    .filter(l => section === 'all' || l.section === section)
    .filter(l => level === 'all' || l.level === level)
    .slice().sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>📋 Activity Logs</h1>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>
            Every recorded event across all users and devices — {logs.length} total entries.
          </div>
        </div>
        <button className="btn btn-secondary btn-sm" onClick={load} disabled={loading}>
          {loading ? '⏳ Loading…' : '🔄 Refresh'}
        </button>
      </div>

      <div style={{ display: 'flex', gap: 6, marginBottom: 16 }}>
        <button className={`btn btn-sm ${view === 'signins' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setView('signins')}>🛡 Sign-ins</button>
        <button className={`btn btn-sm ${view === 'issues' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setView('issues')}>🔑 Login Issues</button>
        <button className={`btn btn-sm ${view === 'all' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setView('all')}>📄 All Events</button>
      </div>

      {view === 'signins' ? (
        <SigninsView logs={logs} users={users} />
      ) : view === 'issues' ? (
        <LoginIssuesBreakdown logs={logs} />
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
            <select className="select" value={section} onChange={e => setSection(e.target.value)} style={{ width: 160 }}>
              {sections.map(s => <option key={s} value={s}>{s === 'all' ? 'All sections' : s}</option>)}
            </select>
            <select className="select" value={level} onChange={e => setLevel(e.target.value)} style={{ width: 140 }}>
              <option value="all">All levels</option>
              <option value="info">Info</option>
              <option value="warn">Warning</option>
              <option value="error">Error</option>
            </select>
          </div>
          <div className="card" style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Time</th><th>User</th><th>Section</th><th>Level</th><th>Action</th><th>Detail</th><th>Device</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(l => (
                  <tr key={l.id}>
                    <td style={{ fontFamily: 'DM Mono', fontSize: 12, whiteSpace: 'nowrap' }}>{l.timestamp ? new Date(l.timestamp).toLocaleString('en-GB') : '—'}</td>
                    <td>{l.userName || l.uid || '—'}</td>
                    <td>{l.section}</td>
                    <td style={{ color: l.level === 'error' ? '#ef4444' : l.level === 'warn' ? '#f59e0b' : '#22c55e', fontWeight: 700 }}>{l.level}</td>
                    <td>{l.action}</td>
                    <td style={{ color: 'var(--text-muted)' }}>{l.detail}</td>
                    <td style={{ fontSize: 11, color: 'var(--text-muted)' }}>{l.device}</td>
                  </tr>
                ))}
                {filtered.length === 0 && (
                  <tr><td colSpan={7} style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}>No events match this filter.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
