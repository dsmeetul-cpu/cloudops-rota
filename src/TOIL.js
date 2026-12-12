// src/TOIL.js
// CloudOps — TOIL (Time Off In Lieu) v3
// Per-year balances · Earned / Used / Balance shown separately · CSV export per user
//
// RULES APPLIED IN EVERY CALCULATION (also listed in the "Rules" tab):
//  1. Only hours ACTIVELY WORKED earn TOIL, 1:1: incident work + approved upgrade work.
//     Standby / on-call waiting time earns nothing (it is not working time under UK WTR).
//  2. Covering a weekday Bank Holiday on call gives back the standard day: 9h (09:00-18:00).
//  3. Manual 'Accrued' entries only count once APPROVED. Pending / rejected never count.
//     Exception: a manual entry added for a bank holiday is replaced by rule 2 (no double count).
//  4. TOIL runs per calendar year (TOIL 2026, TOIL 2027 …). Used TOIL is taken from the
//     OLDEST hours first, so only unused DECEMBER-earned TOIL carries into the next year.
//     Anything else unused at 31 Dec expires and the year is archived.
//  5. Balance = Carried in + Earned − Used, never below zero. Over-use is flagged.
//  6. A TOIL booking cannot exceed the balance still available (after pending bookings).

import React, { useState, useMemo } from 'react';

// ── Theme ─────────────────────────────────────────────────────────────────────
const T = {
  bg:        '#080e1a',
  panel:     'rgba(255,255,255,0.035)',
  panel2:    'rgba(255,255,255,0.06)',
  border:    'rgba(255,255,255,0.08)',
  borderHi:  'rgba(255,255,255,0.16)',
  accent:    '#00c2ff',
  accentDim: 'rgba(0,194,255,0.12)',
  accentBrd: 'rgba(0,194,255,0.4)',
  green:     '#22c55e',
  amber:     '#f59e0b',
  red:       '#ef4444',
  purple:    '#a78bfa',
  textPri:   '#e2e8f0',
  textSec:   '#94a3b8',
  textMuted: '#64748b',
  mono:      "'DM Mono', ui-monospace, monospace",
};

const BH_TOIL_HOURS = 9; // 09:00-18:00 standard day

