// src/incidentPay.js
// CloudOps Rota — the ONE place that turns incidents into payroll hours.
// Used by Incidents.js (keeps timesheets in step as incidents change) and by Payroll.js
// (the "Check OnCall calc" button / auto-sync), so the two can never disagree again.
//
// Rules
//  • Only time inside the OnCall window counts: Mon–Fri 18:00→09:00, all day Sat/Sun and
//    weekday bank holidays. Standard hours (Mon–Fri 09:00–18:00) are Daily work, not paid.
//  • Every call-out pays a minimum of 1 hour.
//  • Incidents that START inside an hour that is already being paid belong to the same
//    call-out: paid time runs from the earliest start to the latest finish, rounded UP to
//    the next whole hour.   22:15–22:30, 22:30–22:50, 22:45–23:30 → 75 min → 2h.
//  • An incident that starts after that paid time has ended is a new call-out (min 1h).
//  • Co-responders are paid the same as the assignee. Daily incidents are not paid.
//  • Incidents without usable times use their logged hours, rounded up, minimum 1h
//    (the largest one per person per day — never summed).

const MINS_PER_DAY = 1440;

// 'YYYY-MM-DD[T ]HH:MM' → absolute minutes (timezone-free). null if unparseable.
export function absMins(str) {
  if (!str) return null;
  const m = String(str).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) / 60000;
}
export const fmtAbs = v => new Date(v * 60000).toISOString().slice(11, 16);

function onCallSegments(fromAbs, toAbs, bhSet) {
  const segs = [];
  const firstDay = Math.floor(fromAbs / MINS_PER_DAY) - 1;
  const lastDay  = Math.floor(toAbs   / MINS_PER_DAY) + 1;
  for (let d = firstDay; d <= lastDay; d++) {
    const base = d * MINS_PER_DAY;
    const dt   = new Date(base * 60000);
    const dow  = dt.getUTCDay();
    const ds   = dt.toISOString().slice(0, 10);
    if (dow === 0 || dow === 6 || (bhSet && bhSet.has(ds))) segs.push([base, base + MINS_PER_DAY]);
    else { segs.push([base, base + 9 * 60]); segs.push([base + 18 * 60, base + MINS_PER_DAY]); }
  }
  return segs;
}
export function clipToOnCall([start, end], bhSet) {
  const out = [];
  onCallSegments(start, end, bhSet).forEach(([a, b]) => {
    const x = Math.max(start, a), y = Math.min(end, b);
    if (y > x) out.push([x, y]);
  });
  return out;
}

const paidMins = (st, en) => Math.max(60, Math.ceil((en - st) / 60) * 60);

// intervals: [[start,end],...] → { minutes, clusters:[{start,end,paid}] }
export function clusterCallouts(intervals) {
  if (!intervals.length) return { minutes: 0, clusters: [] };
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const clusters = [];
  let cStart = sorted[0][0], cEnd = sorted[0][1];
  for (let i = 1; i < sorted.length; i++) {
    const [st, en] = sorted[i];
    if (st < cStart + paidMins(cStart, cEnd)) cEnd = Math.max(cEnd, en);       // same call-out
    else { clusters.push({ start: cStart, end: cEnd, paid: paidMins(cStart, cEnd) }); cStart = st; cEnd = en; }
  }
  clusters.push({ start: cStart, end: cEnd, paid: paidMins(cStart, cEnd) });
  return { minutes: clusters.reduce((a, c) => a + c.paid, 0), clusters };
}

function incPieces(inc, bhSet) {
  const hrs = Number(inc.hours) || 0;
  let s = absMins(inc.startTime);
  if (s === null) {
    const m = String(inc.startTime || '').match(/^(\d{2}):(\d{2})/);
    const base = absMins(inc.date);
    if (!m || base === null) return null;
    s = base + (+m[1]) * 60 + (+m[2]);
  }
  let e = absMins(inc.endTime);
  if (e === null || e <= s) { if (hrs <= 0) return null; e = s + hrs * 60; }
  return clipToOnCall([s, e], bhSet);
}

