// src/TimeIssues.js
// "I forgot to check in" requests, lateness tracking, monthly flags, formal emails.
//
//  • Engineer:  <MyTimeIssues/>    – button + own requests + own formal-email record
//  • Manager:   <TimeIssuesPanel/> – approve/reject with comment, lateness, flags (> 3 / month), formal emails
//
// Data lives in its own Drive key ('timeissues') so it can never overwrite check-in data:
//   { requests: [...], emails: { [flagKey]: {...} } }
// Falls back to localStorage when there is no Drive token.
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { driveRead, driveWrite } from './hooks/useGoogleDrive';

export const FLAG_THRESHOLD = 3;        // flagged when MORE than this many in a calendar month
const DRIVE_KEY = 'timeissues';
const LS_KEY    = 'cloudops_timeissues';
const MANAGER_NAME = 'Meetul';

const TYPE_LABEL = { forgot: 'Forgot to check in', late: 'Late arrival' };
const monthOf    = d => (d || '').slice(0, 7);
const monthLabel = m => new Date(m + '-01T12:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
const dayLabel   = d => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const shortDay   = d => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const nowIso     = () => new Date().toISOString();

// ── Storage ─────────────────────────────────────────────────────────────────
const EMPTY = { requests: [], emails: {} };

function readLocal() {
  try { const v = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); return v && typeof v === 'object' ? { ...EMPTY, ...v } : EMPTY; }
  catch { return EMPTY; }
}
function writeLocal(v) { try { localStorage.setItem(LS_KEY, JSON.stringify(v)); } catch { /* ignore */ } }

// Merge two stores: newest updatedAt wins per request / per email key (so two people saving never erase each other)
function mergeStores(a, b) {
  const byId = new Map();
  [...(a?.requests || []), ...(b?.requests || [])].forEach(r => {
    const cur = byId.get(r.id);
    if (!cur || (r.updatedAt || r.createdAt || '') >= (cur.updatedAt || cur.createdAt || '')) byId.set(r.id, r);
  });
  const emails = { ...(a?.emails || {}) };
  Object.entries(b?.emails || {}).forEach(([k, v]) => {
    if (!emails[k] || (v.updatedAt || '') >= (emails[k].updatedAt || '')) emails[k] = v;
  });
  return { requests: [...byId.values()], emails };
}

function useIssueStore(driveToken) {
  const [store, setStore] = useState(readLocal);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const latest = useRef(store);
  latest.current = store;

  const load = useCallback(async () => {
    if (!driveToken) return;
    try {
      const remote = await driveRead(driveToken, DRIVE_KEY);
      if (remote && typeof remote === 'object') {
        const merged = mergeStores(latest.current, remote);
        setStore(merged); writeLocal(merged);
      }
    } catch (e) { /* first run: key doesn't exist yet */ }
  }, [driveToken]);

  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [load]);

  // update(fn): fn(prevStore) -> nextStore. Saves read-merge-write.
  const update = useCallback(async (fn) => {
    const next = fn(latest.current);
    latest.current = next;
    setStore(next); writeLocal(next);
    if (!driveToken) return;
    setSaving(true); setError('');
    try {
      let remote = null;
      try { remote = await driveRead(driveToken, DRIVE_KEY); } catch { /* none yet */ }
      const merged = mergeStores(remote, next);
      await driveWrite(driveToken, DRIVE_KEY, merged);
      latest.current = merged; setStore(merged); writeLocal(merged);
    } catch (e) {
      setError('Saved on this device only — Drive save failed. It will retry on the next change.');
    } finally { setSaving(false); }
  }, [driveToken]);

  return { store, update, saving, error, reload: load };
}

// ── Counting + flags ────────────────────────────────────────────────────────
// count[type][uid][month] = [records]
export function buildCounts(requests, lates) {
  const out = { forgot: {}, late: {} };
  const add = (type, uid, date, rec) => {
    const m = monthOf(date);
    out[type][uid] = out[type][uid] || {};
    (out[type][uid][m] = out[type][uid][m] || []).push(rec);
  };
  (requests || []).filter(r => r.status !== 'rejected').forEach(r => add('forgot', r.userId, r.date, r));
  (lates || []).forEach(l => add('late', l.userId, l.date, l));
  return out;
}

