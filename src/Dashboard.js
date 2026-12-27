// src/Dashboard.js
// CloudOps Rota — Manager Dashboard (automated)
//
// Everything on this page is calculated from the live app data and refreshes itself every
// minute, so it can be left open on a screen. New in this version:
//   • Auto-written daily briefing (what needs doing, in priority order)
//   • Today board: who is on shift / on leave (holiday or TOIL) / checked in / missing check-in
//   • KPI tiles with change vs the previous 7 days
//   • Incident intelligence: 30-day trend, open incident age, average resolution time,
//     repeat alerts (auto-grouped), load by engineer
//   • Next 7 days on-call timeline and 14-day coverage heat strip
//   • Upgrade-day countdown/readiness, Global OnCall rotation, load balance / burnout risk
//
// Props (all from App.js). `timekeeping` is new — App.js passes it:
//   <Dashboard {...props} timekeeping={timekeeping} />

import React, { useState, useEffect } from 'react';

// ── Constants ────────────────────────────────────────────────────────────────
const SHIFT_COLORS = {
  daily:       { bg: '#1e40af', label: 'Daily Shift',     text: '#bfdbfe' },
  evening:     { bg: '#166534', label: 'Weekday On-Call', text: '#bbf7d0' },
  weekend:     { bg: '#854d0e', label: 'Weekend On-Call', text: '#fef08a' },
  upgrade:     { bg: '#991b1b', label: 'Upgrade Day',     text: '#fecaca' },
  holiday:     { bg: '#92400e', label: 'Holiday',         text: '#fde68a' },
  bankholiday: { bg: '#7f1d1d', label: 'Bank Holiday',    text: '#fca5a5' },
};
const TOIL_ACCRUAL_RATE = 1.0;
const GLOBAL_ONCALL_START_DASH = '2026-12-07'; // Monday of W50 2026
const BURNOUT_STREAK_THRESHOLD = 4;
const CHECKIN_DUE_HOUR = 10; // after this time, a missing check-in is flagged
const REFRESH_MS = 60000;

// ── Small UI pieces ──────────────────────────────────────────────────────────
function Avatar({ user, size = 32 }) {
  return (
    <div style={{
      width: size, height: size, borderRadius: size > 40 ? 12 : 8,
      background: user?.color || '#1d4ed8', display: 'flex', alignItems: 'center',
      justifyContent: 'center', fontSize: size > 40 ? 14 : 11,
      fontWeight: 700, color: '#fff', flexShrink: 0, letterSpacing: 0.5,
    }}>{user?.avatar || '?'}</div>
  );
}
function Tag({ label, type = 'blue' }) { return <span className={`tag tag-${type}`}>{label}</span>; }
function PageHeader({ title, sub, actions }) {
  return (
    <div className="page-header">
      <div className="flex-between">
        <div>
          <div className="page-title">{title}</div>
          {sub && <div className="page-sub">{sub}</div>}
        </div>
        {actions && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>{actions}</div>}
      </div>
    </div>
  );
}
function Kpi({ label, value, sub, accent, icon, delta, goodWhenDown }) {
  let dEl = null;
  if (typeof delta === 'number' && delta !== 0) {
    const up = delta > 0;
    const good = goodWhenDown ? !up : up;
    dEl = <span style={{ fontSize: 11, fontWeight: 700, color: good ? '#10b981' : '#ef4444', marginLeft: 8 }}>{up ? '▲' : '▼'} {Math.abs(delta)}</span>;
  }
  return (
    <div className="stat-card">
      <div className="stat-accent" style={{ background: accent }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className="stat-label">{label}</div>
        {icon && <span style={{ fontSize: 20 }}>{icon}</span>}
      </div>
      <div className="stat-value">{value}{dEl}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

// ── Date helpers (local calendar dates; toISOString is UTC and slips a day around midnight) ──
const localISO = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (ds, n) => { const d = new Date(ds + 'T12:00:00'); d.setDate(d.getDate() + n); return localISO(d); };
const isWeekday = ds => { const g = new Date(ds + 'T12:00:00').getDay(); return g >= 1 && g <= 5; };
const fmtDay = ds => new Date(ds + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
function daysUntil(dateStr) {
  if (!dateStr) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date();
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(t.getFullYear(), t.getMonth(), t.getDate())) / 86400000);
}
function countdownInfo(dateStr) {
  const n = daysUntil(dateStr);
  if (n === null) return null;
  if (n === 0) return { n, tag: 'D-Day',   color: '#10b981' };
  if (n < 0)   return { n, tag: `D+${-n}`, color: '#9ca3af' };
  const color = n <= 3 ? '#ef4444' : n <= 7 ? '#f59e0b' : '#38bdf8';
  return { n, tag: `D-${n}`, color };
}
function isoWeekNum(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dow = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dow);
  const jan1 = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil((((d - jan1) / 86400000) + 1) / 7);
}
function weekMonday(date) {
  const d = new Date(date);
  const dow = d.getDay() || 7;
  d.setDate(d.getDate() - (dow - 1));
  return d;
}
function getGlobalOnCallTeamByDate(dateStr) {
  const startMs = new Date(GLOBAL_ONCALL_START_DASH + 'T00:00:00').getTime();
  const weekMs = weekMonday(new Date(dateStr + 'T12:00:00')).getTime();
  if (weekMs < startMs) return null;
  return Math.round((weekMs - startMs) / (7 * 86400000)) % 2 === 0 ? 'uk' : 'france';
}

// ── Data helpers ─────────────────────────────────────────────────────────────
function calcTOILBalance(timesheetEntries, toilEntries, userId) {
  const workedOC = (timesheetEntries || []).reduce((a, e) => a + (e.worked_wd || 0) + (e.worked_we || 0), 0);
  const autoToil = workedOC * TOIL_ACCRUAL_RATE;
  const safe = Array.isArray(toilEntries) ? toilEntries : Object.values(toilEntries || {});
  const manualAccrued = safe.filter(t => t.userId === userId && t.type === 'Accrued').reduce((a, t) => a + t.hours, 0);
  const used = safe.filter(t => t.userId === userId && t.type === 'Used').reduce((a, t) => a + t.hours, 0);
  return { balance: autoToil + manualAccrued - used };
}
const notRejected = x => !x.status || !['rejected', 'denied', 'declined', 'cancelled', 'pending'].includes(String(x.status).toLowerCase());
// 'Holiday' | 'TOIL' | null — approved leave covering this user on this date
function leaveOn(userId, ds, holidays, toil) {
  const h = (holidays || []).find(x => x.userId === userId && notRejected(x) &&
    (x.start || x.startDate) <= ds && ds <= (x.end || x.endDate || x.start || x.startDate));
  if (h) return h.type && h.type !== 'Annual Leave' ? h.type : 'Holiday';
  const list = Array.isArray(toil) ? toil : Object.values(toil || {});
  if (list.some(t => t.userId === userId && t.type === 'Used' && t.date === ds && notRejected(t))) return 'TOIL';
  return null;
}
const incDate = i => (i.date || '').slice(0, 10);
const normTitle = t => String(t || '')
  .replace(/^(.*?::\s*)+/, '').replace(/^(disaster|high|low)\s+alert\s+/i, '')
  .replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 70) || 'Untitled';