// incidents → { wanted: { uid: [timesheet rows] }, detail: [ per person-day breakdown ] }
export function buildIncidentRows(incidents, bhSet) {
  const list = Array.isArray(incidents) ? incidents : [];
  const raw = {};
  list.forEach(inc => {
    if (inc.isDaily) return;
    const hrs = Number(inc.hours) || 0;
    if (hrs <= 0 || !inc.date) return;
    const pieces = incPieces(inc, bhSet);
    const people = [inc.assigned_to, ...((Array.isArray(inc.co_responders) ? inc.co_responders : []).filter(u => u && u !== inc.assigned_to))].filter(Boolean);
    people.forEach(uid => { ((raw[uid] ||= {})[inc.date] ||= []).push({ hrs, pieces, inc }); });
  });
  const wanted = {}, detail = [];
  Object.entries(raw).forEach(([uid, byDate]) => {
    Object.entries(byDate).forEach(([date, entries]) => {
      const timed = entries.filter(e => e.pieces !== null);
      const untimed = entries.filter(e => e.pieces === null);
      const { minutes, clusters } = clusterCallouts(timed.flatMap(e => e.pieces));
      const untimedHrs = untimed.length ? Math.max(1, Math.ceil(Math.max(...untimed.map(e => e.hrs)))) : 0;
      const hours = Math.round(Math.max(minutes / 60, untimedHrs) * 100) / 100;
      detail.push({
        uid, date, hours, clusters, untimedHrs,
        incidents: entries.map(e => ({ id: e.inc.id, title: e.inc.title || e.inc.alert_name || '', start: e.inc.startTime, end: e.inc.endTime, logged: e.hrs, inWindow: e.pieces === null ? null : e.pieces.length > 0 })),
      });
      if (hours <= 0) return;
      const dow = new Date(date + 'T12:00:00').getDay();
      const isWeekend = dow === 0 || dow === 6;
      (wanted[uid] ||= []).push({ week: `INC ${date}`, date, worked_wd: isWeekend ? 0 : hours, worked_we: isWeekend ? hours : 0 });
    });
  });
  detail.sort((a, b) => b.date.localeCompare(a.date) || a.uid.localeCompare(b.uid));
  return { wanted, detail };
}

// Replace every "INC …" row in the timesheets with the wanted rows. Returns `prev` untouched when nothing changed.
export function applyIncidentRows(prev, wanted) {
  const ts = prev && typeof prev === 'object' ? prev : {};
  let changed = false;
  const next = { ...ts };
  new Set([...Object.keys(wanted), ...Object.keys(ts)]).forEach(uid => {
    const existing = Array.isArray(ts[uid]) ? ts[uid] : [];
    const merged = [...existing.filter(e => !(e.week || '').startsWith('INC ')), ...(wanted[uid] || [])];
    if (JSON.stringify(existing) !== JSON.stringify(merged)) { next[uid] = merged; changed = true; }
  });
  return changed ? next : prev;
}

// What the timesheets currently hold vs what the rules produce — for the "Check" report.
export function diffIncidentRows(timesheets, wanted) {
  const cur = {};
  Object.entries(timesheets || {}).forEach(([uid, rows]) => (rows || []).forEach(e => {
    if ((e.week || '').startsWith('INC ')) cur[`${uid}|${e.date || e.week.slice(4)}`] = (e.worked_wd || 0) + (e.worked_we || 0) + (((e.worked_wd || 0) + (e.worked_we || 0)) > 0 ? 0 : (e.weekday_oncall || 0) + (e.weekend_oncall || 0));
  }));
  const want = {};
  Object.entries(wanted).forEach(([uid, rows]) => rows.forEach(r => { want[`${uid}|${r.date}`] = r.worked_wd + r.worked_we; }));
  const out = [];
  new Set([...Object.keys(cur), ...Object.keys(want)]).forEach(k => {
    const [uid, date] = k.split('|'); const o = cur[k] || 0, n = want[k] || 0;
    if (Math.abs(o - n) > 0.001) out.push({ uid, date, was: o, now: n });
  });
  return out.sort((a, b) => b.date.localeCompare(a.date));
}