// ── Small helpers ─────────────────────────────────────────────────────────────
const r1 = n => Math.round((+n || 0) * 10) / 10;
const fmtH = n => `${r1(n)}h`;
const fmtDate = ds => ds ? new Date(ds + 'T12:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const todayStr = () => new Date().toISOString().slice(0, 10);
const safeName = s => String(s || '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');

function csvEscape(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function downloadCsv(filename, rows) {
  const body = '﻿' + rows.map(r => r.map(csvEscape).join(',')).join('\r\n');
  const blob = new Blob([body], { type: 'text/csv;charset=utf-8;' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ── Bank Holiday cover (Rule 2) ───────────────────────────────────────────────
// [{ userId, date, hours, title }] for every PAST weekday bank holiday that the
// engineer covered on call and was not on leave.
function buildBankHolidayCover(users, rota, bankHolidays, holidays) {
  if (!rota || !Array.isArray(bankHolidays)) return [];
  const today = todayStr();
  const out = [];
  const shiftOn = (uid, ds) => (rota[uid] || {})[ds];
  const addDays = (ds, n) => { const d = new Date(ds + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  bankHolidays.forEach(bh => {
    const ds = bh.date;
    if (!ds || ds > today) return;
    const dow = new Date(ds + 'T12:00:00').getDay();
    if (dow === 0 || dow === 6) return; // standard hours are Mon-Fri only
    (users || []).forEach(u => {
      if ((holidays || []).some(h => h.userId === u.id && ds >= h.start && ds <= h.end)) return;
      const s = shiftOn(u.id, ds);
      let covered = s === 'evening' || s === 'weekend' || s === 'bankholiday';
      // a Fri-Mon weekend block runs straight through a Monday / Friday bank holiday
      if (!covered && dow === 1) covered = shiftOn(u.id, addDays(ds, -1)) === 'weekend';
      if (!covered && dow === 5) covered = shiftOn(u.id, addDays(ds, 1))  === 'weekend';
      if (covered) out.push({ userId: u.id, date: ds, hours: BH_TOIL_HOURS, title: bh.title || 'Bank Holiday' });
    });
  });
  return out;
}

// ── Calculation engine ────────────────────────────────────────────────────────
// 1) Turn every source into dated events for one engineer.
// A MANUAL accrual that was added for a bank holiday (its date is a bank holiday, or its
// reason/note mentions one) is replaced by the automatic bank holiday rule — but only once
// the automatic rule is actually running (rota + bank holiday list supplied), so nothing is lost.
function isBankHolidayManual(t, bhDates) {
  if (!t || t.type === 'Used') return false;
  return bhDates.has(t.date) || /bank\s*hol|\bBH\b/i.test(`${t.reason || ''} ${t.note || ''}`);
}
function buildEvents(timesheetRows, toilAll, upgradeEntries, bhAll, userId, bhDates = new Set(), autoBhActive = false) {
  const ev = [];
  (Array.isArray(timesheetRows) ? timesheetRows : []).forEach(t => {
    if (!t.week || !String(t.week).startsWith('INC') || !t.date) return;
    const h = (+t.worked_wd || 0) + (+t.worked_we || 0);
    if (h > 0) ev.push({ id: 'inc-' + t.week, date: t.date, kind: 'earn', source: 'Incident work', hours: h, status: 'approved', counted: true, reason: '' });
  });
  (Array.isArray(upgradeEntries) ? upgradeEntries : []).forEach(up => {
    const et = (up.engineerTimes || []).find(e => e.engineerId === userId && e.approved);
    const h = et ? (+et.hours || 0) : 0;
    if (h > 0 && up.date) ev.push({ id: 'upg-' + (up.id || up.date), date: up.date, kind: 'earn', source: 'Upgrade work', hours: h, status: 'approved', counted: true, reason: up.title || up.name || '' });
  });
  (Array.isArray(bhAll) ? bhAll : []).filter(c => c.userId === userId).forEach(c =>
    ev.push({ id: 'bh-' + c.date, date: c.date, kind: 'earn', source: 'Bank holiday on-call cover', hours: c.hours, status: 'approved', counted: true, reason: c.title })
  );
  (Array.isArray(toilAll) ? toilAll : []).filter(t => t.userId === userId).forEach(t => {
    const isUsed = t.type === 'Used';
    const superseded = autoBhActive && isBankHolidayManual(t, bhDates);
    ev.push({
      id: t.id, date: t.date || '', kind: isUsed ? 'used' : 'earn',
      source: isUsed ? 'TOIL taken' : 'Manual accrual',
      hours: +t.hours || 0, status: t.status || 'pending',
      counted: t.status === 'approved' && !!t.date && !superseded,
      superseded,
      reason: t.reason || t.note || '', approvedBy: t.approvedBy || '', rejectReason: t.rejectReason || '',
    });
  });
  return ev;
}

// 2) Summarise one calendar year (Rules 1-5).
function summariseYear(ev, year, depth = 0) {
  const yr   = String(year);
  const inY  = e => (e.date || '').slice(0, 4) === yr;
  const cnt  = ev.filter(e => e.counted);
  const earn = cnt.filter(e => e.kind === 'earn' && inY(e));
  const sumSrc = src => r1(earn.filter(e => e.source === src).reduce((a, e) => a + e.hours, 0));

  const incidents = sumSrc('Incident work');
  const upgrades  = sumSrc('Upgrade work');
  const bh        = sumSrc('Bank holiday on-call cover');
  const manual    = sumSrc('Manual accrual');
  const earned    = r1(incidents + upgrades + bh + manual);

  const minYear = ev.reduce((m, e) => { const y = parseInt((e.date || '').slice(0, 4), 10); return y && y < m ? y : m; }, 9999);
  const carryIn = (depth >= 4 || year - 1 < minYear) ? 0 : summariseYear(ev, year - 1, depth + 1).carryOut;

  const used      = r1(cnt.filter(e => e.kind === 'used' && inY(e)).reduce((a, e) => a + e.hours, 0));
  const available = r1(carryIn + earned);
  const balance   = r1(Math.max(available - used, 0));
  const overUsed  = r1(Math.max(used - available, 0));
  const pending   = r1(ev.filter(e => e.kind === 'used' && e.status === 'pending' && inY(e)).reduce((a, e) => a + e.hours, 0));
  const decEarned = r1(earn.filter(e => e.date.slice(5, 7) === '12').reduce((a, e) => a + e.hours, 0));
  const carryOut  = r1(Math.min(balance, decEarned)); // Rule 4: oldest used first

  return { year, carryIn: r1(carryIn), incidents, upgrades, bh, manual, earned, used, available, balance, overUsed, pending, carryOut, bookable: r1(Math.max(balance - pending, 0)) };
}

// 3) Ledger for one year: every line, with running balance on counted lines only.
function buildLedger(ev, year) {
  const s = summariseYear(ev, year);
  const yr = String(year);
  const lines = [];
  if (s.carryIn > 0) lines.push({ key: 'carry', date: `${yr}-01-01`, source: `Carried in from Dec ${year - 1}`, reason: '', earn: s.carryIn, used: 0, status: 'approved', counted: true });
  ev.filter(e => (e.date || '').slice(0, 4) === yr)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.kind === 'earn' ? -1 : 1))
    .forEach((e, i) => lines.push({
      key: e.id + ':' + i, date: e.date, source: e.source, reason: e.reason, approvedBy: e.approvedBy, rejectReason: e.rejectReason,
      earn: e.kind === 'earn' ? e.hours : 0, used: e.kind === 'used' ? e.hours : 0, status: e.status, counted: e.counted, superseded: !!e.superseded, entryId: e.id,
    }));
  let run = 0;
  lines.forEach(l => { if (l.counted) run = r1(run + l.earn - l.used); l.running = run; });
  return { summary: s, lines };
}

// ── UI atoms ──────────────────────────────────────────────────────────────────
function Avatar({ user, size = 28 }) {
  if (!user) return <div style={{ width: size, height: size, borderRadius: '50%', background: 'rgba(255,255,255,0.08)', flexShrink: 0 }} />;
  if (user.profile_picture) return <img src={user.profile_picture} alt="" style={{ width: size, height: size, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }} />;
  return (
    <div style={{ width: size, height: size, borderRadius: '50%', background: user.color || '#1d4ed8', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: Math.round(size * 0.4), fontWeight: 700, color: '#fff', flexShrink: 0 }}>
      {user.avatar || user.name?.charAt(0) || '?'}
    </div>
  );
}

function Btn({ kind = 'ghost', onClick, children, disabled, title }) {
  const k = {
    primary: { background: T.accent, color: '#04121c', border: `1px solid ${T.accent}`, fontWeight: 800 },
    ghost:   { background: T.panel2, color: T.textSec, border: `1px solid ${T.border}`, fontWeight: 600 },
    good:    { background: 'rgba(34,197,94,0.12)', color: T.green, border: '1px solid rgba(34,197,94,0.35)', fontWeight: 700 },
    bad:     { background: 'rgba(239,68,68,0.1)', color: T.red, border: '1px solid rgba(239,68,68,0.35)', fontWeight: 700 },
  }[kind];
  return (
    <button onClick={onClick} disabled={disabled} title={title}
      style={{ ...k, padding: '8px 14px', borderRadius: 8, fontSize: 12.5, cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.45 : 1, fontFamily: 'inherit', whiteSpace: 'nowrap' }}>
      {children}
    </button>
  );
}

function Pill({ label, color }) {
  return <span style={{ background: `${color}1f`, color, border: `1px solid ${color}40`, padding: '2px 9px', borderRadius: 999, fontSize: 10.5, fontWeight: 700, whiteSpace: 'nowrap' }}>{label}</span>;
}

function Modal({ title, subtitle, onClose, children }) {
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.72)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ background: '#0c1628', border: `1px solid ${T.borderHi}`, borderRadius: 14, padding: '24px 26px', width: '100%', maxWidth: 480, maxHeight: '92vh', overflowY: 'auto', boxShadow: '0 30px 80px rgba(0,0,0,0.7)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 18 }}>
          <div>
            <div style={{ fontSize: 17, fontWeight: 700, color: T.textPri }}>{title}</div>
            {subtitle && <div style={{ fontSize: 12, color: T.textMuted, marginTop: 3 }}>{subtitle}</div>}
          </div>
          <button onClick={onClose} style={{ background: T.panel2, border: `1px solid ${T.border}`, borderRadius: 6, color: T.textSec, cursor: 'pointer', width: 28, height: 28 }}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

const IS = { width: '100%', boxSizing: 'border-box', padding: '9px 12px', background: 'rgba(255,255,255,0.05)', border: `1px solid ${T.border}`, borderRadius: 8, color: T.textPri, fontSize: 13, outline: 'none', fontFamily: 'inherit' };

function Field({ label, children }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ fontSize: 10.5, color: T.textMuted, marginBottom: 5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.6px' }}>{label}</div>
      {children}
    </div>
  );
}

// One figure per card — Earned, Used and Balance are NEVER merged.
function Figure({ label, value, color, sub }) {
  return (
    <div style={{ background: T.panel, border: `1px solid ${T.border}`, borderTop: `3px solid ${color}`, borderRadius: 10, padding: '14px 18px', minWidth: 0 }}>
      <div style={{ fontSize: 10.5, color: T.textMuted, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.6px' }}>{label}</div>
      <div style={{ fontSize: 28, fontWeight: 800, color, fontFamily: T.mono, marginTop: 6, lineHeight: 1 }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: T.textMuted, marginTop: 6 }}>{sub}</div>}
    </div>
  );
}

const TH = { padding: '10px 12px', fontSize: 10, fontWeight: 700, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.5px', textAlign: 'right', whiteSpace: 'nowrap', borderBottom: `1px solid ${T.border}`, background: 'rgba(255,255,255,0.03)' };
const TD = { padding: '11px 12px', fontFamily: T.mono, fontSize: 12.5, textAlign: 'right', whiteSpace: 'nowrap' };
const balColor = b => (b <= 0 ? T.textMuted : b < 8 ? T.amber : T.green);

function Empty({ icon, msg, sub }) {
  return (
    <div style={{ textAlign: 'center', padding: '44px 20px', background: T.panel, border: `1px dashed ${T.border}`, borderRadius: 12 }}>
      <div style={{ fontSize: 28, marginBottom: 8 }}>{icon}</div>
      <div style={{ fontSize: 14, fontWeight: 700, color: T.textSec }}>{msg}</div>
      {sub && <div style={{ fontSize: 12, color: T.textMuted, marginTop: 4 }}>{sub}</div>}
    </div>
  );
}

function RequestCard({ entry, users, isManager, onApprove, onReject, onDelete }) {
  const u = users.find(x => x.id === entry.userId);
  const col = entry.status === 'approved' ? T.green : entry.status === 'rejected' ? T.red : T.amber;
  return (
    <div style={{ background: T.panel, border: `1px solid ${col}30`, borderRadius: 12, padding: '14px 18px', marginBottom: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Avatar user={u} size={34} />
          <div>
            <div style={{ fontSize: 13, fontWeight: 700 }}>{u?.name || entry.userId}</div>
            <div style={{ fontSize: 11, color: T.textMuted, fontFamily: T.mono }}>{entry.type} · {fmtH(entry.hours)} · {fmtDate(entry.date)}</div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <Pill label={entry.status === 'approved' ? 'Approved' : entry.status === 'rejected' ? 'Rejected' : 'Pending'} color={col} />
          {isManager && entry.status === 'pending' && onApprove && <Btn kind="good" onClick={onApprove}>Approve</Btn>}
          {isManager && entry.status === 'pending' && onReject  && <Btn kind="bad"  onClick={onReject}>Reject</Btn>}
          {onDelete && <Btn onClick={onDelete} title="Delete entry">🗑</Btn>}
        </div>
      </div>
      {(entry.reason || entry.note) && <div style={{ marginTop: 10, fontSize: 12, color: T.textMuted, fontStyle: 'italic' }}>"{entry.reason || entry.note}"</div>}
      {entry.rejectReason && <div style={{ marginTop: 6, fontSize: 11, color: T.red, fontWeight: 600 }}>Rejection reason: {entry.rejectReason}</div>}
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
export default function TOIL({ users, timesheets, toil, setToil, currentUser, isManager, upgrades, rota, UK_BANK_HOLIDAYS, holidays }) {
  // Only MBA47 may add, edit or delete TOIL entries. Everyone else is read-only.
  const canAdmin = currentUser === 'MBA47';
  const currentYear = new Date().getFullYear();

  const safeUsers      = useMemo(() => (Array.isArray(users) ? users : []), [users]);
  const safeTimesheets = useMemo(() => (timesheets && typeof timesheets === 'object' && !Array.isArray(timesheets) ? timesheets : {}), [timesheets]);
  const safeToil       = useMemo(() => (Array.isArray(toil) ? toil : Object.values(toil || {})), [toil]);
  const safeUpgrades   = useMemo(() => (Array.isArray(upgrades) ? upgrades : []), [upgrades]);
  const bhCover        = useMemo(() => buildBankHolidayCover(safeUsers, rota, UK_BANK_HOLIDAYS, holidays), [safeUsers, rota, UK_BANK_HOLIDAYS, holidays]);

  const bhDates      = useMemo(() => new Set((Array.isArray(UK_BANK_HOLIDAYS) ? UK_BANK_HOLIDAYS : []).map(b => b.date)), [UK_BANK_HOLIDAYS]);
  const autoBhActive = !!rota && Array.isArray(UK_BANK_HOLIDAYS);

  const visibleUsers = useMemo(() => (isManager ? safeUsers : safeUsers.filter(u => u.id === currentUser)), [isManager, safeUsers, currentUser]);

  const [tab,          setTab]          = useState('balances');
  const [viewYear,     setViewYear]     = useState(currentYear);
  const [showArchive,  setShowArchive]  = useState(false);
  const [ledgerUser,   setLedgerUser]   = useState('');
  const [ledgerType,   setLedgerType]   = useState('all');
  const [ledgerStatus, setLedgerStatus] = useState('all');
  const [showModal,    setShowModal]    = useState(false);
  const [editId,       setEditId]       = useState(null);
  const [showReject,   setShowReject]   = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [form,         setForm]         = useState({ userId: currentUser, hours: '', reason: '', date: '', type: 'Used', note: '' });

  const isArchive = viewYear < currentYear;

  // events per engineer (all years)
  const eventsByUser = useMemo(() => {
    const m = {};
    safeUsers.forEach(u => { m[u.id] = buildEvents(safeTimesheets[u.id], safeToil, safeUpgrades, bhCover, u.id, bhDates, autoBhActive); });
    return m;
  }, [safeUsers, safeTimesheets, safeToil, safeUpgrades, bhCover, bhDates, autoBhActive]);

  const archiveYears = useMemo(() => {
    let min = 9999;
    visibleUsers.forEach(u => (eventsByUser[u.id] || []).forEach(e => { const y = parseInt((e.date || '').slice(0, 4), 10); if (y && y < min) min = y; }));
    const ys = [];
    for (let y = currentYear - 1; y >= min && y > 2000; y--) ys.push(y);
    return ys;
  }, [visibleUsers, eventsByUser, currentYear]);

  const rows = useMemo(() => visibleUsers.map(u => ({ u, s: summariseYear(eventsByUser[u.id] || [], viewYear) })), [visibleUsers, eventsByUser, viewYear]);
  const totals = useMemo(() => rows.reduce((a, { s }) => ({
    earned: a.earned + s.earned, used: a.used + s.used, balance: a.balance + s.balance, pending: a.pending + s.pending,
  }), { earned: 0, used: 0, balance: 0, pending: 0 }), [rows]);

  const activeLedgerUser = ledgerUser || (visibleUsers[0] && visibleUsers[0].id) || '';
  const ledgerU = safeUsers.find(u => u.id === activeLedgerUser);
  const ledger  = useMemo(() => buildLedger(eventsByUser[activeLedgerUser] || [], viewYear), [eventsByUser, activeLedgerUser, viewYear]);
  const ledgerLines = ledger.lines.filter(l =>
    (ledgerType === 'all' || (ledgerType === 'earn' ? l.earn > 0 : l.used > 0)) &&
    (ledgerStatus === 'all' || l.status === ledgerStatus));

  const pendingRequests = safeToil.filter(t => t.status === 'pending');
  const myRequests      = safeToil.filter(t => t.userId === currentUser);
  const nameOf = id => safeUsers.find(u => u.id === id)?.name || id || '';

  // ── Export (per user, per year or all years) ───────────────────────────────
  const ledgerCsvRows = (u, year) => {
    const { summary: s, lines } = buildLedger(eventsByUser[u.id] || [], year);
    const out = [[`TOIL ${year}`, u.name, u.id], []];
    out.push(['Date', 'Type', 'Source', 'Reason / note', 'Earned (h)', 'Used (h)', 'Balance after (h)', 'Status', 'Approved by']);
    lines.forEach(l => out.push([
      l.date, l.used > 0 ? 'Used' : 'Earned', l.source, l.reason || l.rejectReason || '',
      l.earn || '', l.used || '', l.counted ? l.running : '', l.counted ? 'Counted' : (l.superseded ? 'Replaced by automatic bank holiday rule' : (l.status || '')), nameOf(l.approvedBy),
    ]));
    out.push([], ['Carried in (h)', s.carryIn], ['Earned (h)', s.earned], ['Used (h)', s.used], ['Balance (h)', s.balance], ['Pending bookings (h)', s.pending]);
    return out;
  };
  const exportUser = (u, year) => {
    const base = `TOIL_${safeName(u.id)}_${safeName(u.name)}`;
    if (year === 'all') {
      let min = currentYear;
      (eventsByUser[u.id] || []).forEach(e => { const y = parseInt((e.date || '').slice(0, 4), 10); if (y && y < min) min = y; });
      const all = [];
      for (let y = min; y <= currentYear; y++) { all.push(...ledgerCsvRows(u, y), [], []); }
      downloadCsv(`${base}_all_years.csv`, all);
    } else {
      downloadCsv(`${base}_${year}.csv`, ledgerCsvRows(u, year));
    }
  };
  const exportTeam = () => downloadCsv(`TOIL_team_${viewYear}.csv`, [
    ['Engineer ID', 'Name', 'Year', 'Carried in (h)', 'Incidents (h)', 'Upgrades (h)', 'Bank holiday cover (h)', 'Manual (h)', 'Earned (h)', 'Used (h)', 'Balance (h)', 'Pending (h)'],
    ...rows.map(({ u, s }) => [u.id, u.name, viewYear, s.carryIn, s.incidents, s.upgrades, s.bh, s.manual, s.earned, s.used, s.balance, s.pending]),
  ]);

  // ── Booking / manual entry ──────────────────────────────────────────────────
  const openBook = () => { setForm({ userId: currentUser, hours: '', reason: '', date: '', type: 'Used', note: '' }); setEditId(null); setShowModal(true); };
  const openManual = (pre = {}) => { setForm({ userId: pre.userId || currentUser, hours: '', reason: '', date: '', type: 'Accrued', note: '' }); setEditId(null); setShowModal(true); };

  // Rule 6 — what can still be booked for this person / year (excluding the entry being edited)
  const bookable = useMemo(() => {
    if (!showModal || form.type !== 'Used') return null;
    const uid  = form.userId || currentUser;
    const yr   = form.date ? parseInt(form.date.slice(0, 4), 10) : currentYear;
    const rest = editId ? safeToil.filter(t => t.id !== editId) : safeToil;
    const ev   = buildEvents(safeTimesheets[uid], rest, safeUpgrades, bhCover, uid, bhDates, autoBhActive);
    return { year: yr, s: summariseYear(ev, yr) };
  }, [showModal, form.type, form.userId, form.date, editId, currentUser, currentYear, safeToil, safeTimesheets, safeUpgrades, bhCover, bhDates, autoBhActive]);
  const exceeds = !!bookable && (+form.hours || 0) > bookable.s.bookable + 1e-9;

  const save = () => {
    if (!form.hours || !form.date || exceeds) return;
    const entry = {
      id: editId || 't' + Date.now(), userId: form.userId, type: form.type, hours: +form.hours, date: form.date,
      reason: form.reason, note: form.note, status: isManager ? 'approved' : 'pending',
      requestedAt: new Date().toISOString(), requestedBy: currentUser,
    };
    setToil(editId ? safeToil.map(t => (t.id === editId ? { ...t, ...entry } : t)) : [...safeToil, entry]);
    setShowModal(false);
  };
  const approve = id => setToil(safeToil.map(t => (t.id === id ? { ...t, status: 'approved', approvedBy: currentUser, approvedAt: new Date().toISOString() } : t)));
  const reject = (id, reason = '') => {
    setToil(safeToil.map(t => (t.id === id ? { ...t, status: 'rejected', rejectedBy: currentUser, rejectedAt: new Date().toISOString(), rejectReason: reason } : t)));
    setShowReject(null); setRejectReason('');
  };
  const deleteEntry = id => { if (window.confirm('Delete this TOIL entry?')) setToil(safeToil.filter(t => t.id !== id)); };

  const goLedger = uid => { setLedgerUser(uid); setTab('ledger'); };
  const tabs = [
    ['balances', 'Balances'],
    ['ledger',   'Ledger & export'],
    ['requests', `Requests${pendingRequests.length ? ` · ${pendingRequests.length}` : ''}`],
    ['rules',    'Rules'],
  ];

  // ══════════════════════════════════════════════════════════════════════════
  return (
    <div style={{ fontFamily: "'DM Sans', system-ui, sans-serif", color: T.textPri }}>

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 14, flexWrap: 'wrap', marginBottom: 18 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800, letterSpacing: '-0.5px' }}>
            TOIL {viewYear}
            {isArchive && <span style={{ marginLeft: 10, verticalAlign: 'middle' }}><Pill label="ARCHIVED · READ-ONLY" color={T.textSec} /></span>}
          </h1>
          <div style={{ fontSize: 12, color: T.textMuted, marginTop: 4 }}>1 Jan – 31 Dec {viewYear} · earned 1:1 for hours worked · December carries into {viewYear + 1}</div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {isManager && <Btn onClick={exportTeam}>⬇ Export team ({viewYear})</Btn>}
          {canAdmin && !isArchive && <Btn onClick={() => openManual()}>＋ Add accrual</Btn>}
          {canAdmin && !isArchive && <Btn kind="primary" onClick={openBook}>📅 Book TOIL</Btn>}
        </div>
      </div>

      {/* Year switch */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 18 }}>
        <button onClick={() => { setViewYear(currentYear); setShowArchive(false); }}
          style={{ padding: '7px 16px', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontWeight: 800, fontFamily: 'inherit', background: !isArchive ? T.accent : T.panel2, color: !isArchive ? '#04121c' : T.textSec, border: `1px solid ${!isArchive ? T.accent : T.border}` }}>
          TOIL {currentYear}
        </button>
        {archiveYears.length > 0 && (
          <button onClick={() => setShowArchive(v => !v)}
            style={{ padding: '7px 14px', borderRadius: 8, cursor: 'pointer', fontSize: 12, fontWeight: 700, fontFamily: 'inherit', background: showArchive || isArchive ? 'rgba(148,163,184,0.14)' : 'transparent', color: T.textSec, border: `1px solid ${T.border}` }}>
            📦 Archive ({archiveYears.length}) {showArchive ? '▲' : '▼'}
          </button>
        )}
        {(showArchive || isArchive) && archiveYears.map(y => (
          <button key={y} onClick={() => setViewYear(y)}
            style={{ padding: '6px 12px', borderRadius: 7, cursor: 'pointer', fontSize: 12, fontWeight: 700, fontFamily: 'inherit', background: viewYear === y ? 'rgba(148,163,184,0.28)' : T.panel2, color: viewYear === y ? T.textPri : T.textMuted, border: `1px solid ${viewYear === y ? T.borderHi : T.border}` }}>
            TOIL {y}
          </button>
        ))}
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: 4, borderBottom: `1px solid ${T.border}`, marginBottom: 20, overflowX: 'auto' }}>
        {tabs.map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)}
            style={{ padding: '10px 16px', background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap', color: tab === id ? T.accent : T.textSec, borderBottom: `2px solid ${tab === id ? T.accent : 'transparent'}`, marginBottom: -1 }}>
            {label}
          </button>
        ))}
      </div>

      {/* ─────────── BALANCES ─────────── */}
      {tab === 'balances' && (
        <div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, marginBottom: 20 }}>
            <Figure label={isManager ? 'Team earned' : 'Earned'} value={fmtH(totals.earned)} color={T.green} sub="this year, excl. carried in" />
            <Figure label={isManager ? 'Team used' : 'Used'}     value={fmtH(totals.used)}   color={T.amber} sub="approved bookings" />
            <Figure label={isManager ? 'Team balance' : 'Balance'} value={fmtH(totals.balance)} color={T.accent} sub="available to take" />
            <Figure label="Pending" value={fmtH(totals.pending)} color={T.purple} sub="awaiting approval" />
          </div>

          <div style={{ background: T.panel, border: `1px solid ${T.border}`, borderRadius: 12, overflow: 'hidden' }}>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 920 }}>
                <thead>
                  <tr>
                    <th style={{ ...TH, textAlign: 'left' }}>Engineer</th>
                    <th style={TH}>Carried in</th>
                    <th style={TH}>Incidents</th>
                    <th style={TH}>Upgrades</th>
                    <th style={TH}>BH cover</th>
                    <th style={TH}>Manual</th>
                    <th style={{ ...TH, color: T.green }}>Earned</th>
                    <th style={{ ...TH, color: T.amber }}>Used</th>
                    <th style={{ ...TH, color: T.accent }}>Balance</th>
                    <th style={TH}>Pending</th>
                    <th style={TH}></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 && <tr><td colSpan={11} style={{ ...TD, textAlign: 'center', color: T.textMuted }}>No engineers to show</td></tr>}
                  {rows.map(({ u, s }) => (
                    <tr key={u.id} style={{ borderBottom: `1px solid ${T.border}` }}>
                      <td style={{ ...TD, textAlign: 'left', fontFamily: 'inherit' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <Avatar user={u} size={28} />
                          <div>
                            <div style={{ fontSize: 13, fontWeight: 700 }}>{u.name}</div>
                            <div style={{ fontSize: 10, color: T.textMuted, fontFamily: T.mono }}>{u.id}</div>
                          </div>
                        </div>
                      </td>
                      <td style={{ ...TD, color: s.carryIn ? T.purple : T.textMuted }}>{s.carryIn ? fmtH(s.carryIn) : '—'}</td>
                      <td style={{ ...TD, color: T.textSec }}>{s.incidents ? fmtH(s.incidents) : '—'}</td>
                      <td style={{ ...TD, color: T.textSec }}>{s.upgrades ? fmtH(s.upgrades) : '—'}</td>
                      <td style={{ ...TD, color: T.textSec }}>{s.bh ? fmtH(s.bh) : '—'}</td>
                      <td style={{ ...TD, color: T.textSec }}>{s.manual ? fmtH(s.manual) : '—'}</td>
                      <td style={{ ...TD, color: T.green, fontWeight: 700 }}>{fmtH(s.earned)}</td>
                      <td style={{ ...TD, color: s.used ? T.amber : T.textMuted, fontWeight: 700 }}>
                        {fmtH(s.used)}{s.overUsed > 0 && <div style={{ fontSize: 9.5, color: T.red }}>over by {fmtH(s.overUsed)}</div>}
                      </td>
                      <td style={{ ...TD, color: balColor(s.balance), fontWeight: 800, fontSize: 14 }}>{fmtH(s.balance)}</td>
                      <td style={{ ...TD, color: s.pending ? T.purple : T.textMuted }}>{s.pending ? fmtH(s.pending) : '—'}</td>
                      <td style={{ ...TD }}>
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                          <Btn onClick={() => goLedger(u.id)}>Ledger</Btn>
                          <Btn onClick={() => exportUser(u, viewYear)} title={`Export ${u.name} TOIL ${viewYear} as CSV`}>⬇ CSV</Btn>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div style={{ fontSize: 11, color: T.textMuted, marginTop: 10 }}>
            Balance = Carried in + Earned − Used (never below zero). Earned is this year only. See the Rules tab for how each figure is worked out.
          </div>
        </div>
      )}

      {/* ─────────── LEDGER ─────────── */}
      {tab === 'ledger' && (
        <div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 16 }}>
            {isManager && (
              <select value={activeLedgerUser} onChange={e => setLedgerUser(e.target.value)} style={{ ...IS, width: 220 }}>
                {visibleUsers.map(u => <option key={u.id} value={u.id}>{u.name} ({u.id})</option>)}
              </select>
            )}
            <select value={ledgerType} onChange={e => setLedgerType(e.target.value)} style={{ ...IS, width: 140 }}>
              <option value="all">Earned + Used</option><option value="earn">Earned only</option><option value="used">Used only</option>
            </select>
            <select value={ledgerStatus} onChange={e => setLedgerStatus(e.target.value)} style={{ ...IS, width: 140 }}>
              <option value="all">All statuses</option><option value="approved">Approved</option><option value="pending">Pending</option><option value="rejected">Rejected</option>
            </select>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
              {ledgerU && <Btn kind="primary" onClick={() => exportUser(ledgerU, viewYear)}>⬇ Export TOIL {viewYear}</Btn>}
              {ledgerU && <Btn onClick={() => exportUser(ledgerU, 'all')}>⬇ Export all years</Btn>}
            </div>
          </div>

          {ledgerU && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
                <Avatar user={ledgerU} size={34} />
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700 }}>{ledgerU.name}</div>
                  <div style={{ fontSize: 11, color: T.textMuted }}>TOIL {viewYear} ledger</div>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, marginBottom: 18 }}>
                <Figure label="Carried in" value={fmtH(ledger.summary.carryIn)} color={T.purple} />
                <Figure label="Earned"     value={fmtH(ledger.summary.earned)}  color={T.green} />
                <Figure label="Used"       value={fmtH(ledger.summary.used)}    color={T.amber} />
                <Figure label="Balance"    value={fmtH(ledger.summary.balance)} color={T.accent} />
              </div>
              {ledger.summary.overUsed > 0 && (
                <div style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.35)', color: '#fca5a5', borderRadius: 9, padding: '9px 14px', fontSize: 12, marginBottom: 14 }}>
                  ⚠ {fmtH(ledger.summary.overUsed)} more TOIL has been booked than was available this year.
                </div>
              )}
            </>
          )}

          {ledgerLines.length === 0
            ? <Empty icon="🗂" msg="No entries" sub="Nothing matches these filters for this year." />
            : (
              <div style={{ background: T.panel, border: `1px solid ${T.border}`, borderRadius: 12, overflow: 'hidden' }}>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 760 }}>
                    <thead>
                      <tr>
                        <th style={{ ...TH, textAlign: 'left' }}>Date</th>
                        <th style={{ ...TH, textAlign: 'left' }}>Source</th>
                        <th style={{ ...TH, textAlign: 'left' }}>Reason / note</th>
                        <th style={{ ...TH, color: T.green }}>Earned</th>
                        <th style={{ ...TH, color: T.amber }}>Used</th>
                        <th style={{ ...TH, color: T.accent }}>Balance after</th>
                        <th style={TH}>Status</th>
                        <th style={TH}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledgerLines.map(l => {
                        const sc = l.status === 'approved' ? T.green : l.status === 'rejected' ? T.red : T.amber;
                        const editable = canAdmin && !isArchive && !!l.entryId && safeToil.some(t => t.id === l.entryId);
                        return (
                          <tr key={l.key} style={{ borderBottom: `1px solid ${T.border}`, opacity: l.counted ? 1 : 0.6 }}>
                            <td style={{ ...TD, textAlign: 'left', color: T.textSec }}>{fmtDate(l.date)}</td>
                            <td style={{ ...TD, textAlign: 'left', fontFamily: 'inherit', fontSize: 12.5 }}>{l.source}</td>
                            <td style={{ ...TD, textAlign: 'left', fontFamily: 'inherit', fontSize: 12, color: T.textMuted, whiteSpace: 'normal', maxWidth: 260 }}>{l.reason || l.rejectReason || ''}</td>
                            <td style={{ ...TD, color: l.earn ? T.green : T.textMuted }}>{l.earn ? `+${r1(l.earn)}h` : '—'}</td>
                            <td style={{ ...TD, color: l.used ? T.amber : T.textMuted }}>{l.used ? `−${r1(l.used)}h` : '—'}</td>
                            <td style={{ ...TD, color: l.counted ? (l.running < 0 ? T.red : T.accent) : T.textMuted, fontWeight: 700 }}>{l.counted ? fmtH(l.running) : '—'}</td>
                            <td style={TD}><Pill label={l.counted ? 'Counted' : (l.superseded ? 'Replaced by BH rule' : (l.status === 'rejected' ? 'Rejected' : 'Pending'))} color={l.counted ? T.green : (l.superseded ? T.purple : sc)} /></td>
                            <td style={TD}>{editable && <Btn onClick={() => deleteEntry(l.entryId)} title="Delete entry">🗑</Btn>}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
        </div>
      )}

      {/* ─────────── REQUESTS ─────────── */}
      {tab === 'requests' && (
        <div>
          {!isManager && (myRequests.length === 0
            ? <Empty icon="📭" msg="No requests yet" sub="Your TOIL requests will appear here." />
            : myRequests.map(t => <RequestCard key={t.id} entry={t} users={safeUsers} isManager={false} onDelete={canAdmin ? () => deleteEntry(t.id) : null} />))}
          {isManager && (pendingRequests.length === 0
            ? <Empty icon="✅" msg="All clear" sub="No TOIL requests awaiting approval." />
            : pendingRequests.map(t => (
                <RequestCard key={t.id} entry={t} users={safeUsers} isManager
                  onApprove={() => approve(t.id)} onReject={() => { setShowReject(t.id); setRejectReason(''); }}
                  onDelete={canAdmin ? () => deleteEntry(t.id) : null} />
              )))}
        </div>
      )}

      {/* ─────────── RULES ─────────── */}
      {tab === 'rules' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
          <div style={{ background: T.panel, border: `1px solid ${T.border}`, borderRadius: 12, padding: '18px 20px' }}>
            <div style={{ fontSize: 14, fontWeight: 800, marginBottom: 12 }}>How TOIL is calculated</div>
            {[
              ['1', 'Earned 1:1 for hours actually worked', 'Incident work and approved upgrade work. Standby / waiting on call earns nothing.'],
              ['2', `Bank holiday cover = ${BH_TOIL_HOURS}h`, 'Covering a weekday bank holiday on call gives back the standard 09:00–18:00 day. Not given if on leave or if the bank holiday falls on a weekend.'],
              ['3', 'Only approved entries count', 'Manual accruals count as entered once approved. Pending or rejected entries are shown but never counted. Exception: a manual accrual added for a bank holiday (dated on one, or mentioning it) is replaced by the automatic 9h on-call rule so it is never counted twice.'],
              ['4', 'Per calendar year, then archived', 'TOIL 2026, TOIL 2027… Used hours are taken from the oldest TOIL first, so only unused December-earned TOIL carries into the next year. The rest expires on 31 Dec.'],
              ['5', 'Balance = Carried in + Earned − Used', 'Never below zero. Used and Balance are always shown separately; over-use is flagged in red.'],
              ['6', 'No over-booking', 'A booking cannot exceed the balance still available after pending bookings.'],
            ].map(([n, h, d]) => (
              <div key={n} style={{ display: 'flex', gap: 12, marginBottom: 12 }}>
                <div style={{ width: 24, height: 24, borderRadius: '50%', background: T.accentDim, color: T.accent, fontWeight: 800, fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{n}</div>
                <div><div style={{ fontSize: 13, fontWeight: 700 }}>{h}</div><div style={{ fontSize: 12, color: T.textMuted, marginTop: 2, lineHeight: 1.5 }}>{d}</div></div>
              </div>
            ))}
          </div>
          <div style={{ background: T.panel, border: `1px solid ${T.border}`, borderRadius: 12, padding: '18px 20px' }}>
            <div style={{ fontSize: 14, fontWeight: 800, marginBottom: 12 }}>UK law background</div>
            <div style={{ fontSize: 12.5, color: T.textSec, lineHeight: 1.65 }}>
              <p style={{ margin: '0 0 10px' }}><strong>TOIL is not a statutory right.</strong> It is a contractual / policy arrangement, so the company’s own TOIL rules (those on this page) decide how it works.</p>
              <p style={{ margin: '0 0 10px' }}><strong>Working Time Regulations 1998</strong> give workers: 11 hours’ uninterrupted rest in each 24 hours, a 24-hour weekly rest period (or 48 hours per fortnight), a 20-minute break on shifts over 6 hours, an average 48-hour week (unless opted out), and 5.6 weeks’ paid annual leave.</p>
              <p style={{ margin: '0 0 10px' }}>Where an incident stops someone getting their daily or weekly rest, they should receive <strong>equivalent compensatory rest</strong> (Reg. 24). 1:1 TOIL for time worked is how that is delivered here.</p>
              <p style={{ margin: '0 0 10px' }}>Time spent <strong>actively working</strong> while on call is working time. Standby time away from the workplace, where the person is free to do other things, generally is not — which is why standby does not earn TOIL.</p>
              <p style={{ margin: '0 0 10px' }}>TOIL does <strong>not replace statutory annual leave</strong>, and carry-over limits are set by company policy, not by law.</p>
              <p style={{ margin: 0, color: T.textMuted, fontSize: 11.5 }}>General information, not legal advice — check contracts and the company policy for specifics.</p>
            </div>
          </div>
        </div>
      )}

      {/* Reject modal */}
      {showReject && (
        <Modal title="Reject request" subtitle="Optionally tell the engineer why." onClose={() => setShowReject(null)}>
          <Field label="Reason (optional)">
            <input autoFocus type="text" value={rejectReason} onChange={e => setRejectReason(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && reject(showReject, rejectReason)} placeholder="e.g. Not enough cover on that date" style={IS} />
          </Field>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14 }}>
            <Btn onClick={() => setShowReject(null)}>Cancel</Btn>
            <Btn kind="bad" onClick={() => reject(showReject, rejectReason)}>Reject</Btn>
          </div>
        </Modal>
      )}

      {/* Booking / manual modal */}
      {showModal && (
        <Modal title={isManager ? (form.type === 'Used' ? 'Book TOIL' : 'Add TOIL accrual') : 'Book TOIL'}
          subtitle={!isManager ? 'Your request will be sent to the manager for approval.' : undefined}
          onClose={() => setShowModal(false)}>
          {isManager && (
            <Field label="Engineer">
              <select value={form.userId} onChange={e => setForm({ ...form, userId: e.target.value })} style={IS}>
                {safeUsers.map(u => <option key={u.id} value={u.id}>{u.name} ({u.id})</option>)}
              </select>
            </Field>
          )}
          <Field label="Type">
            <div style={{ display: 'flex', gap: 8 }}>
              {(isManager ? ['Used', 'Accrued'] : ['Used']).map(v => (
                <div key={v} onClick={() => setForm({ ...form, type: v })}
                  style={{ flex: 1, padding: '9px 0', textAlign: 'center', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontWeight: 700, background: form.type === v ? T.accentDim : T.panel, border: `1.5px solid ${form.type === v ? T.accentBrd : T.border}`, color: form.type === v ? T.accent : T.textMuted }}>
                  {v === 'Used' ? '📅 Take TOIL' : '⬆ Add accrual'}
                </div>
              ))}
            </div>
          </Field>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Field label="Date"><input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} style={IS} /></Field>
            <Field label="Hours"><input type="number" min="0.5" step="0.5" value={form.hours} onChange={e => setForm({ ...form, hours: e.target.value })} style={IS} /></Field>
          </div>
          <Field label="Reason">
            <input type="text" value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} placeholder="e.g. Weekend incident response" style={IS} />
          </Field>

          {bookable && (
            <div style={{ background: exceeds ? 'rgba(239,68,68,0.1)' : 'rgba(0,194,255,0.07)', border: `1px solid ${exceeds ? 'rgba(239,68,68,0.4)' : T.accentBrd}`, borderRadius: 8, padding: '9px 12px', fontSize: 12, color: exceeds ? '#fca5a5' : '#93c5fd', marginBottom: 4, lineHeight: 1.6 }}>
              TOIL {bookable.year}: balance <strong>{fmtH(bookable.s.balance)}</strong>
              {bookable.s.pending > 0 && <> · pending <strong>{fmtH(bookable.s.pending)}</strong></>}
              {' '}· available to book <strong>{fmtH(bookable.s.bookable)}</strong>
              {form.hours && !exceeds && <> → after this booking <strong>{fmtH(bookable.s.bookable - (+form.hours || 0))}</strong></>}
              {exceeds && <div><strong>This is more than the available balance — it can’t be booked.</strong></div>}
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
            <Btn onClick={() => setShowModal(false)}>Cancel</Btn>
            <Btn kind="primary" onClick={save} disabled={!form.hours || !form.date || exceeds}>{isManager ? 'Save entry' : 'Submit request'}</Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}