const hoursSince = iso => { const t = Date.parse(iso); return Number.isNaN(t) ? null : (Date.now() - t) / 3600000; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ── Dashboard ────────────────────────────────────────────────────────────────
export default function Dashboard({ users = [], rota = {}, holidays = [], incidents = [], timesheets = {}, swapRequests = [], absences = [], toil = [], upgrades = [], timekeeping = {} }) {
  const [, setTick] = useState(0);
  const [updatedAt, setUpdatedAt] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => { setTick(n => n + 1); setUpdatedAt(new Date()); }, REFRESH_MS);
    return () => clearInterval(t);
  }, []);

  const now = new Date();
  const today = localISO(now);
  const hourNow = now.getHours() + now.getMinutes() / 60;
  const nameOf = id => users.find(u => u.id === id)?.name || id;
  const firstName = id => (nameOf(id) || '').split(' ')[0];
  const engineers = users.filter(u => u.id !== 'MBA47' && u.role !== 'Manager');
  const working = (u, ds) => rota[u.id]?.[ds] && rota[u.id][ds] !== 'off';

  // ── Today board ────────────────────────────────────────────────────────────
  const board = users.map(u => {
    const leave = leaveOn(u.id, today, holidays, toil);
    const shift = rota[u.id]?.[today];
    const tkToday = (timekeeping?.[u.id] || []).find(e => e.date === today);
    const isEng = engineers.some(e => e.id === u.id);
    const expected = isEng && !leave && isWeekday(today) && shift === 'daily';
    let status = 'off';
    if (leave) status = 'leave';
    else if (tkToday?.checkOut) status = 'out';
    else if (tkToday?.checkIn) status = 'in';
    else if (expected) status = hourNow >= CHECKIN_DUE_HOUR ? 'missing' : 'due';
    else if (shift && shift !== 'off') status = 'shift';
    return { user: u, leave, shift, tk: tkToday, status, expected };
  });
  const onShiftToday = board.filter(b => b.shift && b.shift !== 'off' && !b.leave);
  const onLeaveToday = board.filter(b => b.leave);
  const missingCheckIn = board.filter(b => b.status === 'missing');
  const hasTk = timekeeping && Object.keys(timekeeping).length > 0;

  // ── Incidents ──────────────────────────────────────────────────────────────
  const d7 = addDays(today, -6), d14 = addDays(today, -13), d30 = addDays(today, -29);
  const inc7 = incidents.filter(i => incDate(i) >= d7 && incDate(i) <= today);
  const incPrev7 = incidents.filter(i => incDate(i) >= d14 && incDate(i) < d7);
  const inc30 = incidents.filter(i => incDate(i) >= d30 && incDate(i) <= today);
  const openInc = incidents.filter(i => i.status === 'Investigating');
  const disasters7 = inc7.filter(i => i.severity === 'Disaster').length;
  const disastersPrev7 = incPrev7.filter(i => i.severity === 'Disaster').length;
  const resolved30 = inc30.filter(i => i.status === 'Resolved' && Number(i.hours) > 0);
  const avgResolveH = resolved30.length ? resolved30.reduce((a, i) => a + Number(i.hours), 0) / resolved30.length : null;
  const incHours30 = inc30.reduce((a, i) => a + (Number(i.hours) || 0), 0);
  const daily30 = Array.from({ length: 30 }, (_, k) => {
    const ds = addDays(today, k - 29);
    const list = inc30.filter(i => incDate(i) === ds);
    return { ds, total: list.length, disaster: list.filter(i => i.severity === 'Disaster').length };
  });
  const maxDaily = Math.max(...daily30.map(d => d.total), 1);
  const repeat = (() => {
    const m = {};
    inc30.forEach(i => { const k = normTitle(i.title || i.alert_name); (m[k] = m[k] || { key: k, count: 0, hours: 0 }); m[k].count++; m[k].hours += Number(i.hours) || 0; });
    return Object.values(m).filter(x => x.count >= 2).sort((a, b) => b.count - a.count).slice(0, 6);
  })();
  const byEng30 = engineers.map(u => ({ u, n: inc30.filter(i => i.assigned_to === u.id).length, h: inc30.filter(i => i.assigned_to === u.id).reduce((a, i) => a + (Number(i.hours) || 0), 0) }))
    .sort((a, b) => b.n - a.n);
  const maxEngInc = Math.max(...byEng30.map(x => x.n), 1);
  const oldestOpen = openInc.map(i => ({ i, h: hoursSince(i.startTime || (incDate(i) ? incDate(i) + 'T00:00' : '')) }))
    .filter(x => x.h !== null).sort((a, b) => b.h - a.h)[0];

  // ── Approvals, cover, upgrades ─────────────────────────────────────────────
  const pendingSwaps = (swapRequests || []).filter(s => s.status === 'pending');
  const pendingHols = (holidays || []).filter(h => String(h.status || '').toLowerCase() === 'pending');
  const next14 = Array.from({ length: 14 }, (_, i) => addDays(today, i));
  const coverage14 = next14.map(ds => ({
    date: ds,
    covering: users.filter(u => working(u, ds) && !leaveOn(u.id, ds, holidays, toil)).length,
    upgrade: (upgrades || []).some(up => up.date === ds),
  }));
  const coverageRisk = coverage14.filter(d => d.covering <= 1);
  const nextUps = (upgrades || []).filter(u => u.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.startTime || '').localeCompare(b.startTime || ''));
  const nextUp = nextUps[0];
  const pendingUpgradeTimes = (upgrades || []).flatMap(u => (u.engineerTimes || []).filter(e => !e.approved)).length;
  const unstaffedUpgrades = nextUps.filter(u => daysUntil(u.date) <= 14 && (u.attendees || []).length === 0);
  const preDone = nextUp ? (nextUp.preSteps || []).filter(s => s.done).length : 0;
  const stDone = nextUp ? (nextUp.steps || []).filter(s => s.done).length : 0;
  const totalSteps = nextUp ? (nextUp.preSteps || []).length + (nextUp.steps || []).length : 0;
  const readiness = totalSteps > 0 ? Math.round(((preDone + stDone) / totalSteps) * 100) : null;

  // ── Load / burnout ─────────────────────────────────────────────────────────
  const ocByUser = users.map(u => {
    const sheets = timesheets[u.id] || [];
    const wd = sheets.reduce((a, b) => a + (b.weekday_oncall || 0), 0);
    const we = sheets.reduce((a, b) => a + (b.weekend_oncall || 0), 0);
    return { name: u.name.split(' ')[0], wd, we, total: wd + we, user: u };
  });
  const totalOC = ocByUser.reduce((a, u) => a + u.total, 0);
  const maxOC = Math.max(...ocByUser.map(u => u.total), 1);
  const teamAvgOC = totalOC / Math.max(ocByUser.length, 1);
  const overloaded = ocByUser.filter(u => teamAvgOC > 0 && u.total > teamAvgOC * 1.3);
  const streakOf = id => {
    let s = 0;
    for (let d = today; rota[id]?.[d] && rota[id][d] !== 'off'; d = addDays(d, -1)) s++;
    for (let d = addDays(today, 1); rota[id]?.[d] && rota[id][d] !== 'off'; d = addDays(d, 1)) s++;
    return s;
  };
  const burnoutRisk = users.map(u => ({ user: u, streak: streakOf(u.id) })).filter(x => x.streak >= BURNOUT_STREAK_THRESHOLD);

  const upcomingHols = (holidays || []).filter(h => (h.end || h.start) >= today && notRejected(h))
    .sort((a, b) => (a.start || '').localeCompare(b.start || '')).slice(0, 5);
  const globalToday = getGlobalOnCallTeamByDate(today);
  const globalWeeks = (() => {
    const startMs = new Date(GLOBAL_ONCALL_START_DASH + 'T00:00:00').getTime();
    const mon0 = weekMonday(new Date(today + 'T12:00:00'));
    const rows = [];
    for (let w = 0; w < 8 && rows.length < 4; w++) {
      const mon = new Date(mon0); mon.setDate(mon0.getDate() + w * 7);
      if (mon.getTime() < startMs) continue;
      const team = Math.round((mon.getTime() - startMs) / (7 * 86400000)) % 2 === 0 ? 'uk' : 'france';
      rows.push({ monStr: localISO(mon), weekNum: isoWeekNum(mon), team, isCurrent: w === 0 });
    }
    return rows;
  })();

  // ── Automated briefing ─────────────────────────────────────────────────────
  const brief = [];
  if (openInc.length > 0) {
    const worst = openInc.some(i => i.severity === 'Disaster');
    const age = oldestOpen ? ` Oldest has been open ${oldestOpen.h >= 48 ? Math.round(oldestOpen.h / 24) + ' days' : Math.round(oldestOpen.h) + 'h'}.` : '';
    brief.push({ level: worst ? 'bad' : 'warn', icon: '🚨', text: `${plural(openInc.length, 'incident')} still open${worst ? ' (includes a Disaster)' : ''}.${age}` });
  } else brief.push({ level: 'ok', icon: '✅', text: 'No open incidents.' });
  if (missingCheckIn.length > 0)
    brief.push({ level: 'bad', icon: '⏰', text: `No check-in yet from ${missingCheckIn.map(b => firstName(b.user.id)).join(', ')} (due by ${CHECKIN_DUE_HOUR}:00).` });
  if (onShiftToday.length > 0)
    brief.push({ level: 'info', icon: '🟢', text: `On shift today: ${onShiftToday.map(b => `${firstName(b.user.id)} (${(SHIFT_COLORS[b.shift]?.label || b.shift).replace(' Shift', '').replace(' On-Call', ' OC')})`).join(', ')}.` });
  else brief.push({ level: 'warn', icon: '⚠️', text: 'Nobody is rostered on shift today.' });
  if (onLeaveToday.length > 0)
    brief.push({ level: 'info', icon: '🌴', text: `Away today: ${onLeaveToday.map(b => `${firstName(b.user.id)} (${b.leave})`).join(', ')}.` });
  const pend = pendingSwaps.length + pendingUpgradeTimes + pendingHols.length;
  if (pend > 0) brief.push({ level: 'warn', icon: '📝', text: `Waiting on you: ${[pendingSwaps.length && plural(pendingSwaps.length, 'swap request'), pendingHols.length && plural(pendingHols.length, 'leave request'), pendingUpgradeTimes && plural(pendingUpgradeTimes, 'upgrade time')].filter(Boolean).join(', ')}.` });
  if (coverageRisk.length > 0) {
    const z = coverageRisk.filter(d => d.covering === 0).length;
    brief.push({ level: z ? 'bad' : 'warn', icon: '🗓', text: `${plural(coverageRisk.length, 'day')} in the next 14 with ${z ? `no cover (${z}) or ` : ''}single cover — first is ${fmtDay(coverageRisk[0].date)}.` });
  }
  if (nextUp) {
    const c = countdownInfo(nextUp.date);
    brief.push({ level: c.n <= 3 && (readiness === null || readiness < 100) ? 'warn' : 'info', icon: '⬆', text: `Next upgrade: ${nextUp.name} ${c.n === 0 ? 'is TODAY' : `in ${plural(c.n, 'day')}`}${readiness !== null ? `, ${readiness}% ready` : ''}${(nextUp.attendees || []).length === 0 ? ', nobody assigned yet' : ''}.` });
  }
  const dInc = inc7.length - incPrev7.length;
  brief.push({ level: dInc > 2 ? 'warn' : 'info', icon: '📈', text: `${plural(inc7.length, 'incident')} in the last 7 days (${dInc === 0 ? 'same as' : dInc > 0 ? `${dInc} more than` : `${-dInc} fewer than`} the 7 before)${avgResolveH !== null ? `; average resolution ${avgResolveH.toFixed(1)}h over 30 days` : ''}.` });
  if (repeat[0]) brief.push({ level: 'warn', icon: '🔁', text: `Most repeated alert (30 days): “${repeat[0].key}” — ${repeat[0].count} times. Worth a permanent fix.` });
  if (overloaded.length > 0) brief.push({ level: 'warn', icon: '⚖️', text: `${overloaded.map(u => u.name).join(', ')} carrying well above the team average on-call load.` });
  if (burnoutRisk.length > 0) brief.push({ level: 'warn', icon: '🔥', text: `${burnoutRisk.map(x => firstName(x.user.id)).join(', ')} on a ${BURNOUT_STREAK_THRESHOLD}+ day unbroken on-call stretch.` });
  const lvlColor = { bad: '#f87171', warn: '#fbbf24', ok: '#34d399', info: 'var(--text-secondary)' };
  const attention = brief.filter(b => b.level === 'bad' || b.level === 'warn').length;

  // ── Next 7 days timeline ───────────────────────────────────────────────────
  const days7 = Array.from({ length: 7 }, (_, i) => addDays(today, i));

  const statusChip = b => {
    const map = {
      in:      ['✅ Checked in ' + (b.tk?.checkIn || ''), '#10b981'],
      out:     ['🏁 Done ' + (b.tk?.checkOut || ''), '#38bdf8'],
      missing: ['❌ No check-in', '#ef4444'],
      due:     ['⏳ Not due yet', '#f59e0b'],
      leave:   ['🌴 ' + b.leave, '#a78bfa'],
      shift:   ['On shift', '#9ca3af'],
      off:     ['Off', '#6b7280'],
    };
    const [t, c] = map[b.status] || map.off;
    return <span style={{ fontSize: 11, fontWeight: 700, color: c }}>{t}</span>;
  };

  return (
    <div>
      <PageHeader
        title="Manager Dashboard"
        sub={`Cloud Run Operations · ${now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`}
        actions={<span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'DM Mono, monospace' }}>
          <span className="dot-live" style={{ display: 'inline-block', marginRight: 6 }} />
          Live · updated {updatedAt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
        </span>}
      />

      {/* ── Briefing ───────────────────────────────────────────────────── */}
      <div className="card mb-16" style={attention > 0
        ? { border: '1px solid rgba(245,158,11,0.35)', background: 'rgba(245,158,11,0.05)' }
        : { border: '1px solid rgba(16,185,129,0.3)', background: 'rgba(16,185,129,0.05)' }}>
        <div className="card-title" style={{ color: attention > 0 ? '#fcd34d' : '#6ee7b7' }}>
          🧭 Today's Briefing {attention > 0 ? `· ${attention} thing${attention !== 1 ? 's' : ''} to look at` : '· all clear'}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {brief.map((b, i) => (
            <div key={i} style={{ fontSize: 13, color: lvlColor[b.level], display: 'flex', gap: 8 }}>
              <span>{b.icon}</span><span>{b.text}</span>
            </div>
          ))}
        </div>
      </div>

      {/* ── KPIs ───────────────────────────────────────────────────────── */}
      <div className="mb-16" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
        <Kpi label="On Shift Today" value={onShiftToday.length} sub={onLeaveToday.length ? `${onLeaveToday.length} away` : 'everyone available'} accent="#10b981" icon="🟢" />
        <Kpi label="Open Incidents" value={openInc.length} sub={`${incidents.filter(i => i.status === 'Resolved').length} resolved all-time`} accent="#ef4444" icon="🚨" />
        <Kpi label="Incidents · 7d" value={inc7.length} delta={dInc} goodWhenDown sub="vs previous 7 days" accent="#f59e0b" icon="📈" />
        <Kpi label="Disasters · 7d" value={disasters7} delta={disasters7 - disastersPrev7} goodWhenDown sub="vs previous 7 days" accent="#ef4444" icon="🔴" />
        <Kpi label="Avg Resolution" value={avgResolveH !== null ? avgResolveH.toFixed(1) + 'h' : '—'} sub={`${incHours30.toFixed(0)}h incident time · 30d`} accent="#38bdf8" icon="⏱" />
        <Kpi label="Approvals Waiting" value={pend} sub="swaps, leave, upgrade times" accent="#818cf8" icon="📝" />
        <Kpi label="Check-ins Missing" value={hasTk ? missingCheckIn.length : '—'} sub={hasTk ? `due by ${CHECKIN_DUE_HOUR}:00` : 'Time Keeping not loaded'} accent="#f59e0b" icon="⏰" />
        <Kpi label="Cover Risk · 14d" value={coverageRisk.length} sub="days with 0–1 people" accent="#ef4444" icon="🗓" />
      </div>

      {/* ── Today board + Upgrade countdown ─────────────────────────────── */}
      <div className="grid-2 mb-16" style={{ alignItems: 'stretch' }}>
        <div className="card">
          <div className="card-title">👥 Today — Who's Where</div>
          {board.map(b => {
            const col = b.shift && b.shift !== 'off' ? (SHIFT_COLORS[b.shift] || SHIFT_COLORS.daily) : null;
            return (
              <div className="row-item" key={b.user.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Avatar user={b.user} size={26} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="name-sm">{b.user.name}</div>
                  <div className="muted-xs">{b.leave ? b.leave : col ? (hasTk && b.user.id !== 'MBA47' ? col.label : 'Rostered') : 'No shift'}</div>
                </div>
                {hasTk && b.user.id !== 'MBA47' ? statusChip(b) : (col && !b.leave ? <span style={{ background: col.bg + '33', color: col.text, padding: '2px 8px', borderRadius: 6, fontSize: 11, fontWeight: 600 }}>{col.label}</span> : null)}
              </div>
            );
          })}
        </div>

        <div className="card" style={(() => { const c = nextUp ? countdownInfo(nextUp.date) : null; return c ? { border: `1px solid ${c.color}55`, background: c.color + '10' } : {}; })()}>
          <div className="card-title">⬆ Upgrade Day Countdown</div>
          {!nextUp ? <p className="muted-sm">No upcoming upgrade days scheduled</p> : (() => {
            const c = countdownInfo(nextUp.date);
            return (
              <>
                <div style={{ display: 'flex', gap: 20, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ textAlign: 'center', minWidth: 110 }}>
                    <div style={{ fontSize: c.n === 0 ? 36 : 56, lineHeight: 1.05, fontWeight: 800, color: c.color, fontFamily: 'DM Mono, monospace' }}>{c.n === 0 ? 'D-Day' : c.n}</div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: c.color }}>{c.n === 0 ? 'happening today' : c.n === 1 ? 'day to go' : 'days to go'}</div>
                  </div>
                  <div style={{ flex: 1, minWidth: 160 }}>
                    <div style={{ fontSize: 15, fontWeight: 700, color: '#fecaca', marginBottom: 4 }}>{nextUp.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'DM Mono', lineHeight: 1.7 }}>
                      📅 {fmtDay(nextUp.date)}{nextUp.startTime && <><br />🕐 Start {nextUp.startTime}</>}
                      <br />👥 {(nextUp.attendees || []).length === 0 ? <span style={{ color: '#f59e0b' }}>No engineers assigned yet</span> : `${(nextUp.attendees || []).map(a => firstName(a.userId || a.id || a)).join(', ')}`}
                    </div>
                  </div>
                </div>
                {readiness !== null && (
                  <div style={{ marginTop: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--text-muted)', marginBottom: 3 }}>
                      <span style={{ fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5 }}>Readiness · {preDone + stDone}/{totalSteps} steps</span>
                      <span style={{ fontFamily: 'DM Mono', fontWeight: 700, color: readiness === 100 ? '#10b981' : readiness >= 50 ? '#f59e0b' : '#ef4444' }}>{readiness}%</span>
                    </div>
                    <div style={{ height: 6, background: 'var(--bg-card2)', borderRadius: 3, overflow: 'hidden' }}>
                      <div style={{ height: '100%', width: `${readiness}%`, background: readiness === 100 ? '#10b981' : readiness >= 50 ? '#f59e0b' : '#ef4444' }} />
                    </div>
                  </div>
                )}
                {nextUps.length > 1 && (
                  <div style={{ borderTop: '1px solid var(--border)', marginTop: 12, paddingTop: 8 }}>
                    {nextUps.slice(1, 4).map(u => { const lc = countdownInfo(u.date); return (
                      <div key={u.id || u.date} className="flex-between row-item" style={{ fontSize: 12 }}>
                        <span>{u.name} <span className="muted-xs">· {u.date}</span></span>
                        <span style={{ color: lc.color, fontFamily: 'DM Mono', fontWeight: 700 }}>{lc.tag}</span>
                      </div>); })}
                  </div>
                )}
              </>
            );
          })()}
        </div>
      </div>

      {/* ── Next 7 days timeline ─────────────────────────────────────────── */}
      <div className="card mb-16">
        <div className="card-title">🗓 Next 7 Days</div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ minWidth: 620, fontSize: 12 }}>
            <thead><tr><th>Engineer</th>{days7.map(d => <th key={d} style={{ textAlign: 'center', fontWeight: d === today ? 800 : 500 }}>{fmtDay(d)}</th>)}</tr></thead>
            <tbody>
              {users.map(u => (
                <tr key={u.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>{u.name.split(' ')[0]}</td>
                  {days7.map(d => {
                    const lv = leaveOn(u.id, d, holidays, toil);
                    const s = rota[u.id]?.[d];
                    const col = s && s !== 'off' ? SHIFT_COLORS[s] : null;
                    return (
                      <td key={d} style={{ textAlign: 'center', padding: 3 }}>
                        {lv ? <span style={{ fontSize: 10, color: '#a78bfa' }}>🌴 {lv}</span>
                          : col ? <span style={{ background: col.bg + '44', color: col.text, padding: '2px 6px', borderRadius: 4, fontSize: 10, fontWeight: 600 }}>{(col.label || '').split(' ')[0]}</span>
                          : <span style={{ color: 'var(--text-muted)', fontSize: 10 }}>—</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr>
                <td style={{ fontWeight: 700 }}>Cover</td>
                {coverage14.slice(0, 7).map(d => {
                  const c = d.covering === 0 ? '#ef4444' : d.covering === 1 ? '#f59e0b' : '#10b981';
                  return <td key={d.date} style={{ textAlign: 'center', fontFamily: 'DM Mono', fontWeight: 800, color: c }}>{d.covering}{d.upgrade ? ' ⬆' : ''}</td>;
                })}
              </tr>
            </tbody>
          </table>
        </div>
        {coverageRisk.length > 0 && (
          <div style={{ marginTop: 10, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {coverageRisk.map(d => <Tag key={d.date} label={`${fmtDay(d.date)} · ${d.covering === 0 ? 'zero' : 'single'} cover`} type={d.covering === 0 ? 'red' : 'amber'} />)}
          </div>
        )}
      </div>

      {/* ── Incident intelligence ────────────────────────────────────────── */}
      <div className="grid-2 mb-16">
        <div className="card">
          <div className="card-title">📈 Incidents — Last 30 Days</div>
          <div style={{ display: 'flex', gap: 2, alignItems: 'flex-end', height: 90 }}>
            {daily30.map(d => (
              <div key={d.ds} title={`${fmtDay(d.ds)}: ${d.total} incident${d.total !== 1 ? 's' : ''}${d.disaster ? ` (${d.disaster} disaster)` : ''}`}
                style={{ flex: 1, height: `${(d.total / maxDaily) * 100}%`, minHeight: d.total ? 3 : 1, background: d.total === 0 ? 'rgba(255,255,255,0.08)' : d.disaster > 0 ? '#ef4444' : '#f59e0b', borderRadius: 2 }} />
            ))}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--text-muted)', marginTop: 4 }}>
            <span>{fmtDay(daily30[0].ds)}</span><span>{inc30.length} total · {inc30.filter(i => i.severity === 'Disaster').length} disaster</span><span>today</span>
          </div>
        </div>

        <div className="card">
          <div className="card-title">🔁 Repeat Alerts — 30 Days</div>
          {repeat.length === 0 ? <p className="muted-sm">No alert has fired more than once 🎉</p> : repeat.map(r => (
            <div key={r.key} className="row-item" style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 12 }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.key}>{r.key}</span>
              <span style={{ fontFamily: 'DM Mono', color: '#fbbf24', whiteSpace: 'nowrap' }}>×{r.count}{r.hours ? ` · ${r.hours.toFixed(1)}h` : ''}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="grid-2 mb-16">
        <div className="card">
          <div className="card-title">🚨 Open Incidents</div>
          {openInc.length === 0 && <p className="muted-sm">No active incidents 🎉</p>}
          {openInc.map(i => {
            const sev = i.severity === 'Disaster' ? '#ef4444' : '#f59e0b';
            const h = hoursSince(i.startTime || (incDate(i) ? incDate(i) + 'T00:00' : ''));
            return (
              <div key={i.id} className="row-item" style={{ display: 'flex', gap: 8 }}>
                <div style={{ width: 8, height: 8, borderRadius: '50%', background: sev, flexShrink: 0, marginTop: 5 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="name-sm" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.title || i.alert_name}</div>
                  <div className="muted-xs">{i.severity} · {i.date} · {nameOf(i.assigned_to)}{h !== null ? ` · open ${h >= 48 ? Math.round(h / 24) + 'd' : Math.round(h) + 'h'}` : ''}</div>
                </div>
                <Tag label={i.severity} type={i.severity === 'Disaster' ? 'red' : 'amber'} />
              </div>
            );
          })}
        </div>

        <div className="card">
          <div className="card-title">🧑‍💻 Incidents by Engineer — 30 Days</div>
          {byEng30.map(x => (
            <div key={x.u.id} style={{ marginBottom: 9 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><Avatar user={x.u} size={18} /><span style={{ fontSize: 12 }}>{x.u.name.split(' ')[0]}</span></div>
                <span style={{ fontSize: 11, fontFamily: 'DM Mono', color: 'var(--text-muted)' }}><strong style={{ color: '#fcd34d' }}>{x.n}</strong> · {x.h.toFixed(1)}h</span>
              </div>
              <div style={{ height: 8, background: 'var(--bg-card2)', borderRadius: 4, overflow: 'hidden' }}>
                <div style={{ width: `${(x.n / maxEngInc) * 100}%`, height: '100%', background: '#f59e0b' }} />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Global OnCall + Load ─────────────────────────────────────────── */}
      {globalWeeks.length > 0 && (
        <div className="card mb-16">
          <div className="card-title">🌍 Global OnCall Rotation</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {globalWeeks.map(({ monStr, weekNum, team, isCurrent }) => {
              const uk = team === 'uk';
              return (
                <div key={monStr} style={{ flex: '1 1 140px', background: isCurrent ? (uk ? 'rgba(29,78,216,0.22)' : 'rgba(14,116,144,0.22)') : 'rgba(255,255,255,0.04)', border: `1px solid ${isCurrent ? (uk ? 'rgba(96,165,250,0.5)' : 'rgba(34,211,238,0.5)') : 'rgba(255,255,255,0.08)'}`, borderRadius: 8, padding: '10px 12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <span style={{ fontSize: 11, fontFamily: 'DM Mono', color: 'var(--text-muted)', fontWeight: 700 }}>W{weekNum}</span>
                    {isCurrent && <span style={{ fontSize: 9, background: uk ? '#1d4ed8' : '#0e7490', color: '#fff', padding: '1px 6px', borderRadius: 4, fontWeight: 700 }}>THIS WEEK</span>}
                  </div>
                  <div style={{ fontSize: 20 }}>{uk ? '🇬🇧' : '🇫🇷'}</div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: uk ? '#93c5fd' : '#67e8f9' }}>{uk ? 'UK' : 'France'} Global OnCall</div>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'DM Mono', marginTop: 2 }}>{new Date(monStr + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</div>
                </div>
              );
            })}
          </div>
          {globalToday && <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border)', fontSize: 12, color: 'var(--text-muted)' }}>This week: <strong style={{ color: globalToday === 'uk' ? '#93c5fd' : '#67e8f9' }}>{globalToday === 'uk' ? '🇬🇧 UK Team' : '🇫🇷 France Team'}</strong> is covering Global OnCall</div>}
        </div>
      )}

      <div className="grid-2 mb-16">
        <div className="card">
          <div className="card-title">📊 On-Call Hours per Engineer</div>
          {ocByUser.map(u => (
            <div key={u.user.id} style={{ marginBottom: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><Avatar user={u.user} size={18} /><span style={{ fontSize: 12 }}>{u.name}</span></div>
                <span style={{ fontSize: 11, fontFamily: 'DM Mono', color: 'var(--text-muted)' }}>{u.wd}h WD + {u.we}h WE = <strong style={{ color: '#6ee7b7' }}>{u.total}h</strong></span>
              </div>
              <div style={{ height: 10, background: 'var(--bg-card2)', borderRadius: 5, overflow: 'hidden', display: 'flex' }}>
                <div style={{ width: `${(u.wd / maxOC) * 100}%`, background: '#166534' }} />
                <div style={{ width: `${(u.we / maxOC) * 100}%`, background: '#854d0e' }} />
              </div>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 12, marginTop: 8, fontSize: 11, color: 'var(--text-muted)' }}>
            <span><span style={{ background: '#166534', display: 'inline-block', width: 10, height: 10, borderRadius: 2, marginRight: 4 }} />Weekday</span>
            <span><span style={{ background: '#854d0e', display: 'inline-block', width: 10, height: 10, borderRadius: 2, marginRight: 4 }} />Weekend</span>
          </div>
        </div>

        <div className="card">
          <div className="card-title">⚖️ Load Balance &amp; Burnout Risk</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 10 }}>Team average: <strong style={{ color: '#6ee7b7' }}>{teamAvgOC.toFixed(1)}h</strong> on-call per person</div>
          {overloaded.length === 0 && burnoutRisk.length === 0 ? <p className="muted-sm">✅ Load looks balanced, no long unbroken stretches</p> : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {overloaded.map(u => (
                <div key={u.user.id} className="flex-between row-item">
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Avatar user={u.user} size={20} /><span style={{ fontSize: 12 }}>{u.name}</span></div>
                  <span style={{ fontSize: 11, fontFamily: 'DM Mono', color: '#f59e0b' }}>{u.total}h ({Math.round((u.total / Math.max(teamAvgOC, 1) - 1) * 100)}% above avg)</span>
                </div>
              ))}
              {burnoutRisk.map(x => (
                <div key={x.user.id} className="flex-between row-item">
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Avatar user={x.user} size={20} /><span style={{ fontSize: 12 }}>{x.user.name}</span></div>
                  <Tag label={`${x.streak}d streak`} type="red" />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ── Holidays + swaps ─────────────────────────────────────────────── */}
      <div className="grid-2 mb-16">
        <div className="card">
          <div className="card-title">🌴 Upcoming Leave</div>
          {upcomingHols.length === 0 && <p className="muted-sm">No upcoming leave</p>}
          {upcomingHols.map(h => {
            const u = users.find(x => x.id === h.userId);
            const s = h.start || h.startDate, e = h.end || h.endDate || s;
            const days = Math.round((new Date(e) - new Date(s)) / 86400000) + 1;
            return (
              <div key={h.id || s + h.userId} className="flex-between row-item">
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <Avatar user={u || { avatar: '?', color: '#475569' }} size={22} />
                  <div><div className="name-sm">{u?.name || h.userId}</div><div className="muted-xs">{s} → {e} ({days}d)</div></div>
                </div>
                <Tag label={h.type || 'Annual Leave'} type="amber" />
              </div>
            );
          })}
        </div>

        <div className="card">
          <div className="card-title">🔁 Pending Swap Requests</div>
          {pendingSwaps.length === 0 && <p className="muted-sm">No pending swaps</p>}
          {pendingSwaps.slice(0, 5).map(s => (
            <div key={s.id} className="row-item" style={{ display: 'flex', justifyContent: 'space-between' }}>
              <div><div className="name-sm">{nameOf(s.requesterId)} ↔ {nameOf(s.targetId)}</div><div className="muted-xs">{s.reqDate} ↔ {s.tgtDate}</div></div>
              <Tag label="Pending" type="amber" />
            </div>
          ))}
        </div>
      </div>

      {/* ── Engineer overview ────────────────────────────────────────────── */}
      <div className="card mb-16">
        <div className="card-title">👥 Engineer Overview</div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ minWidth: 920 }}>
            <thead>
              <tr><th>Engineer</th><th>Role</th><th>Today</th><th>OC Hours</th><th>Open Inc.</th><th>Resolved</th><th>Incident Hrs</th><th>Holidays Used</th><th>TOIL Bal</th></tr>
            </thead>
            <tbody>
              {users.map(u => {
                const sheets = timesheets[u.id] || [];
                const oc = sheets.reduce((a, b) => a + (b.weekday_oncall || 0) + (b.weekend_oncall || 0), 0);
                const live = new Set((incidents || []).map(i => i.id));
                const incHrs = sheets.filter(e => e.week && e.week.startsWith('INC') && (/^\d{4}-\d{2}-\d{2}$/.test(e.week.slice(4).trim()) || live.has(e.week.slice(4).trim())))
                  .reduce((a, e) => a + (((e.worked_wd || 0) + (e.worked_we || 0)) > 0 ? (e.worked_wd || 0) + (e.worked_we || 0) : (e.weekday_oncall || 0) + (e.weekend_oncall || 0)), 0);
                const userInc = incidents.filter(i => i.assigned_to === u.id);
                const holDays = (holidays || []).filter(h => h.userId === u.id && h.type === 'Annual Leave' && notRejected(h))
                  .reduce((a, h) => a + Math.round((new Date(h.end) - new Date(h.start)) / 86400000) + 1, 0);
                const bal = calcTOILBalance(sheets, toil || [], u.id).balance;
                const b = board.find(x => x.user.id === u.id);
                const col = b?.shift && b.shift !== 'off' ? SHIFT_COLORS[b.shift] : null;
                return (
                  <tr key={u.id}>
                    <td><div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Avatar user={u} size={24} /><div><div style={{ fontSize: 12, fontWeight: 500 }}>{u.name}</div><div style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'DM Mono' }}>{u.id}</div></div></div></td>
                    <td><Tag label={u.role || 'Engineer'} type={u.role === 'Manager' ? 'amber' : 'blue'} /></td>
                    <td>{b?.leave ? <span style={{ fontSize: 11, color: '#a78bfa' }}>🌴 {b.leave}</span> : col ? <span style={{ background: col.bg + '33', color: col.text, padding: '2px 8px', borderRadius: 4, fontSize: 11, fontWeight: 600 }}>{col.label}</span> : <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Off</span>}</td>
                    <td style={{ fontFamily: 'DM Mono', fontSize: 12, color: '#6ee7b7' }}>{oc}h</td>
                    <td style={{ fontFamily: 'DM Mono', fontSize: 12, color: userInc.some(i => i.status === 'Investigating') ? '#ef4444' : 'var(--text-muted)' }}>{userInc.filter(i => i.status === 'Investigating').length}</td>
                    <td style={{ fontFamily: 'DM Mono', fontSize: 12, color: '#10b981' }}>{userInc.filter(i => i.status === 'Resolved').length}</td>
                    <td style={{ fontFamily: 'DM Mono', fontSize: 12, color: incHrs > 0 ? '#f59e0b' : 'var(--text-muted)' }}>{incHrs > 0 ? `${incHrs}h` : '—'}</td>
                    <td style={{ fontFamily: 'DM Mono', fontSize: 12 }}>{holDays}/25d</td>
                    <td style={{ fontFamily: 'DM Mono', fontSize: 12, color: bal > 0 ? '#38bdf8' : '#fca5a5' }}>{bal}h</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
