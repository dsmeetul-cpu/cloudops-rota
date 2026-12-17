// src/TimeKeeping.js
// CloudOps Rota — Time Keeping & Attendance
// Fixed: blank screen after check-in (tab init), restored all manager tabs
// (Dashboard, Heat Map, Alerts, Log + Excel export), holidays prop, unconfirm

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { driveWrite, driveRead } from './hooks/useGoogleDrive';
import { MyTimeIssues, TimeIssuesPanel } from './TimeIssues';

// ── Constants ─────────────────────────────────────────────────────────────────
const RTO_DAYS_REQUIRED = 3;
const START_TIME        = '09:00';
const STREAK_THRESHOLD  = 3;  // consecutive lates = pattern

// ── On-call grace period config ───────────────────────────────────────────────
// Engineers who finished an evening/weekend on-call shift the night before get
// extra grace before they're counted late the next morning.
// HEIDI_ONCALL_USER_ID: Heidi commutes from Northampton — 130 min grace (→11:10).
// All other on-call engineers: 90 min grace (→10:30).
const HEIDI_ONCALL_USER_ID = 'HHL4'; // Heidi HILL — confirmed from screenshot
const DEFAULT_ONCALL_GRACE_MINS = 90;    // 09:00 + 90m = 10:30
const HEIDI_ONCALL_GRACE_MINS   = 130;   // 09:00 + 130m = 11:10
// Rota shift values that count as "on-call overnight" for the previous day
const ONCALL_OVERNIGHT_SHIFTS = ['evening', 'weekend'];

function DriveStatus({ token, saving }) {
  if (!token) return (
    <span style={{ fontSize: 11, color: '#ef4444', display: 'flex', alignItems: 'center', gap: 4 }}>
      ⚠ Not connected to Drive
    </span>
  );
  return (
    <span style={{ fontSize: 11, color: saving ? '#f59e0b' : '#10b981', display: 'flex', alignItems: 'center', gap: 4 }}>
      {saving ? '⏳ Saving…' : '☁ Saved'}
    </span>
  );
}

// ── Device detection ─────────────────────────────────────────────────────────
function detectDevice() {
  const ua = navigator.userAgent || '';
  const w  = window.innerWidth  || 0;
  const isTablet  = /iPad/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua));
  const isMobile  = !isTablet && (/Android|iPhone|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua) || w < 768);
  if (isTablet) return 'tablet';
  if (isMobile) return 'mobile';
  return 'desktop';
}
const DEVICE_META = {
  desktop: { icon: '💻', label: 'Desktop / Laptop', color: '#60a5fa', bg: 'rgba(96,165,250,0.12)', border: 'rgba(96,165,250,0.3)'  },
  mobile:  { icon: '📱', label: 'Mobile Phone',     color: '#a78bfa', bg: 'rgba(167,139,250,0.12)', border: 'rgba(167,139,250,0.3)' },
  tablet:  { icon: '📟', label: 'Tablet',           color: '#34d399', bg: 'rgba(52,211,153,0.12)',  border: 'rgba(52,211,153,0.3)'  },
};
function DevicePill({ device, small }) {
  if (!device) return <span style={{ color: 'var(--text-muted)', fontSize: small ? 10 : 11 }}>—</span>;
  const m = DEVICE_META[device] || DEVICE_META.desktop;
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: small ? 3 : 4,
      padding: small ? '2px 6px' : '3px 9px',
      borderRadius: 20, fontSize: small ? 10 : 11, fontWeight: 600,
      background: m.bg, color: m.color, border: `1px solid ${m.border}`,
    }} title={m.label}>
      {m.icon} {small ? '' : m.label}
    </span>
  );
}

// ── Status config ─────────────────────────────────────────────────────────────
// Core statuses always available to all users
const CORE_STATUSES = [
  { value: 'office',      label: 'Office',       icon: '🏢', color: '#10b981', bg: 'rgba(16,185,129,0.12)',  border: 'rgba(16,185,129,0.35)',  core: true },
  { value: 'wfh',         label: 'WFH',          icon: '🏠', color: '#818cf8', bg: 'rgba(129,140,248,0.12)', border: 'rgba(129,140,248,0.35)', core: true },
  { value: 'bank-holiday',label: 'Bank Holiday', icon: '🔴', color: '#f59e0b', bg: 'rgba(245,158,11,0.12)',  border: 'rgba(245,158,11,0.35)',  core: true },
];
// Backward-compat map: old status values → new ones for existing Drive records
const LEGACY_STATUS_MAP = {
  present:   'office',
  late:      'office',
  'half-day':'office',
  absent:    'office',
};
function normStatus(val) {
  return LEGACY_STATUS_MAP[val] || val || 'office';
}
// Build full status list from core + manager extras
function buildStatusOptions(extraStatuses = []) {
  return [...CORE_STATUSES, ...(extraStatuses || [])];
}
function statusCfg(val, extraStatuses = []) {
  const all = buildStatusOptions(extraStatuses);
  return all.find(s => s.value === normStatus(val)) || CORE_STATUSES[0];
}
function StatusPill({ status, extraStatuses, small }) {
  const s = statusCfg(status, extraStatuses);
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: small ? 3 : 4,
      padding: small ? '2px 7px' : '4px 10px',
      borderRadius: 20, fontSize: small ? 10 : 11, fontWeight: 600,
      background: s.bg, color: s.color, border: `1px solid ${s.border}`,
    }}>
      {s.icon} {s.label}
    </span>
  );
}

// ── Time / date helpers ───────────────────────────────────────────────────────
function parseTime(str) {
  if (!str) return null;
  const [h, m] = str.split(':').map(Number);
  return h * 60 + m;
}
// computeLateStatus(checkIn, ctx?)
// ctx = { userId, date, rota } — optional; enables on-call grace period logic.
// If the user was on an evening/weekend on-call shift the PREVIOUS day they
// get a grace window before being counted late:
//   • Heidi (HEIDI_ONCALL_USER_ID): 130 min grace → threshold 11:10
//   • All other on-call engineers:   90 min grace → threshold 10:30
function computeLateStatus(checkIn, ctx) {
  const arr   = parseTime(checkIn);
  const start = parseTime(START_TIME);
  if (arr == null) return null;

  // ── Determine effective threshold ───────────────────────────────────────
  let thresholdMins = start; // default: 09:00 sharp
  let graceLabel    = null;

  if (ctx && ctx.userId && ctx.date && ctx.rota) {
    const { userId, date, rota } = ctx;
    // Check if prev calendar day had an overnight on-call shift for this user
    const prevDate    = addDays(date, -1);
    const prevShift   = (rota[userId] || {})[prevDate] || 'off';
    const wasOnCall   = ONCALL_OVERNIGHT_SHIFTS.includes(prevShift);

    if (wasOnCall) {
      const graceMins = userId === HEIDI_ONCALL_USER_ID
        ? HEIDI_ONCALL_GRACE_MINS
        : DEFAULT_ONCALL_GRACE_MINS;
      thresholdMins = start + graceMins;
      const h = Math.floor(thresholdMins / 60);
      const m = thresholdMins % 60;
      graceLabel = `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
    }
  }

  const diff = arr - thresholdMins;
  if (diff <= 0) {
    return {
      status: 'ontime',
      label: graceLabel ? `On Time (grace to ${graceLabel})` : 'On Time',
      color: '#22c55e',
      diff: arr - start,
      graceLabel,
    };
  }
  return {
    status: 'late',
    label: graceLabel ? `+${diff}m (after ${graceLabel} grace)` : `+${arr - start}m`,
    color: '#ef4444',
    diff: arr - start,
    graceLabel,
  };
}
function isWeekday(dateStr) {
  const d = new Date(dateStr + 'T12:00:00').getDay();
  return d >= 1 && d <= 5;
}
function isWeekend(dateStr) {
  const d = new Date(dateStr + 'T00:00:00').getDay();
  return d === 0 || d === 6;
}
function isBankHoliday(dateStr, bh) {
  return (bh || []).some(b => (b.date || b) === dateStr);
}
function isOnHoliday(dateStr, userId, holidays) {
  // Holidays.js stores leave as { start, end }; older data used { startDate, endDate }. Accept both.
  const list = Array.isArray(holidays) ? holidays : Object.values(holidays || {});
  return list.some(h => {
    if (!h || h.userId !== userId || h.status !== 'approved') return false;
    const st = h.start || h.startDate;
    const en = h.end || h.endDate || st;
    return !!st && dateStr >= st && dateStr <= en;
  });
}
// Approved TOIL *taken* (type 'Used') on that date. Accruals / pending / rejected don't count.
function isOnToil(dateStr, userId, toil) {
  const list = Array.isArray(toil) ? toil : Object.values(toil || {});
  return list.some(t => t && (t.userId === userId || t.uid === userId)
    && t.date === dateStr && t.type === 'Used' && t.status === 'approved');
}
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}
function getWeekStart(dateStr) {
  const d   = new Date(dateStr + 'T12:00:00');
  const day = d.getDay();
  d.setDate(d.getDate() + (day === 0 ? -6 : 1 - day));
  return d.toISOString().slice(0, 10);
}
function getWeeksFrom(startDate, count = 14) {
  const ws = getWeekStart(startDate);
  return Array.from({ length: count }, (_, i) => addDays(ws, i * 7));
}
function getAllWeekdays(weekStart) {
  return Array.from({ length: 5 }, (_, i) => addDays(weekStart, i));
}
function fmtDate(d) {
  return new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}
function fmtHours(ci, co) {
  if (!ci || !co) return null;
  const [h1, m1] = ci.split(':').map(Number);
  const [h2, m2] = co.split(':').map(Number);
  let m = (h2 * 60 + m2) - (h1 * 60 + m1);
  if (m < 0) m += 1440;
  return `${Math.floor(m / 60)}h${m % 60 > 0 ? ` ${m % 60}m` : ''}`;
}
// London-timezone helpers (handles GMT/BST automatically)
function londonNow() {
  const now   = new Date();
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(now);
  const p = {};
  parts.forEach(({ type, value }) => { p[type] = value; });
  return new Date(`${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}:${p.second}`);
}
function londonTodayStr() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const p = {};
  parts.forEach(({ type, value }) => { p[type] = value; });
  return `${p.year}-${p.month}-${p.day}`;
}
function londonTimeStr() {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date());
}

// ── Local date string ─────────────────────────────────────────────────────────
// CRITICAL: d.toISOString() returns UTC which can be 1 day behind local time
// in timezones ahead of UTC (e.g. BST/UTC+1). Always use local date parts.
function localDateStr(d) {
  const yyyy = d.getFullYear();
  const mm   = String(d.getMonth() + 1).padStart(2, '0');
  const dd   = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

// ── Week/month grid helpers ───────────────────────────────────────────────────
function getWeekDates(offset = 0) {
  const base = new Date();
  const dow  = (base.getDay() + 6) % 7;   // Monday = 0
  base.setDate(base.getDate() - dow + offset * 7);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(base);
    d.setDate(base.getDate() + i);
    return localDateStr(d);  // ← was d.toISOString().slice(0,10) — UTC shift bug
  });
}
function getMonthDates(year, month) {
  const first    = new Date(year, month, 1);
  const last     = new Date(year, month + 1, 0);
  const startDow = (first.getDay() + 6) % 7;
  const days     = [];
  for (let pre = startDow - 1; pre >= 0; pre--) {
    const d = new Date(first);
    d.setDate(1 - pre);
    days.push({ date: localDateStr(d), isCurrentMonth: false }); // ← UTC fix
  }
  for (let day = 1; day <= last.getDate(); day++)
    days.push({ date: localDateStr(new Date(year, month, day)), isCurrentMonth: true }); // ← UTC fix
  while (days.length % 7 !== 0) {
    const prev = new Date(days[days.length - 1].date + 'T12:00:00');
    prev.setDate(prev.getDate() + 1);
    days.push({ date: localDateStr(prev), isCurrentMonth: false }); // ← UTC fix
  }
  return days;
}

// ── Data normaliser (old obj format → new array format) ───────────────────────
function normaliseEntries(uid, data) {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  // Old format: { [date]: { type, arrival, departure, note, confirmedBy, … } }
  return Object.entries(data).map(([date, v]) => {
    if (!v || typeof v !== 'object') return null;
    const checkIn  = v.checkIn  || v.arrival   || null;
    const checkOut = v.checkOut || v.departure  || null;
    let status = v.status;
    if (!status) {
      if (v.type === 'office') status = 'office';
      else status = v.type || 'office';
    }
    return {
      id:                 v.id || `ck-${uid}-${date}`,
      date,
      checkIn,
      checkOut,
      status:             normStatus(status),
      notes:              v.notes || v.note || '',
      confirmedByManager: !!(v.confirmedByManager || v.confirmedBy),
      confirmedAt:        v.confirmedAt || null,
      device:             v.device             || null,
      checkOutDevice:     v.checkOutDevice     || null,
    };
  }).filter(Boolean);
}

// ── UI primitives ─────────────────────────────────────────────────────────────
function Avatar({ user, size = 32 }) {
  return (
    <div style={{
      width: size, height: size, borderRadius: size > 40 ? 12 : 8,
      background: user?.color || '#1d4ed8', display: 'flex', alignItems: 'center',
      justifyContent: 'center', fontSize: size > 40 ? 14 : 11,
      fontWeight: 700, color: '#fff', flexShrink: 0, letterSpacing: 0.5,
    }}>
      {user?.avatar || (user?.id || '?').slice(0, 2).toUpperCase()}
    </div>
  );
}
function Tag({ label, type = 'blue' }) {
  const palette = {
    green: { bg: 'rgba(16,185,129,0.15)',  color: '#10b981', border: 'rgba(16,185,129,0.3)'  },
    amber: { bg: 'rgba(245,158,11,0.15)',  color: '#f59e0b', border: 'rgba(245,158,11,0.3)'  },
    red:   { bg: 'rgba(239,68,68,0.15)',   color: '#ef4444', border: 'rgba(239,68,68,0.3)'   },
    blue:  { bg: 'rgba(59,130,246,0.15)',  color: '#60a5fa', border: 'rgba(59,130,246,0.3)'  },
  };
  const c = palette[type] || palette.blue;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', padding: '2px 8px', borderRadius: 12,
      fontSize: 11, fontWeight: 600, background: c.bg, color: c.color, border: `1px solid ${c.border}` }}>
      {label}
    </span>
  );
}
function Modal({ title, onClose, children, wide }) {
  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={wide ? { width: 700 } : {}}>
        <div className="modal-header">
          <div className="modal-title">{title}</div>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div style={{ padding: '0 20px 20px' }}>{children}</div>
      </div>
    </div>
  );
}
function FormGroup({ label, children, hint }) {
  return (
    <div className="form-group">
      <label className="form-label">
        {label}
        {hint && <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 6 }}>({hint})</span>}
      </label>
      {children}
    </div>
  );
}
function PageHeader({ title, sub, actions }) {
  return (
    <div className="page-header">
      <div className="flex-between">
        <div>
          <div className="page-title">{title}</div>
          {sub && <div className="page-sub">{sub}</div>}
        </div>
        {actions && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{actions}</div>}
      </div>
    </div>
  );
}
function StatCard({ label, value, sub, accent, icon }) {
  return (
    <div className="stat-card">
      <div className="stat-accent" style={{ background: accent }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className="stat-label">{label}</div>
        {icon && <span style={{ fontSize: 20 }}>{icon}</span>}
      </div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

// ── Mini bar chart ────────────────────────────────────────────────────────────
function MiniBar({ value, max, color, height = 36, width = 22, label }) {
  const pct = max > 0 ? Math.min(value / max, 1) : 0;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
      <div style={{ fontSize: 10, color: '#94a3b8', fontWeight: 600 }}>{label}</div>
      <div style={{ width, height, background: 'rgba(255,255,255,0.05)', borderRadius: 4,
        display: 'flex', alignItems: 'flex-end', overflow: 'hidden', border: '1px solid rgba(255,255,255,0.06)' }}>
        <div style={{ width: '100%', height: `${pct * 100}%`, background: color,
          borderRadius: '3px 3px 0 0', transition: 'height 0.4s ease' }} />
      </div>
      <div style={{ fontSize: 11, fontWeight: 700, color, fontFamily: 'DM Mono' }}>{value}</div>
    </div>
  );
}

// ── Donut chart ───────────────────────────────────────────────────────────────
function Donut({ pct, color, size = 64, label }) {
  const r    = (size - 10) / 2;
  const circ = 2 * Math.PI * r;
  const dash = circ * Math.min(pct / 100, 1);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
      <div style={{ position: 'relative', width: size, height: size }}>
        <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
          <circle cx={size/2} cy={size/2} r={r} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth={6} />
          <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={color} strokeWidth={6}
            strokeDasharray={`${dash} ${circ}`} strokeLinecap="round"
            style={{ transition: 'stroke-dasharray 0.5s ease' }} />
        </svg>
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center',
          justifyContent: 'center', fontSize: size < 70 ? 12 : 15, fontWeight: 700, color, fontFamily: 'DM Mono' }}>
          {Math.round(pct)}%
        </div>
      </div>
      {label && <div style={{ fontSize: 10, color: '#94a3b8', textAlign: 'center', maxWidth: size + 20 }}>{label}</div>}
    </div>
  );
}

// ── Heat map cell ─────────────────────────────────────────────────────────────
// lateCtx = { userId, date, rota } — optional; enables on-call grace
function HeatCell({ entry, bankHol, holiday, isToday, isFuture, lateCtx }) {
  let bg    = 'rgba(255,255,255,0.03)';
  let title = 'No data';
  if (holiday)       { bg = 'rgba(139,92,246,0.18)';  title = 'Holiday'; }
  else if (bankHol)  { bg = 'rgba(99,102,241,0.25)';  title = 'Bank Holiday'; }
  else if (isFuture) { bg = 'rgba(255,255,255,0.02)'; title = 'Future'; }
  else if (entry) {
    if (entry.status === 'office' || entry.status === 'wfh') {
      const ls = computeLateStatus(entry.checkIn, lateCtx);
      if (!ls || ls.status === 'ontime') { bg = 'rgba(34,197,94,0.28)'; title = `In: ${entry.checkIn || '?'}${ls?.graceLabel ? ` (grace to ${ls.graceLabel})` : ''}`; }
      else                               { bg = 'rgba(239,68,68,0.3)';  title = `Late: ${entry.checkIn}${ls?.graceLabel ? ` (after ${ls.graceLabel} grace)` : ''}`; }
    } else if (entry.status === 'late')   { bg = 'rgba(239,68,68,0.3)';   title = `Late: ${entry.checkIn || '?'}`; }
    else if (entry.status === 'wfh')    { bg = 'rgba(59,130,246,0.22)'; title = 'WFH'; }
    else if (entry.status === 'absent') { bg = 'rgba(239,68,68,0.15)'; title = 'Absent'; }
  }
  return (
    <div title={title} style={{
      width: 18, height: 18, borderRadius: 3, background: bg,
      border: isToday ? '1.5px solid #00c2ff' : '1px solid rgba(255,255,255,0.05)',
      cursor: 'pointer',
    }} />
  );
}

// ── WeekView sub-component ────────────────────────────────────────────────────
function WeekView({ entries, weekDates, bankHolidays = [], onLogDay }) {
  const today = londonTodayStr();
  const DAYS  = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  return (
    <div style={{ overflowX: 'auto' }}>
      <table>
        <thead>
          <tr>
            {weekDates.map((d, i) => {
              const bh      = bankHolidays.find(b => (b.date || b) === d);
              const isToday = d === today;
              const isWE    = i >= 5;
              return (
                <th key={d} style={{ textAlign: 'center', fontSize: 11, minWidth: 100,
                  color: isToday ? 'var(--accent)' : bh ? '#fca5a5' : isWE ? '#818cf8' : undefined }}>
                  {DAYS[i]}<br />
                  <span style={{ fontFamily: 'DM Mono', fontSize: 10 }}>
                    {new Date(d + 'T00:00:00').getDate()} {bh ? '🔴' : ''}
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          <tr>
            {weekDates.map(d => {
              const entry   = entries.find(e => e.date === d);
              const isToday = d === today;
              const isBH    = bankHolidays.some(b => (b.date || b) === d);
              const isWE    = isWeekend(d);
              const hrs     = entry ? fmtHours(entry.checkIn, entry.checkOut) : null;
              const canLog  = onLogDay && !isBH;
              if (isBH) return (
                <td key={d} style={{ textAlign: 'center', background: 'rgba(127,29,29,0.15)' }}>
                  <div style={{ fontSize: 10, color: '#fca5a5' }}>Bank Holiday</div>
                </td>
              );
              return (
                <td key={d} style={{ textAlign: 'center', verticalAlign: 'top', padding: '10px 8px',
                  background: isToday ? 'rgba(59,130,246,0.07)' : isWE ? 'rgba(129,140,248,0.04)' : undefined,
                  cursor: canLog && !entry ? 'pointer' : undefined }}
                  onClick={() => canLog && !entry && onLogDay(d)}
                  title={canLog && !entry ? `Log entry for ${fmtDate(d)}` : undefined}>
                  {entry ? (
                    <div>
                      <StatusPill status={entry.status} small />
                      <div style={{ fontFamily: 'DM Mono', fontSize: 11, marginTop: 5, color: 'var(--text-secondary)' }}>
                        {entry.checkIn || '—'} → {entry.checkOut || '…'}
                      </div>
                      {hrs && <div style={{ fontSize: 10, color: '#6ee7b7', marginTop: 3 }}>{hrs}</div>}
                      {entry.confirmedByManager && <div style={{ fontSize: 9, color: '#10b981', marginTop: 3 }}>✓ Confirmed</div>}
                      {canLog && (
                        <button className="btn btn-secondary btn-sm" style={{ marginTop: 5, fontSize: 10, padding: '2px 6px' }}
                          onClick={e => { e.stopPropagation(); onLogDay(d, entry); }}>✏</button>
                      )}
                    </div>
                  ) : (
                    <div style={{ fontSize: 10, color: isWE ? 'var(--border)' : canLog ? '#475569' : 'var(--text-muted)' }}>
                      {isWE ? 'Weekend' : d <= today ? (canLog ? <span style={{ fontSize: 18, opacity: 0.3 }}>+</span> : '—') : ''}
                    </div>
                  )}
                </td>
              );
            })}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ── MonthView sub-component ───────────────────────────────────────────────────
function MonthView({ entries, year, month, bankHolidays = [], onLogDay }) {
  const today = londonTodayStr();
  const days  = getMonthDates(year, month);
  const DAYS  = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 1, marginBottom: 2 }}>
        {DAYS.map(d => (
          <div key={d} style={{ textAlign: 'center', fontSize: 10, fontWeight: 600,
            color: 'var(--text-muted)', padding: '4px 0' }}>{d}</div>
        ))}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 3 }}>
        {days.map(({ date, isCurrentMonth }) => {
          const entry   = entries.find(e => e.date === date);
          const isToday = date === today;
          const isBH    = bankHolidays.some(b => (b.date || b) === date);
          const isWE    = isWeekend(date);
          const s       = entry ? statusCfg(entry.status) : null;
          const hrs     = entry ? fmtHours(entry.checkIn, entry.checkOut) : null;
          const canLog  = onLogDay && isCurrentMonth && !isWE && !isBH && date <= today;
          return (
            <div key={date} onClick={() => canLog && !entry && onLogDay(date)}
              title={canLog && !entry ? `Log entry for ${fmtDate(date)}` : undefined}
              style={{
                minHeight: 64, borderRadius: 8, padding: '6px 7px',
                background: isBH ? 'rgba(127,29,29,0.2)' : isToday ? 'rgba(59,130,246,0.12)'
                  : isWE ? 'rgba(129,140,248,0.05)' : 'var(--bg-card2)',
                border: isToday ? '1.5px solid var(--accent)' : '1px solid var(--border)',
                opacity: isCurrentMonth ? 1 : 0.35,
                cursor: canLog && !entry ? 'pointer' : undefined,
                position: 'relative',
              }}>
              <div style={{ fontSize: 11, fontWeight: isToday ? 700 : 400, marginBottom: 3,
                color: isToday ? 'var(--accent)' : isBH ? '#fca5a5' : isWE ? '#818cf8' : 'var(--text-muted)' }}>
                {new Date(date + 'T00:00:00').getDate()}
                {isBH && <span style={{ fontSize: 8, marginLeft: 3 }}>BH</span>}
              </div>
              {entry && s && (
                <div>
                  <div style={{ fontSize: 9, fontWeight: 700, color: s.color, background: s.bg,
                    borderRadius: 4, padding: '1px 4px', display: 'inline-block', marginBottom: 2 }}>
                    {s.icon} {s.label}
                  </div>
                  <div style={{ fontSize: 9, color: 'var(--text-muted)', fontFamily: 'DM Mono' }}>
                    {entry.checkIn} {entry.checkOut ? `→ ${entry.checkOut}` : ''}
                  </div>
                  {hrs && <div style={{ fontSize: 8, color: '#6ee7b7' }}>{hrs}</div>}
                  {canLog && (
                    <button className="btn btn-secondary" onClick={e => { e.stopPropagation(); onLogDay(date, entry); }}
                      style={{ fontSize: 9, padding: '1px 5px', marginTop: 3, display: 'block' }}>✏</button>
                  )}
                </div>
              )}
              {!entry && date < today && isCurrentMonth && !isWE && !isBH && (
                <div style={{ fontSize: 9, color: canLog ? 'rgba(255,255,255,0.15)' : 'var(--border)',
                  position: 'absolute', bottom: 6, right: 7, fontSize: 16 }}>
                  {canLog ? '+' : '—'}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Excel export (manager only) ───────────────────────────────────────────────
// The SheetJS (XLSX) library isn't loaded anywhere by default — it's fetched
// lazily, only when someone actually exports, so people who never use this
// feature don't pay for loading it. Cached as a promise so clicking export
// twice in a row (e.g. before the first load finishes) doesn't inject the
// CDN script a second time.
//
// NOTE: this loads "xlsx-js-style" rather than plain SheetJS. Standard
// SheetJS Community Edition can READ cell styles but can't WRITE them —
// colored fills/fonts on export are a Pro-only feature there. xlsx-js-style
// is a community fork that adds writable cell styling while keeping the
// exact same XLSX.* API, so nothing else about how it's called changes.
let _xlsxLoadPromise = null;
function loadXLSX() {
  if (window.XLSX && window.XLSX.__styled) return Promise.resolve(window.XLSX);
  if (_xlsxLoadPromise) return _xlsxLoadPromise;
  _xlsxLoadPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.0/dist/xlsx.bundle.js';
    s.onload = () => {
      if (window.XLSX) { window.XLSX.__styled = true; resolve(window.XLSX); }
      else reject(new Error('SheetJS script loaded but window.XLSX is still missing.'));
    };
    s.onerror = () => {
      _xlsxLoadPromise = null; // allow a retry on the next export attempt
      reject(new Error('Could not load the SheetJS library from the CDN — check your network connection.'));
    };
    document.head.appendChild(s);
  });
  return _xlsxLoadPromise;
}

// ── Shared cell styles for every Excel export in this file ──────────────────
const XSTYLE = {
  header:   { font: { bold: true, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: '1F2937' } }, alignment: { vertical: 'center', horizontal: 'center', wrapText: true }, border: allBorder('B8BFC7') },
  title:    { font: { bold: true, sz: 16, color: { rgb: '111827' } } },
  subtitle: { font: { italic: true, sz: 10, color: { rgb: '6B7280' } } },
  office:   { fill: { fgColor: { rgb: 'DCEAFB' } }, font: { color: { rgb: '1D4ED8' } }, border: allBorder('E2E8F0') },
  wfh:      { fill: { fgColor: { rgb: 'E4DCFB' } }, font: { color: { rgb: '6D28D9' } }, border: allBorder('E2E8F0') },
  absent:   { fill: { fgColor: { rgb: 'FBDCDC' } }, font: { color: { rgb: 'B91C1C' } }, border: allBorder('E2E8F0') },
  holiday:  { fill: { fgColor: { rgb: 'FDEFC7' } }, font: { color: { rgb: 'B45309' } }, border: allBorder('E2E8F0') },
  bankhol:  { fill: { fgColor: { rgb: 'E0F2E9' } }, font: { color: { rgb: '15803D' } }, border: allBorder('E2E8F0') },
  late:     { fill: { fgColor: { rgb: 'FBDCDC' } }, font: { bold: true, color: { rgb: 'B91C1C' } }, border: allBorder('E2E8F0') },
  ontime:   { fill: { fgColor: { rgb: 'DCFBE4' } }, font: { color: { rgb: '15803D' } }, border: allBorder('E2E8F0') },
  plain:    { border: allBorder('E2E8F0') },
  goodPct:  { fill: { fgColor: { rgb: 'DCFBE4' } }, font: { bold: true, color: { rgb: '15803D' } }, border: allBorder('E2E8F0') },
  badPct:   { fill: { fgColor: { rgb: 'FBDCDC' } }, font: { bold: true, color: { rgb: 'B91C1C' } }, border: allBorder('E2E8F0') },
};
function allBorder(rgb) {
  const side = { style: 'thin', color: { rgb } };
  return { top: side, bottom: side, left: side, right: side };
}
function styleCell(v, style) { return { v, s: style, t: typeof v === 'number' ? 'n' : 's' }; }
function statusStyle(status) {
  if (status === 'office')        return XSTYLE.office;
  if (status === 'wfh')           return XSTYLE.wfh;
  if (status === 'absent')        return XSTYLE.absent;
  if (status === 'Holiday')       return XSTYLE.holiday;
  if (status === 'Bank Holiday')  return XSTYLE.bankhol;
  return XSTYLE.plain;
}
// Safe Excel sheet name: max 31 chars, no : \ / ? * [ ]
function safeSheetName(name) {
  return (name || 'Sheet').replace(/[:\\/?*[\]]/g, ' ').slice(0, 31) || 'Sheet';
}

async function exportAttendanceExcel(users, timekeeping, bankHolidays, holidays, from, to, rota) {
  let XLSX;
  try {
    XLSX = await loadXLSX();
  } catch (e) {
    alert(`Couldn't load the Excel export library: ${e.message}`);
    return;
  }
  const bh  = (bankHolidays || []).map(b => b.date || b);
  const fmt = ds => new Date(ds + 'T12:00:00').toLocaleDateString('en-GB');
  const hdrs = ['Date', 'Day', 'Status', 'Check In', 'Check Out', 'Hours', 'Late Status', 'Late Reason', 'Notified MBA47', 'Check-In Device', 'Check-Out Device', 'Confirmed', 'Notes'];
  const colWidths = [12, 12, 14, 9, 10, 8, 12, 30, 14, 18, 18, 10, 30].map(w => ({ wch: w }));
  const wb = XLSX.utils.book_new();
  const engineerList = users || [];

  // ── Summary sheet first — quick per-engineer glance before the detail tabs
  const summaryHdrs = ['Engineer', 'Office Days', 'WFH Days', 'Absent Days', 'Late Arrivals', 'Total Entries'];
  const summaryRows = engineerList.map(u => {
    const entries = normaliseEntries(u.id, (timekeeping || {})[u.id])
      .filter(e => e.date && (!from || e.date >= from) && (!to || e.date <= to));
    const office = entries.filter(e => e.status === 'office').length;
    const wfh    = entries.filter(e => e.status === 'wfh').length;
    const absent = entries.filter(e => e.status === 'absent').length;
    const late   = entries.filter(e => e.checkIn && computeLateStatus(e.checkIn, { userId: u.id, date: e.date, rota: rota || {} })?.status === 'late').length;
    return [u.name, office, wfh, absent, late, entries.length];
  });
  const summaryAoA = [
    summaryHdrs.map(h => styleCell(h, XSTYLE.header)),
    ...summaryRows.map(r => r.map((v, i) => styleCell(v, i === 4 && v > 0 ? XSTYLE.late : XSTYLE.plain))),
  ];
  const summaryWs = XLSX.utils.aoa_to_sheet(summaryAoA);
  summaryWs['!cols'] = [22, 12, 10, 12, 13, 12].map(w => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, summaryWs, 'Summary');

  // ── One sheet per engineer ─────────────────────────────────────────────
  engineerList.forEach(u => {
    const entries = normaliseEntries(u.id, (timekeeping || {})[u.id])
      .filter(e => e.date && (!from || e.date >= from) && (!to || e.date <= to))
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    const rows = entries.map(e => {
      const day  = new Date(e.date + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long' });
      const isBH = isBankHoliday(e.date, bh);
      const isH  = isOnHoliday(e.date, u.id, holidays);
      const ls   = e.checkIn ? computeLateStatus(e.checkIn, { userId: u.id, date: e.date, rota: rota || {} }) : null;
      const hrs  = fmtHours(e.checkIn, e.checkOut) || '';
      const statusLabel = isBH ? 'Bank Holiday' : isH ? 'Holiday' : (e.status || '—');
      const lateLabel = ls ? ls.label : (e.status === 'wfh' ? 'WFH' : e.status === 'absent' ? 'Absent' : '—');
      const sStyle = statusStyle(statusLabel === 'Holiday' || statusLabel === 'Bank Holiday' ? statusLabel : e.status);
      return [
        styleCell(fmt(e.date), XSTYLE.plain),
        styleCell(day, XSTYLE.plain),
        styleCell(statusLabel, sStyle),
        styleCell(e.checkIn || '—', XSTYLE.plain),
        styleCell(e.checkOut || '—', XSTYLE.plain),
        styleCell(hrs, XSTYLE.plain),
        styleCell(lateLabel, ls?.status === 'late' ? XSTYLE.late : ls?.status === 'ontime' ? XSTYLE.ontime : XSTYLE.plain),
        styleCell(e.lateReason || (ls?.status === 'late' ? '⚠ No reason given' : '—'), ls?.status === 'late' && !e.lateReason ? XSTYLE.late : XSTYLE.plain),
        styleCell(e.lateNotifiedManager ? '✓ Yes' : (ls?.status === 'late' ? '✗ No' : '—'), e.lateNotifiedManager ? XSTYLE.ontime : (ls?.status === 'late' ? XSTYLE.late : XSTYLE.plain)),
        styleCell(e.device ? (DEVICE_META[e.device]?.label || e.device) : '—', XSTYLE.plain),
        styleCell(e.checkOutDevice ? (DEVICE_META[e.checkOutDevice]?.label || e.checkOutDevice) : '—', XSTYLE.plain),
        styleCell(e.confirmedByManager ? '✓' : '—', XSTYLE.plain),
        styleCell(e.notes || '', XSTYLE.plain),
      ];
    });
    const aoa = [
      [styleCell(u.name, XSTYLE.title)],
      [styleCell(`${from || 'All time'} → ${to || 'now'}`, XSTYLE.subtitle)],
      [],
      hdrs.map(h => styleCell(h, XSTYLE.header)),
      ...rows,
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = colWidths;
    ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: hdrs.length - 1 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: hdrs.length - 1 } }];
    XLSX.utils.book_append_sheet(wb, ws, safeSheetName(u.name));
  });

  XLSX.writeFile(wb, `CloudOps-Attendance-${(from || 'all').replace(/-/g, '')}-${(to || 'now').replace(/-/g, '')}.xlsx`);
}