export function buildFlags(counts) {
  const flags = [];
  ['forgot', 'late'].forEach(type => {
    Object.entries(counts[type]).forEach(([uid, months]) => {
      Object.entries(months).forEach(([month, recs]) => {
        flags.push({ key: `${type}-${uid}-${month}`, type, userId: uid, month, count: recs.length, flagged: recs.length > FLAG_THRESHOLD, records: recs });
      });
    });
  });
  return flags.sort((a, b) => b.month.localeCompare(a.month) || b.count - a.count);
}

// ── Formal email text ───────────────────────────────────────────────────────
export function draftEmail(user, flag) {
  const first = (user?.name || 'Colleague').split(' ')[0];
  const recs  = [...flag.records].sort((a, b) => a.date.localeCompare(b.date));
  const lines = recs.map(r => flag.type === 'late'
    ? `  • ${dayLabel(r.date)} – checked in at ${r.checkIn || '—'}${r.reason ? ` (reason given: ${r.reason})` : ' (no reason recorded)'}`
    : `  • ${dayLabel(r.date)} – check-in reported as ${r.time || '—'} (${r.status === 'approved' ? 'approved' : 'awaiting approval'})${r.reason ? `, reason: ${r.reason}` : ''}`);
  const subject = flag.type === 'late'
    ? `Formal notice: late arrival – ${monthLabel(flag.month)}`
    : `Formal notice: missed check-ins – ${monthLabel(flag.month)}`;
  const body = flag.type === 'late'
    ? `Dear ${first},\n\nI am writing formally regarding your timekeeping. Our records show you arrived after your agreed start time on ${flag.count} occasions in ${monthLabel(flag.month)}, which is above the ${FLAG_THRESHOLD} occasions per month we consider acceptable:\n\n${lines.join('\n')}\n\nPlease arrive on time and, where you expect to be late, let me know before your start time. If there are circumstances behind these occasions that I should be aware of, please reply to this email or arrange a conversation with me, and we can agree support or adjustments.\n\nThis email will be kept on your personnel record. If lateness continues, we may need to follow the company's formal process.\n\nKind regards,\n${MANAGER_NAME}`
    : `Dear ${first},\n\nI am writing formally regarding your timekeeping. On ${flag.count} occasions in ${monthLabel(flag.month)} you did not check in at the start of your working day and asked for the time to be added afterwards. This is above the ${FLAG_THRESHOLD} occasions per month we consider acceptable:\n\n${lines.join('\n')}\n\nPlease make sure you check in each day when you start work. If something is stopping you from doing this, please tell me so we can resolve it.\n\nThis email will be kept on your personnel record. If this continues, we may need to follow the company's formal process.\n\nKind regards,\n${MANAGER_NAME}`;
  return { subject, body };
}

// ── Small UI helpers ────────────────────────────────────────────────────────
const C = { border: 'var(--border)', t2: 'var(--text-secondary)', t3: 'var(--text-muted)', amber: '#f59e0b', red: '#ef4444', green: '#22c55e', purple: '#a78bfa', blue: '#60a5fa' };

function Pill({ color, children }) {
  return <span style={{ display: 'inline-block', padding: '2px 9px', borderRadius: 999, fontSize: 10.5, fontWeight: 700, color, border: `1px solid ${color}55`, background: `${color}1f`, whiteSpace: 'nowrap' }}>{children}</span>;
}
const statusPill = s => s === 'approved' ? <Pill color={C.green}>✓ Approved</Pill> : s === 'rejected' ? <Pill color={C.red}>✗ Rejected</Pill> : <Pill color={C.amber}>⏳ Awaiting approval</Pill>;