// ── Word (.docx) — lazy-loaded the same way as XLSX ──────────────────────────
let _docxLoadPromise = null;
function loadDocx() {
  if (window.docx) return Promise.resolve(window.docx);
  if (_docxLoadPromise) return _docxLoadPromise;
  _docxLoadPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/docx@8.5.0/build/index.umd.min.js';
    s.onload = () => {
      if (window.docx) resolve(window.docx);
      else reject(new Error('docx script loaded but window.docx is still missing.'));
    };
    s.onerror = () => {
      _docxLoadPromise = null;
      reject(new Error('Could not load the Word export library from the CDN — check your network connection.'));
    };
    document.head.appendChild(s);
  });
  return _docxLoadPromise;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

// ── Analytics export: Markdown ───────────────────────────────────────────────
function exportAnalyticsMarkdown(rows, from, to) {
  const lines = [
    `# CloudOps Attendance Analytics`,
    ``,
    `**Period:** ${from || 'All time'} → ${to || 'now'}`,
    ``,
    `| Engineer | Office Days | WFH Days | Absent | RTO Compliance | Late Arrivals | Longest Late Streak |`,
    `|---|---|---|---|---|---|---|`,
    ...rows.map(r => `| ${r.name} | ${r.officeDays} | ${r.wfhDays} | ${r.absentDays} | ${r.rtoCompliance}% | ${r.lateCount} | ${r.maxLateStreak} |`),
    ``,
    `_Generated ${new Date().toLocaleString('en-GB')}_`,
  ];
  downloadBlob(new Blob([lines.join('\n')], { type: 'text/markdown' }), `CloudOps-Analytics-${(from||'all')}-${(to||'now')}.md`);
}

// ── Analytics export: Word ───────────────────────────────────────────────────
async function exportAnalyticsWord(rows, from, to) {
  let docx;
  try { docx = await loadDocx(); }
  catch (e) { alert(`Couldn't load the Word export library: ${e.message}`); return; }
  const { Document, Paragraph, TextRun, Table, TableRow, TableCell, HeadingLevel, Packer, WidthType, AlignmentType, ShadingType } = docx;

  const headerCell = (text) => new TableCell({
    shading: { type: ShadingType.CLEAR, fill: '1F2937' },
    children: [new Paragraph({ children: [new TextRun({ text, bold: true, color: 'FFFFFF' })] })],
  });
  const dataCell = (text, bad) => new TableCell({
    shading: bad ? { type: ShadingType.CLEAR, fill: 'FBDCDC' } : undefined,
    children: [new Paragraph({ children: [new TextRun({ text: String(text), color: bad ? 'B91C1C' : undefined })] })],
  });

  const headerRow = new TableRow({
    children: ['Engineer', 'Office Days', 'WFH Days', 'Absent', 'RTO %', 'Late Arrivals', 'Longest Late Streak'].map(headerCell),
  });
  const bodyRows = rows.map(r => new TableRow({
    children: [
      dataCell(r.name),
      dataCell(r.officeDays),
      dataCell(r.wfhDays),
      dataCell(r.absentDays),
      dataCell(`${r.rtoCompliance}%`, r.rtoCompliance < 60),
      dataCell(r.lateCount, r.lateCount > 3),
      dataCell(r.maxLateStreak, r.maxLateStreak >= 3),
    ],
  }));

  const doc = new Document({
    sections: [{
      children: [
        new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('CloudOps Attendance Analytics')] }),
        new Paragraph({ children: [new TextRun({ text: `Period: ${from || 'All time'} → ${to || 'now'}`, italics: true, color: '6B7280' })] }),
        new Paragraph({ text: '' }),
        new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [headerRow, ...bodyRows] }),
        new Paragraph({ text: '' }),
        new Paragraph({ children: [new TextRun({ text: `Generated ${new Date().toLocaleString('en-GB')}`, italics: true, size: 16, color: '9CA3AF' })] }),
      ],
    }],
  });

  const blob = await Packer.toBlob(doc);
  downloadBlob(blob, `CloudOps-Analytics-${(from||'all')}-${(to||'now')}.docx`);
}

// ── Analytics export: Excel ──────────────────────────────────────────────────
async function exportAnalyticsExcel(rows, from, to) {
  let XLSX;
  try { XLSX = await loadXLSX(); }
  catch (e) { alert(`Couldn't load the Excel export library: ${e.message}`); return; }

  const hdrs = ['Engineer', 'Office Days', 'WFH Days', 'Absent', 'RTO Compliance', 'Late Arrivals', 'Longest Late Streak'];
  const aoa = [
    [styleCell('CloudOps Attendance Analytics', XSTYLE.title)],
    [styleCell(`${from || 'All time'} → ${to || 'now'}`, XSTYLE.subtitle)],
    [],
    hdrs.map(h => styleCell(h, XSTYLE.header)),
    ...rows.map(r => [
      styleCell(r.name, XSTYLE.plain),
      styleCell(r.officeDays, XSTYLE.plain),
      styleCell(r.wfhDays, XSTYLE.plain),
      styleCell(r.absentDays, r.absentDays > 0 ? XSTYLE.late : XSTYLE.plain),
      styleCell(`${r.rtoCompliance}%`, r.rtoCompliance >= 80 ? XSTYLE.goodPct : r.rtoCompliance < 60 ? XSTYLE.badPct : XSTYLE.plain),
      styleCell(r.lateCount, r.lateCount > 3 ? XSTYLE.late : XSTYLE.plain),
      styleCell(r.maxLateStreak, r.maxLateStreak >= 3 ? XSTYLE.late : XSTYLE.plain),
    ]),
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [22, 12, 10, 10, 15, 14, 18].map(w => ({ wch: w }));
  ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: hdrs.length - 1 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: hdrs.length - 1 } }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Analytics');
  XLSX.writeFile(wb, `CloudOps-Analytics-${(from||'all')}-${(to||'now')}.xlsx`);
}

// ═════════════════════════════════════════════════════════════════════════════
// Main Component
// ═════════════════════════════════════════════════════════════════════════════
export default function TimeKeeping({
  users        = [],
  holidays     = [],
  currentUser,
  isManager,
  bankHolidays = [],
  timekeeping,
  setTimekeeping,
  driveToken,
  rota         = {},   // rota[userId][dateStr] — used for on-call grace period
  toil         = [],   // TOIL entries — used to warn before logging on TOIL days
  extraStatuses    = [],   // manager-defined custom check-in types (persisted by parent)
  setExtraStatuses,        // setter passed from App.js (saves to Drive via payconfig or dedicated key)
}) {
  // ── Real-time clock — declared FIRST so useMemo deps below are valid ───────
  const [clockTick, setClockTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setClockTick(x => x + 1), 1000);
    return () => clearInterval(t);
  }, []);

  // Derive live time — recomputed every second via clockTick dependency
  const today    = useMemo(() => londonTodayStr(), [clockTick]); // clockTick intentional
  const now      = useMemo(() => londonNow(),      [clockTick]); // clockTick intentional
  const liveTime = useMemo(() => londonTimeStr(),  [clockTick]); // clockTick intentional

  // ── View state ──────────────────────────────────────────────────────────────
  const [tab,          setTab]          = useState(isManager ? 'today' : 'week');
  const [weekOffset,   setWeekOffset]   = useState(0);
  const [monthOffset,  setMonthOffset]  = useState(0);
  const [filterUser,   setFilterUser]   = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  // Location filter (Office / WFH) — usable alongside the engineer filter,
  // on any manager view listing multiple people's attendance.
  const [locationFilter, setLocationFilter] = useState('all'); // 'all' | 'office' | 'wfh'
  const [alertFilter,  setAlertFilter]  = useState('all');

  // ── Quick check-in status selector ──────────────────────────────────────────
  // Persists engineer's last-chosen location so repeat check-ins default to it.
  const [checkInStatus, setCheckInStatus] = useState('office');

  // ── Log modal ────────────────────────────────────────────────────────────────
  const [logModal,   setLogModal]   = useState(false);
  const [editEntry,  setEditEntry]  = useState(null);
  const [logForm,    setLogForm]    = useState({
    userId: currentUser, date: '', checkIn: '', checkOut: '', status: 'office', notes: '',
  });

  // ── Late reason modal ────────────────────────────────────────────────────────
  // Shown when an engineer checks in late (or saves a log entry that is late).
  // The engineer must supply a reason AND confirm they notified Meetul before
  // the entry is saved. Pending entry is held here until confirmed.
  const [lateReasonModal, setLateReasonModal] = useState(false);
  const [lateReasonForm,  setLateReasonForm]  = useState({ reason: '', notified: false });
  const [pendingLateEntry, setPendingLateEntry] = useState(null); // { uid, entry }
  // Engineer "respond to rejection" modal
  const [rejectResponseModal, setRejectResponseModal] = useState(false);
  const [rejectResponseEntry, setRejectResponseEntry] = useState(null); // entry being responded to
  const [rejectResponseForm,  setRejectResponseForm]  = useState({
    updatedReason: '',
    noContactReason: '',  // why they didn't contact Meetul (if applicable)
    confirmedFormalEmail: false, // engineer confirms they've replied to the formal email
  });

  // ── Engineer: missed entry banner + explain modal ────────────────────────────
  const [missedBannerOpen,  setMissedBannerOpen]  = useState(true);
  const [missedReasonModal, setMissedReasonModal] = useState(false);
  const [missedReasonTarget,setMissedReasonTarget]= useState(null); // date string
  const [missedReasonText,  setMissedReasonText]  = useState('');

  // ── Manager: Attention tab state ──────────────────────────────────────────
  const [attentionFilter,  setAttentionFilter]  = useState('all');
  const [dismissedItems,   setDismissedItems]   = useState({});
  const [itemDetailId,     setItemDetailId]     = useState(null);
  const [formalEmailDraft, setFormalEmailDraft] = useState({});
  const [meetingMinutes,   setMeetingMinutes]   = useState({});
  const [inlineRejectId,   setInlineRejectId]   = useState(null);
  const [inlineRejectNote, setInlineRejectNote] = useState('');

  // ── Manager: review late entry modal ────────────────────────────────────────
  const [reviewModal, setReviewModal] = useState(false);
  const [reviewEntry, setReviewEntry] = useState(null); // { uid, entry, user }
  const [reviewForm,  setReviewForm]  = useState({ approvedReason: null, rejectedNote: '', confirmedNotif: null, managerNote: '' });

  // ── Manager: add custom status type ───────────────────────────────────────
  const [showAddStatus, setShowAddStatus] = useState(false);
  const [newStatusForm, setNewStatusForm] = useState({ label: '', icon: '📌', color: '#60a5fa' });

  // ── Export modal ────────────────────────────────────────────────────────────
  const [showExport, setShowExport] = useState(false);
  const [exportUser, setExportUser] = useState('all');
  const [exportFrom, setExportFrom] = useState('');
  const [exportTo,   setExportTo]   = useState('');
  const [anaFrom, setAnaFrom] = useState(() => addDays(today, -29));
  const [myStatsPeriod, setMyStatsPeriod] = useState(30); // days lookback for the engineer's own "My Stats" tab
  const [anaTo,   setAnaTo]   = useState(today);
  const [anaUser, setAnaUser] = useState('all');
  const [anaExporting, setAnaExporting] = useState(false);
  const [exporting,  setExporting]  = useState(false);

  // ── Drive save (queued to prevent race conditions) ─────────────────────────
  const saveInProgress = useRef(false);
  const pendingSave    = useRef(null);
  const [isSaving, setIsSaving] = useState(false);
  // ── FIX: declare lastSaveAt BEFORE persistToDrive so the callback can close
  // over it. Previously this was declared after mutate() (line ~849) and set in
  // mutate() BEFORE the async write started — meaning the guard timer expired
  // while the write was still in flight, letting the poll fire with stale data.
  const lastSaveAt = useRef(0); // epoch ms — updated when a Drive WRITE COMPLETES

  // ── UID-scoped Drive write ────────────────────────────────────────────────
  // CRITICAL FIX: previously this wrote the ENTIRE timekeeping object.
  // Engineer B's local state only contains the data loaded at login, so if
  // Engineer A checked in after B loaded the page, B's write would erase A's
  // entry from Drive — silently, with no error — meaning the manager never
  // saw A's check-in at all.
  //
  // Now every write does: READ Drive → update only targetUid's slice → WRITE.
  // Engineers only ever modify their own UID; managers write only the specific
  // engineer's UID they just confirmed/edited/deleted.
  // The pending queue stores {targetUid, entries} pairs so back-to-back ops
  // for different UIDs don't clobber each other.
  const persistToDrive = useCallback(async (targetUid, entries) => {
    if (!driveToken || !targetUid) return;
    if (saveInProgress.current) {
      pendingSave.current = { targetUid, entries };
      return;
    }
    saveInProgress.current = true;
    setIsSaving(true);
    try {
      const driveState = await driveRead(driveToken, 'timekeeping').catch(() => null);
      const merged = { ...(driveState || {}), [targetUid]: entries };
      await driveWrite(driveToken, 'timekeeping', merged);
    } catch (e) {
      console.warn('TimeKeeping: Drive write failed', e?.message || e);
    } finally {
      saveInProgress.current = false;
      setIsSaving(false);
      lastSaveAt.current = Date.now();
      if (pendingSave.current) {
        const { targetUid: nextUid, entries: nextEntries } = pendingSave.current;
        pendingSave.current = null;
        persistToDrive(nextUid, nextEntries);
      }
    }
  }, [driveToken]);

  // ── Initial load from Drive on mount ──────────────────────────────────────
  // Fires once as soon as driveToken is available. Does NOT rely on App.js
  // having already loaded the data — engineers see their history immediately.
  const didInitialLoad = useRef(false);
  useEffect(() => {
    if (!driveToken || didInitialLoad.current) return;
    didInitialLoad.current = true;
    (async () => {
      try {
        const data = await driveRead(driveToken, 'timekeeping');
        if (data && typeof data === 'object' && Object.keys(data).length > 0) {
          setTimekeeping(prev => {
            if (JSON.stringify(data) === JSON.stringify(prev)) return prev;
            // Merge: prefer Drive, but keep any local entries not yet in Drive
            const merged = { ...data };
            Object.keys(prev || {}).forEach(uid => {
              const localArr = normaliseEntries(uid, prev[uid]);
              const driveArr = normaliseEntries(uid, data[uid] || []);
              const driveIds = new Set(driveArr.map(e => e.id));
              const extras   = localArr.filter(e => !driveIds.has(e.id));
              if (extras.length > 0) merged[uid] = [...driveArr, ...extras];
            });
            return merged;
          });
        }
      } catch (e) {
        console.warn('TimeKeeping: initial Drive load failed', e?.message || e);
      }
    })();
  }, [driveToken, setTimekeeping]);

  // ── Live poll every 20 s — near-real-time sync across all browsers ─────────
  // Skips if: a save is in flight OR a save completed less than 10 s ago.
  // This guarantees Drive has had time to store the write before we read it back.
  useEffect(() => {
    if (!driveToken) return;
    const POLL_INTERVAL   = 20_000; // ms between polls
    const POST_SAVE_GUARD = 10_000; // ms to wait after a save before polling

    const poll = async () => {
      const msSinceSave = Date.now() - lastSaveAt.current;
      if (saveInProgress.current)          return; // write in flight
      if (msSinceSave < POST_SAVE_GUARD)   return; // too soon after last save
      try {
        const fresh = await driveRead(driveToken, 'timekeeping');
        if (fresh && typeof fresh === 'object') {
          // Don't replace if a save started while the read was in flight
          if (saveInProgress.current) return;
          if (Date.now() - lastSaveAt.current < POST_SAVE_GUARD) return;
          setTimekeeping(prev => {
            if (JSON.stringify(fresh) === JSON.stringify(prev)) return prev;
            // ── FIX: MERGE instead of wholesale replace ──────────────────────
            // A full replace discards any local check-ins whose Drive write
            // failed or hasn't completed yet (e.g. slow network).  We keep
            // any local entry whose ID isn't present in the Drive response.
            const merged = { ...fresh };
            Object.keys(prev || {}).forEach(uid => {
              const localArr = normaliseEntries(uid, prev[uid]);
              const driveArr = normaliseEntries(uid, fresh[uid] || []);
              const driveIds = new Set(driveArr.map(e => e.id));
              const unpersisted = localArr.filter(e => !driveIds.has(e.id));
              if (unpersisted.length > 0) {
                merged[uid] = [...driveArr, ...unpersisted]
                  .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
              }
            });
            return JSON.stringify(merged) === JSON.stringify(prev) ? prev : merged;
          });
        }
      } catch (e) {
        console.warn('TimeKeeping: poll failed', e?.message || e);
      }
    };
    const t = setInterval(poll, POLL_INTERVAL);
    return () => clearInterval(t);
  }, [driveToken, setTimekeeping]);

  // ── Data helpers ─────────────────────────────────────────────────────────────
  const userEntries  = useCallback((uid) => normaliseEntries(uid, (timekeeping || {})[uid]), [timekeeping]);
  const todayEntry   = useCallback((uid) => userEntries(uid).find(e => e.date === today), [userEntries, today]);
  const isCheckedIn  = useCallback((uid) => { const e = todayEntry(uid); return !!(e && e.checkIn && !e.checkOut); }, [todayEntry]);
  const isCheckedOut = useCallback((uid) => { const e = todayEntry(uid); return !!(e && e.checkIn && e.checkOut); }, [todayEntry]);

  // ── Week / month derived values ─────────────────────────────────────────────
  const weekDates  = getWeekDates(weekOffset);
  const weekStart  = weekDates[0];
  const weekEnd    = weekDates[6];
  const weekLabel  = `${fmtDate(weekStart)} – ${fmtDate(weekEnd)}`;
  const viewDate   = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
  const viewYear   = viewDate.getFullYear();
  const viewMonth  = viewDate.getMonth();
  const monthLabel = viewDate.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

  // bank holidays as plain date strings
  const bh = useMemo(() => (bankHolidays || []).map(b => b.date || b), [bankHolidays]);

  // ── getUserStats — RTO compliance, late arrivals, streaks ──────────────────
  const getUserStats = useCallback((userId, startDate, endDate) => {
    const entries = userEntries(userId);
    let officeDays = 0, wfhDays = 0, absentDays = 0, bankHolCount = 0, holidayCount = 0;
    let lateArrivals = [], onTimeDays = 0, totalWorkdays = 0;
    let lateStreak = 0, maxLateStreak = 0;

    let cur = startDate;
    while (cur <= endDate) {
      if (isWeekday(cur)) {
        const isBH  = isBankHoliday(cur, bh);
        const isHol = isOnHoliday(cur, userId, holidays) || isOnToil(cur, userId, toil);
        if (isBH)        { bankHolCount++; officeDays++; }
        else if (isHol)  { holidayCount++; }
        else if (cur <= today) {
          totalWorkdays++;
          const rec = entries.find(e => e.date === cur);
          if (rec) {
            const isOfficeStat = rec.status === 'office';
            const isLateStatus = false; // late is now computed from checkIn time, not a status
            if (isOfficeStat || isLateStatus) {
              officeDays++;
              const ls = computeLateStatus(rec.checkIn, { userId, date: cur, rota });
              const actuallyLate = isLateStatus || (ls && ls.status === 'late');
              if (actuallyLate) {
                lateArrivals.push({ date: cur, checkIn: rec.checkIn, label: ls ? ls.label : 'Late', color: '#ef4444' });
                lateStreak++;
                if (lateStreak > maxLateStreak) maxLateStreak = lateStreak;
              } else { onTimeDays++; lateStreak = 0; }
            } else if (rec.status === 'wfh')    { wfhDays++;    lateStreak = 0; }
            else if (rec.status === 'absent')   { absentDays++; lateStreak = 0; }
          } else { lateStreak = 0; }
        }
      }
      cur = addDays(cur, 1);
    }

    const workdaysExHol = Math.max(totalWorkdays - holidayCount, 0);
    const rtoCompliance = workdaysExHol > 0 ? Math.round((officeDays / workdaysExHol) * 100) : 0;
    return { officeDays, wfhDays, absentDays, bankHolCount, holidayCount, totalWorkdays,
      lateArrivals, onTimeDays, maxLateStreak, rtoCompliance };
  }, [userEntries, bh, holidays, toil, today]);

  // ── Pattern alerts (last 30 days) ───────────────────────────────────────────
  const patternAlerts = useMemo(() => {
    const thirtyAgo = addDays(today, -30);
    return (users || []).map(u => {
      const s = getUserStats(u.id, thirtyAgo, today);
      let streak = 0, maxStreak = 0;
      userEntries(u.id)
        .filter(e => e.date >= thirtyAgo && e.date <= today)
        .sort((a, b) => (a.date || '').localeCompare(b.date || ''))
        .forEach(e => {
          const isLate = e.status === 'late' || (e.checkIn && computeLateStatus(e.checkIn, { userId: u.id, date: e.date, rota })?.status === 'late');
          if (isLate) { streak++; if (streak > maxStreak) maxStreak = streak; }
          else streak = 0;
        });
      return {
        user: u, lateCount: s.lateArrivals.length, lateArrivals: s.lateArrivals,
        maxStreak, rtoCompliance: s.rtoCompliance, wfhDays: s.wfhDays,
        hasPattern: maxStreak >= STREAK_THRESHOLD || s.lateArrivals.length >= 5,
      };
    }).filter(a => a.lateCount > 0 || a.maxStreak > 0);
  }, [users, getUserStats, userEntries, today]);

  // ── 13-week heat-map weeks ──────────────────────────────────────────────────
  const heatWeeks = useMemo(() => getWeeksFrom(addDays(today, -77), 14), [today]);

  // ── Engineers list ──────────────────────────────────────────────────────────
  const engineers = useMemo(() => (users || []).filter(u => !u.isManager), [users]);

  // ── This-week RTO stats per engineer (for dashboard) ───────────────────────
  const curWeekStart = getWeekStart(today);
  const weekStats = useMemo(() =>
    engineers.map(u => ({ user: u, stats: getUserStats(u.id, curWeekStart, addDays(curWeekStart, 4)) })),
    [engineers, getUserStats, curWeekStart]);

  // ── Derived counts for stat cards ──────────────────────────────────────────
  const presentToday   = (users || []).filter(u => { const e = todayEntry(u.id); return e && e.status === 'office'; }).length;
  const wfhToday       = (users || []).filter(u => todayEntry(u.id)?.status === 'wfh').length;
  const absentToday    = (users || []).filter(u => todayEntry(u.id)?.status === 'absent').length;
  const pendingConfirm = (users || []).flatMap(u => userEntries(u.id).filter(e => !e.confirmedByManager)).length;

  // ── My monthly entries + hours (engineer view) ──────────────────────────────
  const myEntries      = userEntries(currentUser);

  // ── Late arrivals as plain records (for the Issues tab + monthly flags) ─────
  // Entries created from an approved "I forgot to check in" request are counted
  // under that request instead, so they are not counted twice as late.
  const buildLates = (uids) => uids.flatMap(uid =>
    userEntries(uid)
      .filter(e => e.checkIn && !e.forgotCheckIn && e.status !== 'absent'
        && computeLateStatus(e.checkIn, { userId: uid, date: e.date, rota })?.status === 'late')
      .map(e => ({ userId: uid, date: e.date, checkIn: e.checkIn, reason: e.lateReason || '', approved: e.lateReasonApproved }))
  );

  // Approved "I forgot to check in" → real, confirmed check-in entry
  const addApprovedForgotEntry = (req) => {
    upsertEntry(req.userId, {
      id: `ck-${req.userId}-forgot-${req.id}`, date: req.date, checkIn: req.approvedTime || req.time, checkOut: null,
      status: req.where === 'wfh' ? 'wfh' : 'office',
      notes: `Forgot to check in — approved by Meetul. Reason: ${req.reason}${req.managerComment ? ` | Manager: ${req.managerComment}` : ''}`,
      confirmedByManager: true, confirmedAt: new Date().toISOString(), device: 'manual', checkOutDevice: null,
      lateReason: null, lateNotifiedManager: false, forgotCheckIn: true,
    });
  };
  const myTodayEntry   = todayEntry(currentUser);
  const amCheckedIn    = isCheckedIn(currentUser);
  const amCheckedOut   = isCheckedOut(currentUser);
  const myMonthPfx     = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}`;
  const myMonthEntries = myEntries.filter(e => e.date && e.date.startsWith(myMonthPfx));
  const myMonthHrs     = myMonthEntries.reduce((a, e) => {
    const h = fmtHours(e.checkIn, e.checkOut);
    return h ? a + parseFloat(h.split('h')[0] || 0) : a;
  }, 0);

  // ── Displayed users (manager week/month filter) ─────────────────────────────
  const displayedUsersByPerson = isManager
    ? (filterUser === 'all' ? (users || []) : (users || []).filter(u => u.id === filterUser))
    : (users || []).filter(u => u.id === currentUser);
  // Location filter narrows further: only engineers with at least one entry
  // matching Office/WFH within the range currently on screen (this week for
  // the Weekly tab, this month for the Monthly tab).
  const displayedUsers = (isManager && locationFilter !== 'all')
    ? displayedUsersByPerson.filter(u => {
        const uEntries = userEntries(u.id);
        const rangeDates = tab === 'month'
          ? uEntries.filter(e => e.date && e.date.startsWith(`${viewYear}-${String(viewMonth + 1).padStart(2, '0')}`)).map(e => e.date)
          : weekDates;
        return rangeDates.some(d => normStatus(uEntries.find(e => e.date === d)?.status) === locationFilter);
      })
    : displayedUsersByPerson;

  // ── Today view data ─────────────────────────────────────────────────────────
  const allTodayEntries = (users || []).map(u => ({ user: u, entry: todayEntry(u.id) }));
  const filteredToday   = allTodayEntries.filter(({ entry }) => {
    if (statusFilter === 'all')        return true;
    if (statusFilter === 'in')         return entry && entry.checkIn && !entry.checkOut;
    if (statusFilter === 'out')        return entry && entry.checkIn && entry.checkOut;
    if (statusFilter === 'not-logged') return !entry;
    return entry?.status === statusFilter;
  });

  // ── No-checkin alert (for MBA47 manager view on the Today tab) ─────────────
  // Identifies engineers who should be in the office today but haven't checked
  // in yet. "Should be in" = not on holiday, not a bank holiday, and it's a
  // weekday. On-call engineers (evening/weekend shift yesterday) get extra grace
  // before they appear in this list.
  const noCheckInAlerts = useMemo(() => {
    if (!isManager) return [];
    const todayStr = today;
    if (!isWeekday(todayStr)) return [];
    const nowMins = parseTime(liveTime) ?? 0;

    return (users || []).filter(u => {
      const entry = todayEntry(u.id);
      if (entry && entry.checkIn) return false; // already checked in
      if (isBankHoliday(todayStr, bh)) return false;
      if (isOnHoliday(todayStr, u.id, holidays)) return false;
      if (isOnToil(todayStr, u.id, toil)) return false;

      // Determine grace threshold for this user today
      const prevDate  = addDays(todayStr, -1);
      const prevShift = (rota[u.id] || {})[prevDate] || 'off';
      const wasOnCall = ONCALL_OVERNIGHT_SHIFTS.includes(prevShift);
      const startMins = parseTime(START_TIME);

      if (wasOnCall) {
        const graceMins = u.id === HEIDI_ONCALL_USER_ID
          ? HEIDI_ONCALL_GRACE_MINS
          : DEFAULT_ONCALL_GRACE_MINS;
        // Only alert once grace window has passed
        return nowMins > startMins + graceMins;
      }
      // Normal day — alert after START_TIME
      return nowMins > startMins;
    });
  }, [isManager, today, liveTime, users, todayEntry, bh, holidays, toil, rota]);

  // ── Full log (all entries, all users, date desc) ────────────────────────────
  const allEntriesLog = useMemo(() =>
    (users || []).flatMap(u => userEntries(u.id).map(e => ({ ...e, user: u })))
      .sort((a, b) => (b.date || '').localeCompare(a.date || '')),
    [users, userEntries]);

  // ── Mutations ───────────────────────────────────────────────────────────────
  // Pattern: keep a ref mirroring current timekeeping state so mutations can
  // compute next state synchronously, then call setTimekeeping + persistToDrive
  // together — never inside the updater function (which must stay pure).
  const timekeepingRef = useRef(timekeeping || {});
  useEffect(() => { timekeepingRef.current = timekeeping || {}; }, [timekeeping]);

  // lastSaveAt is declared above (before persistToDrive) and updated there on write completion.

  const mutate = useCallback((computeNext, targetUid) => {
    const next = computeNext(timekeepingRef.current);
    timekeepingRef.current = next;
    setTimekeeping(next);
    // Pass the affected UID and its new entries so persistToDrive only writes
    // that single user's slice — never the full object.
    persistToDrive(targetUid, next[targetUid]);
  }, [setTimekeeping, persistToDrive]);

  const upsertEntry = useCallback((uid, entry) => {
    mutate(prev => {
      const existing = normaliseEntries(uid, prev[uid]).filter(e => e.id !== entry.id);
      return { ...prev, [uid]: [...existing, entry].sort((a, b) => (b.date || '').localeCompare(a.date || '')) };
    }, uid); // uid = targetUid — only this user's slice is written to Drive
  }, [mutate]);

  // ── Check whether a check-in time is late for a given user/date ───────────
  const isCheckInLate = useCallback((checkInTime, uid, date) => {
    if (!checkInTime) return false;
    const ls = computeLateStatus(checkInTime, { userId: uid, date, rota });
    return ls?.status === 'late';
  }, [rota]);

  // ── Commit a (possibly late) entry — shows reason modal if late ─────────
  // engineerMaySkipReason: managers editing entries on behalf of engineers
  // can save without the reason modal (they can type a note manually instead).
  const commitEntry = useCallback((uid, entry, engineerMaySkipReason = false) => {
    const isLate = isCheckInLate(entry.checkIn, uid, entry.date);
    if (isLate && !engineerMaySkipReason && !entry.lateReason) {
      // Hold the entry and show the reason modal
      setPendingLateEntry({ uid, entry });
      setLateReasonForm({ reason: '', notified: false });
      setLateReasonModal(true);
      return;
    }
    upsertEntry(uid, entry);
  }, [isCheckInLate, upsertEntry]);

  // ── Confirm late reason and save pending entry ──────────────────────────
  const confirmLateReason = () => {
    if (!pendingLateEntry) return;
    const { uid, entry } = pendingLateEntry;
    upsertEntry(uid, {
      ...entry,
      lateReason: lateReasonForm.reason.trim(),
      lateNotifiedManager: lateReasonForm.notified,
      managerConfirmedNotification: false,
    });
    setPendingLateEntry(null);
    setLateReasonModal(false);
    setLateReasonForm({ reason: '', notified: false });
    // Also close the log modal if it was open
    setLogModal(false);
    setEditEntry(null);
  };

  // ── Engineer: open "respond to rejection" modal ───────────────────────────
  const openRejectResponse = (entry) => {
    setRejectResponseEntry(entry);
    setRejectResponseForm({
      updatedReason: entry.lateReason || '',
      noContactReason: entry.noContactReason || '',
      confirmedFormalEmail: entry.confirmedFormalEmail || false,
    });
    setRejectResponseModal(true);
  };

  const saveRejectResponse = () => {
    if (!rejectResponseEntry) return;
    if (!rejectResponseForm.updatedReason.trim()) return;
    upsertEntry(currentUser, {
      ...rejectResponseEntry,
      lateReason:            rejectResponseForm.updatedReason.trim(),
      noContactReason:       rejectResponseForm.noContactReason.trim(),
      confirmedFormalEmail:  rejectResponseForm.confirmedFormalEmail,
      // Reset approval so manager reviews again
      lateReasonApproved:       null,
      lateReasonRejectedNote:   '',
      managerConfirmedNotification: rejectResponseEntry.lateNotifiedManager
        ? rejectResponseEntry.managerConfirmedNotification
        : false,
    });
    setRejectResponseModal(false);
    setRejectResponseEntry(null);
    setRejectResponseForm({ updatedReason: '', noContactReason: '', confirmedFormalEmail: false });
  };

  // ── MBA47: confirm they received the engineer's notification ──────────────
  const confirmNotificationReceipt = useCallback((uid, entryId) => {
    const entries = userEntries(uid);
    const entry   = entries.find(e => e.id === entryId);
    if (!entry) return;
    upsertEntry(uid, { ...entry, managerConfirmedNotification: true });
  }, [upsertEntry, userEntries]);

  const handleCheckIn = () => {
    // ── Holiday / Bank Holiday / TOIL guard ─────────────────────────────────
    const isHolToday  = isOnHoliday(today, currentUser, holidays);
    const isBHolToday = isBankHoliday(today, bh);
    const isToilToday = isOnToil(today, currentUser, toil);
    if (isHolToday || isBHolToday || isToilToday) {
      const reason = isHolToday ? 'on holiday' : isBHolToday ? 'a bank holiday' : 'a TOIL day';
      if (!window.confirm(`Today is ${reason}. Check in anyway?`)) return;
    }

    const entry  = todayEntry(currentUser);
    const time   = londonTimeStr();   // fresh call — mutation, not display
    const device = detectDevice();
    if (entry) {
      // ── FIX: preserve existing status — only stamp the check-in time & device.
      // Previously this hard-coded status:'office', overriding any WFH / custom
      // status the engineer had already set via the log modal.
      commitEntry(currentUser, { ...entry, checkIn: time, device });
    } else {
      // New entry — use whatever status the engineer selected in the dropdown
      commitEntry(currentUser, {
        id: `ck-${currentUser}-${Date.now()}`,
        date: today, checkIn: time, checkOut: null,
        status: checkInStatus,
        notes: '', confirmedByManager: false,
        device,
      });
    }
  };

  const handleCheckOut = () => {
    const entry = todayEntry(currentUser);
    if (!entry) return;
    upsertEntry(currentUser, { ...entry, checkOut: londonTimeStr(), checkOutDevice: detectDevice() });
  };

  const saveLogEntry = () => {
    if (!logForm.date || !logForm.checkIn) return;
    const uid = isManager ? (logForm.userId || currentUser) : currentUser;

    // ── Holiday / Bank Holiday / TOIL guard ─────────────────────────────────
    const isHol  = isOnHoliday(logForm.date, uid, holidays);
    const isBHol = isBankHoliday(logForm.date, bh);
    const isToilDay = isOnToil(logForm.date, uid, toil);
    if ((isHol || isBHol || isToilDay) && !editEntry) {
      const u = (users || []).find(x => x.id === uid);
      const reason = isHol ? 'holiday' : isBHol ? 'bank holiday' : 'TOIL day';
      if (!window.confirm(`⚠ ${u?.name || uid} is on ${reason} on ${logForm.date}. Log anyway?`)) return;
    }

    const id  = editEntry?.id || `ck-${uid}-${Date.now()}`;
    const entry = {
      id, date: logForm.date,
      checkIn: logForm.checkIn, checkOut: logForm.checkOut || null,
      status: logForm.status, notes: logForm.notes || '',
      confirmedByManager: editEntry?.confirmedByManager || false,
      confirmedAt: editEntry?.confirmedAt || null,
      // preserve device on edit; stamp current device on new manual entries
      device: editEntry?.device || detectDevice(),
      checkOutDevice: editEntry?.checkOutDevice || null,
      // preserve existing late reason on edit
      lateReason: editEntry?.lateReason || null,
      lateNotifiedManager: editEntry?.lateNotifiedManager || false,
    };
    // Managers editing any entry skip the reason modal (they note it in Notes).
    // Engineers saving their own entries must go through commitEntry so the
    // late-reason modal fires when required.
    if (isManager) {
      upsertEntry(uid, entry);
      setLogModal(false);
      setEditEntry(null);
    } else {
      commitEntry(uid, entry);
      // Modal will be closed by confirmLateReason, or immediately if not late
      if (!isCheckInLate(entry.checkIn, uid, entry.date)) {
        setLogModal(false);
        setEditEntry(null);
      }
    }
  };

  const openEditEntry = (uid, entry) => {
    setLogForm({ userId: uid, date: entry.date, checkIn: entry.checkIn || '',
      checkOut: entry.checkOut || '', status: entry.status, notes: entry.notes || '' });
    setEditEntry(entry);
    setLogModal(true);
  };

  const openNewLog = (uid) => {
    setLogForm({ userId: uid || currentUser, date: today, checkIn: '', checkOut: '', status: 'office', notes: '' });
    setEditEntry(null);
    setLogModal(true);
  };

  const openReviewEntry = (uid, entry, user) => {
    setReviewEntry({ uid, entry, user });
    setReviewForm({
      approvedReason: entry.lateReasonApproved ?? null,
      rejectedNote:   entry.lateReasonRejectedNote || '',
      confirmedNotif: entry.managerConfirmedNotification ?? null,
      managerNote:    entry.managerNote || '',
    });
    setReviewModal(true);
  };

  const saveReview = () => {
    if (!reviewEntry) return;
    const { uid, entry } = reviewEntry;
    upsertEntry(uid, {
      ...entry,
      lateReasonApproved:          reviewForm.approvedReason,
      lateReasonRejectedNote:      reviewForm.rejectedNote,
      managerConfirmedNotification: reviewForm.confirmedNotif ?? entry.managerConfirmedNotification,
      managerNote:                 reviewForm.managerNote,
    });
    setReviewModal(false);
    setReviewEntry(null);
    setReviewForm({ approvedReason: null, rejectedNote: '', confirmedNotif: null, managerNote: '' });
  };

  const deleteEntry = (uid, entryId) => {
    if (!window.confirm('Delete this attendance entry?')) return;
    mutate(prev => ({
      ...prev,
      [uid]: normaliseEntries(uid, prev[uid]).filter(e => e.id !== entryId),
    }), uid);
  };

  const confirmEntry = (uid, entryId) => {
    mutate(prev => ({
      ...prev,
      [uid]: normaliseEntries(uid, prev[uid]).map(e =>
        e.id === entryId ? { ...e, confirmedByManager: true, confirmedAt: new Date().toISOString() } : e
      ),
    }), uid);
  };

  const unconfirmEntry = (uid, entryId) => {
    mutate(prev => ({
      ...prev,
      [uid]: normaliseEntries(uid, prev[uid]).map(e =>
        e.id === entryId ? { ...e, confirmedByManager: false, confirmedAt: null } : e
      ),
    }), uid);
  };

  // ── Shared log modal JSX ────────────────────────────────────────────────────
  const renderLogModal = () => (
    <Modal
      title={editEntry ? 'Edit Attendance Entry' : 'Log Attendance'}
      onClose={() => { setLogModal(false); setEditEntry(null); }}
      wide={isManager}
    >
      {isManager && !editEntry && (
        <FormGroup label="Engineer">
          <select className="select" value={logForm.userId}
            onChange={e => setLogForm(f => ({ ...f, userId: e.target.value }))}>
            <option value="">Select engineer…</option>
            {(users || []).map(u => <option key={u.id} value={u.id}>{u.name} ({u.id})</option>)}
          </select>
        </FormGroup>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <FormGroup label="Date">
          <input className="input" type="date" max={today} value={logForm.date}
            onChange={e => setLogForm(f => ({ ...f, date: e.target.value }))} />
        </FormGroup>
        <FormGroup label="Status">
          <select className="select" value={logForm.status}
            onChange={e => setLogForm(f => ({ ...f, status: e.target.value }))}>
            {buildStatusOptions(extraStatuses).map(s => <option key={s.value} value={s.value}>{s.icon} {s.label}</option>)}
          </select>
        </FormGroup>
        <FormGroup label="Check In Time">
          <input className="input" type="time" value={logForm.checkIn}
            onChange={e => setLogForm(f => ({ ...f, checkIn: e.target.value }))} />
        </FormGroup>
        <FormGroup label="Check Out Time" hint="optional">
          <input className="input" type="time" value={logForm.checkOut}
            onChange={e => setLogForm(f => ({ ...f, checkOut: e.target.value }))} />
        </FormGroup>
      </div>
      {logForm.checkIn && logForm.checkOut && (
        <div style={{ fontSize: 12, color: '#a78bfa', marginBottom: 10, fontFamily: 'DM Mono' }}>
          ⏱ Duration: {fmtHours(logForm.checkIn, logForm.checkOut)}
        </div>
      )}
      <FormGroup label="Notes (optional)">
        <textarea className="textarea" rows={2} placeholder="Any notes about this entry…"
          value={logForm.notes} onChange={e => setLogForm(f => ({ ...f, notes: e.target.value }))} />
      </FormGroup>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
        <button className="btn btn-secondary" onClick={() => { setLogModal(false); setEditEntry(null); }}>Cancel</button>
        <button className="btn btn-primary" onClick={saveLogEntry}
          disabled={!logForm.date || !logForm.checkIn || (isManager && !editEntry && !logForm.userId)}>
          {editEntry ? 'Update Entry' : 'Save Entry'}
        </button>
      </div>
    </Modal>
  );

  // ═══════════════════════════════════════════════════════════════════════════
  // ENGINEER VIEW
  // ═══════════════════════════════════════════════════════════════════════════
  if (!isManager) {
    return (
      <div>
        <PageHeader
          title="Time Keeping"
          sub="Check in and check out to log your attendance"
          actions={<DriveStatus token={driveToken} saving={isSaving} />}
        />

        {/* Today card */}
        <div className="card mb-16" style={{
          borderLeft: `4px solid ${amCheckedOut ? '#10b981' : amCheckedIn ? '#f59e0b' : 'var(--border)'}`,
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 4 }}>
                {now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                &nbsp;·&nbsp;
                <span style={{ fontFamily: 'DM Mono', color: 'var(--text-muted)' }}>{liveTime} London</span>
              </div>
              {myTodayEntry ? (
                <div>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
                    <StatusPill status={myTodayEntry.status} />
                    {myTodayEntry.confirmedByManager && (
                      <span style={{ fontSize: 11, color: '#10b981' }}>✓ Manager confirmed</span>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
                    <div>
                      <div style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 1 }}>CHECK IN</div>
                      <div style={{ fontFamily: 'DM Mono', fontSize: 18, fontWeight: 700, color: '#6ee7b7' }}>
                        {myTodayEntry.checkIn || '—'}
                      </div>
                    </div>
                    {myTodayEntry.checkOut && (
                      <div>
                        <div style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 1 }}>CHECK OUT</div>
                        <div style={{ fontFamily: 'DM Mono', fontSize: 18, fontWeight: 700, color: '#fcd34d' }}>
                          {myTodayEntry.checkOut}
                        </div>
                      </div>
                    )}
                    {fmtHours(myTodayEntry.checkIn, myTodayEntry.checkOut) && (
                      <div>
                        <div style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 1 }}>DURATION</div>
                        <div style={{ fontFamily: 'DM Mono', fontSize: 18, fontWeight: 700, color: '#a78bfa' }}>
                          {fmtHours(myTodayEntry.checkIn, myTodayEntry.checkOut)}
                        </div>
                      </div>
                    )}
                  </div>
                  {myTodayEntry.notes && (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8 }}>📝 {myTodayEntry.notes}</div>
                  )}
                  {/* Late reason status panel */}
                  {myTodayEntry.lateReason && (() => {
                    const approved  = myTodayEntry.lateReasonApproved === true;
                    const rejected  = myTodayEntry.lateReasonApproved === false;
                    const pending   = myTodayEntry.lateReasonApproved == null;
                    const notified  = myTodayEntry.lateNotifiedManager;
                    const mgConfirm = myTodayEntry.managerConfirmedNotification;
                    const formalEmailConfirmed = myTodayEntry.confirmedFormalEmail;
                    const borderCol = rejected ? '#ef4444' : approved ? '#10b981' : '#f59e0b';
                    const bgCol     = rejected ? 'rgba(239,68,68,0.08)' : approved ? 'rgba(16,185,129,0.07)' : 'rgba(245,158,11,0.07)';
                    return (
                      <div style={{ marginTop: 12, borderRadius: 10, overflow: 'hidden',
                        border: `1px solid ${borderCol}`, background: bgCol }}>
                        {/* Header bar */}
                        <div style={{ padding: '8px 14px', borderBottom: `1px solid ${borderCol}`,
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                          background: rejected ? 'rgba(239,68,68,0.12)' : approved ? 'rgba(16,185,129,0.1)' : 'rgba(245,158,11,0.1)' }}>
                          <span style={{ fontSize: 12, fontWeight: 700,
                            color: rejected ? '#fca5a5' : approved ? '#6ee7b7' : '#fcd34d' }}>
                            {rejected ? '✗ Late reason rejected by Meetul'
                            : approved ? '✓ Late reason approved'
                            : '⏳ Late reason pending review'}
                          </span>
                          {rejected && (
                            <button className="btn btn-sm" style={{
                              background: 'rgba(239,68,68,0.2)', color: '#fca5a5',
                              border: '1px solid rgba(239,68,68,0.4)', fontWeight: 700, fontSize: 11 }}
                              onClick={() => openRejectResponse(myTodayEntry)}>
                              ✏ Update &amp; Resubmit
                            </button>
                          )}
                        </div>

                        {/* Body */}
                        <div style={{ padding: '10px 14px' }}>
                          {/* Rejection note from manager */}
                          {rejected && myTodayEntry.lateReasonRejectedNote && (
                            <div style={{ marginBottom: 10, padding: '8px 11px', borderRadius: 7,
                              background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.25)',
                              fontSize: 12, color: '#fca5a5' }}>
                              <div style={{ fontWeight: 700, marginBottom: 3, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5 }}>Meetul's note:</div>
                              {myTodayEntry.lateReasonRejectedNote}
                            </div>
                          )}

                          {/* Their submitted reason */}
                          <div style={{ fontSize: 12, marginBottom: 8 }}>
                            <span style={{ color: 'var(--text-muted)', fontWeight: 600 }}>Your reason: </span>
                            <span style={{ color: 'var(--text-secondary)' }}>{myTodayEntry.lateReason}</span>
                          </div>

                          {/* Contact status */}
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 11 }}>
                            {notified ? (
                              mgConfirm === true
                                ? <span style={{ color: '#34d399', fontWeight: 600 }}>✓ Contact confirmed by Meetul</span>
                                : mgConfirm === false
                                ? <span style={{ color: '#fca5a5', fontWeight: 600 }}>✗ Contact denied by Meetul</span>
                                : <span style={{ color: '#f59e0b', fontWeight: 600 }}>📩 Contact awaiting confirmation</span>
                            ) : (
                              <span style={{ color: '#94a3b8' }}>You did not confirm contact with Meetul</span>
                            )}
                            {formalEmailConfirmed && (
                              <span style={{ color: '#34d399', fontWeight: 600 }}>✓ Formal email acknowledged</span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                  {/* Device that was used to check in */}
                  {myTodayEntry.device && (
                    <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-muted)' }}>
                      Logged via <DevicePill device={myTodayEntry.device} />
                      {myTodayEntry.checkOutDevice && myTodayEntry.checkOutDevice !== myTodayEntry.device && (
                        <> · checked out via <DevicePill device={myTodayEntry.checkOutDevice} /></>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>You haven't checked in yet today.</div>
              )}
            </div>

            {/* Check-in / check-out buttons */}
            {(() => {
              const isHolToday  = isOnHoliday(today, currentUser, holidays);
              const isBHolToday = isBankHoliday(today, bh);
              const isToilToday = isOnToil(today, currentUser, toil);
              const blockedReason = isHolToday ? "🏖 You're on holiday today"
                                  : isBHolToday ? '🏦 Bank holiday — no check-in needed'
                                  : isToilToday ? '🔄 TOIL day — no check-in needed'
                                  : null;
              return (
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              {blockedReason ? (
                <div style={{ padding: '10px 16px', borderRadius: 10, fontSize: 13, fontWeight: 600, color: '#a78bfa',
                  background: 'rgba(167,139,250,0.1)', border: '1px solid rgba(167,139,250,0.3)' }}>
                  {blockedReason}
                </div>
              ) : !amCheckedIn && !amCheckedOut && (
                <>
                  {/* ── FIX: status selector shown BEFORE first check-in so engineers
                      can choose WFH / Office / custom type without needing the log modal.
                      Previously the quick "Check In" button always forced status:'office'. */}
                  <select
                    className="select"
                    value={checkInStatus}
                    onChange={e => setCheckInStatus(e.target.value)}
                    style={{ fontSize: 13, padding: '10px 12px', minWidth: 130 }}
                    title="Where are you working from today?"
                  >
                    {buildStatusOptions(extraStatuses).map(s => (
                      <option key={s.value} value={s.value}>{s.icon} {s.label}</option>
                    ))}
                  </select>
                  <button className="btn btn-primary" style={{ fontSize: 15, padding: '10px 20px' }} onClick={handleCheckIn}>
                    ✅ Check In {liveTime}
                  </button>
                </>
              )}
              {amCheckedIn && (
                <>
                  <div style={{ fontSize: 12, color: '#f59e0b', display: 'flex', alignItems: 'center', gap: 4,
                    padding: '10px 14px', background: 'rgba(245,158,11,0.1)', borderRadius: 8, border: '1px solid rgba(245,158,11,0.3)' }}>
                    🟡 Checked in since {myTodayEntry.checkIn}
                  </div>
                  <button className="btn btn-secondary" style={{ fontSize: 15, padding: '10px 20px' }} onClick={handleCheckOut}>
                    🔴 Check Out {liveTime}
                  </button>
                </>
              )}
              {amCheckedOut && (
                <button className="btn btn-secondary btn-sm" onClick={() => openEditEntry(currentUser, myTodayEntry)}>✏ Edit Today</button>
              )}
              </div>
              );
            })()}
          </div>
        </div>

        {/* ── Missed entries banner (engineer view) ── */}
        {(() => {
          const past30 = Array.from({length:30},(_,i)=>addDays(today,-i-1));
          const myMissedDates = past30.filter(d =>
            isWeekday(d)
            && !isOnHoliday(d, currentUser, holidays)
            && !isBankHoliday(d, bh)
            && !isOnToil(d, currentUser, toil)
            && !myEntries.some(e=>e.date===d)
          );
          if (myMissedDates.length === 0) return null;
          return (
            <div style={{ marginBottom: 14, borderRadius: 10, overflow: 'hidden',
              border: '1px solid rgba(245,158,11,0.4)', background: 'rgba(245,158,11,0.06)' }}>
              <div style={{ padding: '10px 16px', display: 'flex', alignItems: 'center',
                justifyContent: 'space-between', cursor: 'pointer',
                background: 'rgba(245,158,11,0.1)', borderBottom: missedBannerOpen ? '1px solid rgba(245,158,11,0.3)' : 'none' }}
                onClick={() => setMissedBannerOpen(o => !o)}>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#fcd34d' }}>
                  ⚠ You have {myMissedDates.length} missed log entr{myMissedDates.length === 1 ? 'y' : 'ies'}
                </span>
                <span style={{ color: '#fcd34d', fontSize: 16 }}>{missedBannerOpen ? '▲' : '▼'}</span>
              </div>
              {missedBannerOpen && (
                <div style={{ padding: '10px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {myMissedDates.map(d => {
                    const stubEntry = myEntries.find(e => e.date === d && e._isMissed);
                    return (
                      <div key={d} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        flexWrap: 'wrap', gap: 8, padding: '8px 12px', borderRadius: 8,
                        background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(245,158,11,0.2)' }}>
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>
                            {new Date(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}
                          </div>
                          {stubEntry?.missedEntryReason && (
                            <div style={{ fontSize: 11, color: '#f59e0b', marginTop: 2 }}>
                              Reason: {stubEntry.missedEntryReason}
                            </div>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button className="btn btn-secondary btn-sm" onClick={() => openNewLog(currentUser)}>
                            + Log entry
                          </button>
                          {!stubEntry?.missedEntryReason && (
                            <button className="btn btn-secondary btn-sm" style={{ color: '#fcd34d' }}
                              onClick={() => { setMissedReasonTarget(d); setMissedReasonText(''); setMissedReasonModal(true); }}>
                              Explain absence
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}

        <MyTimeIssues currentUser={currentUser} driveToken={driveToken} today={today}
          existingDates={myEntries.map(e => e.date)} lates={buildLates([currentUser])} />

        {/* Tab bar — week / month / my stats (today card is always shown above) */}
        <div style={{ display: 'flex', gap: 4, marginBottom: 16 }}>
          {[{ id: 'week', label: '📅 Weekly View' }, { id: 'month', label: '📆 Monthly View' }, { id: 'stats', label: '📊 My Stats' }].map(t => (
            <button key={t.id} className={`btn btn-sm ${tab === t.id ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setTab(t.id)}>{t.label}</button>
          ))}
        </div>

        {/* Weekly */}
        {tab === 'week' && (
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <button className="btn btn-secondary btn-sm" onClick={() => setWeekOffset(o => o - 1)}>← Prev Week</button>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)', textAlign: 'center' }}>
                {weekLabel}
                {weekOffset !== 0 && (
                  <button className="btn btn-secondary btn-sm" style={{ marginLeft: 10 }} onClick={() => setWeekOffset(0)}>Today</button>
                )}
              </div>
              <button className="btn btn-secondary btn-sm" onClick={() => setWeekOffset(o => o + 1)}>Next Week →</button>
            </div>
            <WeekView entries={myEntries} weekDates={weekDates} bankHolidays={bankHolidays} />
            <div style={{ display: 'flex', gap: 12, marginTop: 14, padding: '10px 0', borderTop: '1px solid var(--border)', flexWrap: 'wrap' }}>
              {buildStatusOptions(extraStatuses).map(s => {
                const count = weekDates.filter(d => myEntries.find(e => e.date === d)?.status === s.value).length;
                return count > 0 ? (
                  <div key={s.value} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                    <span style={{ color: s.color }}>{s.icon}</span>
                    <span style={{ color: 'var(--text-muted)' }}>{s.label}:</span>
                    <span style={{ fontWeight: 600 }}>{count}</span>
                  </div>
                ) : null;
              })}
            </div>
          </div>
        )}

        {/* Monthly */}
        {tab === 'month' && (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <button className="btn btn-secondary btn-sm" onClick={() => setMonthOffset(o => o - 1)}>← Prev</button>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: 14, fontWeight: 700 }}>{monthLabel}</div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {myMonthEntries.length} days · ≈{Math.round(myMonthHrs)}h total
                </div>
              </div>
              <button className="btn btn-secondary btn-sm" onClick={() => setMonthOffset(o => o + 1)}>Next →</button>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
              {buildStatusOptions(extraStatuses).map(s => {
                const count = myMonthEntries.filter(e => e.status === s.value).length;
                return count > 0 ? (
                  <div key={s.value} style={{ background: s.bg, color: s.color, border: `1px solid ${s.border}`,
                    borderRadius: 20, padding: '4px 12px', fontSize: 12, fontWeight: 600 }}>
                    {s.icon} {s.label}: {count}
                  </div>
                ) : null;
              })}
            </div>
            <div className="card"><MonthView entries={myEntries} year={viewYear} month={viewMonth} bankHolidays={bankHolidays} /></div>
            {myMonthEntries.length > 0 && (
              <div className="card" style={{ marginTop: 12 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 10 }}>
                  All Entries — {monthLabel}
                </div>
                <table>
                  <thead><tr><th>Date</th><th>Status</th><th>In</th><th>Out</th><th>Duration</th><th>Device</th><th>Confirmed</th><th></th></tr></thead>
                  <tbody>
                    {myMonthEntries.sort((a, b) => (a.date || '').localeCompare(b.date || '')).map(e => (
                      <tr key={e.id}>
                        <td style={{ fontFamily: 'DM Mono', fontSize: 12 }}>{fmtDate(e.date)}</td>
                        <td><StatusPill status={e.status} small /></td>
                        <td style={{ fontFamily: 'DM Mono', fontSize: 12, color: '#6ee7b7' }}>{e.checkIn || '—'}</td>
                        <td style={{ fontFamily: 'DM Mono', fontSize: 12, color: '#fcd34d' }}>{e.checkOut || '—'}</td>
                        <td style={{ fontFamily: 'DM Mono', fontSize: 12, color: '#a78bfa' }}>{fmtHours(e.checkIn, e.checkOut) || '—'}</td>
                        <td>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                            {e.device
                              ? <div style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: 'var(--text-muted)' }}>
                                  <span style={{ fontSize: 10 }}>In</span><DevicePill device={e.device} small />
                                </div>
                              : <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>—</span>}
                            {e.checkOutDevice && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: 'var(--text-muted)' }}>
                                <span style={{ fontSize: 10 }}>Out</span><DevicePill device={e.checkOutDevice} small />
                              </div>
                            )}
                          </div>
                        </td>
                        <td>{e.confirmedByManager ? <Tag label="✓ Confirmed" type="green" /> : <Tag label="Pending" type="amber" />}</td>
                        <td>
                          <button className="btn btn-secondary btn-sm" onClick={() => openEditEntry(currentUser, e)}>✏</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* My Stats */}
        {tab === 'stats' && (() => {
          const PERIODS = [
            [7, '7d'], [14, '14d'], [21, '21d'], [30, '1mo'],
            [60, '2mo'], [90, '3mo'], [180, '6mo'], [365, '1yr'],
          ];
          const fromDate = addDays(today, -(myStatsPeriod - 1));
          const s = getUserStats(currentUser, fromDate, today);
          const officePct = s.totalWorkdays > 0 ? Math.round((s.officeDays / s.totalWorkdays) * 100) : 0;
          const wfhPct    = s.totalWorkdays > 0 ? Math.round((s.wfhDays    / s.totalWorkdays) * 100) : 0;
          const lateCount = s.lateArrivals.length;

          return (
            <div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 18 }}>
                {PERIODS.map(([days, label]) => (
                  <button key={days} className={`btn btn-sm ${myStatsPeriod === days ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => setMyStatsPeriod(days)}>{label}</button>
                ))}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 14 }}>
                {fromDate} → {today} · {s.totalWorkdays} working day{s.totalWorkdays !== 1 ? 's' : ''} in this period
              </div>

              <div className="grid-4 mb-16">
                <StatCard label="Time in Office" value={`${officePct}%`} sub={`${s.officeDays} day${s.officeDays !== 1 ? 's' : ''}`} accent="#38bdf8" icon="🏢" />
                <StatCard label="Time WFH"       value={`${wfhPct}%`}    sub={`${s.wfhDays} day${s.wfhDays !== 1 ? 's' : ''}`}     accent="#818cf8" icon="🏠" />
                <StatCard label="Late Arrivals"  value={lateCount}       sub={lateCount > 0 ? 'check-ins after 09:00' : 'none — nice work'} accent={lateCount > 0 ? '#ef4444' : '#10b981'} icon="⏰" />
                <StatCard label="RTO Compliance" value={`${s.rtoCompliance}%`} sub={`${RTO_DAYS_REQUIRED} office days/week target`} accent={s.rtoCompliance >= 80 ? '#10b981' : s.rtoCompliance < 60 ? '#ef4444' : '#f59e0b'} icon="🎯" />
              </div>

              <div className="grid-2 mb-16">
                <div className="card">
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 12 }}>
                    Breakdown
                  </div>
                  {[
                    ['🏢 Office days',      s.officeDays],
                    ['🏠 WFH days',         s.wfhDays],
                    ['❌ Absent days',      s.absentDays],
                    ['🎉 Bank holidays',    s.bankHolCount],
                    ['🏖 Holiday days',     s.holidayCount],
                    ['✅ On-time arrivals', s.onTimeDays],
                    ['⏰ Late arrivals',    lateCount],
                    ['🔥 Longest late streak', `${s.maxLateStreak} day${s.maxLateStreak !== 1 ? 's' : ''}`],
                  ].map(([label, val]) => (
                    <div key={label} style={{ display: 'flex', justifyContent: 'space-between', padding: '7px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
                      <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
                      <span style={{ fontWeight: 700, fontFamily: 'DM Mono' }}>{val}</span>
                    </div>
                  ))}
                </div>

                <div className="card">
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 12 }}>
                    Late Arrival Dates
                  </div>
                  {lateCount === 0 ? (
                    <div style={{ fontSize: 13, color: 'var(--text-muted)', padding: '20px 0', textAlign: 'center' }}>
                      No late arrivals in this period. 🎉
                    </div>
                  ) : (
                    <div style={{ maxHeight: 260, overflowY: 'auto' }}>
                      {s.lateArrivals
                        .slice()
                        .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
                        .map(l => (
                          <div key={l.date} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--border)', fontSize: 12 }}>
                            <span style={{ color: 'var(--text-secondary)' }}>{fmtDate(l.date)}</span>
                            <span style={{ color: '#ef4444', fontFamily: 'DM Mono', fontWeight: 700 }}>{l.label || 'Late'}</span>
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })()}

        {logModal && renderLogModal()}

        {/* ── Late reason modal (engineer view) ── */}
        {lateReasonModal && (
          <Modal title="⏰ You're late — a quick note is required" onClose={() => {
            setPendingLateEntry(null);
            setLateReasonModal(false);
            setLateReasonForm({ reason: '', notified: false });
          }}>
            <div style={{ marginBottom: 14, padding: '10px 14px', background: 'rgba(239,68,68,0.08)',
              border: '1px solid rgba(239,68,68,0.25)', borderRadius: 8, fontSize: 13, color: '#fca5a5' }}>
              Your check-in time is <strong style={{ color: '#f87171' }}>after your expected start time</strong>
              {pendingLateEntry && (() => {
                const ls = computeLateStatus(pendingLateEntry.entry.checkIn, { userId: pendingLateEntry.uid, date: pendingLateEntry.entry.date, rota });
                return ls ? <> — <span style={{ fontFamily: 'DM Mono', fontWeight: 700 }}>{ls.label}</span></> : null;
              })()}.
              Please provide a brief reason and confirm you've let Meetul know.
            </div>
            <FormGroup label="Reason for late arrival">
              <textarea
                className="textarea"
                rows={3}
                placeholder="e.g. Train delay, appointment overran, traffic…"
                value={lateReasonForm.reason}
                onChange={e => setLateReasonForm(f => ({ ...f, reason: e.target.value }))}
                autoFocus
              />
            </FormGroup>
            <div style={{
              marginTop: 10, marginBottom: 16,
              padding: '12px 14px', borderRadius: 8,
              background: lateReasonForm.notified ? 'rgba(16,185,129,0.1)' : 'rgba(245,158,11,0.08)',
              border: `1px solid ${lateReasonForm.notified ? 'rgba(16,185,129,0.3)' : 'rgba(245,158,11,0.3)'}`,
              cursor: 'pointer',
              display: 'flex', alignItems: 'center', gap: 12,
            }} onClick={() => setLateReasonForm(f => ({ ...f, notified: !f.notified }))}>
              <div style={{
                width: 20, height: 20, borderRadius: 4, flexShrink: 0,
                background: lateReasonForm.notified ? '#10b981' : 'transparent',
                border: `2px solid ${lateReasonForm.notified ? '#10b981' : 'rgba(245,158,11,0.6)'}`,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 13, color: '#fff',
              }}>
                {lateReasonForm.notified ? '✓' : ''}
              </div>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600, color: lateReasonForm.notified ? '#34d399' : '#fcd34d' }}>
                  I have messaged or called Meetul (MBA47) to let them know
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                  Required before you can submit — tap to confirm
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary" onClick={() => {
                setPendingLateEntry(null);
                setLateReasonModal(false);
                setLateReasonForm({ reason: '', notified: false });
              }}>Cancel</button>
              <button
                className="btn btn-primary"
                disabled={!lateReasonForm.reason.trim() || !lateReasonForm.notified}
                onClick={confirmLateReason}
              >
                Submit &amp; Check In
              </button>
            </div>
          </Modal>
        )}

        {/* ── Reject-response modal (engineer responds to manager's rejection) ── */}
        {rejectResponseModal && rejectResponseEntry && (
          <Modal title="✏ Update your late reason" onClose={() => {
            setRejectResponseModal(false);
            setRejectResponseEntry(null);
            setRejectResponseForm({ updatedReason: '', noContactReason: '', confirmedFormalEmail: false });
          }}>
            {/* Show manager's rejection note */}
            {rejectResponseEntry.lateReasonRejectedNote && (
              <div style={{ marginBottom: 16, padding: '10px 14px', borderRadius: 8, fontSize: 12,
                background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)' }}>
                <div style={{ fontWeight: 700, color: '#fca5a5', marginBottom: 4, fontSize: 11,
                  textTransform: 'uppercase', letterSpacing: 0.5 }}>Meetul's reason for rejection:</div>
                <div style={{ color: 'var(--text-secondary)' }}>{rejectResponseEntry.lateReasonRejectedNote}</div>
              </div>
            )}

            {/* Updated reason */}
            <FormGroup label="Updated reason for late arrival *">
              <textarea
                className="textarea"
                rows={3}
                placeholder="Please provide a clearer or corrected reason…"
                value={rejectResponseForm.updatedReason}
                onChange={e => setRejectResponseForm(f => ({ ...f, updatedReason: e.target.value }))}
                autoFocus
              />
            </FormGroup>

            {/* If they had NOT contacted Meetul — explain why */}
            {!rejectResponseEntry.lateNotifiedManager && (
              <FormGroup label="Why didn't you contact Meetul at the time?">
                <textarea
                  className="textarea"
                  rows={2}
                  placeholder="e.g. It was very early, no signal, emergency…"
                  value={rejectResponseForm.noContactReason}
                  onChange={e => setRejectResponseForm(f => ({ ...f, noContactReason: e.target.value }))}
                />
              </FormGroup>
            )}

            {/* Confirm formal email responded to */}
            <div style={{
              marginTop: 4, marginBottom: 18,
              padding: '12px 14px', borderRadius: 8, cursor: 'pointer',
              background: rejectResponseForm.confirmedFormalEmail ? 'rgba(16,185,129,0.1)' : 'rgba(99,102,241,0.07)',
              border: `1px solid ${rejectResponseForm.confirmedFormalEmail ? 'rgba(16,185,129,0.35)' : 'rgba(99,102,241,0.3)'}`,
              display: 'flex', alignItems: 'flex-start', gap: 12,
            }} onClick={() => setRejectResponseForm(f => ({ ...f, confirmedFormalEmail: !f.confirmedFormalEmail }))}>
              <div style={{
                width: 20, height: 20, borderRadius: 4, flexShrink: 0, marginTop: 1,
                background: rejectResponseForm.confirmedFormalEmail ? '#10b981' : 'transparent',
                border: `2px solid ${rejectResponseForm.confirmedFormalEmail ? '#10b981' : 'rgba(99,102,241,0.6)'}`,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 13, color: '#fff',
              }}>
                {rejectResponseForm.confirmedFormalEmail ? '✓' : ''}
              </div>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600,
                  color: rejectResponseForm.confirmedFormalEmail ? '#34d399' : '#a5b4fc' }}>
                  I confirm I have read and responded to the formal email from Meetul
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                  You must acknowledge the formal email before resubmitting
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary" onClick={() => {
                setRejectResponseModal(false);
                setRejectResponseEntry(null);
                setRejectResponseForm({ updatedReason: '', noContactReason: '', confirmedFormalEmail: false });
              }}>Cancel</button>
              <button
                className="btn btn-primary"
                disabled={!rejectResponseForm.updatedReason.trim() || !rejectResponseForm.confirmedFormalEmail}
                onClick={saveRejectResponse}
              >
                Resubmit for Review
              </button>
            </div>
          </Modal>
        )}

        {/* ── Missed entry explain modal ── */}
        {missedReasonModal && missedReasonTarget && (
          <Modal title={`Explain missed entry — ${fmtDate(missedReasonTarget)}`}
            onClose={() => { setMissedReasonModal(false); setMissedReasonTarget(null); setMissedReasonText(''); }}>
            <div style={{ marginBottom: 12, fontSize: 13, color: 'var(--text-muted)' }}>
              Provide a reason why you didn't log an entry for this day. This will be visible to Meetul.
            </div>
            <textarea
              className="textarea"
              rows={3}
              placeholder="e.g. Working from home but forgot to log, unwell but didn't record sick leave…"
              value={missedReasonText}
              onChange={e => setMissedReasonText(e.target.value)}
              autoFocus
            />
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14 }}>
              <button className="btn btn-secondary" onClick={() => { setMissedReasonModal(false); setMissedReasonTarget(null); setMissedReasonText(''); }}>Cancel</button>
              <button className="btn btn-primary" disabled={!missedReasonText.trim()}
                onClick={() => {
                  upsertEntry(currentUser, {
                    id: `missed-${currentUser}-${missedReasonTarget}-${Date.now()}`,
                    date: missedReasonTarget,
                    missedEntryReason: missedReasonText.trim(),
                    status: 'absent',
                    _isMissed: true,
                  });
                  setMissedReasonModal(false);
                  setMissedReasonTarget(null);
                  setMissedReasonText('');
                }}>
                Submit Reason
              </button>
            </div>
          </Modal>
        )}
      </div>
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // MANAGER VIEW
  // ═══════════════════════════════════════════════════════════════════════════
  const [engTab, setEngTab] = useState('overview'); // sub-tab inside per-engineer view

  // ── Attention counts (used by tab badge + Attention tab) ──
  const attentionItems = React.useMemo(() => {
    const unconfirmedNotifs = engineers.flatMap(u =>
      userEntries(u.id)
        .filter(e => e.lateNotifiedManager && e.managerConfirmedNotification !== true && e.managerConfirmedNotification !== false)
        .map(e => ({ kind: 'unconfirmed_notif', user: u, entry: e }))
    );
    const missReasons = engineers.flatMap(u =>
      userEntries(u.id).filter(e => {
        const ls = e.checkIn ? computeLateStatus(e.checkIn, { userId: u.id, date: e.date, rota }) : null;
        return ls?.status === 'late' && !e.lateReason;
      }).map(e => ({ kind: 'missing_reason', user: u, entry: e }))
    );
    const pendingReviews = engineers.flatMap(u =>
      userEntries(u.id).filter(e => e.lateReason && e.lateReasonApproved == null)
        .map(e => ({ kind: 'pending_review', user: u, entry: e }))
    );
    const missedEntries = engineers.flatMap(u => {
      const past30 = Array.from({length:30},(_,i)=>addDays(today,-i-1));
      return past30
        .filter(d => isWeekday(d)
          && !isOnHoliday(d, u.id, holidays)
          && !isBankHoliday(d, bh)
          && !isOnToil(d, u.id, toil)
          && !userEntries(u.id).some(e=>e.date===d)
        )
        .map(d => ({ kind: 'missed_entry', user: u, entry: { id: `missed-${u.id}-${d}`, date: d, _isMissed: true } }));
    });
    return [...unconfirmedNotifs, ...missReasons, ...pendingReviews, ...missedEntries];
  }, [engineers, userEntries, rota, holidays, toil, bh, today]);

  const mgTabs = [
    { id: 'today',     label: "📍 Today" },
    { id: 'dashboard', label: '◈ Dashboard' },
    { id: 'attention', label: `🔔 Attention${attentionItems.length > 0 ? ` (${attentionItems.length})` : ''}` },
    { id: 'analytics', label: '📊 Analytics' },
    { id: 'week',      label: '📅 Weekly' },
    { id: 'month',     label: '📆 Monthly' },
    { id: 'heatmap',   label: '🔥 Heat Map' },
    { id: 'issues',    label: '🚩 Time Issues' },
    { id: 'alerts',    label: `🚨 Alerts${patternAlerts.filter(a => a.hasPattern).length > 0 ? ` (${patternAlerts.filter(a => a.hasPattern).length})` : ''}` },
    { id: 'log',       label: '📋 Log' },
    // ── Per-engineer tabs ──
    ...engineers.map(u => {
      const pa = patternAlerts.find(a => a.user.id === u.id);
      const needsAttention = (pa && pa.hasPattern) ||
        userEntries(u.id).some(e => e.lateNotifiedManager && !e.managerConfirmedNotification);
      return {
        id: `eng-${u.id}`,
        label: `👤 ${u.name.split(' ')[0]}${needsAttention ? ' ●' : ''}`,
        userId: u.id,
      };
    }),
  ];

  return (
    <div>
      <PageHeader
        title="Time Keeping"
        sub="Team attendance — confirm entries, view history, track RTO compliance"
        actions={
          <>
            <DriveStatus token={driveToken} saving={isSaving} />
            <button className="btn btn-secondary btn-sm" onClick={() => setShowAddStatus(true)}>⚙ Check-in Types</button>
            <button className="btn btn-secondary" onClick={() => setShowExport(true)}>📥 Export Excel</button>
            <button className="btn btn-primary" onClick={() => openNewLog(null)}>+ Log Entry</button>
          </>
        }
      />

      {/* ── Enhanced Stat Cards ── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 12, marginBottom: 20 }}>
        {[
          { label: 'Present Today',   value: presentToday,   sub: 'in office / hybrid', accent: '#10b981', icon: '✅' },
          { label: 'WFH Today',       value: wfhToday,       sub: 'working remotely',   accent: '#818cf8', icon: '🏠' },
          { label: 'Absent Today',    value: absentToday,    sub: 'unaccounted',         accent: '#ef4444', icon: '❌' },
          { label: 'Pending Confirm', value: pendingConfirm, sub: 'awaiting review',     accent: '#f59e0b', icon: '⏳' },
        ].map(({ label, value, sub, accent, icon }) => (
          <div key={label} style={{
            background: 'var(--bg-card)', borderRadius: 14, padding: '20px 20px',
            border: '1px solid var(--border)', borderTop: `3px solid ${accent}`,
            display: 'flex', flexDirection: 'column', gap: 4,
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div style={{ fontSize: 32, fontWeight: 800, color: accent, fontFamily: 'DM Mono', lineHeight: 1 }}>{value}</div>
              <span style={{ fontSize: 22, opacity: 0.7 }}>{icon}</span>
            </div>
            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)', marginTop: 4 }}>{label}</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{sub}</div>
          </div>
        ))}
      </div>

      {/* ── Two-row tab bar ── */}
      <div style={{ marginBottom: 16 }}>
        {/* Row 1 — Main views */}
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6 }}>
          {mgTabs.filter(t => !t.id.startsWith('eng-')).map(t => (
            <button key={t.id} className={`btn btn-sm ${tab === t.id ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setTab(t.id)}>{t.label}</button>
          ))}
          {(tab === 'week' || tab === 'month') && (
            <>
              <select className="select" value={filterUser} onChange={e => setFilterUser(e.target.value)}
                style={{ width: 180, marginLeft: 'auto' }}>
                <option value="all">All Engineers</option>
                {(users || []).map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
              <select className="select" value={locationFilter} onChange={e => setLocationFilter(e.target.value)}
                style={{ width: 150 }}>
                <option value="all">All Locations</option>
                <option value="office">🏢 Office</option>
                <option value="wfh">🏠 WFH</option>
              </select>
            </>
          )}
          {tab === 'today' && (
            <select className="select" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}
              style={{ width: 164, marginLeft: 'auto' }}>
              <option value="all">All ({(users || []).length})</option>
              <option value="in">Checked In</option>
              <option value="out">Checked Out</option>
              <option value="not-logged">Not Logged</option>
              {buildStatusOptions(extraStatuses).map(s => <option key={s.value} value={s.value}>{s.icon} {s.label}</option>)}
            </select>
          )}
        </div>
        {/* Row 2 — Per-engineer tabs */}
        <div style={{
          display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center',
          borderTop: '1px solid var(--border)', paddingTop: 6,
        }}>
          <span style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5, marginRight: 4, whiteSpace: 'nowrap' }}>
            Engineers ▾
          </span>
          {mgTabs.filter(t => t.id.startsWith('eng-')).map(t => {
            const isActive = tab === t.id;
            const hasAlert = t.label.endsWith('●');
            return (
              <button key={t.id}
                onClick={() => { setTab(t.id); setEngTab('overview'); }}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 4,
                  padding: '4px 12px', borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                  border: isActive ? '1px solid #6366f1' : '1px solid rgba(99,102,241,0.35)',
                  background: isActive ? '#6366f1' : 'rgba(99,102,241,0.08)',
                  color: isActive ? '#fff' : 'var(--text-secondary)',
                  borderLeft: isActive ? undefined : '3px solid rgba(99,102,241,0.5)',
                }}>
                {t.label.replace(' ●', '')}
                {hasAlert && <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#ef4444', flexShrink: 0 }} />}
              </button>
            );
          })}
        </div>
      </div>

      {/* ══ TODAY — MBA47 no-check-in alert banner ══ */}
      {tab === 'today' && isManager && noCheckInAlerts.length > 0 && (
        <div style={{
          marginBottom: 16, padding: '12px 16px',
          background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.35)',
          borderRadius: 10, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center',
        }}>
          <span style={{ fontSize: 18 }}>🔔</span>
          <div style={{ flex: 1, minWidth: 200 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: '#fca5a5', marginBottom: 4 }}>
              No check-in yet — {noCheckInAlerts.length} engineer{noCheckInAlerts.length !== 1 ? 's' : ''}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {noCheckInAlerts.map(u => {
                const prevDate  = addDays(today, -1);
                const prevShift = (rota[u.id] || {})[prevDate] || 'off';
                const wasOnCall = ONCALL_OVERNIGHT_SHIFTS.includes(prevShift);
                const graceMins = wasOnCall
                  ? (u.id === HEIDI_ONCALL_USER_ID ? HEIDI_ONCALL_GRACE_MINS : DEFAULT_ONCALL_GRACE_MINS)
                  : 0;
                const threshMins = parseTime(START_TIME) + graceMins;
                const th = Math.floor(threshMins / 60);
                const tm = threshMins % 60;
                const graceStr = wasOnCall
                  ? ` (on-call grace to ${String(th).padStart(2,'0')}:${String(tm).padStart(2,'0')})`
                  : '';
                return (
                  <span key={u.id} style={{
                    fontSize: 11, fontWeight: 600, padding: '3px 9px', borderRadius: 20,
                    background: 'rgba(239,68,68,0.15)', color: '#fca5a5',
                    border: '1px solid rgba(239,68,68,0.3)',
                  }} title={`Expected from ${String(th).padStart(2,'0')}:${String(tm).padStart(2,'0')}${graceStr}`}>
                    {u.name}{wasOnCall ? ' 🌙' : ''}
                  </span>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ══ TODAY — manager table view ══ */}
      {tab === 'today' && (
        <div className="card" style={{ overflowX: 'auto', padding: 0 }}>
          <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
            <thead>
              <tr style={{ background: 'rgba(255,255,255,0.03)', borderBottom: '2px solid var(--border)' }}>
                <th style={{ padding: '11px 16px', textAlign: 'left', fontWeight: 700, fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.7 }}>Engineer</th>
                <th style={{ padding: '11px 10px', textAlign: 'left', fontWeight: 700, fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.7 }}>Status</th>
                <th style={{ padding: '11px 10px', textAlign: 'center', fontWeight: 700, fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.7 }}>In</th>
                <th style={{ padding: '11px 10px', textAlign: 'center', fontWeight: 700, fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.7 }}>Out</th>
                <th style={{ padding: '11px 10px', textAlign: 'center', fontWeight: 700, fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.7 }}>Total</th>
                <th style={{ padding: '11px 10px', textAlign: 'left', fontWeight: 700, fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.7 }}>Punctuality</th>
                <th style={{ padding: '11px 10px', textAlign: 'left', fontWeight: 700, fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.7 }}>Late Reason</th>
                <th style={{ padding: '11px 10px', textAlign: 'center', fontWeight: 700, fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.7 }}>Device</th>
                <th style={{ padding: '11px 16px', textAlign: 'right', fontWeight: 700, fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.7 }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredToday.map(({ user: u, entry }, rowIdx) => {
                const checkedIn       = entry && entry.checkIn && !entry.checkOut;
                const checkedOut      = entry && entry.checkIn && entry.checkOut;
                const hrs             = entry ? fmtHours(entry.checkIn, entry.checkOut) : null;
                const todayLs         = entry?.checkIn ? computeLateStatus(entry.checkIn, { userId: u.id, date: today, rota }) : null;
                const prevDate        = addDays(today, -1);
                const prevShift       = (rota[u.id] || {})[prevDate] || 'off';
                const wasOnCall       = ONCALL_OVERNIGHT_SHIFTS.includes(prevShift);
                const isHolidayToday  = isOnHoliday(today, u.id, holidays) || isBankHoliday(today, bh);
                const isToilToday     = isOnToil(today, u.id, toil);
                const isDayOff        = isHolidayToday || isToilToday;
                const isExpectedIn    = !isDayOff && isWeekday(today);

                const rowBg = rowIdx % 2 === 0 ? 'transparent' : 'rgba(255,255,255,0.015)';
                const leftAccent = checkedOut   ? '#10b981'
                                 : checkedIn    ? '#f59e0b'
                                 : isDayOff     ? '#6366f1'
                                 : isExpectedIn ? '#ef4444'
                                 : '#475569';

                // Late reason status indicator
                const lateReasonStatus = !entry?.lateReason ? null
                  : entry.lateReasonApproved === true  ? 'approved'
                  : entry.lateReasonApproved === false ? 'rejected'
                  : 'pending';

                return (
                  <tr key={u.id} style={{
                    background: rowBg,
                    borderLeft: `3px solid ${leftAccent}`,
                    borderBottom: '1px solid var(--border)',
                    transition: 'background 0.1s',
                  }}
                  onMouseEnter={e => e.currentTarget.style.background = 'rgba(99,102,241,0.06)'}
                  onMouseLeave={e => e.currentTarget.style.background = rowBg}
                  >
                    {/* Engineer */}
                    <td style={{ padding: '12px 16px', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                        <Avatar user={u} size={34} />
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 13 }}>{u.name}</div>
                          <div style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'DM Mono' }}>
                            {u.id}
                            {wasOnCall && <span style={{ marginLeft: 5, color: '#a78bfa', fontSize: 10 }}>🌙 grace</span>}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Status */}
                    <td style={{ padding: '12px 10px' }}>
                      {isDayOff ? (
                        <span style={{ fontSize: 11, color: '#818cf8', fontWeight: 600 }}>
                          {isHolidayToday ? '🏖 Holiday' : '🔄 TOIL'}
                        </span>
                      ) : entry ? (
                        <StatusPill status={entry.status} extraStatuses={extraStatuses} small />
                      ) : (
                        <span style={{ fontSize: 11, color: isExpectedIn ? '#f59e0b' : 'var(--text-muted)', fontWeight: 600 }}>
                          {isExpectedIn ? '⚠ Not logged' : '—'}
                        </span>
                      )}
                    </td>

                    {/* Check In */}
                    <td style={{ padding: '12px 10px', textAlign: 'center' }}>
                      <span style={{ fontFamily: 'DM Mono', fontSize: 14, fontWeight: 700,
                        color: entry?.checkIn ? '#6ee7b7' : 'var(--text-muted)' }}>
                        {entry?.checkIn || '—'}
                      </span>
                    </td>

                    {/* Check Out */}
                    <td style={{ padding: '12px 10px', textAlign: 'center' }}>
                      <span style={{ fontFamily: 'DM Mono', fontSize: 14, fontWeight: 700,
                        color: entry?.checkOut ? '#fcd34d' : checkedIn ? '#f59e0b' : 'var(--text-muted)' }}>
                        {entry?.checkOut || (checkedIn ? '…' : '—')}
                      </span>
                    </td>

                    {/* Total hours */}
                    <td style={{ padding: '12px 10px', textAlign: 'center' }}>
                      <span style={{ fontFamily: 'DM Mono', fontSize: 13, color: hrs ? '#a78bfa' : 'var(--text-muted)' }}>
                        {hrs || '—'}
                      </span>
                    </td>

                    {/* Punctuality */}
                    <td style={{ padding: '12px 10px', minWidth: 140 }}>
                      {todayLs ? (
                        <span style={{
                          display: 'inline-flex', alignItems: 'center', gap: 4,
                          fontSize: 11, fontWeight: 700, padding: '3px 9px', borderRadius: 20,
                          background: todayLs.status === 'late' ? 'rgba(239,68,68,0.15)' : 'rgba(34,197,94,0.12)',
                          color: todayLs.status === 'late' ? '#fca5a5' : '#86efac',
                          border: `1px solid ${todayLs.status === 'late' ? 'rgba(239,68,68,0.35)' : 'rgba(34,197,94,0.3)'}`,
                        }}>
                          {todayLs.status === 'late' ? '⏰' : '✓'} {todayLs.label}
                        </span>
                      ) : <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>—</span>}
                      {entry?.confirmedByManager && (
                        <div style={{ marginTop: 3, fontSize: 10, color: '#34d399' }}>✓ Confirmed</div>
                      )}
                    </td>

                    {/* Late reason */}
                    <td style={{ padding: '12px 10px', maxWidth: 220 }}>
                      {entry?.lateReason ? (
                        <div style={{ fontSize: 11 }}>
                          <div style={{ color: 'var(--text-secondary)', marginBottom: 4, lineHeight: 1.4,
                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 200 }}
                            title={entry.lateReason}>
                            {entry.lateReason}
                          </div>
                          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
                            {/* Notification status */}
                            {entry.lateNotifiedManager ? (
                              entry.managerConfirmedNotification === true
                                ? <span style={{ fontSize: 10, color: '#34d399', fontWeight: 600 }}>✓ Contact confirmed</span>
                                : entry.managerConfirmedNotification === false
                                ? <span style={{ fontSize: 10, color: '#ef4444', fontWeight: 600 }}>✗ No contact</span>
                                : <span style={{ fontSize: 10, color: '#f59e0b', fontWeight: 600 }}>📩 Awaiting</span>
                            ) : <span style={{ fontSize: 10, color: '#94a3b8' }}>Did not confirm</span>}
                            {/* Reason decision */}
                            {lateReasonStatus === 'approved' && <span style={{ fontSize: 10, color: '#34d399', fontWeight: 600 }}>✓ Approved</span>}
                            {lateReasonStatus === 'rejected' && <span style={{ fontSize: 10, color: '#fca5a5', fontWeight: 600 }}>✗ Rejected</span>}
                            {lateReasonStatus === 'pending'  && <span style={{ fontSize: 10, color: '#f59e0b', fontWeight: 600 }}>⏳ Pending</span>}
                          </div>
                        </div>
                      ) : todayLs?.status === 'late' ? (
                        <span style={{ fontSize: 11, color: '#f59e0b', fontWeight: 600 }}>⚠ No reason</span>
                      ) : <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>—</span>}
                    </td>

                    {/* Device */}
                    <td style={{ padding: '12px 10px', textAlign: 'center' }}>
                      {entry?.device
                        ? <DevicePill device={entry.device} small />
                        : <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>—</span>}
                    </td>

                    {/* Actions */}
                    <td style={{ padding: '12px 16px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'inline-flex', gap: 5, alignItems: 'center' }}>
                        {entry ? (
                          <>
                            {!entry.confirmedByManager
                              ? <button className="btn btn-success btn-sm" onClick={() => confirmEntry(u.id, entry.id)} title="Confirm entry">✓</button>
                              : <button className="btn btn-secondary btn-sm" onClick={() => unconfirmEntry(u.id, entry.id)} title="Un-confirm" style={{ color: '#34d399' }}>✓</button>}
                            {(entry.lateReason || todayLs?.status === 'late') && (
                              <button className="btn btn-secondary btn-sm" onClick={() => openReviewEntry(u.id, entry, u)} title="Review late entry">🔍</button>
                            )}
                            <button className="btn btn-secondary btn-sm" onClick={() => openEditEntry(u.id, entry)} title="Edit">✏</button>
                            <button className="btn btn-danger btn-sm" onClick={() => deleteEntry(u.id, entry.id)} title="Delete">🗑</button>
                          </>
                        ) : !isDayOff ? (
                          <button className="btn btn-secondary btn-sm" onClick={() => openNewLog(u.id)}>+ Log</button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* ══ ATTENTION ══ */}
      {tab === 'attention' && (() => {
        const kindCfg = {
          unconfirmed_notif: { label: '📩 Notifications',   color: '#f59e0b', bg: 'rgba(245,158,11,0.08)',  border: 'rgba(245,158,11,0.35)',  accent: '#f59e0b' },
          pending_review:    { label: '⏳ Pending Review',  color: '#a78bfa', bg: 'rgba(167,139,250,0.07)', border: 'rgba(167,139,250,0.35)', accent: '#a78bfa' },
          missing_reason:    { label: '⚠ No Reason',       color: '#ef4444', bg: 'rgba(239,68,68,0.06)',   border: 'rgba(239,68,68,0.35)',   accent: '#ef4444' },
          missed_entry:      { label: '📅 Missed Entry',   color: '#fb923c', bg: 'rgba(251,146,60,0.06)',  border: 'rgba(251,146,60,0.35)',  accent: '#fb923c' },
        };
        const counts = {
          unconfirmed_notif: attentionItems.filter(i => i.kind === 'unconfirmed_notif' && !dismissedItems[i.entry.id]).length,
          pending_review:    attentionItems.filter(i => i.kind === 'pending_review'    && !dismissedItems[i.entry.id]).length,
          missing_reason:    attentionItems.filter(i => i.kind === 'missing_reason'    && !dismissedItems[i.entry.id]).length,
          missed_entry:      attentionItems.filter(i => i.kind === 'missed_entry'      && !dismissedItems[i.entry.id]).length,
          dismissed:         Object.values(dismissedItems).filter(Boolean).length,
        };
        const totalActive = counts.unconfirmed_notif + counts.pending_review + counts.missing_reason + counts.missed_entry;

        const visibleItems = attentionItems.filter(i => {
          const isDismissed = dismissedItems[i.entry.id];
          if (attentionFilter === 'dismissed') return isDismissed;
          if (isDismissed) return false;
          if (attentionFilter === 'all') return true;
          return i.kind === attentionFilter;
        });

        return (
          <div>
            {/* ── Summary stat chips ── */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
              {totalActive === 0 && attentionFilter !== 'dismissed' ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 18px',
                  borderRadius: 20, background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.3)',
                  color: '#34d399', fontWeight: 700, fontSize: 13 }}>
                  ✅ All clear — nothing needs attention
                </div>
              ) : Object.entries(counts).filter(([k]) => k !== 'dismissed').map(([kind, cnt]) => {
                const cfg = kindCfg[kind];
                const active = attentionFilter === kind;
                return cnt > 0 ? (
                  <button key={kind} onClick={() => setAttentionFilter(active ? 'all' : kind)}
                    style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 14px',
                      borderRadius: 20, cursor: 'pointer', fontWeight: 700, fontSize: 12,
                      background: active ? cfg.bg : 'rgba(255,255,255,0.04)',
                      border: `1px solid ${active ? cfg.border : 'var(--border)'}`,
                      color: active ? cfg.color : 'var(--text-muted)', transition: 'all 0.15s' }}>
                    {cfg.label}
                    <span style={{ background: active ? cfg.color : 'rgba(255,255,255,0.1)',
                      color: active ? '#000' : 'var(--text-secondary)', borderRadius: 20,
                      padding: '1px 7px', fontSize: 10, fontWeight: 800 }}>{cnt}</span>
                  </button>
                ) : null;
              })}
              {/* Filter pills row */}
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                <button onClick={() => setAttentionFilter('all')}
                  className={`btn btn-sm ${attentionFilter === 'all' ? 'btn-primary' : 'btn-secondary'}`}>All ({totalActive})</button>
                {counts.dismissed > 0 && (
                  <button onClick={() => setAttentionFilter(attentionFilter === 'dismissed' ? 'all' : 'dismissed')}
                    className={`btn btn-sm ${attentionFilter === 'dismissed' ? 'btn-primary' : 'btn-secondary'}`}>
                    Dismissed ({counts.dismissed})
                  </button>
                )}
              </div>
            </div>

            {/* ── Item cards ── */}
            {visibleItems.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '50px 20px', color: 'var(--text-muted)' }}>
                <div style={{ fontSize: 32, marginBottom: 10 }}>✅</div>
                <div style={{ fontSize: 14, fontWeight: 600 }}>
                  {attentionFilter === 'dismissed' ? 'No dismissed items' : 'Nothing in this category'}
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {visibleItems.map(({ user: u, entry: e, kind }) => {
                  const cfg = kindCfg[kind] || kindCfg.missed_entry;
                  const isDismissed = dismissedItems[e.id];
                  const isExpanded  = itemDetailId === e.id;
                  const ls = e.checkIn ? computeLateStatus(e.checkIn, { userId: u.id, date: e.date, rota }) : null;
                  const isRejectingThis = inlineRejectId === e.id;

                  return (
                    <div key={e.id} style={{
                      borderRadius: 12, overflow: 'hidden',
                      border: `1px solid ${isDismissed ? 'var(--border)' : cfg.border}`,
                      borderLeft: `4px solid ${isDismissed ? '#475569' : cfg.accent}`,
                      background: isDismissed ? 'rgba(255,255,255,0.02)' : cfg.bg,
                      opacity: isDismissed ? 0.65 : 1,
                    }}>
                      {/* Card header */}
                      <div style={{ padding: '13px 16px', display: 'flex', alignItems: 'flex-start',
                        justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                        {/* Left: avatar + info */}
                        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flex: 1, minWidth: 0 }}>
                          <Avatar user={u} size={38} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 2 }}>
                              {u.name}
                              <span style={{ marginLeft: 8, fontFamily: 'DM Mono', fontSize: 11,
                                color: 'var(--text-muted)', fontWeight: 400 }}>{u.id}</span>
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>
                              {fmtDate(e.date)}
                              {e.checkIn && <span style={{ marginLeft: 8 }}>· In <span style={{ fontFamily: 'DM Mono', color: '#6ee7b7' }}>{e.checkIn}</span></span>}
                              {ls && <span style={{ marginLeft: 8, color: '#fca5a5', fontWeight: 600 }}>⏰ {ls.label}</span>}
                            </div>

                            {/* Kind-specific detail */}
                            {kind === 'unconfirmed_notif' && (
                              <div style={{ fontSize: 12 }}>
                                <span style={{ color: '#fcd34d', fontWeight: 600 }}>📩 Claims they notified you</span>
                                {e.lateReason && (
                                  <div style={{ marginTop: 5, padding: '5px 9px', borderRadius: 6,
                                    background: 'rgba(255,255,255,0.04)', fontSize: 11, color: 'var(--text-secondary)' }}>
                                    Reason: {e.lateReason}
                                  </div>
                                )}
                              </div>
                            )}
                            {kind === 'pending_review' && (
                              <div style={{ fontSize: 12 }}>
                                {e.lateReason && (
                                  <div style={{ padding: '5px 9px', borderRadius: 6, marginBottom: 5,
                                    background: 'rgba(167,139,250,0.1)', color: '#c4b5fd', fontStyle: 'italic' }}>
                                    "{e.lateReason}"
                                  </div>
                                )}
                                <span style={{ color: e.lateNotifiedManager ? '#f59e0b' : '#94a3b8', fontWeight: 600 }}>
                                  {e.lateNotifiedManager ? '📩 Claims they notified you' : 'Did not claim to notify you'}
                                </span>
                                {e.confirmedFormalEmail && (
                                  <span style={{ marginLeft: 8, color: '#34d399', fontWeight: 600 }}>✓ Formal email acknowledged</span>
                                )}
                              </div>
                            )}
                            {kind === 'missing_reason' && (
                              <div style={{ fontSize: 12, color: '#fca5a5', fontWeight: 600 }}>⚠ Late but no reason given</div>
                            )}
                            {kind === 'missed_entry' && (
                              <div style={{ fontSize: 12, color: '#fb923c', fontWeight: 600 }}>📅 No entry logged for this day</div>
                            )}

                            {/* Inline reject form */}
                            {isRejectingThis && (
                              <div style={{ marginTop: 10 }}>
                                <textarea className="textarea" rows={2}
                                  placeholder="Reason for rejection (shown to engineer)…"
                                  value={inlineRejectNote}
                                  onChange={ev => setInlineRejectNote(ev.target.value)}
                                  style={{ fontSize: 12, marginBottom: 6 }} />
                                <div style={{ display: 'flex', gap: 6 }}>
                                  <button className="btn btn-danger btn-sm"
                                    disabled={!inlineRejectNote.trim()}
                                    onClick={() => {
                                      upsertEntry(u.id, { ...e, lateReasonApproved: false, lateReasonRejectedNote: inlineRejectNote.trim() });
                                      setInlineRejectId(null); setInlineRejectNote('');
                                    }}>Confirm Reject</button>
                                  <button className="btn btn-secondary btn-sm"
                                    onClick={() => { setInlineRejectId(null); setInlineRejectNote(''); }}>Cancel</button>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Right: action buttons */}
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', flexShrink: 0 }}>
                          {!isDismissed && kind === 'unconfirmed_notif' && (
                            <>
                              <button className="btn btn-success btn-sm"
                                onClick={() => confirmNotificationReceipt(u.id, e.id)}>✓ Confirm</button>
                              <button className="btn btn-danger btn-sm"
                                onClick={() => { upsertEntry(u.id, { ...e, managerConfirmedNotification: false }); }}>✗ Deny</button>
                              <button className="btn btn-secondary btn-sm"
                                onClick={() => openReviewEntry(u.id, e, u)}>🔍 Full Review</button>
                            </>
                          )}
                          {!isDismissed && kind === 'pending_review' && (
                            <>
                              <button className="btn btn-success btn-sm"
                                onClick={() => upsertEntry(u.id, { ...e, lateReasonApproved: true })}>✓ Approve</button>
                              <button className="btn btn-danger btn-sm"
                                onClick={() => { setInlineRejectId(e.id); setInlineRejectNote(''); }}>✗ Reject</button>
                              <button className="btn btn-secondary btn-sm"
                                onClick={() => openReviewEntry(u.id, e, u)}>🔍 Full Review</button>
                            </>
                          )}
                          {!isDismissed && kind === 'missing_reason' && (
                            <button className="btn btn-secondary btn-sm"
                              onClick={() => openEditEntry(u.id, e)}>✏ Open Entry</button>
                          )}
                          {!isDismissed && kind === 'missed_entry' && (
                            <button className="btn btn-secondary btn-sm"
                              onClick={() => openNewLog(u.id)}>+ Log Entry</button>
                          )}
                          {/* Dismiss / Restore */}
                          {isDismissed ? (
                            <button className="btn btn-secondary btn-sm"
                              onClick={() => setDismissedItems(d => { const n={...d}; delete n[e.id]; return n; })}>↩ Restore</button>
                          ) : (
                            <button className="btn btn-secondary btn-sm" style={{ color: 'var(--text-muted)' }}
                              onClick={() => setDismissedItems(d => ({ ...d, [e.id]: true }))}>Dismiss</button>
                          )}
                          {/* Expand toggle */}
                          <button className="btn btn-secondary btn-sm"
                            onClick={() => setItemDetailId(id => id === e.id ? null : e.id)}
                            title="Notes / formal email / meeting minutes">
                            {isExpanded ? '▲' : '▼'}
                          </button>
                        </div>
                      </div>

                      {/* Expandable notes panel */}
                      {isExpanded && (
                        <div style={{ padding: '12px 16px', borderTop: `1px solid ${cfg.border}`,
                          background: 'rgba(0,0,0,0.15)', display: 'flex', flexDirection: 'column', gap: 12 }}>

                          {/* Formal email */}
                          <div>
                            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)',
                              textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 }}>
                              📧 Formal Email (paste or draft here)
                            </div>
                            <textarea className="textarea" rows={4}
                              placeholder="Paste or draft the formal email you sent / plan to send to this engineer…"
                              value={formalEmailDraft[e.id] || ''}
                              onChange={ev => setFormalEmailDraft(d => ({ ...d, [e.id]: ev.target.value }))}
                              style={{ fontSize: 12 }} />
                          </div>

                          {/* Meeting minutes */}
                          <div>
                            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)',
                              textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 }}>
                              📋 Meeting Minutes
                            </div>
                            <textarea className="textarea" rows={3}
                              placeholder="Record key points from any 1-to-1 or disciplinary meeting…"
                              value={meetingMinutes[e.id] || ''}
                              onChange={ev => setMeetingMinutes(d => ({ ...d, [e.id]: ev.target.value }))}
                              style={{ fontSize: 12 }} />
                          </div>

                          {/* Saved notes readback */}
                          {(e.formalEmailNote || e.meetingMinutes) && (
                            <div style={{ fontSize: 11, color: '#34d399' }}>
                              ✓ Notes previously saved to this entry
                              {e.formalEmailNote && <span> · Email on record</span>}
                              {e.meetingMinutes   && <span> · Meeting minutes on record</span>}
                            </div>
                          )}

                          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button className="btn btn-primary btn-sm"
                              disabled={!formalEmailDraft[e.id] && !meetingMinutes[e.id]}
                              onClick={() => {
                                if (e._isMissed) return; // can't save to a virtual entry
                                upsertEntry(u.id, {
                                  ...e,
                                  formalEmailNote: formalEmailDraft[e.id] || e.formalEmailNote || '',
                                  meetingMinutes:  meetingMinutes[e.id]   || e.meetingMinutes  || '',
                                });
                              }}>
                              {e._isMissed ? 'Log entry first to save notes' : '💾 Save notes to entry'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* ══ DASHBOARD ══ */}
      {tab === 'dashboard' && (
        <div>
          {/* Attention shortcut banner — only shown when items exist */}
          {attentionItems.length > 0 && (
            <div style={{ marginBottom: 20, padding: '12px 16px', borderRadius: 10, cursor: 'pointer',
              background: 'rgba(245,158,11,0.08)', border: '1px solid rgba(245,158,11,0.3)',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
              onClick={() => setTab('attention')}>
              <span style={{ fontSize: 13, fontWeight: 700, color: '#fcd34d' }}>
                🔔 {attentionItems.length} item{attentionItems.length !== 1 ? 's' : ''} need your attention
              </span>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>View all →</span>
            </div>
          )}

          {/* This-week RTO per engineer */}
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 12 }}>
            This Week — RTO Compliance ({curWeekStart} → {addDays(curWeekStart, 4)})
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 12, marginBottom: 24 }}>
            {weekStats.map(({ user: u, stats: s }) => {
              const rtoOk = s.officeDays >= RTO_DAYS_REQUIRED;
              return (
                <div key={u.id} className="card" style={{ borderLeft: `3px solid ${rtoOk ? '#10b981' : '#ef4444'}` }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <Avatar user={u} size={32} />
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>{u.name}</div>
                        <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{u.id}</div>
                      </div>
                    </div>
                    <Donut pct={s.rtoCompliance} color={rtoOk ? '#22c55e' : '#ef4444'} size={52} label="RTO" />
                  </div>
                  <div style={{ display: 'flex', gap: 10 }}>
                    <MiniBar value={s.officeDays}        max={5} color="#22c55e" label="Office" />
                    <MiniBar value={s.wfhDays}           max={5} color="#60a5fa" label="WFH" />
                    <MiniBar value={s.absentDays}        max={5} color="#ef4444" label="Absent" />
                    <MiniBar value={s.lateArrivals.length} max={5} color="#f59e0b" label="Late" />
                  </div>
                  {!rtoOk && (
                    <div style={{ marginTop: 10, fontSize: 11, color: '#fca5a5',
                      background: 'rgba(239,68,68,0.08)', borderRadius: 6, padding: '5px 10px',
                      border: '1px solid rgba(239,68,68,0.2)' }}>
                      ⚠ {s.officeDays}/{RTO_DAYS_REQUIRED} office days — below RTO threshold
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Today at a glance */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1 }}>
              Today at a Glance
            </div>
            <select className="select" value={locationFilter} onChange={e => setLocationFilter(e.target.value)} style={{ width: 150 }}>
              <option value="all">All Locations</option>
              <option value="office">🏢 Office</option>
              <option value="wfh">🏠 WFH</option>
            </select>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 24 }}>
            {allTodayEntries
              .filter(({ entry }) => locationFilter === 'all' || normStatus(entry?.status) === locationFilter)
              .map(({ user: u, entry }) => {
              const s = entry ? statusCfg(entry.status) : null;
              return (
                <div key={u.id} style={{
                  display: 'inline-flex', alignItems: 'center', gap: 7, padding: '7px 12px',
                  background: s ? s.bg : 'rgba(255,255,255,0.03)',
                  border: `1px solid ${s ? s.border : 'var(--border)'}`,
                  borderRadius: 10, fontSize: 12, fontWeight: 600,
                  color: s ? s.color : 'var(--text-muted)',
                }}>
                  <Avatar user={u} size={22} />
                  {u.name.split(' ')[0]}
                  {s ? <span>{s.icon}</span> : <span style={{ color: 'var(--text-muted)' }}>—</span>}
                  {entry?.checkIn && <span style={{ fontFamily: 'DM Mono', fontSize: 10, opacity: 0.8 }}>{entry.checkIn}</span>}
                  {entry?.device && <span title={DEVICE_META[entry.device]?.label || entry.device} style={{ fontSize: 13 }}>{DEVICE_META[entry.device]?.icon}</span>}
                </div>
              );
            })}
          </div>

          {/* Device breakdown (today) */}
          {(() => {
            const todayCounts = { desktop: 0, mobile: 0, tablet: 0, unknown: 0 };
            allTodayEntries.forEach(({ entry }) => {
              if (!entry) return;
              if (entry.device && todayCounts[entry.device] !== undefined) todayCounts[entry.device]++;
              else if (entry.device) todayCounts.unknown++;
            });
            const total = todayCounts.desktop + todayCounts.mobile + todayCounts.tablet + todayCounts.unknown;
            if (total === 0) return null;
            return (
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 12 }}>
                  Check-In Device Breakdown — Today
                </div>
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                  {Object.entries(todayCounts).map(([type, count]) => {
                    if (count === 0) return null;
                    const m   = DEVICE_META[type] || { icon: '❓', label: 'Unknown', color: '#94a3b8', bg: 'rgba(148,163,184,0.1)', border: 'rgba(148,163,184,0.25)' };
                    const pct = Math.round((count / total) * 100);
                    return (
                      <div key={type} style={{
                        padding: '12px 18px', borderRadius: 12, minWidth: 120, textAlign: 'center',
                        background: m.bg, border: `1px solid ${m.border}`,
                      }}>
                        <div style={{ fontSize: 28, marginBottom: 4 }}>{m.icon}</div>
                        <div style={{ fontSize: 22, fontWeight: 700, color: m.color, fontFamily: 'DM Mono' }}>{count}</div>
                        <div style={{ fontSize: 11, color: m.color, fontWeight: 600, marginBottom: 2 }}>{m.label}</div>
                        <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{pct}% of logged</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* ══ ANALYTICS ══ */}
      {tab === 'analytics' && (() => {
        const scopedUsers = anaUser === 'all' ? (users || []) : (users || []).filter(u => u.id === anaUser);
        const anaRows = scopedUsers.map(u => {
          const s = getUserStats(u.id, anaFrom, anaTo);
          return {
            id: u.id, name: u.name, officeDays: s.officeDays, wfhDays: s.wfhDays,
            absentDays: s.absentDays, rtoCompliance: s.rtoCompliance,
            lateCount: s.lateArrivals.length, maxLateStreak: s.maxLateStreak,
          };
        });
        const teamAvgRto = anaRows.length ? Math.round(anaRows.reduce((a, r) => a + r.rtoCompliance, 0) / anaRows.length) : 0;
        const totalLate  = anaRows.reduce((a, r) => a + r.lateCount, 0);
        const belowRto   = anaRows.filter(r => r.rtoCompliance < 60).length;

        return (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <FormGroup label="Engineer">
                  <select className="select" value={anaUser} onChange={e => setAnaUser(e.target.value)} style={{ width: 170 }}>
                    <option value="all">All Engineers</option>
                    {(users || []).map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                </FormGroup>
                <FormGroup label="From">
                  <input className="input" type="date" value={anaFrom} onChange={e => setAnaFrom(e.target.value)} />
                </FormGroup>
                <FormGroup label="To">
                  <input className="input" type="date" value={anaTo} onChange={e => setAnaTo(e.target.value)} />
                </FormGroup>
                <div style={{ display: 'flex', gap: 6 }}>
                  {[
                    ['30d', () => { setAnaFrom(addDays(today, -29)); setAnaTo(today); }],
                    ['90d', () => { setAnaFrom(addDays(today, -89)); setAnaTo(today); }],
                    ['YTD', () => { setAnaFrom(`${today.slice(0,4)}-01-01`); setAnaTo(today); }],
                  ].map(([l, fn]) => <button key={l} className="btn btn-secondary btn-sm" onClick={fn}>{l}</button>)}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn btn-secondary btn-sm" onClick={() => exportAnalyticsMarkdown(anaRows, anaFrom, anaTo)}>📝 .md</button>
                <button className="btn btn-secondary btn-sm" disabled={anaExporting}
                  onClick={async () => { setAnaExporting(true); await exportAnalyticsWord(anaRows, anaFrom, anaTo); setAnaExporting(false); }}>
                  📄 Word
                </button>
                <button className="btn btn-primary btn-sm" disabled={anaExporting}
                  onClick={async () => { setAnaExporting(true); await exportAnalyticsExcel(anaRows, anaFrom, anaTo); setAnaExporting(false); }}>
                  {anaExporting ? '⏳…' : '📊 Excel'}
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 20 }}>
              {[
                ['Team Avg RTO', `${teamAvgRto}%`, teamAvgRto >= 80 ? '#22c55e' : teamAvgRto < 60 ? '#ef4444' : '#f59e0b'],
                ['Total Late Arrivals', totalLate, totalLate > 0 ? '#ef4444' : '#22c55e'],
                ['Below 60% RTO', belowRto, belowRto > 0 ? '#ef4444' : '#22c55e'],
                ['Engineers Shown', anaRows.length, '#38bdf8'],
              ].map(([label, val, color]) => (
                <div key={label} style={{ flex: '1 1 160px', padding: '14px 16px', borderRadius: 12, background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 24, fontWeight: 700, color, fontFamily: 'DM Mono' }}>{val}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{label}</div>
                </div>
              ))}
            </div>

            <div className="card table-clickable" style={{ overflowX: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Engineer</th><th>Office Days</th><th>WFH Days</th><th>Absent</th>
                    <th>RTO Compliance</th><th>Late Arrivals</th><th>Longest Late Streak</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  {anaRows.map(r => (
                    <tr key={r.id}
                      title={`View ${r.name}'s full attendance log`}
                      onClick={() => { setFilterUser(r.id); setLocationFilter('all'); setTab('log'); }}>
                      <td style={{ fontWeight: 600 }}>{r.name}</td>
                      <td>{r.officeDays}</td>
                      <td>{r.wfhDays}</td>
                      <td style={{ color: r.absentDays > 0 ? '#ef4444' : undefined }}>{r.absentDays}</td>
                      <td>
                        <span style={{
                          fontWeight: 700, padding: '2px 8px', borderRadius: 6, fontSize: 12,
                          color: r.rtoCompliance >= 80 ? '#22c55e' : r.rtoCompliance < 60 ? '#ef4444' : '#f59e0b',
                          background: r.rtoCompliance >= 80 ? 'rgba(34,197,94,0.1)' : r.rtoCompliance < 60 ? 'rgba(239,68,68,0.1)' : 'rgba(245,158,11,0.1)',
                        }}>{r.rtoCompliance}%</span>
                      </td>
                      <td style={{ color: r.lateCount > 3 ? '#ef4444' : undefined }}>{r.lateCount}</td>
                      <td style={{ color: r.maxLateStreak >= 3 ? '#ef4444' : undefined }}>{r.maxLateStreak}</td>
                      <td style={{ color: 'var(--text-muted)', fontSize: 12 }}>View log →</td>
                    </tr>
                  ))}
                  {anaRows.length === 0 && (
                    <tr><td colSpan={8} style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}>No engineers match this filter.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {/* ══ WEEKLY ══ */}
      {tab === 'week' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <button className="btn btn-secondary btn-sm" onClick={() => setWeekOffset(o => o - 1)}>← Prev Week</button>
            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)', textAlign: 'center' }}>
              {weekLabel}
              {weekOffset !== 0 && <button className="btn btn-secondary btn-sm" style={{ marginLeft: 10 }} onClick={() => setWeekOffset(0)}>This Week</button>}
            </div>
            <button className="btn btn-secondary btn-sm" onClick={() => setWeekOffset(o => o + 1)}>Next Week →</button>
          </div>
          {displayedUsers.map(u => (
            <div key={u.id} className="card mb-12">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <Avatar user={u} size={30} />
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{u.name}</div>
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  {buildStatusOptions(extraStatuses).map(s => {
                    const count = weekDates.filter(d => userEntries(u.id).find(e => e.date === d)?.status === s.value).length;
                    return count > 0 ? (
                      <span key={s.value} style={{ fontSize: 10, color: s.color, background: s.bg,
                        padding: '2px 7px', borderRadius: 10, fontWeight: 600 }}>{s.icon} {count}</span>
                    ) : null;
                  })}
                  <button className="btn btn-secondary btn-sm" onClick={() => openNewLog(u.id)}>+ Log</button>
                </div>
              </div>
              <WeekView entries={userEntries(u.id)} weekDates={weekDates} bankHolidays={bankHolidays}
                onLogDay={(date, existing) => {
                  if (existing) { openEditEntry(u.id, existing); }
                  else { setLogForm({ userId: u.id, date, checkIn: '', checkOut: '', status: 'office', notes: '' }); setEditEntry(null); setLogModal(true); }
                }}
              />
            </div>
          ))}
        </div>
      )}

      {/* ══ MONTHLY ══ */}
      {tab === 'month' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <button className="btn btn-secondary btn-sm" onClick={() => setMonthOffset(o => o - 1)}>← Prev</button>
            <div style={{ fontSize: 14, fontWeight: 700 }}>{monthLabel}</div>
            <button className="btn btn-secondary btn-sm" onClick={() => setMonthOffset(o => o + 1)}>Next →</button>
          </div>
          {displayedUsers.map(u => {
            const uEntries      = userEntries(u.id);
            const uMonthPfx     = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}`;
            const uMonthEntries = uEntries.filter(e => e.date && e.date.startsWith(uMonthPfx));
            const uHrs          = uMonthEntries.reduce((a, e) => { const h = fmtHours(e.checkIn, e.checkOut); return h ? a + parseFloat(h.split('h')[0] || 0) : a; }, 0);
            const uPending      = uMonthEntries.filter(e => !e.confirmedByManager).length;
            return (
              <div key={u.id} className="card mb-16">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    <Avatar user={u} size={32} />
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>{u.name}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {uMonthEntries.length} days · ≈{Math.round(uHrs)}h
                        {uPending > 0 && <span style={{ color: '#f59e0b', marginLeft: 8 }}>· ⏳ {uPending} unconfirmed</span>}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    {uPending > 0 && (
                      <button className="btn btn-success btn-sm"
                        onClick={() => uMonthEntries.filter(e => !e.confirmedByManager).forEach(e => confirmEntry(u.id, e.id))}>
                        ✓ Confirm All ({uPending})
                      </button>
                    )}
                    <button className="btn btn-secondary btn-sm"
                      onClick={() => { setLogForm({ userId: u.id, date: today, checkIn: '', checkOut: '', status: 'office', notes: '' }); setEditEntry(null); setLogModal(true); }}>
                      + Log Day
                    </button>
                  </div>
                </div>
                <MonthView entries={uEntries} year={viewYear} month={viewMonth} bankHolidays={bankHolidays}
                  onLogDay={(date, existing) => {
                    if (existing) { openEditEntry(u.id, existing); }
                    else { setLogForm({ userId: u.id, date, checkIn: '', checkOut: '', status: 'office', notes: '' }); setEditEntry(null); setLogModal(true); }
                  }}
                />
                {uMonthEntries.length > 0 && (
                  <div style={{ marginTop: 14, overflowX: 'auto' }}>
                    <table style={{ fontSize: 12 }}>
                      <thead><tr><th>Date</th><th>Status</th><th>In</th><th>Out</th><th>Duration</th><th>Device</th><th>Notes</th><th>Confirmed</th><th></th></tr></thead>
                      <tbody>
                        {uMonthEntries.sort((a, b) => (a.date || '').localeCompare(b.date || '')).map(e => (
                          <tr key={e.id}>
                            <td style={{ fontFamily: 'DM Mono', fontSize: 11 }}>{fmtDate(e.date)}</td>
                            <td><StatusPill status={e.status} small /></td>
                            <td style={{ fontFamily: 'DM Mono', color: '#6ee7b7' }}>{e.checkIn || '—'}</td>
                            <td style={{ fontFamily: 'DM Mono', color: '#fcd34d' }}>{e.checkOut || '—'}</td>
                            <td style={{ fontFamily: 'DM Mono', color: '#a78bfa' }}>{fmtHours(e.checkIn, e.checkOut) || '—'}</td>
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                                {e.device
                                  ? <div style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: 'var(--text-muted)' }}>
                                      <span style={{ fontSize: 10 }}>In</span><DevicePill device={e.device} small />
                                    </div>
                                  : <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>—</span>}
                                {e.checkOutDevice && (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: 'var(--text-muted)' }}>
                                    <span style={{ fontSize: 10 }}>Out</span><DevicePill device={e.checkOutDevice} small />
                                  </div>
                                )}
                              </div>
                            </td>
                            <td style={{ color: 'var(--text-muted)', maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.notes || '—'}</td>
                            <td>{e.confirmedByManager
                              ? <Tag label="✓ Confirmed" type="green" />
                              : <button className="btn btn-success btn-sm" onClick={() => confirmEntry(u.id, e.id)}>✓</button>}
                            </td>
                            <td>
                              <div style={{ display: 'flex', gap: 4 }}>
                                <button className="btn btn-secondary btn-sm" onClick={() => openEditEntry(u.id, e)}>✏</button>
                                <button className="btn btn-danger btn-sm" onClick={() => deleteEntry(u.id, e.id)}>🗑</button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ══ HEAT MAP ══ */}
      {tab === 'heatmap' && (
        <div>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 12 }}>
            13-Week Attendance Heat Map
          </div>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginBottom: 16 }}>
            {[
              ['rgba(34,197,94,0.28)',   'On Time'],
              ['rgba(245,158,11,0.35)',  'Grace Period'],
              ['rgba(239,68,68,0.3)',    'Late'],
              ['rgba(59,130,246,0.22)', 'WFH'],
              ['rgba(139,92,246,0.18)', 'Holiday'],
              ['rgba(99,102,241,0.25)', 'Bank Hol'],
              ['rgba(255,255,255,0.03)','No Data'],
            ].map(([c, l]) => (
              <div key={l} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <div style={{ width: 14, height: 14, borderRadius: 3, background: c, border: '1px solid rgba(255,255,255,0.1)', flexShrink: 0 }} />
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{l}</span>
              </div>
            ))}
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', minWidth: 150, paddingRight: 14 }}>Engineer</th>
                  {heatWeeks.map(ws =>
                    getAllWeekdays(ws).map((d, di) => (
                      <th key={d} style={{ padding: '2px 1px', minWidth: 22, textAlign: 'center', fontSize: 9, color: 'var(--text-muted)' }}>
                        {di === 0 ? new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) : ''}
                      </th>
                    ))
                  )}
                </tr>
              </thead>
              <tbody>
                {engineers.map(u => (
                  <tr key={u.id}>
                    <td style={{ paddingRight: 14, paddingBottom: 4 }}>
                      <div style={{ display: 'flex', gap: 7, alignItems: 'center' }}>
                        <Avatar user={u} size={22} />
                        <span style={{ fontSize: 12, fontWeight: 600 }}>{u.name}</span>
                      </div>
                    </td>
                    {heatWeeks.map(ws =>
                      getAllWeekdays(ws).map(d => (
                        <td key={d} style={{ padding: '2px 1px' }}>
                          <HeatCell
                            entry={userEntries(u.id).find(e => e.date === d)}
                            bankHol={isBankHoliday(d, bh)}
                            holiday={isOnHoliday(d, u.id, holidays)}
                            isToday={d === today}
                            isFuture={d > today}
                            lateCtx={{ userId: u.id, date: d, rota }}
                          />
                        </td>
                      ))
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ══ ALERTS ══ */}
      {tab === 'alerts' && (
        <div>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 12 }}>
            Late Arrival Patterns — Last 30 Days
          </div>
          <div style={{ display: 'flex', gap: 6, marginBottom: 16, flexWrap: 'wrap' }}>
            {[['all', 'All'], ['pattern', '⚠ Pattern Only'], ['late', 'Has Late Arrivals']].map(([v, l]) => (
              <button key={v} className={`btn btn-sm ${alertFilter === v ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setAlertFilter(v)}>{l}</button>
            ))}
          </div>
          {patternAlerts.length === 0 && (
            <div className="card" style={{ textAlign: 'center', padding: 48 }}>
              <div style={{ fontSize: 36, marginBottom: 10 }}>✅</div>
              <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>No late patterns detected</div>
              <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>All engineers are arriving on time this month</div>
            </div>
          )}
          {patternAlerts
            .filter(a => alertFilter === 'all' ? true : alertFilter === 'pattern' ? a.hasPattern : a.lateCount > 0)
            .map(a => (
              <div key={a.user.id} className="card mb-12"
                style={{ borderLeft: `3px solid ${a.hasPattern ? '#ef4444' : '#f59e0b'}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    <Avatar user={a.user} size={36} />
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 700 }}>{a.user.name}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{a.user.id}</div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
                    {[
                      ['Late Arrivals', a.lateCount, a.lateCount >= 5 ? '#ef4444' : '#f59e0b'],
                      ['Max Streak',   a.maxStreak,  a.maxStreak >= STREAK_THRESHOLD ? '#ef4444' : '#f59e0b'],
                      ['RTO',          `${a.rtoCompliance}%`, a.rtoCompliance >= 60 ? '#22c55e' : '#ef4444'],
                    ].map(([lbl, val, col]) => (
                      <div key={lbl} style={{ textAlign: 'center' }}>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{lbl}</div>
                        <div style={{ fontSize: 22, fontWeight: 700, color: col, fontFamily: 'DM Mono' }}>{val}</div>
                      </div>
                    ))}
                  </div>
                </div>
                {a.hasPattern && (
                  <div style={{ marginTop: 12, padding: '8px 12px', background: 'rgba(239,68,68,0.08)',
                    border: '1px solid rgba(239,68,68,0.2)', borderRadius: 8, fontSize: 12, color: '#fca5a5' }}>
                    ⚠️ {a.maxStreak >= STREAK_THRESHOLD
                      ? `${a.maxStreak} consecutive late arrivals — pattern flag`
                      : `${a.lateCount} late arrivals this month — above threshold`}
                  </div>
                )}
                {a.lateArrivals.length > 0 && (
                  <div style={{ marginTop: 10 }}>
                    <div style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 }}>
                      Late dates
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {a.lateArrivals.map(l => (
                        <span key={l.date} style={{ fontSize: 11, fontFamily: 'DM Mono', background: 'rgba(239,68,68,0.1)',
                          border: '1px solid rgba(239,68,68,0.2)', borderRadius: 6, padding: '3px 8px', color: '#fca5a5' }}>
                          {fmtDate(l.date)} {l.checkIn || ''}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
        </div>
      )}

      {/* ══ LOG ══ */}
      {tab === 'log' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1 }}>
              Full Attendance Log ({allEntriesLog.filter(e => (filterUser === 'all' || e.user.id === filterUser) && (locationFilter === 'all' || normStatus(e.status) === locationFilter)).length} entries)
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <select className="select" value={filterUser} onChange={e => setFilterUser(e.target.value)} style={{ width: 160 }}>
                <option value="all">All Engineers</option>
                {(users || []).map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
              <select className="select" value={locationFilter} onChange={e => setLocationFilter(e.target.value)} style={{ width: 150 }}>
                <option value="all">All Locations</option>
                <option value="office">🏢 Office</option>
                <option value="wfh">🏠 WFH</option>
              </select>
              <button className="btn btn-secondary btn-sm" onClick={() => setShowExport(true)}>📥 Excel</button>
            </div>
          </div>
          <div className="card" style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Engineer</th><th>Date</th><th>Status</th>
                  <th>In</th><th>Out</th><th>Duration</th><th>Late</th>
                  <th>Late Reason</th><th>Device</th><th>Notes</th><th>Confirmed</th><th></th>
                </tr>
              </thead>
              <tbody>
                {allEntriesLog
                  .filter(e => (filterUser === 'all' || e.user.id === filterUser) && (locationFilter === 'all' || normStatus(e.status) === locationFilter))
                  .map(e => {
                    const ls = e.checkIn ? computeLateStatus(e.checkIn, { userId: e.user.id, date: e.date, rota }) : null;
                    return (
                      <tr key={e.id}>
                        <td>
                          <div style={{ display: 'flex', gap: 7, alignItems: 'center' }}>
                            <Avatar user={e.user} size={22} />
                            <span style={{ fontSize: 12, fontWeight: 600 }}>{e.user.name}</span>
                          </div>
                        </td>
                        <td style={{ fontFamily: 'DM Mono', fontSize: 11 }}>{fmtDate(e.date)}</td>
                        <td><StatusPill status={e.status} small /></td>
                        <td style={{ fontFamily: 'DM Mono', color: '#6ee7b7', fontSize: 12 }}>{e.checkIn || '—'}</td>
                        <td style={{ fontFamily: 'DM Mono', color: '#fcd34d', fontSize: 12 }}>{e.checkOut || '—'}</td>
                        <td style={{ fontFamily: 'DM Mono', color: '#a78bfa', fontSize: 12 }}>{fmtHours(e.checkIn, e.checkOut) || '—'}</td>
                        <td>
                          {ls && ls.status === 'late'
                            ? <span style={{ fontSize: 11, color: ls.color, fontFamily: 'DM Mono', fontWeight: 600 }}>{ls.label}</span>
                            : ls ? <span style={{ fontSize: 11, color: '#22c55e' }}>✓</span>
                            : <span style={{ color: 'var(--text-muted)' }}>—</span>}
                        </td>
                        <td style={{ maxWidth: 180 }}>
                          {e.lateReason ? (
                            <div style={{ fontSize: 11 }}>
                              <div style={{ color: 'var(--text-secondary)', marginBottom: 2 }}>{e.lateReason}</div>
                              {e.lateNotifiedManager ? (
                                e.managerConfirmedNotification
                                  ? <span style={{ color: '#34d399', fontSize: 10, fontWeight: 600 }}>✓ Notified &amp; confirmed</span>
                                  : <button className="btn btn-success btn-sm" style={{ marginTop: 3 }}
                                      onClick={() => confirmNotificationReceipt(e.user.id, e.id)}>
                                      ✓ Confirm
                                    </button>
                              ) : ls?.status === 'late' ? <span style={{ color: '#f59e0b', fontSize: 10, fontWeight: 600 }}>⚠ Not confirmed</span> : null}
                            </div>
                          ) : ls?.status === 'late' ? (
                            <span style={{ fontSize: 10, color: '#f59e0b' }}>⚠ No reason</span>
                          ) : <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>—</span>}
                        </td>
                        <td>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                            {e.device
                              ? <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-muted)' }}>
                                  <span style={{ fontSize: 10 }}>In</span> <DevicePill device={e.device} small />
                                </div>
                              : <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>—</span>}
                            {e.checkOutDevice && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-muted)' }}>
                                <span style={{ fontSize: 10 }}>Out</span> <DevicePill device={e.checkOutDevice} small />
                              </div>
                            )}
                          </div>
                        </td>
                        <td style={{ fontSize: 11, color: 'var(--text-muted)', maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {e.notes || '—'}
                        </td>
                        <td>
                          {e.confirmedByManager
                            ? <Tag label="✓" type="green" />
                            : <button className="btn btn-success btn-sm" onClick={() => confirmEntry(e.user.id, e.id)}>✓</button>}
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 4 }}>
                            <button className="btn btn-secondary btn-sm" onClick={() => openEditEntry(e.user.id, e)}>✏</button>
                            <button className="btn btn-danger btn-sm" onClick={() => deleteEntry(e.user.id, e.id)}>🗑</button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'issues' && (
        <TimeIssuesPanel users={engineers} isManager={isManager} driveToken={driveToken}
          lates={buildLates(engineers.map(u => u.id))} onApproveForgot={addApprovedForgotEntry} entriesFor={userEntries} />
      )}

      {/* ══ PER-ENGINEER TAB ══ */}
      {tab.startsWith('eng-') && (() => {
        const engUserId = tab.replace('eng-', '');
        const engUser   = (users || []).find(u => u.id === engUserId);
        if (!engUser) return null;
        const eEntries  = userEntries(engUserId);
        const eStats30  = getUserStats(engUserId, addDays(today, -29), today);
        const eStats90  = getUserStats(engUserId, addDays(today, -89), today);
        const todayEnt  = todayEntry(engUserId);
        const todayLs   = todayEnt?.checkIn
          ? computeLateStatus(todayEnt.checkIn, { userId: engUserId, date: today, rota }) : null;
        const lateUnconfirmed = eEntries.filter(e =>
          e.lateNotifiedManager && !e.managerConfirmedNotification);
        const missReason = eEntries.filter(e => {
          const ls = e.checkIn ? computeLateStatus(e.checkIn, { userId: engUserId, date: e.date, rota }) : null;
          return ls?.status === 'late' && !e.lateReason;
        });
        const pAlert = patternAlerts.find(a => a.user.id === engUserId);
        const engSubTabs = [
          { id: 'overview', label: '📊 Overview' },
          { id: 'history',  label: '📋 History' },
          { id: 'late',     label: `⏰ Late${eStats30.lateArrivals.length > 0 ? ` (${eStats30.lateArrivals.length})` : ''}` },
          { id: 'oncall',   label: '🌙 On-Call' },
        ];

        return (
          <div>
            {/* Engineer header */}
            <div className="card" style={{ marginBottom: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                <Avatar user={engUser} size={52} />
                <div>
                  <div style={{ fontSize: 19, fontWeight: 700 }}>{engUser.name}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', fontFamily: 'DM Mono' }}>{engUser.id}</div>
                  {todayEnt ? (
                    <div style={{ marginTop: 4, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <StatusPill status={todayEnt.status} small />
                      {todayEnt.checkIn && <span style={{ fontSize: 11, fontFamily: 'DM Mono', color: '#6ee7b7' }}>in {todayEnt.checkIn}</span>}
                      {todayEnt.checkOut && <span style={{ fontSize: 11, fontFamily: 'DM Mono', color: '#fcd34d' }}>out {todayEnt.checkOut}</span>}
                      {todayLs && <span style={{ fontSize: 11, color: todayLs.color, fontWeight: 600 }}>{todayLs.label}</span>}
                    </div>
                  ) : (
                    <div style={{ marginTop: 4, fontSize: 12, color: 'var(--text-muted)' }}>Not checked in today</div>
                  )}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn btn-secondary btn-sm" onClick={() => openNewLog(engUserId)}>+ Log Day</button>
                <button className="btn btn-secondary btn-sm" onClick={() => { setFilterUser(engUserId); setTab('log'); }}>📋 Full Log</button>
              </div>
            </div>

            {/* Attention banners */}
            {lateUnconfirmed.length > 0 && (
              <div style={{ marginBottom: 12, padding: '10px 14px', borderRadius: 10,
                background: 'rgba(245,158,11,0.1)', border: '1px solid rgba(245,158,11,0.35)',
                display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 18 }}>📩</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: '#fcd34d', marginBottom: 4 }}>
                    {lateUnconfirmed.length} notification{lateUnconfirmed.length !== 1 ? 's' : ''} awaiting your confirmation
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {lateUnconfirmed.map(e => (
                      <div key={e.id} style={{ display: 'flex', alignItems: 'center', gap: 8,
                        background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.3)',
                        borderRadius: 8, padding: '4px 10px', fontSize: 12 }}>
                        <span style={{ fontFamily: 'DM Mono', color: 'var(--text-muted)' }}>{fmtDate(e.date)}</span>
                        <span style={{ color: 'var(--text-secondary)', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.lateReason}</span>
                        <button className="btn btn-success btn-sm" onClick={() => confirmNotificationReceipt(engUserId, e.id)}>✓ Confirm</button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
            {missReason.length > 0 && (
              <div style={{ marginBottom: 12, padding: '10px 14px', borderRadius: 10,
                background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.3)',
                fontSize: 13, color: '#fca5a5' }}>
                ⚠ {missReason.length} late arrival{missReason.length !== 1 ? 's' : ''} with no reason logged — action required
              </div>
            )}
            {pAlert?.hasPattern && (
              <div style={{ marginBottom: 12, padding: '10px 14px', borderRadius: 10,
                background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.3)',
                fontSize: 13, color: '#fca5a5' }}>
                🚨 Late pattern flag: {pAlert.maxStreak >= STREAK_THRESHOLD
                  ? `${pAlert.maxStreak} consecutive late arrivals`
                  : `${pAlert.lateCount} late arrivals this month`}
              </div>
            )}

            {/* Sub-tabs */}
            <div style={{ display: 'flex', gap: 4, marginBottom: 16, flexWrap: 'wrap' }}>
              {engSubTabs.map(t => (
                <button key={t.id} className={`btn btn-sm ${engTab === t.id ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setEngTab(t.id)}>{t.label}</button>
              ))}
            </div>

            {/* ── Overview sub-tab ── */}
            {engTab === 'overview' && (
              <div>
                {/* KPI row */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 10, marginBottom: 20 }}>
                  {[
                    ['RTO (30d)',     `${eStats30.rtoCompliance}%`,  eStats30.rtoCompliance >= 80 ? '#22c55e' : eStats30.rtoCompliance < 60 ? '#ef4444' : '#f59e0b'],
                    ['Office (30d)',  eStats30.officeDays,            '#10b981'],
                    ['WFH (30d)',     eStats30.wfhDays,               '#60a5fa'],
                    ['Late (30d)',    eStats30.lateArrivals.length,   eStats30.lateArrivals.length > 0 ? '#ef4444' : '#22c55e'],
                    ['RTO (90d)',     `${eStats90.rtoCompliance}%`,  eStats90.rtoCompliance >= 80 ? '#22c55e' : eStats90.rtoCompliance < 60 ? '#ef4444' : '#f59e0b'],
                    ['Late streak',  eStats30.maxLateStreak,          eStats30.maxLateStreak >= STREAK_THRESHOLD ? '#ef4444' : '#22c55e'],
                  ].map(([label, val, color]) => (
                    <div key={label} style={{ padding: '14px 16px', borderRadius: 12, background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                      <div style={{ fontSize: 22, fontWeight: 700, color, fontFamily: 'DM Mono' }}>{val}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{label}</div>
                    </div>
                  ))}
                </div>

                {/* 4-week mini heat strip */}
                <div style={{ marginBottom: 20 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 10 }}>
                    Last 4 Weeks
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <table><thead><tr>
                      {heatWeeks.slice(-4).map(ws =>
                        getAllWeekdays(ws).map((d, di) => (
                          <th key={d} style={{ padding: '1px 1px', minWidth: 22, fontSize: 9, color: 'var(--text-muted)', textAlign: 'center' }}>
                            {di === 0 ? new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) : ''}
                          </th>
                        ))
                      )}
                    </tr></thead>
                    <tbody><tr>
                      {heatWeeks.slice(-4).map(ws =>
                        getAllWeekdays(ws).map(d => (
                          <td key={d} style={{ padding: '1px 1px' }}>
                            <HeatCell
                              entry={eEntries.find(e => e.date === d)}
                              bankHol={isBankHoliday(d, bh)}
                              holiday={isOnHoliday(d, engUserId, holidays)}
                              isToday={d === today}
                              isFuture={d > today}
                              lateCtx={{ userId: engUserId, date: d, rota }}
                            />
                          </td>
                        ))
                      )}
                    </tr></tbody>
                    </table>
                  </div>
                </div>

                {/* Late reasons needing attention */}
                {lateUnconfirmed.length > 0 && (
                  <div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 10 }}>
                      Pending Your Confirmation
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {lateUnconfirmed.map(e => (
                        <div key={e.id} style={{ padding: '10px 14px', borderRadius: 10,
                          background: 'rgba(245,158,11,0.08)', border: '1px solid rgba(245,158,11,0.25)',
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                          <div>
                            <div style={{ fontSize: 12, fontWeight: 600, color: '#fcd34d', marginBottom: 3 }}>
                              {fmtDate(e.date)} — {e.checkIn || '?'}
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{e.lateReason}</div>
                          </div>
                          <button className="btn btn-success btn-sm" onClick={() => confirmNotificationReceipt(engUserId, e.id)}>
                            ✓ Confirm received
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ── History sub-tab ── */}
            {engTab === 'history' && (
              <div className="card" style={{ overflowX: 'auto' }}>
                <table>
                  <thead>
                    <tr>
                      <th>Date</th><th>Status</th><th>In</th><th>Out</th><th>Duration</th>
                      <th>Late</th><th>Late Reason</th><th>Confirmed</th><th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...eEntries].sort((a, b) => (b.date || '').localeCompare(a.date || '')).map(e => {
                      const ls = e.checkIn ? computeLateStatus(e.checkIn, { userId: engUserId, date: e.date, rota }) : null;
                      return (
                        <tr key={e.id}>
                          <td style={{ fontFamily: 'DM Mono', fontSize: 11 }}>{fmtDate(e.date)}</td>
                          <td><StatusPill status={e.status} small /></td>
                          <td style={{ fontFamily: 'DM Mono', color: '#6ee7b7', fontSize: 12 }}>{e.checkIn || '—'}</td>
                          <td style={{ fontFamily: 'DM Mono', color: '#fcd34d', fontSize: 12 }}>{e.checkOut || '—'}</td>
                          <td style={{ fontFamily: 'DM Mono', color: '#a78bfa', fontSize: 12 }}>{fmtHours(e.checkIn, e.checkOut) || '—'}</td>
                          <td>
                            {ls?.status === 'late'
                              ? <span style={{ color: ls.color, fontFamily: 'DM Mono', fontSize: 11, fontWeight: 600 }}>{ls.label}</span>
                              : ls ? <span style={{ color: '#22c55e', fontSize: 11 }}>✓</span>
                              : <span style={{ color: 'var(--text-muted)' }}>—</span>}
                          </td>
                          <td style={{ maxWidth: 180 }}>
                            {e.lateReason ? (
                              <div style={{ fontSize: 11 }}>
                                <div style={{ color: 'var(--text-secondary)', marginBottom: 2 }}>{e.lateReason}</div>
                                {e.lateNotifiedManager ? (
                                  e.managerConfirmedNotification
                                    ? <span style={{ color: '#34d399', fontSize: 10, fontWeight: 600 }}>✓ Confirmed</span>
                                    : <button className="btn btn-success btn-sm" onClick={() => confirmNotificationReceipt(engUserId, e.id)}>✓ Confirm</button>
                                ) : <span style={{ color: '#f59e0b', fontSize: 10 }}>⚠ Not notified</span>}
                              </div>
                            ) : ls?.status === 'late'
                              ? <span style={{ fontSize: 10, color: '#f59e0b' }}>⚠ No reason</span>
                              : <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>—</span>}
                          </td>
                          <td>
                            {e.confirmedByManager
                              ? <Tag label="✓" type="green" />
                              : <button className="btn btn-success btn-sm" onClick={() => confirmEntry(engUserId, e.id)}>✓</button>}
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: 4 }}>
                              <button className="btn btn-secondary btn-sm" onClick={() => openEditEntry(engUserId, e)}>✏</button>
                              <button className="btn btn-danger btn-sm" onClick={() => deleteEntry(engUserId, e.id)}>🗑</button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {eEntries.length === 0 && (
                      <tr><td colSpan={9} style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}>No entries logged yet.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {/* ── Late sub-tab ── */}
            {engTab === 'late' && (
              <div>
                {eStats30.lateArrivals.length === 0 ? (
                  <div className="card" style={{ textAlign: 'center', padding: 48 }}>
                    <div style={{ fontSize: 36, marginBottom: 10 }}>✅</div>
                    <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>No late arrivals in last 30 days</div>
                    <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>This engineer is arriving on time</div>
                  </div>
                ) : (
                  <div>
                    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
                      {[
                        ['Late arrivals (30d)', eStats30.lateArrivals.length, '#ef4444'],
                        ['Longest streak', eStats30.maxLateStreak, eStats30.maxLateStreak >= STREAK_THRESHOLD ? '#ef4444' : '#f59e0b'],
                        ['Unconfirmed notifs', lateUnconfirmed.length, lateUnconfirmed.length > 0 ? '#f59e0b' : '#22c55e'],
                        ['Missing reasons', missReason.length, missReason.length > 0 ? '#ef4444' : '#22c55e'],
                      ].map(([label, val, color]) => (
                        <div key={label} style={{ flex: '1 1 140px', padding: '14px 16px', borderRadius: 12, background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                          <div style={{ fontSize: 22, fontWeight: 700, color, fontFamily: 'DM Mono' }}>{val}</div>
                          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{label}</div>
                        </div>
                      ))}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {eStats30.lateArrivals.sort((a, b) => (b.date || '').localeCompare(a.date || '')).map(l => {
                        const e = eEntries.find(e => e.date === l.date);
                        return (
                          <div key={l.date} style={{ padding: '12px 16px', borderRadius: 10, background: 'var(--bg-card)',
                            border: '1px solid var(--border)', borderLeft: `3px solid ${e?.lateReason ? (e.managerConfirmedNotification ? '#22c55e' : '#f59e0b') : '#ef4444'}` }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
                              <div>
                                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                                  {fmtDate(l.date)}
                                  <span style={{ fontFamily: 'DM Mono', fontSize: 12, color: '#ef4444', marginLeft: 10 }}>
                                    {e?.checkIn || '?'} — {computeLateStatus(e?.checkIn, { userId: engUserId, date: l.date, rota })?.label || ''}
                                  </span>
                                </div>
                                {e?.lateReason ? (
                                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 4 }}>
                                    📝 {e.lateReason}
                                  </div>
                                ) : (
                                  <div style={{ fontSize: 12, color: '#ef4444', marginBottom: 4 }}>⚠ No reason provided</div>
                                )}
                                {e?.lateNotifiedManager ? (
                                  e.managerConfirmedNotification
                                    ? <span style={{ fontSize: 11, color: '#34d399', fontWeight: 600 }}>✓ You confirmed receipt</span>
                                    : <span style={{ fontSize: 11, color: '#fcd34d' }}>📩 Engineer notified you — awaiting confirmation</span>
                                ) : (
                                  <span style={{ fontSize: 11, color: '#94a3b8' }}>Engineer did not confirm they notified you</span>
                                )}
                              </div>
                              {e?.lateNotifiedManager && !e.managerConfirmedNotification && (
                                <button className="btn btn-success btn-sm" onClick={() => confirmNotificationReceipt(engUserId, e.id)}>
                                  ✓ Confirm receipt
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ── On-call sub-tab ── */}
            {engTab === 'oncall' && (() => {
              const last8Weeks = Array.from({ length: 56 }, (_, i) => addDays(today, -55 + i));
              const onCallDates = last8Weeks.filter(d => ONCALL_OVERNIGHT_SHIFTS.includes((rota[engUserId] || {})[d] || 'off'));
              const onCallCount = onCallDates.length;
              return (
                <div>
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
                    {[
                      ['On-call shifts (8w)', onCallCount, '#818cf8'],
                      ['With grace benefit', onCallDates.filter(d => {
                        const nextDay = addDays(d, 1);
                        const entry   = eEntries.find(e => e.date === nextDay);
                        return entry && computeLateStatus(entry.checkIn, { userId: engUserId, date: nextDay, rota })?.graceLabel;
                      }).length, '#a78bfa'],
                    ].map(([label, val, color]) => (
                      <div key={label} style={{ flex: '1 1 160px', padding: '14px 16px', borderRadius: 12, background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                        <div style={{ fontSize: 22, fontWeight: 700, color, fontFamily: 'DM Mono' }}>{val}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{label}</div>
                      </div>
                    ))}
                    <div style={{ flex: '1 1 160px', padding: '14px 16px', borderRadius: 12, background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                      <div style={{ fontSize: 14, fontWeight: 700, color: '#818cf8', fontFamily: 'DM Mono' }}>
                        {engUserId === HEIDI_ONCALL_USER_ID ? '11:10' : '10:30'}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>Grace threshold (after on-call)</div>
                    </div>
                  </div>
                  {onCallDates.length === 0 ? (
                    <div className="card" style={{ textAlign: 'center', padding: 36, color: 'var(--text-muted)', fontSize: 13 }}>
                      No on-call shifts found in the last 8 weeks
                    </div>
                  ) : (
                    <div className="card" style={{ overflowX: 'auto' }}>
                      <table>
                        <thead>
                          <tr><th>On-Call Date</th><th>Shift</th><th>Next Day Check-in</th><th>Grace applied?</th></tr>
                        </thead>
                        <tbody>
                          {onCallDates.sort((a, b) => b.localeCompare(a)).map(d => {
                            const shift   = (rota[engUserId] || {})[d] || 'off';
                            const nextDay = addDays(d, 1);
                            const nEntry  = eEntries.find(e => e.date === nextDay);
                            const nLs     = nEntry?.checkIn ? computeLateStatus(nEntry.checkIn, { userId: engUserId, date: nextDay, rota }) : null;
                            return (
                              <tr key={d}>
                                <td style={{ fontFamily: 'DM Mono', fontSize: 12 }}>{fmtDate(d)}</td>
                                <td><span style={{ fontSize: 12, color: '#818cf8', fontWeight: 600 }}>🌙 {shift}</span></td>
                                <td style={{ fontFamily: 'DM Mono', color: '#6ee7b7', fontSize: 12 }}>
                                  {nEntry?.checkIn || <span style={{ color: 'var(--text-muted)' }}>—</span>}
                                </td>
                                <td>
                                  {nLs?.graceLabel
                                    ? <span style={{ fontSize: 11, color: '#a78bfa', fontWeight: 600 }}>✓ grace to {nLs.graceLabel}</span>
                                    : nEntry?.checkIn
                                    ? <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>On time, no grace needed</span>
                                    : <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>—</span>}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        );
      })()}

      {/* ── Log modal ── */}
      {logModal && renderLogModal()}

      {/* ── Late reason modal ── */}
      {lateReasonModal && (
        <Modal title="⏰ You're late — a quick note is required" onClose={() => {
          // Dismissing without confirming cancels the check-in entirely
          setPendingLateEntry(null);
          setLateReasonModal(false);
          setLateReasonForm({ reason: '', notified: false });
        }}>
          <div style={{ marginBottom: 14, padding: '10px 14px', background: 'rgba(239,68,68,0.08)',
            border: '1px solid rgba(239,68,68,0.25)', borderRadius: 8, fontSize: 13, color: '#fca5a5' }}>
            Your check-in time is <strong style={{ color: '#f87171' }}>after your expected start time</strong>
            {pendingLateEntry && (() => {
              const ls = computeLateStatus(pendingLateEntry.entry.checkIn, { userId: pendingLateEntry.uid, date: pendingLateEntry.entry.date, rota });
              return ls ? <> — <span style={{ fontFamily: 'DM Mono', fontWeight: 700 }}>{ls.label}</span></> : null;
            })()}.
            Please provide a brief reason and confirm you've let Meetul know.
          </div>

          <FormGroup label="Reason for late arrival">
            <textarea
              className="textarea"
              rows={3}
              placeholder="e.g. Train delay, appointment overran, traffic…"
              value={lateReasonForm.reason}
              onChange={e => setLateReasonForm(f => ({ ...f, reason: e.target.value }))}
              autoFocus
            />
          </FormGroup>

          <div style={{
            marginTop: 10, marginBottom: 16,
            padding: '12px 14px', borderRadius: 8,
            background: lateReasonForm.notified ? 'rgba(16,185,129,0.1)' : 'rgba(245,158,11,0.08)',
            border: `1px solid ${lateReasonForm.notified ? 'rgba(16,185,129,0.3)' : 'rgba(245,158,11,0.3)'}`,
            cursor: 'pointer',
            display: 'flex', alignItems: 'center', gap: 12,
          }} onClick={() => setLateReasonForm(f => ({ ...f, notified: !f.notified }))}>
            <div style={{
              width: 20, height: 20, borderRadius: 4, flexShrink: 0,
              background: lateReasonForm.notified ? '#10b981' : 'transparent',
              border: `2px solid ${lateReasonForm.notified ? '#10b981' : 'rgba(245,158,11,0.6)'}`,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 13, color: '#fff',
            }}>
              {lateReasonForm.notified ? '✓' : ''}
            </div>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: lateReasonForm.notified ? '#34d399' : '#fcd34d' }}>
                I have messaged or called Meetul (MBA47) to let them know
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                Required before you can submit — tap to confirm
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn btn-secondary" onClick={() => {
              setPendingLateEntry(null);
              setLateReasonModal(false);
              setLateReasonForm({ reason: '', notified: false });
            }}>Cancel</button>
            <button
              className="btn btn-primary"
              disabled={!lateReasonForm.reason.trim() || !lateReasonForm.notified}
              onClick={confirmLateReason}
            >
              Submit &amp; Check In
            </button>
          </div>
        </Modal>
      )}

      {/* ── Review Late Entry modal (manager only) ── */}
      {reviewModal && reviewEntry && (
        <Modal title={`🔍 Review Late Entry — ${reviewEntry.user.name}`} onClose={() => { setReviewModal(false); setReviewEntry(null); }} wide>
          {/* Entry summary */}
          <div style={{ marginBottom: 16, padding: '12px 16px', borderRadius: 10,
            background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', marginBottom: 10 }}>
              <div>
                <div style={{ fontSize: 9, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 }}>DATE</div>
                <div style={{ fontFamily: 'DM Mono', fontSize: 15, fontWeight: 700 }}>{fmtDate(reviewEntry.entry.date)}</div>
              </div>
              <div>
                <div style={{ fontSize: 9, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 }}>CHECK IN</div>
                <div style={{ fontFamily: 'DM Mono', fontSize: 15, fontWeight: 700, color: '#6ee7b7' }}>{reviewEntry.entry.checkIn || '—'}</div>
              </div>
              {reviewEntry.entry.checkOut && (
                <div>
                  <div style={{ fontSize: 9, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 }}>CHECK OUT</div>
                  <div style={{ fontFamily: 'DM Mono', fontSize: 15, fontWeight: 700, color: '#fcd34d' }}>{reviewEntry.entry.checkOut}</div>
                </div>
              )}
              {(() => {
                const ls = reviewEntry.entry.checkIn
                  ? computeLateStatus(reviewEntry.entry.checkIn, { userId: reviewEntry.uid, date: reviewEntry.entry.date, rota }) : null;
                return ls ? (
                  <div>
                    <div style={{ fontSize: 9, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 }}>LATE BY</div>
                    <div style={{ fontFamily: 'DM Mono', fontSize: 15, fontWeight: 700, color: '#ef4444' }}>{ls.label}</div>
                  </div>
                ) : null;
              })()}
            </div>
            {reviewEntry.entry.notes && (
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>📝 {reviewEntry.entry.notes}</div>
            )}
          </div>

          {/* Reason provided by engineer */}
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 }}>
              Reason Given by Engineer
            </div>
            {reviewEntry.entry.lateReason ? (
              <div style={{ padding: '12px 16px', borderRadius: 10, background: 'rgba(245,158,11,0.08)', border: '1px solid rgba(245,158,11,0.25)', fontSize: 13 }}>
                {reviewEntry.entry.lateReason}
              </div>
            ) : (
              <div style={{ padding: '12px 16px', borderRadius: 10, background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)', fontSize: 13, color: '#fca5a5' }}>
                ⚠ No reason provided
              </div>
            )}
          </div>

          {/* Approve / Reject reason */}
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 }}>
              Reason Decision
            </div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
              {[
                { val: true,  label: '✓ Accept reason',  active: '#22c55e', activeBg: 'rgba(34,197,94,0.15)',  activeBorder: 'rgba(34,197,94,0.4)' },
                { val: false, label: '✗ Reject reason',  active: '#ef4444', activeBg: 'rgba(239,68,68,0.15)', activeBorder: 'rgba(239,68,68,0.4)' },
                { val: null,  label: '— Pending',         active: '#94a3b8', activeBg: 'rgba(148,163,184,0.1)', activeBorder: 'rgba(148,163,184,0.3)' },
              ].map(({ val, label, active, activeBg, activeBorder }) => {
                const isChosen = reviewForm.approvedReason === val;
                return (
                  <button key={String(val)} onClick={() => setReviewForm(f => ({ ...f, approvedReason: val }))}
                    style={{ flex: 1, padding: '10px 12px', borderRadius: 10, border: `2px solid ${isChosen ? activeBorder : 'var(--border)'}`,
                      background: isChosen ? activeBg : 'transparent', color: isChosen ? active : 'var(--text-secondary)',
                      fontWeight: 700, fontSize: 13, cursor: 'pointer', transition: 'all 0.15s' }}>
                    {label}
                  </button>
                );
              })}
            </div>
            {reviewForm.approvedReason === false && (
              <FormGroup label="Rejection note (optional — shown to engineer)">
                <textarea className="textarea" rows={2} placeholder="e.g. Please bring supporting documentation…"
                  value={reviewForm.rejectedNote}
                  onChange={e => setReviewForm(f => ({ ...f, rejectedNote: e.target.value }))} />
              </FormGroup>
            )}
          </div>

          {/* Notification confirmation */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 }}>
              Did {reviewEntry.user.name.split(' ')[0]} contact you?
            </div>
            <div style={{ padding: '12px 14px', borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)', fontSize: 12, marginBottom: 10 }}>
              Engineer stated: {reviewEntry.entry.lateNotifiedManager
                ? <span style={{ color: '#34d399', fontWeight: 700 }}>✓ Yes, they confirmed contact</span>
                : <span style={{ color: '#f59e0b', fontWeight: 700 }}>✗ Did not tick confirmation</span>}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              {[
                { val: true,  label: '✓ Yes, they contacted me',  active: '#22c55e', activeBg: 'rgba(34,197,94,0.12)',  activeBorder: 'rgba(34,197,94,0.4)' },
                { val: false, label: '✗ They did NOT contact me', active: '#ef4444', activeBg: 'rgba(239,68,68,0.12)', activeBorder: 'rgba(239,68,68,0.4)' },
                { val: null,  label: '— Not reviewed yet',         active: '#94a3b8', activeBg: 'rgba(148,163,184,0.1)', activeBorder: 'rgba(148,163,184,0.3)' },
              ].map(({ val, label, active, activeBg, activeBorder }) => {
                const isChosen = reviewForm.confirmedNotif === val;
                return (
                  <button key={String(val)} onClick={() => setReviewForm(f => ({ ...f, confirmedNotif: val }))}
                    style={{ flex: 1, padding: '10px 12px', borderRadius: 10, border: `2px solid ${isChosen ? activeBorder : 'var(--border)'}`,
                      background: isChosen ? activeBg : 'transparent', color: isChosen ? active : 'var(--text-secondary)',
                      fontWeight: 700, fontSize: 12, cursor: 'pointer', transition: 'all 0.15s' }}>
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Manager private note */}
          <FormGroup label="Your private note (not visible to engineer)">
            <textarea className="textarea" rows={2} placeholder="Internal notes, actions taken…"
              value={reviewForm.managerNote}
              onChange={e => setReviewForm(f => ({ ...f, managerNote: e.target.value }))} />
          </FormGroup>

          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
            <button className="btn btn-secondary" onClick={() => { setReviewModal(false); setReviewEntry(null); }}>Cancel</button>
            <button className="btn btn-primary" onClick={saveReview}>Save Review</button>
          </div>
        </Modal>
      )}

      {/* ── Export modal ── */}
      {showExport && (
        <Modal title="📥 Export Attendance to Excel" onClose={() => setShowExport(false)}>
          <FormGroup label="Engineer">
            <select className="select" value={exportUser} onChange={e => setExportUser(e.target.value)} style={{ width: '100%', marginBottom: 12 }}>
              <option value="all">All Engineers (one sheet each)</option>
              {(users || []).map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </FormGroup>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 14 }}>
            <FormGroup label="From">
              <input className="input" type="date" value={exportFrom} onChange={e => setExportFrom(e.target.value)} />
            </FormGroup>
            <FormGroup label="To">
              <input className="input" type="date" value={exportTo} onChange={e => setExportTo(e.target.value)} />
            </FormGroup>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 18 }}>
            {[
              ['This week',     () => { const ws = getWeekStart(today); setExportFrom(ws); setExportTo(addDays(ws, 4)); }],
              ['This month',    () => { const [y,m] = today.slice(0,7).split('-'); setExportFrom(`${y}-${m}-01`); setExportTo(new Date(y, m, 0).toISOString().slice(0, 10)); }],
              ['Last 30 days',  () => { setExportFrom(addDays(today, -29)); setExportTo(today); }],
              ['All time',      () => { setExportFrom(''); setExportTo(''); }],
            ].map(([l, fn]) => (
              <button key={l} className="btn btn-secondary btn-sm" onClick={fn}>{l}</button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn btn-secondary" onClick={() => setShowExport(false)}>Cancel</button>
            <button className="btn btn-primary" disabled={exporting} onClick={async () => {
              setExporting(true);
              const scopedUsers = exportUser === 'all' ? (users || []) : (users || []).filter(u => u.id === exportUser);
              await exportAttendanceExcel(scopedUsers, timekeeping || {}, bankHolidays || [], holidays || [], exportFrom, exportTo, rota);
              setExporting(false);
              setShowExport(false);
            }}>
              {exporting ? '⏳ Exporting…' : '📥 Download Excel'}
            </button>
          </div>
        </Modal>
      )}

      {/* ── Check-in Types modal (manager only) ── */}
      {showAddStatus && (
        <Modal title="⚙ Check-in Types" onClose={() => setShowAddStatus(false)} wide>
          {/* Core types — read only */}
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 }}>Core Types (always available)</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {CORE_STATUSES.map(s => (
                <div key={s.value} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px',
                  background: s.bg, border: `1px solid ${s.border}`, borderRadius: 8 }}>
                  <span>{s.icon}</span>
                  <span style={{ fontSize: 12, fontWeight: 600, color: s.color }}>{s.label}</span>
                  <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>· locked</span>
                </div>
              ))}
            </div>
          </div>

          {/* Custom types */}
          {(extraStatuses || []).length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 }}>Custom Types</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {(extraStatuses || []).map((s, i) => (
                  <div key={s.value} style={{ display: 'flex', alignItems: 'center', gap: 10,
                    padding: '8px 12px', background: s.bg || 'rgba(255,255,255,0.04)',
                    border: `1px solid ${s.border || 'rgba(255,255,255,0.1)'}`, borderRadius: 8 }}>
                    <span style={{ fontSize: 18 }}>{s.icon}</span>
                    <span style={{ fontSize: 13, fontWeight: 600, color: s.color, flex: 1 }}>{s.label}</span>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'DM Mono' }}>{s.value}</span>
                    <button className="btn btn-danger btn-sm" onClick={() => {
                      const next = (extraStatuses || []).filter((_, j) => j !== i);
                      setExtraStatuses && setExtraStatuses(next);
                    }}>🗑 Remove</button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Add new custom type */}
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 10 }}>Add Custom Type</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr auto auto', gap: 10, alignItems: 'flex-end' }}>
              <FormGroup label="Label">
                <input className="input" placeholder="e.g. Client Site" value={newStatusForm.label}
                  onChange={e => setNewStatusForm(f => ({ ...f, label: e.target.value }))} />
              </FormGroup>
              <FormGroup label="Icon">
                <input className="input" style={{ width: 60, textAlign: 'center', fontSize: 18 }}
                  placeholder="📌" maxLength={2} value={newStatusForm.icon}
                  onChange={e => setNewStatusForm(f => ({ ...f, icon: e.target.value }))} />
              </FormGroup>
              <FormGroup label="Colour">
                <input type="color" style={{ width: 60, height: 38, borderRadius: 6, border: '1px solid var(--border)', background: 'none', cursor: 'pointer', padding: 2 }}
                  value={newStatusForm.color}
                  onChange={e => setNewStatusForm(f => ({ ...f, color: e.target.value }))} />
              </FormGroup>
            </div>
            <div style={{ marginTop: 10, display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary" onClick={() => setShowAddStatus(false)}>Close</button>
              <button className="btn btn-primary"
                disabled={!newStatusForm.label.trim()}
                onClick={() => {
                  if (!newStatusForm.label.trim()) return;
                  const slug = newStatusForm.label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
                  const newEntry = {
                    value:  slug,
                    label:  newStatusForm.label.trim(),
                    icon:   newStatusForm.icon || '📌',
                    color:  newStatusForm.color,
                    bg:     `${newStatusForm.color}20`,
                    border: `${newStatusForm.color}50`,
                    core:   false,
                  };
                  setExtraStatuses && setExtraStatuses([...(extraStatuses || []), newEntry]);
                  setNewStatusForm({ label: '', icon: '📌', color: '#60a5fa' });
                }}>
                + Add Type
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