function Sheet({ title, onClose, children, wide }) {
  // Rendered into document.body so no parent (transform/overflow) can clip it
  return createPortal(
    <div style={{ position: 'fixed', inset: 0, zIndex: 99999, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card" style={{ width: '100%', maxWidth: wide ? 720 : 480, maxHeight: '92vh', overflowY: 'auto', padding: 20, margin: 'auto', background: 'var(--bg-card, #0d1424)', border: '1px solid var(--border)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>{title}</div>
          <button className="btn btn-secondary btn-sm" onClick={onClose}>✕</button>
        </div>
        {children}
      </div>
    </div>,
    document.body
  );
}
const Label = ({ children }) => <div style={{ fontSize: 11, fontWeight: 700, color: C.t3, textTransform: 'uppercase', letterSpacing: '0.5px', margin: '12px 0 5px' }}>{children}</div>;

// ═══════════════════════════════════════════════════════════════════════════
// ENGINEER: request + own record
// ═══════════════════════════════════════════════════════════════════════════
export function MyTimeIssues({ currentUser, driveToken, today, existingDates = [], lates = [] }) {
  const { store, update, saving, error } = useIssueStore(driveToken);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ date: today, time: '', where: 'office', reason: '', contacted: false, method: 'Teams / Slack message', contactedAt: '', evidence: '' });
  const [msg, setMsg] = useState('');

  const mine   = useMemo(() => store.requests.filter(r => r.userId === currentUser).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')), [store.requests, currentUser]);
  const emails = useMemo(() => Object.values(store.emails || {}).filter(e => e.userId === currentUser && e.sentConfirmed), [store.emails, currentUser]);
  const monthCount = useMemo(() => {
    const m = monthOf(today);
    return {
      forgot: mine.filter(r => r.status !== 'rejected' && monthOf(r.date) === m).length,
      late: lates.filter(l => l.userId === currentUser && monthOf(l.date) === m).length,
    };
  }, [mine, lates, today, currentUser]);

  const dup = mine.some(r => r.date === form.date && r.status !== 'rejected');
  const hasEntry = existingDates.includes(form.date);
  const valid = form.date && form.time && form.reason.trim().length >= 5 && form.contacted && form.contactedAt && !dup && !hasEntry && form.date <= today;

  const submit = () => {
    const rec = { id: `fci-${currentUser}-${Date.now()}`, type: 'forgot', userId: currentUser, date: form.date, time: form.time, where: form.where, reason: form.reason.trim(), contacted: true, contactMethod: form.method, contactedAt: form.contactedAt, evidence: form.evidence.trim(), status: 'pending', createdAt: nowIso(), updatedAt: nowIso() };
    update(s => ({ ...s, requests: [...s.requests, rec] }));
    setOpen(false); setForm({ date: today, time: '', where: 'office', reason: '', contacted: false, method: 'Teams / Slack message', contactedAt: '', evidence: '' });
    setMsg('Sent to Meetul for approval. Your time is only added once approved.');
  };

  return (
    <div className="card" style={{ marginBottom: 14, padding: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 200 }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text-primary)' }}>🕘 Missed a check-in?</div>
          <div style={{ fontSize: 12, color: C.t2 }}>
            Tell us the time you actually started and why. This month: {monthCount.forgot} forgot-to-check-in, {monthCount.late} late.
            {monthCount.forgot > FLAG_THRESHOLD || monthCount.late > FLAG_THRESHOLD ? <b style={{ color: C.red }}> — above the monthly limit of {FLAG_THRESHOLD}</b> : null}
          </div>
        </div>
        <button className="btn btn-primary" onClick={() => { setMsg(''); setOpen(true); }}>I forgot to check in</button>
      </div>
      {msg && <div style={{ marginTop: 10, fontSize: 12, color: C.green }}>✓ {msg}</div>}
      {error && <div style={{ marginTop: 8, fontSize: 11, color: C.amber }}>{error}</div>}

      {mine.length > 0 && (
        <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {mine.slice(0, 6).map(r => (
            <div key={r.id} style={{ border: `1px solid ${C.border}`, borderRadius: 9, padding: '9px 12px', fontSize: 12 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <b>{shortDay(r.date)}</b><span style={{ color: C.t2 }}>at {r.time}</span>{statusPill(r.status)}
              </div>
              <div style={{ color: C.t2, marginTop: 4 }}>“{r.reason}”</div>
              {r.managerComment && <div style={{ marginTop: 4, color: r.status === 'rejected' ? '#fca5a5' : '#86efac' }}>💬 {MANAGER_NAME}: {r.managerComment}</div>}
            </div>
          ))}
        </div>
      )}

      {emails.length > 0 && (
        <div style={{ marginTop: 12, fontSize: 12, color: C.t2 }}>
          <b>📎 Formal emails on your record:</b>
          {emails.map(e => <div key={e.key} style={{ marginTop: 3 }}>• {e.subject} — sent {new Date(e.sentAt).toLocaleDateString('en-GB')}</div>)}
        </div>
      )}

      {open && (
        <Sheet title="I forgot to check in" onClose={() => setOpen(false)}>
          <div style={{ fontSize: 12, color: C.t2 }}>Your time and reason must be approved by {MANAGER_NAME} before they are added to your record. Repeated requests (more than {FLAG_THRESHOLD} in a month) are flagged.</div>
          <Label>Date</Label>
          <input type="date" className="form-input" style={{ width: '100%' }} value={form.date} max={today} min={new Date(Date.now() - 31 * 864e5).toISOString().slice(0, 10)} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} />
          <Label>Time you actually started (enter the real time — not a guess)</Label>
          <input type="time" className="form-input" style={{ width: '100%' }} value={form.time} onChange={e => setForm(f => ({ ...f, time: e.target.value }))} />
          <Label>Where were you working?</Label>
          <div style={{ display: 'flex', gap: 8 }}>
            {[['office', '🏢 Office'], ['wfh', '🏠 Home']].map(([v, l]) => (
              <button key={v} className={`btn btn-sm ${form.where === v ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setForm(f => ({ ...f, where: v }))}>{l}</button>
            ))}
          </div>
          <Label>Reason</Label>
          <textarea className="form-input" rows={3} style={{ width: '100%', resize: 'vertical' }} placeholder="Why did you not check in?" value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} />
          <Label>How can {MANAGER_NAME} verify your start time? (optional but helps)</Label>
          <textarea className="form-input" rows={2} style={{ width: '100%', resize: 'vertical' }} placeholder="e.g. VPN login 08:45, first Teams message 08:50, ticket worked on…" value={form.evidence} onChange={e => setForm(f => ({ ...f, evidence: e.target.value }))} />
          <div style={{ marginTop: 14, padding: 12, border: `1px solid ${form.contacted ? C.green : C.border}55`, borderRadius: 9 }}>
            <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer', fontSize: 13 }}>
              <input type="checkbox" checked={form.contacted} onChange={e => setForm(f => ({ ...f, contacted: e.target.checked }))} style={{ marginTop: 3, width: 18, height: 18 }} />
              <span><b>I confirm I contacted {MANAGER_NAME}</b> to tell him I forgot to check in.</span>
            </label>
            {form.contacted && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginTop: 10 }}>
                <div>
                  <div style={{ fontSize: 11, color: C.t3, marginBottom: 4 }}>How</div>
                  <select className="form-input" style={{ width: '100%' }} value={form.method} onChange={e => setForm(f => ({ ...f, method: e.target.value }))}>
                    {['Teams / Slack message', 'Phone call', 'WhatsApp', 'Email', 'In person'].map(m => <option key={m}>{m}</option>)}
                  </select>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: C.t3, marginBottom: 4 }}>What time did you contact him?</div>
                  <input type="time" className="form-input" style={{ width: '100%' }} value={form.contactedAt} onChange={e => setForm(f => ({ ...f, contactedAt: e.target.value }))} />
                </div>
              </div>
            )}
          </div>
          {dup && <div style={{ color: C.amber, fontSize: 12, marginTop: 8 }}>You already have a request for this date.</div>}
          {hasEntry && <div style={{ color: C.amber, fontSize: 12, marginTop: 8 }}>You already have a check-in for this date.</div>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
            <button className="btn btn-secondary" onClick={() => setOpen(false)}>Cancel</button>
            <button className="btn btn-primary" disabled={!valid || saving} onClick={submit}>Send for approval</button>
          </div>
        </Sheet>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// MANAGER: tab with everything
// ═══════════════════════════════════════════════════════════════════════════
// props: users (engineers), isManager, driveToken, lates [{userId,date,checkIn,reason,approved}],
//        onApproveForgot(request) – lets the parent create the real check-in entry,
//        onCount(n) – optional, reports how many items need action (tab badge)
export function TimeIssuesPanel({ users, isManager, driveToken, lates, onApproveForgot, onCount, focusUser, entriesFor }) {
  const { store, update, saving, error } = useIssueStore(driveToken);
  const [sub, setSub] = useState('requests');
  const [userFilter, setUserFilter] = useState(focusUser || 'all');
  const [monthFilter, setMonthFilter] = useState('all');
  const [decide, setDecide] = useState(null);      // { req, action }
  const [comment, setComment] = useState('');
  const [approvedTime, setApprovedTime] = useState('');
  const [contactOk, setContactOk] = useState(null); // manager confirms the engineer really contacted him
  const [emailFlag, setEmailFlag] = useState(null);
  const [draft, setDraft] = useState({ subject: '', body: '' });

  const userById = useMemo(() => Object.fromEntries((users || []).map(u => [u.id, u])), [users]);
  const counts = useMemo(() => buildCounts(store.requests, lates), [store.requests, lates]);
  const flags  = useMemo(() => buildFlags(counts), [counts]);

  const pending = store.requests.filter(r => r.status === 'pending');
  const flaggedNeedingEmail = flags.filter(f => f.flagged && !(store.emails[f.key]?.sentConfirmed));
  useEffect(() => { if (onCount) onCount(pending.length + flaggedNeedingEmail.length); }, [pending.length, flaggedNeedingEmail.length, onCount]);

  const months = useMemo(() => [...new Set([...flags.map(f => f.month), ...store.requests.map(r => monthOf(r.date))])].sort().reverse(), [flags, store.requests]);
  const okUser = id => userFilter === 'all' || id === userFilter;
  const okMonth = d => monthFilter === 'all' || monthOf(d) === monthFilter;

  const doDecision = () => {
    const { req, action } = decide;
    const upd = { ...req, status: action, managerComment: comment.trim(), approvedTime: action === 'approved' ? approvedTime : null, contactConfirmedByManager: contactOk, decidedBy: 'MBA47', decidedAt: nowIso(), updatedAt: nowIso() };
    update(s => ({ ...s, requests: s.requests.map(r => (r.id === req.id ? upd : r)) }));
    if (action === 'approved' && onApproveForgot) onApproveForgot(upd);
    setDecide(null); setComment(''); setContactOk(null);
  };

  const openEmail = (flag) => {
    const saved = store.emails[flag.key];
    const d = saved?.subject ? { subject: saved.subject, body: saved.body } : draftEmail(userById[flag.userId], flag);
    setDraft(d); setEmailFlag(flag);
  };
  const saveEmail = (extra = {}) => {
    const flag = emailFlag;
    const prev = store.emails[flag.key] || {};
    const rec = { ...prev, key: flag.key, type: flag.type, userId: flag.userId, month: flag.month, count: flag.count, subject: draft.subject, body: draft.body, updatedAt: nowIso(), ...extra };
    update(s => ({ ...s, emails: { ...s.emails, [flag.key]: rec } }));
  };
  const confirmSent = () => { saveEmail({ sentConfirmed: true, sentAt: nowIso(), sentBy: 'MBA47' }); setEmailFlag(null); };
  const copy = async () => { try { await navigator.clipboard.writeText(`Subject: ${draft.subject}\n\n${draft.body}`); } catch { /* ignore */ } };
  const mailto = () => {
    const to = userById[emailFlag.userId]?.email || '';
    window.location.href = `mailto:${to}?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.body)}`;
  };

  // Evidence the app itself holds about when this person normally starts
  const evidenceFor = (r) => {
    const all = (entriesFor ? entriesFor(r.userId) : []).filter(e => e.checkIn && !e.forgotCheckIn && e.date < r.date).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 14);
    const mins = all.map(e => { const [h, m] = e.checkIn.split(':').map(Number); return h * 60 + m; }).sort((a, b) => a - b);
    const med = mins.length ? mins[Math.floor(mins.length / 2)] : null;
    const fmt = n => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
    const [ch, cm] = (r.time || '0:0').split(':').map(Number);
    const claimed = ch * 60 + cm;
    const submitted = new Date(r.createdAt);
    const daysLater = Math.round((new Date(submitted.toISOString().slice(0, 10)) - new Date(r.date)) / 864e5);
    return { typical: med != null ? fmt(med) : null, samples: mins.length, diff: med != null ? claimed - med : null, daysLater, submittedAt: submitted.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) };
  };

  if (!isManager) return null;

  const requests = store.requests.filter(r => okUser(r.userId) && okMonth(r.date)).sort((a, b) => (a.status === 'pending' ? -1 : 1) - (b.status === 'pending' ? -1 : 1) || b.date.localeCompare(a.date));
  const lateRows = lates.filter(l => okUser(l.userId) && okMonth(l.date)).sort((a, b) => b.date.localeCompare(a.date));
  const flagRows = flags.filter(f => okUser(f.userId) && (monthFilter === 'all' || f.month === monthFilter));
  const sentEmails = Object.values(store.emails).filter(e => e.sentConfirmed && okUser(e.userId)).sort((a, b) => (b.sentAt || '').localeCompare(a.sentAt || ''));

  const subTabs = [
    ['requests', `🕘 Forgot to check in${pending.length ? ` (${pending.length})` : ''}`],
    ['late', '⏰ Lateness'],
    ['flags', `🚩 Flags & emails${flaggedNeedingEmail.length ? ` (${flaggedNeedingEmail.length})` : ''}`],
    ['record', '📎 Sent emails (profile record)'],
  ];

  return (
    <div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {subTabs.map(([id, l]) => <button key={id} className={`btn btn-sm ${sub === id ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setSub(id)}>{l}</button>)}
        <div style={{ flex: 1 }} />
        <select className="form-input" style={{ fontSize: 12 }} value={userFilter} onChange={e => setUserFilter(e.target.value)}>
          <option value="all">All engineers</option>
          {users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <select className="form-input" style={{ fontSize: 12 }} value={monthFilter} onChange={e => setMonthFilter(e.target.value)}>
          <option value="all">All months</option>
          {months.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
      </div>
      {error && <div style={{ fontSize: 12, color: C.amber, marginBottom: 8 }}>{error}</div>}
      {saving && <div style={{ fontSize: 11, color: C.t3, marginBottom: 6 }}>Saving…</div>}

      {sub === 'requests' && (
        requests.length === 0 ? <div className="card" style={{ padding: 20, textAlign: 'center', color: C.t3 }}>No “forgot to check in” requests.</div> :
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {requests.map(r => {
            const u = userById[r.userId];
            const f = flags.find(x => x.key === `forgot-${r.userId}-${monthOf(r.date)}`);
            return (
              <div key={r.id} className="card" style={{ padding: 14, borderLeft: `4px solid ${r.status === 'pending' ? C.amber : r.status === 'approved' ? C.green : C.red}` }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <b style={{ fontSize: 14 }}>{u?.name || r.userId}</b>
                  <span style={{ color: C.t2, fontSize: 12 }}>{dayLabel(r.date)} · started {r.time} · {r.where === 'wfh' ? '🏠 home' : '🏢 office'}</span>
                  {statusPill(r.status)}
                  {f?.flagged && <Pill color={C.red}>🚩 {f.count} this month</Pill>}
                </div>
                <div style={{ marginTop: 6, fontSize: 13, color: C.t2 }}>“{r.reason}”</div>
                {r.evidence && <div style={{ marginTop: 4, fontSize: 12, color: C.t2 }}>🔎 Verify with: {r.evidence}</div>}
                <div style={{ marginTop: 6, fontSize: 12, color: r.contacted ? '#86efac' : C.amber }}>
                  {r.contacted ? `📞 Says they contacted you via ${r.contactMethod || '—'} at ${r.contactedAt || '—'}` : '⚠ Did not confirm contacting you'}
                  {r.contactConfirmedByManager === true && <b> · ✓ you confirmed</b>}
                  {r.contactConfirmedByManager === false && <b style={{ color: C.red }}> · ✗ you said they did not</b>}
                </div>
                {(() => {
                  const ev = evidenceFor(r);
                  return (
                    <div style={{ marginTop: 6, fontSize: 11.5, color: C.t3, lineHeight: 1.6 }}>
                      Submitted {ev.submittedAt}{ev.daysLater > 0 ? <b style={{ color: C.amber }}> ({ev.daysLater} day{ev.daysLater !== 1 ? 's' : ''} after)</b> : ' (same day)'}
                      {ev.typical && <> · usually checks in around <b>{ev.typical}</b> ({ev.samples} recent days){Math.abs(ev.diff) > 45 ? <b style={{ color: C.amber }}> — claimed time is {Math.abs(ev.diff)} min {ev.diff < 0 ? 'earlier' : 'later'} than usual</b> : ' — claimed time is in line'}</>}
                    </div>
                  );
                })()}
                {r.approvedTime && r.approvedTime !== r.time && <div style={{ marginTop: 4, fontSize: 12, color: C.green }}>Approved start time: <b>{r.approvedTime}</b> (claimed {r.time})</div>}
                {r.managerComment && <div style={{ marginTop: 6, fontSize: 12, color: C.t2 }}>💬 {MANAGER_NAME}: {r.managerComment}</div>}
                {r.status === 'pending' && (
                  <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                    <button className="btn btn-success btn-sm" onClick={() => { setDecide({ req: r, action: 'approved' }); setComment(''); setApprovedTime(r.time); setContactOk(null); }}>✓ Approve…</button>
                    <button className="btn btn-danger btn-sm" onClick={() => { setDecide({ req: r, action: 'rejected' }); setComment(''); setContactOk(null); }}>✗ Reject…</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {sub === 'late' && (
        lateRows.length === 0 ? <div className="card" style={{ padding: 20, textAlign: 'center', color: C.t3 }}>No late arrivals recorded.</div> :
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
          <table style={{ width: '100%', minWidth: 560, borderCollapse: 'collapse', fontSize: 12 }}>
            <thead><tr style={{ textAlign: 'left', color: C.t3 }}>{['Engineer', 'Date', 'Checked in', 'Reason', 'This month'].map(h => <th key={h} style={{ padding: '10px 12px', fontSize: 10, textTransform: 'uppercase' }}>{h}</th>)}</tr></thead>
            <tbody>
              {lateRows.map(l => {
                const n = (counts.late[l.userId] || {})[monthOf(l.date)]?.length || 0;
                return (
                  <tr key={`${l.userId}-${l.date}`} style={{ borderTop: `1px solid ${C.border}` }}>
                    <td style={{ padding: '9px 12px', fontWeight: 600 }}>{userById[l.userId]?.name || l.userId}</td>
                    <td style={{ padding: '9px 12px' }}>{shortDay(l.date)}</td>
                    <td style={{ padding: '9px 12px', fontFamily: 'DM Mono' }}>{l.checkIn}</td>
                    <td style={{ padding: '9px 12px', color: C.t2 }}>{l.reason || <span style={{ color: C.amber }}>No reason given</span>}</td>
                    <td style={{ padding: '9px 12px' }}>{n > FLAG_THRESHOLD ? <Pill color={C.red}>🚩 {n}</Pill> : n}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {sub === 'flags' && (
        <div>
          <div style={{ fontSize: 12, color: C.t2, marginBottom: 10 }}>An engineer is flagged when they have <b>more than {FLAG_THRESHOLD}</b> forgotten check-ins, or more than {FLAG_THRESHOLD} late arrivals, in one calendar month. Rejected requests are not counted. You can draft a formal email for any month, flagged or not.</div>
          {flagRows.length === 0 ? <div className="card" style={{ padding: 20, textAlign: 'center', color: C.t3 }}>Nothing recorded yet.</div> : (
            <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: 640, borderCollapse: 'collapse', fontSize: 12 }}>
                <thead><tr style={{ textAlign: 'left', color: C.t3 }}>{['Engineer', 'Month', 'Type', 'Count', 'Status', 'Formal email'].map(h => <th key={h} style={{ padding: '10px 12px', fontSize: 10, textTransform: 'uppercase' }}>{h}</th>)}</tr></thead>
                <tbody>
                  {flagRows.map(f => {
                    const em = store.emails[f.key];
                    return (
                      <tr key={f.key} style={{ borderTop: `1px solid ${C.border}`, background: f.flagged && !em?.sentConfirmed ? 'rgba(239,68,68,0.07)' : undefined }}>
                        <td style={{ padding: '9px 12px', fontWeight: 600 }}>{userById[f.userId]?.name || f.userId}</td>
                        <td style={{ padding: '9px 12px' }}>{monthLabel(f.month)}</td>
                        <td style={{ padding: '9px 12px' }}>{TYPE_LABEL[f.type]}</td>
                        <td style={{ padding: '9px 12px', fontWeight: 700 }}>{f.count}</td>
                        <td style={{ padding: '9px 12px' }}>{f.flagged ? <Pill color={C.red}>🚩 Flagged</Pill> : <Pill color={C.green}>OK</Pill>}</td>
                        <td style={{ padding: '9px 12px' }}>
                          {em?.sentConfirmed
                            ? <span style={{ color: C.green }}>✓ Sent {new Date(em.sentAt).toLocaleDateString('en-GB')}</span>
                            : <button className={`btn btn-sm ${f.flagged ? 'btn-primary' : 'btn-secondary'}`} onClick={() => openEmail(f)}>{em?.subject ? '✉ Open draft' : '✉ Create email'}</button>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {sub === 'record' && (
        sentEmails.length === 0 ? <div className="card" style={{ padding: 20, textAlign: 'center', color: C.t3 }}>No formal emails confirmed as sent yet. Once you confirm an email was sent, it is kept here on the engineer's record.</div> :
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {sentEmails.map(e => (
            <details key={e.key} className="card" style={{ padding: 14 }}>
              <summary style={{ cursor: 'pointer', fontSize: 13 }}>
                <b>{userById[e.userId]?.name || e.userId}</b> · {e.subject} <span style={{ color: C.green }}> · ✓ sent {new Date(e.sentAt).toLocaleDateString('en-GB')}</span>
              </summary>
              <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 12, color: C.t2, marginTop: 10 }}>{e.body}</pre>
            </details>
          ))}
        </div>
      )}

      {decide && (
        <Sheet title={decide.action === 'approved' ? 'Approve check-in time' : 'Reject request'} onClose={() => setDecide(null)}>
          <div style={{ fontSize: 13 }}><b>{userById[decide.req.userId]?.name}</b> — {dayLabel(decide.req.date)}, started <b>{decide.req.time}</b></div>
          <div style={{ fontSize: 12, color: C.t2, marginTop: 4 }}>Reason: “{decide.req.reason}”</div>
          {decide.action === 'approved' && (
            <>
              <Label>Start time to record (change it if you don't accept their time)</Label>
              <input type="time" className="form-input" style={{ width: '100%' }} value={approvedTime} onChange={e => setApprovedTime(e.target.value)} />
            </>
          )}
          <Label>Did they contact you? {decide.req.contacted ? `(they say: ${decide.req.contactMethod} at ${decide.req.contactedAt})` : ''}</Label>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className={`btn btn-sm ${contactOk === true ? 'btn-success' : 'btn-secondary'}`} onClick={() => setContactOk(true)}>✓ Yes, they contacted me</button>
            <button className={`btn btn-sm ${contactOk === false ? 'btn-danger' : 'btn-secondary'}`} onClick={() => setContactOk(false)}>✗ No</button>
          </div>
          <Label>Your comment {decide.action === 'rejected' ? '(required)' : '(optional)'}</Label>
          <textarea className="form-input" rows={3} style={{ width: '100%' }} value={comment} onChange={e => setComment(e.target.value)} placeholder="Visible to the engineer" />
          {decide.action === 'approved' && <div style={{ fontSize: 11, color: C.t3, marginTop: 8 }}>Approving adds a confirmed check-in at {approvedTime || decide.req.time} to their timekeeping. It still counts towards the monthly total of {FLAG_THRESHOLD}.</div>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
            <button className="btn btn-secondary" onClick={() => setDecide(null)}>Cancel</button>
            <button className={`btn ${decide.action === 'approved' ? 'btn-success' : 'btn-danger'}`} disabled={contactOk === null || (decide.action === 'rejected' && !comment.trim()) || (decide.action === 'approved' && !approvedTime)} onClick={doDecision}>
              {decide.action === 'approved' ? '✓ Approve' : '✗ Reject'}
            </button>
          </div>
        </Sheet>
      )}

      {emailFlag && (
        <Sheet wide title={`Formal email — ${userById[emailFlag.userId]?.name}`} onClose={() => setEmailFlag(null)}>
          <div style={{ fontSize: 12, color: C.t2 }}>{TYPE_LABEL[emailFlag.type]} · {monthLabel(emailFlag.month)} · {emailFlag.count} occasion{emailFlag.count !== 1 ? 's' : ''}. Edit if needed, send it from your own mail, then confirm below.</div>
          <Label>To</Label>
          <div style={{ fontSize: 13 }}>{userById[emailFlag.userId]?.email || <span style={{ color: C.amber }}>No email address stored for this engineer — copy the text into your mail.</span>}</div>
          <Label>Subject</Label>
          <input className="form-input" style={{ width: '100%' }} value={draft.subject} onChange={e => setDraft(d => ({ ...d, subject: e.target.value }))} />
          <Label>Message</Label>
          <textarea className="form-input" rows={14} style={{ width: '100%', fontFamily: 'inherit', lineHeight: 1.5 }} value={draft.body} onChange={e => setDraft(d => ({ ...d, body: e.target.value }))} />
          <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
            <button className="btn btn-secondary" onClick={copy}>📋 Copy</button>
            <button className="btn btn-secondary" onClick={mailto}>✉ Open in mail app</button>
            <button className="btn btn-secondary" onClick={() => { saveEmail(); setEmailFlag(null); }}>💾 Save draft</button>
            <div style={{ flex: 1 }} />
            <button className="btn btn-success" onClick={confirmSent}>✓ Confirm email has been sent to {(userById[emailFlag.userId]?.name || '').split(' ')[0]}</button>
          </div>
          <div style={{ fontSize: 11, color: C.t3, marginTop: 8 }}>Confirming saves a copy to the engineer's profile record, with today's date.</div>
        </Sheet>
      )}
    </div>
  );
}
