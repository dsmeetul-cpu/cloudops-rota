// src/Payroll.js
// CloudOps Rota — Payroll component (extracted from App.js)
// Manager-only payroll calculations, Excel export, cycle management

import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { UK_BANK_HOLIDAYS } from './utils/defaults';
import { buildIncidentRows, applyIncidentRows, diffIncidentRows, fmtAbs } from './incidentPay';
// ── Built-in schedule defaults (no import needed — avoids circular dep) ─────
const _SCH_V1 = { id:'v1', wdHoursPerNight:12, weFriHrs:5, weSatHrs:24, weSunHrs:24, weMonHrs:7, weTotal:60, dailyEnd:'07:00', bhMonHrs:31, bhFriHrs:17, bhMidweekHrs:22 };
const _SCH_V2 = { id:'v2', wdHoursPerNight:15, weFriHrs:6, weSatHrs:24, weSunHrs:24, weMonHrs:9, weTotal:63, dailyEnd:'09:00', bhMonHrs:33, bhFriHrs:15, bhMidweekHrs:24 };

// ── Schedule cutover ──────────────────────────────────────────────────────────
const SCHEDULE_CUTOVER = '2026-08-24';

export function scheduleFor(dateStr, appSettings) {
  const schedules = appSettings?.schedules;
  if (schedules?.length) {
    const sorted = [...schedules].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
    let active = sorted[0];
    for (const s of sorted) { if (dateStr >= s.effectiveFrom) active = s; }
    return active;
  }
  return dateStr >= SCHEDULE_CUTOVER ? _SCH_V2 : _SCH_V1;
}

// ── On-call pay constants (read from settings at runtime) ─────────────────────
const ONCALL_STANDBY_RATE      = 5;    // £/hr flat (pay code 1164) — overridden by settings
const ONCALL_WORKED_MULTIPLIER = 1.5;  // 1.5× hourly (pay code 2011)
const TOIL_ACCRUAL_RATE        = 1.0;  // 1:1 per UK WTR

// ── Drive helpers (self-contained copies — no App.js dependency) ──────────────
const APP_FOLDER_NAME = 'CloudOps-Rota';
let _appFolderIdCache = null;
const _fileIdCache = {};

async function getAppFolderId(token) {
  if (_appFolderIdCache) return _appFolderIdCache;
  const q = encodeURIComponent(`name='${APP_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const resp = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${token}` } }
  ).then(r => r.json());
  if (resp.files && resp.files.length > 0) { _appFolderIdCache = resp.files[0].id; return _appFolderIdCache; }
  return null;
}
async function driveFindFile(token, name, parentId) {
  const pid = parentId || await getAppFolderId(token);
  const cacheKey = `${pid}/${name}`;
  if (_fileIdCache[cacheKey]) return { id: _fileIdCache[cacheKey], name };
  const q = pid
    ? encodeURIComponent(`name='${name}' and '${pid}' in parents and trashed=false`)
    : encodeURIComponent(`name='${name}' and trashed=false`);
  const resp = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json());
  const file = resp.files && resp.files.length > 0 ? resp.files[0] : null;
  if (file) _fileIdCache[cacheKey] = file.id;
  return file;
}
async function driveGetOrCreateSubfolder(token, folderName) {
  const parentId = await getAppFolderId(token);
  const q = parentId
    ? encodeURIComponent(`name='${folderName}' and mimeType='application/vnd.google-apps.folder' and '${parentId}' in parents and trashed=false`)
    : encodeURIComponent(`name='${folderName}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const searchResp = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json());
  if (searchResp.files && searchResp.files.length > 0) return searchResp.files[0].id;
  const body = { name: folderName, mimeType: 'application/vnd.google-apps.folder' };
  if (parentId) body.parents = [parentId];
  const createResp = await fetch('https://www.googleapis.com/drive/v3/files', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(r => r.json());
  return createResp.id;
}
async function driveReadJson(token, fileId) {
  return fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&_t=${Date.now()}`,
    { headers: { Authorization: `Bearer ${token}`, 'Cache-Control': 'no-cache' } }).then(r => r.json());
}
async function driveWriteJson(token, name, data, parentId) {
  const body = JSON.stringify(data);
  const pid  = parentId || await getAppFolderId(token);
  const cacheKey = `${pid}/${name}`;
  let fileId = _fileIdCache[cacheKey] || null;
  if (!fileId) { const existing = await driveFindFile(token, name, pid); fileId = existing?.id || null; }
  if (fileId) {
    const result = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`,
      { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body }).then(r => r.json());
    if (result.error) { delete _fileIdCache[cacheKey]; fileId = null; }
    else { _fileIdCache[cacheKey] = result.id || fileId; return result; }
  }
  const meta = { name, mimeType: 'application/json', ...(pid ? { parents: [pid] } : {}) };
  const created = await fetch('https://www.googleapis.com/drive/v3/files',
    { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(meta) }).then(r => r.json());
  if (created.id) _fileIdCache[cacheKey] = created.id;
  return fetch(`https://www.googleapis.com/upload/drive/v3/files/${created.id}?uploadType=media`,
    { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body }).then(r => r.json());
}
async function driveDeleteFile(token, fileId) {
  return fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`,
    { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
}
async function driveUploadBlob(token, name, blob, parentId) {
  const pid = parentId || await getAppFolderId(token);
  const existing = await driveFindFile(token, name, pid);
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(existing ? { name } : { name, parents: pid ? [pid] : [] })], { type: 'application/json' }));
  form.append('file', blob);
  const url = existing
    ? `https://www.googleapis.com/upload/drive/v3/files/${existing.id}?uploadType=multipart`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
  return fetch(url, { method: existing ? 'PATCH' : 'POST', headers: { Authorization: `Bearer ${token}` }, body: form }).then(r => r.json());
}


// ── Modal ─────────────────────────────────────────────────────────────────────
function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const h = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={wide ? { width: 720 } : {}}>
        <div className="modal-header" style={{ borderBottom: '1px solid var(--border)', flexShrink: 0, background: 'var(--bg-card)', position: 'sticky', top: 0, zIndex: 10 }}>
          <div className="modal-title">{title}</div>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div style={{ padding: '0 20px 20px', flex: 1, overflowY: 'auto' }}>{children}</div>
      </div>
    </div>
  );
}

// ── Shared UI primitives ──────────────────────────────────────────────────────
function Alert({ type = 'info', children, style }) {
  const colours = { info: ['rgba(0,194,255,0.08)','rgba(0,194,255,0.22)','#7dd3fc'], success: ['rgba(16,185,129,0.08)','rgba(16,185,129,0.22)','#6ee7b7'], warning: ['rgba(245,158,11,0.08)','rgba(245,158,11,0.22)','#fcd34d'], danger: ['rgba(239,68,68,0.08)','rgba(239,68,68,0.22)','#fca5a5'] };
  const [bg, border, color] = colours[type] || colours.info;
  return <div className={`alert alert-${type}`} style={{ background: bg, border: `1px solid ${border}`, color, ...style }}>{children}</div>;
}
function PageHeader({ title, sub, actions }) {
  return (
    <div className="page-header">
      <div className="flex-between">
        <div><div className="page-title">{title}</div>{sub && <div className="page-sub">{sub}</div>}</div>
        {actions && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{actions}</div>}
      </div>
    </div>
  );
}
function StatCard({ label, value, sub, accent, icon, onClick }) {
  return (
    <div className="stat-card" onClick={onClick}
      style={onClick ? { cursor: 'pointer' } : undefined}
      title={onClick ? `View ${label.toLowerCase()}` : undefined}>
      {accent && <div className="stat-accent" style={{ background: accent }} />}
      <div className="stat-label">{label}</div>
      <div className="stat-value">{icon ? <span style={{ marginRight: 6 }}>{icon}</span> : null}{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}
function Avatar({ user, size = 32 }) {
  if (!user) return <div style={{ width: size, height: size, borderRadius: '50%', background: '#1e293b' }} />;
  if (user.profile_picture) return <img src={user.profile_picture} alt="" style={{ width: size, height: size, borderRadius: '50%', objectFit: 'cover' }} />;
  return (
    <div style={{ width: size, height: size, borderRadius: '50%', background: user.color || '#1d4ed8', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: Math.round(size * 0.4), fontWeight: 700, color: '#fff', flexShrink: 0 }}>
      {user.avatar || user.name?.charAt(0) || '?'}
    </div>
  );
}

// ── liveIncidentKeys ───────────────────────────────────────────────────────────
// Incident time is written to timesheets by Incidents.js as one row per person per
// day, keyed "INC <date>" (older rows were keyed "INC <incidentId>"). The set of
// "live" keys therefore has to contain BOTH the incident ids and the dates of
// on-call incidents that have hours; otherwise every new row looks orphaned and is
// dropped from payroll (and removed by Recalc).
export function liveIncidentKeys(incidents) {
  const set = new Set();
  (Array.isArray(incidents) ? incidents : []).forEach(i => {
    if (i.id) set.add(i.id);
    if (!i.isDaily && i.date && (Number(i.hours) || 0) > 0) set.add(String(i.date).slice(0, 10));
  });
  return set;
}

// ── calcOncallPay ─────────────────────────────────────────────────────────────
// Schedule-versioned: picks the correct WD/WE hours for each individual date
// based on whether that date falls before or after the W35 cutover (24 Aug 2026).
// Pre-cutover: WD=12h/night, WE=5+24+24+7=60h. Post-cutover: WD=15h/night, WE=6+24+24+9=63h.
// appSettings is optional — if provided, custom schedule versions are respected.
export function calcOncallPay(timesheetEntries, hourlyRate, upgradeHrs = 0, bankHolHrs = 0,
                       rotaForUser = {}, holidays = [], bankHolidays = [], startDs = null, endDs = null,
                       liveIncidentIds = null, appSettings = null) {
  let standbyWD = 0, workedWD = 0, standbyWE = 0, workedWE = 0;

  Object.entries(rotaForUser).forEach(([date, shift]) => {
    if (startDs && date < startDs) return;
    if (endDs   && date > endDs)   return;
    if (!shift || shift === 'off') return;
    const isBH = bankHolidays.some(b => b.date === date);
    if (isBH) return;
    const isHol = holidays.some(h => h.userId !== undefined ? (date >= h.start && date <= h.end) : false);
    if (isHol) return;

    // ── Get the schedule active on this specific date ──────────────────────
    const sch = scheduleFor(date, appSettings);
    const dow  = new Date(date).getDay();

    if (shift === 'daily') {
      // Daily OC is NOT paid — intentionally excluded
    } else if (shift === 'evening') {
      standbyWD += sch.wdHoursPerNight; // 12h pre-cutover, 15h post-cutover
    } else if (shift === 'weekend') {
      // WE split uses the schedule's per-day hours
      if      (dow === 5) standbyWE += sch.weFriHrs; // Fri:  5h → 6h
      else if (dow === 6) standbyWE += sch.weSatHrs; // Sat: 24h
      else if (dow === 0) standbyWE += sch.weSunHrs; // Sun: 24h
      else if (dow === 1) standbyWE += sch.weMonHrs; // Mon:  7h → 9h
      else                standbyWE += 24;            // fallback (BH extension days)
    }
  });

  const bhStandby = bankHolHrs;
  let incidentHrs = 0;
  (timesheetEntries || [])
    .filter(e => {
      if (!e.week || !e.week.startsWith('INC')) return false;
      const incId = e.week.slice(4).trim();
      if (liveIncidentIds && !liveIncidentIds.has(incId)) return false;
      if (startDs || endDs) {
        const entryDate = e.date || '';
        if (entryDate) return (!startDs || entryDate >= startDs) && (!endDs || entryDate <= endDs);
      }
      return true;
    })
    .forEach(e => {
      const hasWorked = (e.worked_wd || 0) + (e.worked_we || 0) > 0;
      const hrs = hasWorked
        ? (e.worked_wd || 0) + (e.worked_we || 0)
        : (e.weekday_oncall || 0) + (e.weekend_oncall || 0);
      incidentHrs += hrs;
    });

  const standbyRate   = appSettings?.pay?.standbyRate       ?? ONCALL_STANDBY_RATE;
  const workedMult    = appSettings?.pay?.workedMultiplier  ?? ONCALL_WORKED_MULTIPLIER;

  const standbyPay  = (standbyWD + standbyWE + bhStandby) * standbyRate;
  const workedPay   = (workedWD + workedWE) * hourlyRate * workedMult;
  const incidentPay = incidentHrs * hourlyRate * workedMult;
  const upgradePay  = upgradeHrs  * hourlyRate * workedMult;
  const bankHolPay  = bhStandby   * standbyRate;
  const totalOncallHours = standbyWD + workedWD + standbyWE + workedWE + incidentHrs + upgradeHrs + bhStandby;
  return {
    standbyWD: Math.round(standbyWD * 10) / 10,
    workedWD:  Math.round(workedWD  * 10) / 10,
    standbyWE: Math.round(standbyWE * 10) / 10,
    workedWE:  Math.round(workedWE  * 10) / 10,
    upgradeHrs, bankHolHrs,
    incidentHrs: Math.round(incidentHrs * 10) / 10,
    standbyPay, workedPay, incidentPay, upgradePay, bankHolPay,
    total: standbyPay + workedPay + incidentPay + upgradePay,
    totalOncallHours: Math.round(totalOncallHours * 10) / 10,
    totalStandbyHours: Math.round((standbyWD + standbyWE + bhStandby) * 10) / 10,
    totalWorkedHours:  Math.round((workedWD + workedWE + upgradeHrs) * 10) / 10,
  };
}

// ── calcBankHolidayHours ─────────────────────────────────────────────────────
// Schedule-versioned Bank Holiday standby hours for one user across a date
// range. Extracted from PayrollReports so App.js (PayConfig) can share the
// exact same logic instead of keeping a separate, stale, hardcoded copy.
//
// WHO covers: whoever is on the Weekend On-Call shift that spans the BH.
//   - BH Monday  → WE engineer (their WE block Fri 19:00 → Mon continues to Tue 07:00)
//   - BH Friday  → WE engineer (their shift starts 07:00 instead of 19:00)
//   - Other BH   → engineer on rota that day (evening or weekend)
//
// HOURS (schedule-versioned via scheduleFor(bh.date, appSettings)):
//   BH Monday (WE engineer):   24h (full BH day) + sch.weMonHrs (Tue handover)
//                               v1: 24+7=31h   v2: 24+9=33h
//   BH Friday (WE engineer):   bhFriHrs = hours from dailyEnd to midnight
//                               v1: 17h        v2: 15h
//   BH on other weekday (WD engineer on evening shift): sch.bhMidweekHrs
//                               v1: 22h        v2: 24h
export function calcBankHolidayHours(userId, safeRota, bhList, userHols, startDs = null, endDs = null, appSettings = null) {
  let total = 0;
  (bhList || []).forEach(bh => {
    if (startDs && bh.date < startDs) return;
    if (endDs   && bh.date > endDs)   return;

    const bhDow = new Date(bh.date + 'T12:00:00').getDay();
    // Pick the schedule active on this specific BH date
    const sch = scheduleFor(bh.date, appSettings);

    let coverShift = safeRota?.[bh.date];
    if (!coverShift || coverShift === 'off') {
      for (let back = 1; back <= 3; back++) {
        const prev = new Date(bh.date + 'T12:00:00');
        prev.setDate(prev.getDate() - back);
        const prevDs  = prev.toISOString().slice(0, 10);
        const prevShift = safeRota?.[prevDs];
        if (prevShift === 'weekend' || prevShift === 'evening') {
          coverShift = prevShift;
          break;
        }
      }
    }
    if (!coverShift || coverShift === 'off') return;

    const onLeave = (userHols || []).some(h => bh.date >= h.start && bh.date <= h.end);
    if (onLeave) return;

    // Parse daily end time (e.g. "09:00" → 9) for BH Friday calculation
    const [dailyEndH, dailyEndM] = (sch.dailyEnd || '09:00').split(':').map(Number);
    const bhFriHrs = Math.round((24 - dailyEndH - dailyEndM / 60) * 10) / 10;

    if (coverShift === 'weekend') {
      if (bhDow === 1) {
        total += 24 + sch.weMonHrs;      // v1: 31h   v2: 33h
      } else if (bhDow === 5) {
        total += bhFriHrs;               // v1: 17h   v2: 15h
      } else {
        total += 24; // Sat/Sun BH (unusual)
      }
    } else if (coverShift === 'evening') {
      if (bhDow === 5) {
        total += bhFriHrs;               // v1: 17h   v2: 15h
      } else if (bhDow === 1) {
        total += 24;                      // Full BH Monday
      } else {
        total += sch.bhMidweekHrs ?? 22;  // Tue/Wed/Thu BH
      }
    } else {
      total += sch.bhMidweekHrs ?? 22;
    }
  });
  return total;
}

// ── analyzeOncallBlocks ─────────────────────────────────────────────────────────
// Human-readable breakdown of a user's on-call rota for the "On-Call Breakdown"
// tab: individual WD (weekday) nights, and WE (weekend) blocks grouped by
// consecutive calendar days, mirroring exactly how calcOncallPay derives its
// numbers (Fri=5h/Sat=24h/Sun=24h/Mon=7h, with Bank Holiday / approved-leave
// exclusions) — plus gap detection for blocks missing their Monday handover.
export function analyzeOncallBlocks(rotaForUser = {}, bankHolidays = [], userHolidays = []) {
  const bhSet = new Set((bankHolidays || []).map(b => b.date));
  const inHol = (date) => (userHolidays || []).some(h => date >= h.start && date <= h.end);
  const dowLabel = { 0: 'Sun', 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat' };
  const weHours  = { 5: 5, 6: 24, 0: 24, 1: 7 }; // Fri/Sat/Sun/Mon expected split

  const allDates = Object.entries(rotaForUser || {}).sort(([a], [b]) => a.localeCompare(b));

  // ── WD nights ──
  const wdNights = allDates
    .filter(([, shift]) => shift === 'evening')
    .map(([date]) => {
      const dow = new Date(date + 'T12:00:00').getDay();
      return { date, dow, dowLabel: dowLabel[dow], hours: 12, anomaly: !(dow >= 1 && dow <= 4) };
    });

  // ── WE blocks: group consecutive calendar days tagged 'weekend' ──
  const weDates = allDates.filter(([, shift]) => shift === 'weekend').map(([date]) => date);
  const runs = [];
  weDates.forEach(date => {
    const last = runs[runs.length - 1];
    if (last) {
      const exp = new Date(last[last.length - 1] + 'T12:00:00');
      exp.setDate(exp.getDate() + 1);
      if (date === exp.toISOString().slice(0, 10)) { last.push(date); return; }
    }
    runs.push([date]);
  });

  const weBlocks = runs.map(run => {
    const days = run.map(date => {
      const dow = new Date(date + 'T12:00:00').getDay();
      const isBH  = bhSet.has(date);
      const isHol = inHol(date);
      const excluded = isBH || isHol;
      return {
        date, dow, dowLabel: dowLabel[dow],
        hours: excluded ? 0 : (weHours[dow] ?? 12),
        excludedReason: isBH ? 'Bank Holiday (paid separately)' : (isHol ? 'On approved leave' : null),
        anomaly: !(dow === 5 || dow === 6 || dow === 0 || dow === 1),
      };
    });
    const hasFri = days.some(d => d.dow === 5);
    const hasSat = days.some(d => d.dow === 6);
    const hasSun = days.some(d => d.dow === 0);
    const hasMon = days.some(d => d.dow === 1);
    const total = days.reduce((s, d) => s + d.hours, 0);
    return {
      startDate: run[0], endDate: run[run.length - 1], days, total,
      hasFri, hasSat, hasSun, hasMon,
      complete: hasFri && hasSat && hasSun && hasMon,
      missingMonday: hasSat && hasSun && !hasMon,
      shortfallHrs: (hasSat && hasSun && !hasMon) ? 7 : 0,
    };
  });

  return { wdNights, weBlocks };
}

// ── calcTOILBalance ───────────────────────────────────────────────────────────
export function calcTOILBalance(timesheetEntries, toilEntries, userId) {
  const ts   = Array.isArray(timesheetEntries) ? timesheetEntries : [];
  const safe = Array.isArray(toilEntries) ? toilEntries : Object.values(toilEntries || {});
  const workedOC      = ts.reduce((a, e) => a + (e.worked_wd||0) + (e.worked_we||0) + (e.upgradeHrs||0), 0);
  const autoToil      = Math.round(workedOC * 10) / 10;
  const manualAccrued = safe.filter(t => t.userId===userId && t.type==='Accrued' && t.status==='approved').reduce((a,t)=>a+(+t.hours||0),0);
  const used          = safe.filter(t => t.userId===userId && t.type==='Used'    && t.status==='approved').reduce((a,t)=>a+(+t.hours||0),0);
  const totalAccrued  = autoToil + manualAccrued;
  // No carryover cap — only floor at zero (balance can't go negative).
  const balance       = Math.max(totalAccrued - used, 0);
  return {
    workedOC:      Math.round(workedOC      * 10) / 10,
    autoToil:      Math.round(autoToil      * 10) / 10,
    manualAccrued: Math.round(manualAccrued * 10) / 10,
    used:          Math.round(used          * 10) / 10,
    totalAccrued:  Math.round(totalAccrued  * 10) / 10,
    accrued:       Math.round(totalAccrued  * 10) / 10,
    total:         Math.round(totalAccrued  * 10) / 10,
    balance:       Math.round(balance       * 10) / 10,
  };
}

// ── Payroll helpers — 11th-cycle date utils ────────────────────────────────

// Returns the 10th of the previous month and 9th of the current month (the payroll cycle)
function payrollCycleDates() {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth(); // 0-indexed
  // If today is on or before the 9th, we're still in the previous cycle
  const cycleMonth = now.getDate() <= 9 ? m - 1 : m;
  const cycleYear  = cycleMonth < 0 ? y - 1 : y;
  const cm         = ((cycleMonth % 12) + 12) % 12;
  const cycleStart = `${cycleYear}-${String(cm + 1).padStart(2,'0')}-10`;
  // End = 9th of the following month
  const endMonth   = cm + 1 >= 12 ? 0 : cm + 1;
  const endYear    = cm + 1 >= 12 ? cycleYear + 1 : cycleYear;
  const cycleEnd   = `${endYear}-${String(endMonth + 1).padStart(2,'0')}-09`;
  return { cycleStart, cycleEnd };
}

// Calculate the Nth business working day of a month
// Returns a Date for the Nth business day (Mon–Fri, excl. UK bank holidays)
function nthBusinessDay(year, month, n, bhDates = []) {
  const bhSet = new Set(bhDates);
  let count = 0, d = new Date(year, month, 1);
  while (count < n) {
    const dow = d.getDay();
    const ds  = d.toISOString().slice(0, 10);
    if (dow !== 0 && dow !== 6 && !bhSet.has(ds)) count++;
    if (count < n) d.setDate(d.getDate() + 1);
  }
  return d;
}

// ── UK Tax Calculator (2025-26 rates) ─────────────────────────────────────
// calcUKTax(grossAnnual, { pensionPct, studentLoan })
// Returns: { annualGross, incomeTax, ni, pension, slRepay, annualNet,
//            effectiveRate, monthly, weekly, daily, hourly }
// Each period key has { gross, net }.
function calcUKTax(grossAnnual, { pensionPct = 0, studentLoan = false } = {}) {
  const gross = Math.max(0, grossAnnual);

  // Pension (salary sacrifice — reduces taxable pay)
  const pension = gross * (pensionPct / 100);
  const taxable = gross - pension;

  // ── Income Tax 2025-26 ────────────────────────────────────────────────────
  // Personal allowance: £12,570 (tapered above £100k — simplified: halved above £100k)
  let pa = 12570;
  if (taxable > 100000) pa = Math.max(0, pa - Math.floor((taxable - 100000) / 2));
  const afterPA = Math.max(0, taxable - pa);

  // Bands: Basic 20% up to £37,700; Higher 40% £37,701–£125,140; Additional 45% above
  const basicBand   = 37700;
  const higherBand  = 125140 - pa; // upper limit of higher rate relative to personal allowance

  let incomeTax = 0;
  if (afterPA > 0) {
    const basicTax   = Math.min(afterPA, basicBand) * 0.20;
    const higherAmt  = Math.max(0, Math.min(afterPA - basicBand, higherBand - basicBand));
    const higherTax  = higherAmt * 0.40;
    const addlAmt    = Math.max(0, afterPA - higherBand);
    const addlTax    = addlAmt * 0.45;
    incomeTax        = basicTax + higherTax + addlTax;
  }

  // ── National Insurance (Class 1 Employee) 2025-26 ─────────────────────────
  // 8% on £12,570–£50,270; 2% above £50,270
  const niLower  = 12570;
  const niUpper  = 50270;
  let ni = 0;
  if (taxable > niLower) {
    ni += Math.min(taxable - niLower, niUpper - niLower) * 0.08;
    if (taxable > niUpper) ni += (taxable - niUpper) * 0.02;
  }

  // ── Student Loan Plan 2 ────────────────────────────────────────────────────
  // 9% on income above £27,295
  const slThreshold = 27295;
  const slRepay = studentLoan && taxable > slThreshold
    ? (taxable - slThreshold) * 0.09
    : 0;

  // ── Net ───────────────────────────────────────────────────────────────────
  const annualNet    = gross - incomeTax - ni - pension - slRepay;
  const effectiveRate = gross > 0 ? (incomeTax + ni) / gross : 0;

  const period = (divisor) => ({
    gross: gross / divisor,
    net:   annualNet / divisor,
  });

  return {
    annualGross: gross,
    incomeTax,
    ni,
    pension,
    slRepay,
    annualNet,
    effectiveRate,
    monthly: period(12),
    weekly:  period(52),
    daily:   period(260),   // 52 weeks × 5 days
    hourly:  period(2080),  // 52 weeks × 40 hours
  };
}

// ── Engineer self-service payroll view ───────────────────────────────────────
// Shows the logged-in engineer their own hours, cycle by cycle. No other
// engineers are visible. Read-only — no export, no adjustments.
function EngineerPayrollView({ user, getUserData, allCycles, cycleStart, cycleEnd, toil, timesheets }) {
  const [viewCycleStart, setViewCycleStart] = useState(cycleStart);
  const [viewCycleEnd,   setViewCycleEnd]   = useState(cycleEnd);

  const fmtD  = ds => ds ? new Date(ds + 'T12:00:00').toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}) : '—';
  const fmtM  = ds => ds ? new Date(ds + 'T12:00:00').toLocaleDateString('en-GB',{month:'long',year:'numeric'}) : '—';

  // Current cycle data
  const { oc, tb, incHrs, upgradeHrs, bankHolHrs, overtimeHrs } = getUserData(user, viewCycleStart, viewCycleEnd);

  // Month-by-month breakdown: each calendar month within the selected cycle
  const monthRows = (() => {
    if (!viewCycleStart || !viewCycleEnd) return [];
    const rows = [];
    const [sy, sm] = viewCycleStart.split('-').map(Number);
    const [ey, em] = viewCycleEnd.split('-').map(Number);
    let y = sy, m = sm;
    while (y < ey || (y === ey && m <= em)) {
      const mStart = `${y}-${String(m).padStart(2,'0')}-01`;
      const mEnd   = new Date(y, m, 0).toISOString().slice(0,10); // last day of month
      // clamp to cycle window
      const rangeStart = mStart < viewCycleStart ? viewCycleStart : mStart;
      const rangeEnd   = mEnd   > viewCycleEnd   ? viewCycleEnd   : mEnd;
      const d = getUserData(user, rangeStart, rangeEnd);
      rows.push({ label: fmtM(mStart), oc: d.oc, incHrs: d.incHrs, upgradeHrs: d.upgradeHrs, bankHolHrs: d.bankHolHrs, overtimeHrs: d.overtimeHrs });
      m++; if (m > 12) { m = 1; y++; }
    }
    return rows;
  })();

  const Cell = ({ v, color }) => (
    <td style={{ fontFamily:'DM Mono', fontSize:12, color: v > 0 ? color : 'var(--text-muted)', textAlign:'right', padding:'8px 10px' }}>
      {v > 0 ? `${v}h` : '–'}
    </td>
  );

  const totalStandby = (oc.standbyWD||0) + (oc.standbyWE||0) + (bankHolHrs||0);
  const totalWorked  = (incHrs||0) + (upgradeHrs||0) + (overtimeHrs||0);

  return (
    <div>
      <PageHeader
        title="My Hours"
        sub={`${user.name} · ${user.id} · Your on-call hours by payroll cycle`}
      />

      {/* Cycle selector */}
      <div className="card mb-16">
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', flexWrap:'wrap', gap:10 }}>
          <div style={{ display:'flex', alignItems:'center', gap:10 }}>
            <div className="card-title" style={{ marginBottom:0 }}>Payroll Cycle</div>
            <div style={{ fontSize:11, color:'var(--text-muted)', fontFamily:'DM Mono', background:'rgba(0,194,255,0.07)', border:'1px solid rgba(0,194,255,0.15)', borderRadius:5, padding:'2px 8px' }}>
              {fmtD(viewCycleStart)} – {fmtD(viewCycleEnd)}
            </div>
          </div>
          <div style={{ display:'flex', alignItems:'center', gap:8 }}>
            <label style={{ fontSize:11, color:'var(--text-muted)', fontFamily:'DM Mono' }}>Select cycle:</label>
            <select className="input" style={{ fontSize:12, padding:'5px 10px', minWidth:260, fontFamily:'DM Mono' }}
              value={viewCycleStart}
              onChange={e => {
                const c = allCycles.find(c => c.start === e.target.value);
                if (c) { setViewCycleStart(c.start); setViewCycleEnd(c.end); }
              }}>
              {allCycles.map(c => (
                <option key={c.start} value={c.start}>
                  {c.start === cycleStart ? '▶ ' : ''}{c.label}
                </option>
              ))}
            </select>
            {viewCycleStart !== cycleStart && (
              <button className="btn btn-secondary btn-sm" onClick={() => { setViewCycleStart(cycleStart); setViewCycleEnd(cycleEnd); }}>
                ↩ Current
              </button>
            )}
          </div>
        </div>

        {/* Summary KPI strip */}
        <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(130px,1fr))', gap:10, marginTop:16 }}>
          {[
            { label:'Standby WD', value:`${oc.standbyWD||0}h`, color:'#93c5fd' },
            { label:'Standby WE', value:`${oc.standbyWE||0}h`, color:'#a78bfa' },
            { label:'Bank Hol',   value: bankHolHrs > 0 ? `${bankHolHrs}h` : '–', color:'#fca5a5' },
            { label:'Incidents',  value: incHrs > 0 ? `${incHrs}h` : '–', color:'#f59e0b' },
            { label:'Upgrades',   value: upgradeHrs > 0 ? `${upgradeHrs}h` : '–', color:'#818cf8' },
            { label:'Overtime',   value: overtimeHrs > 0 ? `${overtimeHrs}h` : '–', color:'#e879f9' },
            { label:'TOIL Bal.',  value: `${tb.balance >= 0 ? '+' : ''}${Math.round(tb.balance * 10)/10}h`, color: tb.balance >= 0 ? '#6ee7b7' : '#fca5a5' },
          ].map(({ label, value, color }) => (
            <div key={label} style={{ background:'rgba(255,255,255,0.03)', border:'1px solid rgba(255,255,255,0.08)', borderRadius:8, padding:'10px 12px' }}>
              <div style={{ fontSize:10, color:'var(--text-muted)', fontWeight:600, textTransform:'uppercase', letterSpacing:0.5, marginBottom:4 }}>{label}</div>
              <div style={{ fontSize:18, fontWeight:800, fontFamily:'DM Mono', color }}>{value}</div>
            </div>
          ))}
        </div>

        {/* Totals summary line */}
        <div style={{ marginTop:12, padding:'10px 14px', background:'rgba(255,255,255,0.03)', borderRadius:8, border:'1px solid rgba(255,255,255,0.07)', fontSize:12, color:'var(--text-muted)', display:'flex', gap:20, flexWrap:'wrap' }}>
          <span>Total standby: <strong style={{ color:'#93c5fd', fontFamily:'DM Mono' }}>{totalStandby}h</strong></span>
          <span>Total worked: <strong style={{ color:'#6ee7b7', fontFamily:'DM Mono' }}>{totalWorked}h</strong></span>
          <span style={{ marginLeft:'auto', fontSize:11 }}>📋 Contact MBA47 if any figures look incorrect</span>
        </div>
      </div>

      {/* Month-by-month table */}
      {monthRows.length > 1 && (
        <div className="card mb-16" style={{ overflowX:'auto' }}>
          <div className="card-title">Monthly Breakdown</div>
          <table style={{ width:'100%', minWidth:700, tableLayout:'fixed' }}>
            <colgroup>
              <col style={{ width:160 }} />
              <col /><col /><col /><col /><col /><col /><col />
            </colgroup>
            <thead>
              <tr>
                <th style={{ textAlign:'left', padding:'6px 10px', fontSize:11 }}>Month</th>
                <th style={{ textAlign:'right', color:'#93c5fd', padding:'6px 10px', fontSize:11 }}>Standby WD</th>
                <th style={{ textAlign:'right', color:'#a78bfa', padding:'6px 10px', fontSize:11 }}>Standby WE</th>
                <th style={{ textAlign:'right', color:'#fca5a5', padding:'6px 10px', fontSize:11 }}>Bank Hol</th>
                <th style={{ textAlign:'right', color:'#f59e0b', padding:'6px 10px', fontSize:11 }}>Incidents</th>
                <th style={{ textAlign:'right', color:'#818cf8', padding:'6px 10px', fontSize:11 }}>Upgrades</th>
                <th style={{ textAlign:'right', color:'#e879f9', padding:'6px 10px', fontSize:11 }}>Overtime</th>
                <th style={{ textAlign:'right', color:'#6ee7b7', padding:'6px 10px', fontSize:11 }}>Total</th>
              </tr>
            </thead>
            <tbody>
              {monthRows.map((row, i) => {
                const total = (row.oc.standbyWD||0) + (row.oc.standbyWE||0) + (row.bankHolHrs||0) + (row.incHrs||0) + (row.upgradeHrs||0) + (row.overtimeHrs||0);
                return (
                  <tr key={i} style={{ background: i%2===0 ? 'rgba(255,255,255,0.015)' : 'transparent' }}>
                    <td style={{ fontSize:12, padding:'8px 10px', fontWeight:600 }}>{row.label}</td>
                    <Cell v={row.oc.standbyWD||0}  color="#93c5fd" />
                    <Cell v={row.oc.standbyWE||0}  color="#a78bfa" />
                    <Cell v={row.bankHolHrs||0}    color="#fca5a5" />
                    <Cell v={row.incHrs||0}        color="#f59e0b" />
                    <Cell v={row.upgradeHrs||0}    color="#818cf8" />
                    <Cell v={row.overtimeHrs||0}   color="#e879f9" />
                    <td style={{ fontFamily:'DM Mono', fontSize:12, color: total > 0 ? '#6ee7b7' : 'var(--text-muted)', textAlign:'right', fontWeight:700, padding:'8px 10px' }}>
                      {total > 0 ? `${Math.round(total*10)/10}h` : '–'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* TOIL balance card */}
      <div className="card mb-16">
        <div className="card-title">TOIL Balance</div>
        <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(130px,1fr))', gap:10 }}>
          {[
            { label:'Auto-accrued',  value:`${Math.round(tb.autoToil*10)/10}h`,    color:'#6ee7b7' },
            { label:'Manual accrued', value:`${Math.round(tb.manualAccrued*10)/10}h`, color:'#6ee7b7' },
            { label:'Total accrued', value:`${Math.round(tb.total*10)/10}h`,        color:'#6ee7b7' },
            { label:'Used',          value:`${Math.round(tb.used*10)/10}h`,         color:'#fca5a5' },
            { label:'Balance',       value:`${tb.balance >= 0 ? '+' : ''}${Math.round(tb.balance*10)/10}h`, color: tb.balance >= 0 ? '#6ee7b7' : '#fca5a5' },
          ].map(({ label, value, color }) => (
            <div key={label} style={{ background:'rgba(255,255,255,0.03)', border:'1px solid rgba(255,255,255,0.08)', borderRadius:8, padding:'10px 12px' }}>
              <div style={{ fontSize:10, color:'var(--text-muted)', fontWeight:600, textTransform:'uppercase', letterSpacing:0.5, marginBottom:4 }}>{label}</div>
              <div style={{ fontSize:18, fontWeight:800, fontFamily:'DM Mono', color }}>{value}</div>
            </div>
          ))}
        </div>
        <p style={{ fontSize:11, color:'var(--text-muted)', marginTop:10, marginBottom:0 }}>
          TOIL auto-accrues at 1:1 from worked on-call hours. Contact MBA47 to book or query TOIL.
        </p>
      </div>
    </div>
  );
}

// ── Payroll (Manager only) ─────────────────────────────────────────────────
function Payroll({ users, timesheets, setTimesheets, payconfig, toil, incidents, upgrades, rota, holidays, isManager, currentUser, overtime: overtimeArr, driveToken, payrollAdjustments, setPayrollAdjustments, goToIncidents, appSettings }) {
  const [tab,         setTab]         = useState('overview');  // 'overview' | 'takehome' | 'log' | 'reports' | 'adjustments'
  const [showExport, setShowExport]   = useState(false);
  const [exporting,   setExporting]   = useState(false);
  const [exportLogs,  setExportLogs]  = useState([]);
  const [logMsg,      setLogMsg]      = useState('');
  const [deletingLog, setDeletingLog] = useState(null);
  const [autoExportBanner, setAutoExportBanner] = useState(null);

  // ── Manual adjustments state ────────────────────────────────────────────────
  const [showAdjModal,  setShowAdjModal]  = useState(false);
  const [editAdjId,     setEditAdjId]     = useState(null);
  const [adjForm,       setAdjForm]       = useState({ userId: '', date: '', category: 'standbyWD', hours: '', reason: '', note: '', cycleStart: '' });
  const [adjFilter,     setAdjFilter]     = useState({ user: 'all', category: 'all' });
  const [adjConfirmDel, setAdjConfirmDel] = useState(null);

  // Default date range = current payroll cycle (11th prev → 10th curr)
  const { cycleStart, cycleEnd } = useMemo(payrollCycleDates, []);
  const [exportStart, setExportStart] = useState(cycleStart);
  const [exportEnd,   setExportEnd]   = useState(cycleEnd);

  // Safe defaults so nothing crashes if props arrive undefined
  const safeUsers     = users     || [];
  const safeTS        = timesheets|| {};
  const safePay       = payconfig || {};
  const safeToil      = Array.isArray(toil) ? toil : Object.values(toil || {});
  const safeUpgrades  = upgrades  || [];
  const safeOT        = Array.isArray(overtimeArr) ? overtimeArr : [];
  const safeRota      = rota      || {};
  const safeHolidays  = Array.isArray(holidays) ? holidays : [];
  const safeInc       = Array.isArray(incidents) ? incidents : [];
  const bhList        = (typeof UK_BANK_HOLIDAYS !== 'undefined') ? UK_BANK_HOLIDAYS : [];
  const safeAdj       = Array.isArray(payrollAdjustments) ? payrollAdjustments : [];

  // ── OnCall incident calc: keep timesheets in step with incidents ───────────
  // Same rules as Incidents.js (shared in incidentPay.js): OnCall window only, 1h minimum
  // per call-out, incidents inside a paid hour grouped, rounded UP to whole hours.
  const bhSetPay = useMemo(() => new Set((bhList || []).map(b => b.date)), [bhList]);
  const [ocCheck, setOcCheck] = useState(null);
  useEffect(() => {
    if (!isManager || typeof setTimesheets !== 'function') return;
    const { wanted } = buildIncidentRows(incidents, bhSetPay);
    setTimesheets(prev => applyIncidentRows(prev, wanted));
  }, [isManager, incidents, bhSetPay]); // eslint-disable-line
  const runOcCheck = () => {
    const { wanted, detail } = buildIncidentRows(incidents, bhSetPay);
    const changes = diffIncidentRows(safeTS, wanted);          // what was out of date
    if (typeof setTimesheets === 'function') setTimesheets(prev => applyIncidentRows(prev, wanted));
    const total = detail.reduce((a, d) => a + d.hours, 0);
    setOcCheck({ at: new Date(), detail, changes, total });
  };

  // Load export logs from Drive on mount — MUST be before early return
  useEffect(() => {
    if (!driveToken || !isManager) return;
    (async () => {
      try {
        const folderId = await driveGetOrCreateSubfolder(driveToken, 'CloudOps-Payroll-Exports');
        const existing = await driveFindFile(driveToken, 'export_log.json', folderId);
        if (existing) {
          const data = await driveReadJson(driveToken, existing.id);
          if (Array.isArray(data)) setExportLogs(data.slice(0, 12));
        }
      } catch(e) { console.warn('Payroll: could not load export log', e); }
    })();
  }, [driveToken, isManager]); // eslint-disable-line

  // Auto-export check: is today the 11th business day of the month?
  useEffect(() => {
    if (!driveToken || !isManager) return;
    const now  = new Date();
    const bhDates = (typeof UK_BANK_HOLIDAYS !== 'undefined') ? UK_BANK_HOLIDAYS.map(h => h.date) : [];
    const deadline = nthBusinessDay(now.getFullYear(), now.getMonth(), 11, bhDates);
    const todayDs  = now.toISOString().slice(0, 10);
    const deadlineDs = deadline.toISOString().slice(0, 10);
    // Check if today is on or past the deadline, and we haven't exported this cycle yet
    if (todayDs >= deadlineDs) {
      const alreadyExported = exportLogs.some(l => {
        if (!l.rangeEnd || l.rangeEnd === 'all') return false;
        return l.rangeEnd >= cycleStart && l.rangeEnd <= cycleEnd;
      });
      if (!alreadyExported) {
        setAutoExportBanner({
          deadline: deadlineDs,
          isPast: todayDs > deadlineDs,
          isToday: todayDs === deadlineDs,
        });
      } else {
        setAutoExportBanner(null);
      }
    }
  }, [exportLogs, driveToken, isManager, cycleStart, cycleEnd]); // eslint-disable-line

  // ── Per-user helpers ──────────────────────────────────────────────────────
  const getUserData = (u, startDs, endDs) => {
    const p      = safePay[u.id] || { base: 2500 };
    const annual = p.annual || p.base * 12;
    const hourly = annual / 2080;

    // Filter timesheet entries to the payroll date range.
    // ── FIX: INC entries use a non-date week key ("INC MBA47-xxx") which
    // always fails w <= endDs ("I" > "2" in ASCII), silently dropping every
    // incident from payroll. Use the entry's stored date field instead.
    const ts = (safeTS[u.id] || []).filter(e => {
      if (!startDs || !endDs) return true;
      const w = e.weekStart || e.week || '';
      if (w.startsWith('INC')) {
        const d = e.date || '';
        if (!d) return true; // no date on old entries → always include
        return d >= startDs && d <= endDs;
      }
      return w >= startDs && w <= endDs;
    });

    // Rota entries for this user filtered to date range
    const rotaForUser = Object.fromEntries(
      Object.entries(safeRota[u.id] || {}).filter(([date]) => {
        if (!startDs || !endDs) return true;
        return date >= startDs && date <= endDs;
      })
    );

    // Holidays for this user
    const userHols = safeHolidays.filter(h => h.userId === u.id);

    // Upgrade hours (approved only) in range
    const upgradeHrs = safeUpgrades.filter(up => {
      if (!startDs || !endDs) return true;
      return up.date >= startDs && up.date <= endDs;
    }).reduce((sum, up) => {
      const et = (up.engineerTimes || []).find(e => e.engineerId === u.id && e.approved);
      return sum + (et ? et.hours : 0);
    }, 0);

    // ── Bank Holiday standby hours ─────────────────────────────────────────
    // Rules (per policy):
    //
    // WHO covers: whoever is on the Weekend On-Call shift that spans the BH.
    //   - BH Monday  → WE engineer (their WE block Fri 19:00 → Mon continues to Tue 07:00)
    //   - BH Friday  → WE engineer (their shift starts 07:00 instead of 19:00)
    //   - Other BH   → engineer on rota that day (evening or weekend)
    //
    // HOURS:
    //   BH Monday (WE engineer):
    //     Normal WE Mon  = 7h (00:00–07:00) → replaced by 24h (full BH day 00:00–24:00)
    //     + Tue 00:00–07:00 = 7h  (the new handover morning, replacing Mon's 7h slot)
    //     Total for the block: Fri=5 + Sat=24 + Sun=24 + BH Mon=24 + Tue=7 = 84h
    //     (7h added to bhStandby beyond the normal 60h WE block = +17h net over normal)
    //
    //   BH Friday (WE engineer):
    //     Normal WE Fri  = 5h (19:00–24:00) → replaced by 17h (07:00–24:00)
    //     Fri extra = 12h added to bhStandby
    //
    //   BH on other weekday (WD engineer on evening shift):
    //     The WD engineer covers the full BH day: 22h (midnight to midnight minus 2h gap)
    //     This replaces their normal 12h night — net +10h added to bhStandby
    //
    // NOTE: calcOncallPay skips BH dates (if (isBH) return), so any WE rota entry
    // on a BH Monday is excluded from standbyWE. We correct this entirely here.

    const bankHolHrs = calcBankHolidayHours(u.id, safeRota[u.id], bhList, userHols, startDs, endDs, appSettings);

    // Approved overtime hours in range
    const overtimeHrs = safeOT.filter(o =>
      o.userId === u.id && o.status === 'approved' &&
      (!startDs || o.date >= startDs) && (!endDs || o.date <= endDs)
    ).reduce((s, o) => s + (o.hours || 0), 0);

    // Build a Set of live incident IDs so calcOncallPay can exclude orphaned INC timesheet entries
    const liveIncidentIds = liveIncidentKeys(incidents);

    const oc = calcOncallPay(ts, hourly, upgradeHrs, bankHolHrs, rotaForUser, userHols, bhList, startDs, endDs, liveIncidentIds, appSettings);
    const tb = calcTOILBalance(safeTS[u.id], safeToil, u.id);
    const incHrs = oc.incidentHrs || 0;

    // ── Apply manual hour adjustments for this user in this date range ─────
    const userAdj = safeAdj.filter(a => {
      if (a.userId !== u.id) return false;
      if (startDs && a.date < startDs) return false;
      if (endDs   && a.date > endDs)   return false;
      return true;
    });
    const adjTotals = {};
    const ADJ_CATEGORIES = ['standbyWD','workedWD','standbyWE','workedWE','incidentHrs','upgradeHrs','bankHolHrs','overtimeHrs'];
    ADJ_CATEGORIES.forEach(cat => {
      adjTotals[cat] = userAdj.filter(a => a.category === cat).reduce((s, a) => s + (+a.hours || 0), 0);
    });
    const ocAdj = {
      ...oc,
      standbyWD:  Math.round(Math.max((oc.standbyWD  || 0) + (adjTotals.standbyWD  || 0), 0) * 10) / 10,
      workedWD:   Math.round(Math.max((oc.workedWD   || 0) + (adjTotals.workedWD   || 0), 0) * 10) / 10,
      standbyWE:  Math.round(Math.max((oc.standbyWE  || 0) + (adjTotals.standbyWE  || 0), 0) * 10) / 10,
      workedWE:   Math.round(Math.max((oc.workedWE   || 0) + (adjTotals.workedWE   || 0), 0) * 10) / 10,
      incidentHrs:Math.round(Math.max((oc.incidentHrs|| 0) + (adjTotals.incidentHrs|| 0), 0) * 10) / 10,
    };
    const adjBankHolHrs  = Math.round(Math.max(bankHolHrs  + (adjTotals.bankHolHrs  || 0), 0) * 10) / 10;
    const adjUpgradeHrs  = Math.round(Math.max(upgradeHrs  + (adjTotals.upgradeHrs  || 0), 0) * 10) / 10;
    const adjOvertimeHrs = Math.round(Math.max(overtimeHrs + (adjTotals.overtimeHrs || 0), 0) * 10) / 10;
    const adjIncHrs      = ocAdj.incidentHrs;

    return { p, annual, hourly, oc: ocAdj, tb, incHrs: adjIncHrs, upgradeHrs: adjUpgradeHrs, bankHolHrs: adjBankHolHrs, overtimeHrs: adjOvertimeHrs, userAdj };
  };

  // ── Excel export ──────────────────────────────────────────────────────────
  const doExportExcel = async () => {
    setExporting(true);
    try {
      const loadXLSX = () => new Promise((res, rej) => {
        if (window.XLSX) { res(window.XLSX); return; }
        const s = document.createElement('script');
        s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
        s.onload = () => res(window.XLSX); s.onerror = rej;
        document.head.appendChild(s);
      });
      const XLSX = await loadXLSX();

      const fmtUK    = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day:'2-digit', month:'2-digit', year:'numeric' }) : '';
      const fmtMonth = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { month:'long', year:'numeric' }) : '';
      const today    = fmtUK(new Date().toISOString().slice(0, 10));
      const rangeLabel = exportStart && exportEnd ? `${fmtUK(exportStart)} – ${fmtUK(exportEnd)}` : 'All time';

      // Helper: colour a range of cells in a worksheet
      const styleRange = (ws, r1, c1, r2, c2, style) => {
        for (let r = r1; r <= r2; r++) {
          for (let c = c1; c <= c2; c++) {
            const addr = XLSX.utils.encode_cell({ r, c });
            if (!ws[addr]) ws[addr] = { t: 's', v: '' };
            ws[addr].s = { ...ws[addr].s, ...style };
          }
        }
      };
      const styleRow = (ws, row, nCols, style) => styleRange(ws, row, 0, row, nCols - 1, style);

      // ─────────────────────────────────────────────────────────────────────
      // SHEET 1 — Hours Summary (one row per engineer, totals)
      // ─────────────────────────────────────────────────────────────────────
      const s1Hdrs = [
        'Employment ID', 'Trigram', 'Full Name', 'Export Date', 'Period',
        'Standby WD (h)', 'Worked WD (h)', 'Standby WE (h)', 'Worked WE (h)',
        'Incident Hrs', 'Upgrade Hrs', 'Bank Hol Hrs', 'Overtime Hrs', 'TOIL Bal (h)',
        'Manual Adj (h)', 'Adj Reasons',
      ];
      const s1Rows = safeUsers.map(u => {
        const { oc, tb, incHrs, upgradeHrs, bankHolHrs, overtimeHrs } = getUserData(u, exportStart, exportEnd);
        const uAdj = safeAdj.filter(a => a.userId === u.id && (!exportStart || a.date >= exportStart) && (!exportEnd || a.date <= exportEnd));
        const netAdj = Math.round(uAdj.reduce((s, a) => s + (+a.hours || 0), 0) * 10) / 10;
        const adjReasons = uAdj.map(a => `[${a.date}] ${a.category} ${a.hours >= 0 ? '+' : ''}${a.hours}h: ${a.reason}`).join(' | ');
        return [u.employment_id||'—', u.id, u.name, today, rangeLabel,
          oc.standbyWD, oc.workedWD, oc.standbyWE, oc.workedWE,
          incHrs, upgradeHrs, bankHolHrs, overtimeHrs||0, tb.balance,
          netAdj || 0, adjReasons || ''];
      });
      const s1TotRow = ['', 'TOTAL', `${safeUsers.length} engineers`, today, rangeLabel,
        ...Array.from({length:9}, (_,i) => s1Rows.reduce((a,r)=>a+(parseFloat(r[5+i])||0),0)), ''];
      const ws1Data = [s1Hdrs, ...s1Rows, s1TotRow];
      const ws1 = XLSX.utils.aoa_to_sheet(ws1Data);
      ws1['!cols'] = [14,8,24,12,18,14,13,14,13,12,12,12,13,13].map(w=>({wch:w}));
      ws1['!freeze'] = { xSplit: 3, ySplit: 1 };
      // Header styling: dark navy bg, white bold text
      const H = { font:{bold:true,color:{rgb:'FFFFFF'}}, fill:{fgColor:{rgb:'0F1629'}}, alignment:{horizontal:'center',wrapText:true}, border:{bottom:{style:'medium',color:{rgb:'3B82F6'}}} };
      styleRow(ws1, 0, s1Hdrs.length, H);
      // Engineer rows: alternate light/dark
      s1Rows.forEach((_, i) => {
        const bg = i % 2 === 0 ? '0F1629' : '131D35';
        styleRow(ws1, i+1, s1Hdrs.length, { fill:{fgColor:{rgb:bg}}, font:{color:{rgb:'E2E8F0'}} });
        // Colour-code numeric cols (now start at col 5)
        for (let c = 5; c <= 12; c++) {
          const addr = XLSX.utils.encode_cell({r:i+1, c});
          if (!ws1[addr]) continue;
          const colours = ['93C5FD','93C5FD','A78BFA','A78BFA','FCD34D','818CF8','FCA5A5','6EE7B7'];
          ws1[addr].s = { ...ws1[addr].s, font:{color:{rgb:colours[c-5]}, bold: parseFloat(ws1[addr].v)>0 } };
        }
      });
      // Totals row: bold teal
      styleRow(ws1, s1Rows.length+1, s1Hdrs.length, { fill:{fgColor:{rgb:'1E3A5F'}}, font:{bold:true,color:{rgb:'6EE7B7'}}, border:{top:{style:'medium',color:{rgb:'3B82F6'}}} });

      // ─────────────────────────────────────────────────────────────────────
      // SHEET 2 — Daily Detail (exact dates for every shift/overtime entry)
      // ─────────────────────────────────────────────────────────────────────
      const s2Hdrs = ['Employment ID','Trigram','Full Name','Date','Day','Shift Type','Hours','Category','Notes'];
      const SHIFT_HRS = { daily:9, evening:12, weekend:12, bankholiday:22, upgrade:8, holiday:0, off:0 };
      const SHIFT_CAT = { daily:'Daily Shift', evening:'Weekday On-Call', weekend:'Weekend On-Call', bankholiday:'Bank Holiday OC', upgrade:'Upgrade Day', holiday:'Annual Leave', off:'' };
      const s2Rows = [];

      safeUsers.forEach(u => {
        // Rota entries — exact dates
        const rotaEntries = Object.entries(safeRota[u.id]||{})
          .filter(([d,s]) => s && s !== 'off' && (!exportStart||d>=exportStart) && (!exportEnd||d<=exportEnd))
          .sort(([a],[b]) => a.localeCompare(b));
        rotaEntries.forEach(([date, shift]) => {
          const dayName = new Date(date+'T12:00:00').toLocaleDateString('en-GB',{weekday:'long'});
          const hrs = SHIFT_HRS[shift] || 0;
          if (hrs > 0) s2Rows.push([u.employment_id||'—', u.id, u.name, fmtUK(date), dayName, SHIFT_CAT[shift]||shift, hrs, 'On-Call/Shift','']);
        });
        // Upgrade days with actual engineer-logged hours
        safeUpgrades.filter(up => up.date && (!exportStart||up.date>=exportStart) && (!exportEnd||up.date<=exportEnd)).forEach(up => {
          const et = (up.engineerTimes||[]).find(e=>e.engineerId===u.id&&e.approved);
          if (et) {
            const dayName = new Date(up.date+'T12:00:00').toLocaleDateString('en-GB',{weekday:'long'});
            s2Rows.push([u.employment_id||'—', u.id, u.name, fmtUK(up.date), dayName, 'Upgrade Day', et.hours, 'Upgrade', up.title||'']);
          }
        });
        // Approved overtime with exact dates
        safeOT.filter(o=>o.userId===u.id&&o.status==='approved'&&(!exportStart||o.date>=exportStart)&&(!exportEnd||o.date<=exportEnd))
          .sort((a,b)=>a.date.localeCompare(b.date))
          .forEach(o => {
            const dayName = new Date(o.date+'T12:00:00').toLocaleDateString('en-GB',{weekday:'long'});
            s2Rows.push([u.employment_id||'—', u.id, u.name, fmtUK(o.date), dayName, 'Overtime', o.hours, 'Overtime', o.reason||'']);
          });
        // Incidents with hours logged
        const incRows = (incidents||[]).filter(inc => inc.assigned_to===u.id && inc.hours > 0
          && (!exportStart||(inc.date||'')>=exportStart) && (!exportEnd||(inc.date||'')<=exportEnd));
        incRows.forEach(inc => {
          const d = inc.date||inc.created_at||'';
          if (!d) return;
          const dayName = new Date(d.slice(0,10)+'T12:00:00').toLocaleDateString('en-GB',{weekday:'long'});
          s2Rows.push([u.employment_id||'—', u.id, u.name, fmtUK(d.slice(0,10)), dayName, 'Incident', inc.hours||0, 'Incident', inc.title||'']);
        });
      });

      // Sort by date then name
      s2Rows.sort((a,b) => {
        const [da,db] = [a[3],b[3]].map(s => s.split('/').reverse().join(''));
        return da.localeCompare(db) || a[1].localeCompare(b[1]);
      });

      const ws2Data = [s2Hdrs, ...s2Rows];
      const ws2 = XLSX.utils.aoa_to_sheet(ws2Data);
      ws2['!cols'] = [14,8,22,12,12,20,8,14,28].map(w=>({wch:w}));
      ws2['!freeze'] = { xSplit: 3, ySplit: 1 };
      styleRow(ws2, 0, s2Hdrs.length, H);
      // Colour-code rows by category
      const catColours = { 'Daily Shift':'1E40AF','Weekday On-Call':'166534','Weekend On-Call':'854D0E','Bank Holiday OC':'7F1D1D','Upgrade Day':'5B21B6','Upgrade':'5B21B6','Annual Leave':'92400E','Overtime':'0F766E','Incident':'92400E' };
      const catText    = { 'Daily Shift':'BFDBFE','Weekday On-Call':'BBF7D0','Weekend On-Call':'FEF08A','Bank Holiday OC':'FCA5A5','Upgrade Day':'DDD6FE','Upgrade':'DDD6FE','Annual Leave':'FDE68A','Overtime':'99F6E4','Incident':'FDE68A' };
      s2Rows.forEach((row, i) => {
        const cat = row[6]||'';
        const bg  = catColours[row[4]] || catColours[cat] || '131D35';
        const fg  = catText[row[4]]    || catText[cat]    || 'E2E8F0';
        styleRow(ws2, i+1, s2Hdrs.length, { fill:{fgColor:{rgb:bg}}, font:{color:{rgb:fg}} });
      });

      // ─────────────────────────────────────────────────────────────────────
      // SHEET 3 — Dashboard & Analysis (visual summary)
      // ─────────────────────────────────────────────────────────────────────
      // s1Rows layout: [employment_id(0), trigram(1), name(2), exportDate(3), period(4),
      //   standbyWD(5), workedWD(6), standbyWE(7), workedWE(8),
      //   incHrs(9), upgradeHrs(10), bankHolHrs(11), overtimeHrs(12), toilBal(13)]
      const gt = {
        standbyWD: s1Rows.reduce((s,r)=>s+(r[5]||0),0),
        workedWD:  s1Rows.reduce((s,r)=>s+(r[6]||0),0),
        standbyWE: s1Rows.reduce((s,r)=>s+(r[7]||0),0),
        workedWE:  s1Rows.reduce((s,r)=>s+(r[8]||0),0),
        incidents: s1Rows.reduce((s,r)=>s+(r[9]||0),0),
        upgrades:  s1Rows.reduce((s,r)=>s+(r[10]||0),0),
        bankHols:  s1Rows.reduce((s,r)=>s+(r[11]||0),0),
        overtime:  s1Rows.reduce((s,r)=>s+(r[12]||0),0),
      };
      const totalHrs = Object.values(gt).reduce((a,b)=>a+b,0);
      const pct = v => totalHrs > 0 ? ((v/totalHrs)*100).toFixed(1)+'%' : '0%';
      // Build bar chart rows (ASCII-style in cells)
      const bar = v => {
        const w = totalHrs > 0 ? Math.round((v/totalHrs)*30) : 0;
        return '█'.repeat(w) + '░'.repeat(30-w);
      };

      // Collect monthly data
      // s2Rows layout: [employment_id(0), trigram(1), name(2), date(3), day(4),
      //                 shiftType(5), hours(6), category(7), notes(8)]
      const monthlyMap = {};
      s2Rows.forEach(row => {
        const rawDate = row[3]; // dd/mm/yyyy  ← Date is at index 3
        if (!rawDate) return;
        const [d,m,y] = rawDate.split('/');
        const mo = `${y}-${m}`;
        if (!monthlyMap[mo]) monthlyMap[mo] = { standby:0, worked:0, upgrade:0, overtime:0, incident:0, bankHol:0 };
        const hrs = parseFloat(row[6])||0;  // Hours at index 6
        const cat = row[7]||'';             // Category at index 7
        if (cat==='On-Call/Shift') { const sc=row[5]||''; if (sc.includes('Standby')||sc.includes('On-Call')||sc.includes('Bank Hol')) monthlyMap[mo].standby+=hrs; else monthlyMap[mo].worked+=hrs; }
        else if (cat==='Upgrade') monthlyMap[mo].upgrade+=hrs;
        else if (cat==='Overtime') monthlyMap[mo].overtime+=hrs;
        else if (cat==='Incident') monthlyMap[mo].incident+=hrs;
      });
      const months = Object.keys(monthlyMap).sort();

      const d3 = [];

      // ── Title banner
      d3.push(['CLOUDOPS ROTA', 'HOURS DASHBOARD & ANALYSIS', '', '', '', '', '', '']);
      d3.push([`Period: ${rangeLabel}`, `Generated: ${today}`, `Engineers: ${safeUsers.length}`, `Total Hours: ${totalHrs}`, '', '', '', '']);
      d3.push(['','','','','','','','']);

      // ── KPI tiles (row 4, cols A-H)
      d3.push(['METRIC', 'HOURS', '% OF TOTAL', 'VISUAL (30 units = 100%)', '', '', '', '']);
      const kpis = [
        ['Standby Weekday',    gt.standbyWD, '93C5FD'],
        ['Worked Weekday',     gt.workedWD,  '93C5FD'],
        ['Standby Weekend',    gt.standbyWE, 'A78BFA'],
        ['Worked Weekend',     gt.workedWE,  'A78BFA'],
        ['Incident Hours',     gt.incidents, 'FCD34D'],
        ['Upgrade Hours',      gt.upgrades,  '818CF8'],
        ['Bank Holiday Hours', gt.bankHols,  'FCA5A5'],
        ['Overtime Hours',     gt.overtime,  '6EE7B7'],
        ['GRAND TOTAL',        totalHrs,     'FFFFFF'],
      ];
      kpis.forEach(([lbl, v]) => d3.push([lbl, v, pct(v), bar(v), '', '', '', '']));
      d3.push(['','','','','','','','']);

      // ── Per-engineer table
      d3.push(['ENGINEER PERFORMANCE', 'Standby WD', 'Worked WD', 'Standby WE', 'Worked WE', 'Incidents', 'Upgrades', 'Overtime', 'Total Hrs', 'TOIL']);
      const engRows = safeUsers.map(u => {
        const { oc, tb, incHrs, upgradeHrs, bankHolHrs, overtimeHrs } = getUserData(u, exportStart, exportEnd);
        const total = oc.standbyWD+oc.workedWD+oc.standbyWE+oc.workedWE+incHrs+upgradeHrs+bankHolHrs+(overtimeHrs||0);
        return [u.name, oc.standbyWD, oc.workedWD, oc.standbyWE, oc.workedWE, incHrs, upgradeHrs||0, overtimeHrs||0, total, tb.balance];
      }).sort((a,b) => b[8]-a[8]); // sort by total desc
      engRows.forEach(r => d3.push(r));
      d3.push(['','','','','','','','','','']);

      // ── Monthly trend table
      if (months.length > 0) {
        d3.push(['MONTHLY TREND', 'Standby/OC', 'Worked', 'Upgrades', 'Overtime', 'Incidents', 'Total', '']);
        months.forEach(mo => {
          const md = monthlyMap[mo];
          const rowTotal = md.standby+md.worked+md.upgrade+md.overtime+md.incident;
          const [y,m] = mo.split('-');
          const label = new Date(+y,+m-1,1).toLocaleDateString('en-GB',{month:'long',year:'numeric'});
          d3.push([label, md.standby, md.worked, md.upgrade, md.overtime, md.incident, rowTotal, '']);
        });
        d3.push(['','','','','','','','']);
      }

      // ── Overtime detail
      const approvedOT = [...safeOT].filter(o=>o.status==='approved').sort((a,b)=>b.hours-a.hours);
      if (approvedOT.length > 0) {
        d3.push(['TOP OVERTIME ENTRIES', 'Engineer', 'Date', 'Day', 'Hours', 'Reason', '', '']);
        approvedOT.slice(0,20).forEach((o,i) => {
          const u = safeUsers.find(x=>x.id===o.userId);
          const dayName = o.date ? new Date(o.date+'T12:00:00').toLocaleDateString('en-GB',{weekday:'short'}) : '';
          d3.push([i+1, u?.name||o.userId, fmtUK(o.date), dayName, o.hours, o.reason||'—', '', '']);
        });
        d3.push(['','','','','','','','']);
      }

      const ws3 = XLSX.utils.aoa_to_sheet(d3);
      ws3['!cols'] = [28,14,14,35,14,14,14,14,14,12].map(w=>({wch:w}));
      ws3['!freeze'] = { xSplit: 0, ySplit: 3 };

      // Style the dashboard sheet
      // Title rows
      styleRow(ws3, 0, 8, { font:{bold:true,sz:16,color:{rgb:'3B82F6'}}, fill:{fgColor:{rgb:'080C18'}} });
      styleRow(ws3, 1, 8, { font:{sz:10,color:{rgb:'94A3B8'}}, fill:{fgColor:{rgb:'080C18'}} });
      styleRow(ws3, 2, 8, { fill:{fgColor:{rgb:'080C18'}} });
      // KPI section header
      styleRow(ws3, 3, 8, { font:{bold:true,color:{rgb:'FFFFFF'}}, fill:{fgColor:{rgb:'0F3460'}}, border:{bottom:{style:'medium',color:{rgb:'3B82F6'}}} });
      // KPI rows: alternating
      kpis.forEach(([, , rgb], i) => {
        const rowIdx = 4 + i;
        const bg = i % 2 === 0 ? '0F1629' : '131D35';
        styleRow(ws3, rowIdx, 4, { fill:{fgColor:{rgb:bg}}, font:{color:{rgb:'E2E8F0'}} });
        // Colour the value cell
        const valCell = XLSX.utils.encode_cell({r:rowIdx, c:1});
        if (ws3[valCell]) ws3[valCell].s = { font:{bold:true,color:{rgb:rgb}}, fill:{fgColor:{rgb:bg}}, alignment:{horizontal:'center'} };
        // Colour the bar cell
        const barCell = XLSX.utils.encode_cell({r:rowIdx, c:3});
        if (ws3[barCell]) ws3[barCell].s = { font:{color:{rgb:rgb}}, fill:{fgColor:{rgb:bg}}, alignment:{horizontal:'left'} };
        // Grand total gets special treatment
        if (i === kpis.length-1) styleRow(ws3, rowIdx, 4, { font:{bold:true,color:{rgb:'6EE7B7'}}, fill:{fgColor:{rgb:'1E3A5F'}}, border:{top:{style:'medium',color:{rgb:'3B82F6'}}} });
      });
      // Engineer section: find its rows
      let eStart = 3 + kpis.length + 2; // approximate — after KPI rows + blank
      // Find actual row by searching d3
      let engSectionRow = -1;
      d3.forEach((row, i) => { if (row[0]==='ENGINEER PERFORMANCE') engSectionRow = i; });
      if (engSectionRow >= 0) {
        styleRow(ws3, engSectionRow, 10, { font:{bold:true,color:{rgb:'FFFFFF'}}, fill:{fgColor:{rgb:'0F3460'}}, border:{bottom:{style:'medium',color:{rgb:'3B82F6'}}} });
        engRows.forEach((_, i) => {
          const ri = engSectionRow + 1 + i;
          const bg = i % 2 === 0 ? '0F1629' : '131D35';
          styleRow(ws3, ri, 10, { fill:{fgColor:{rgb:bg}}, font:{color:{rgb:'E2E8F0'}} });
          // Highlight total column
          const totCell = XLSX.utils.encode_cell({r:ri, c:8});
          if (ws3[totCell]) ws3[totCell].s = { font:{bold:true,color:{rgb:'6EE7B7'}}, fill:{fgColor:{rgb:bg}} };
        });
      }
      // Monthly trend section
      let monthSectionRow = -1;
      d3.forEach((row, i) => { if (row[0]==='MONTHLY TREND') monthSectionRow = i; });
      if (monthSectionRow >= 0) {
        styleRow(ws3, monthSectionRow, 8, { font:{bold:true,color:{rgb:'FFFFFF'}}, fill:{fgColor:{rgb:'0F3460'}}, border:{bottom:{style:'medium',color:{rgb:'3B82F6'}}} });
        months.forEach((_, i) => {
          const ri = monthSectionRow + 1 + i;
          const bg = i % 2 === 0 ? '0F1629' : '131D35';
          styleRow(ws3, ri, 8, { fill:{fgColor:{rgb:bg}}, font:{color:{rgb:'E2E8F0'}} });
          const totCell = XLSX.utils.encode_cell({r:ri, c:6});
          if (ws3[totCell]) ws3[totCell].s = { font:{bold:true,color:{rgb:'A78BFA'}}, fill:{fgColor:{rgb:bg}} };
        });
      }
      // OT section
      let otSectionRow = -1;
      d3.forEach((row, i) => { if (row[0]==='TOP OVERTIME ENTRIES') otSectionRow = i; });
      if (otSectionRow >= 0) {
        styleRow(ws3, otSectionRow, 8, { font:{bold:true,color:{rgb:'FFFFFF'}}, fill:{fgColor:{rgb:'0F3460'}}, border:{bottom:{style:'medium',color:{rgb:'3B82F6'}}} });
        approvedOT.slice(0,20).forEach((_, i) => {
          const ri = otSectionRow + 1 + i;
          const bg = i % 2 === 0 ? '0F1629' : '131D35';
          styleRow(ws3, ri, 8, { fill:{fgColor:{rgb:bg}}, font:{color:{rgb:'E2E8F0'}} });
          const hrsCell = XLSX.utils.encode_cell({r:ri, c:4});
          if (ws3[hrsCell]) ws3[hrsCell].s = { font:{bold:true,color:{rgb:'6EE7B7'}}, fill:{fgColor:{rgb:bg}} };
        });
      }

      // ─────────────────────────────────────────────────────────────────────
      // SHEET 4 — Standby & Worked Hours for Payroll
      // Standby WD + Standby WE + Bank Hol     = Hours on Standby Shifts @ £5/hr <1164>
      // Incidents + Overtime + Upgrade day hrs  = Hours Worked on Standby @ 1.5× <2011>
      // ─────────────────────────────────────────────────────────────────────
      const STANDBY_RATE = 5;    // £5 per standby hour  (pay code 1164)
      const WORKED_MULT  = 1.5;  // 1.5× basic hourly rate (pay code 2011)

      const standbyRate = appSettings?.pay?.standbyRate ?? ONCALL_STANDBY_RATE;
      const workedMult  = appSettings?.pay?.workedMultiplier ?? ONCALL_WORKED_MULTIPLIER;

      const s4Hdrs = [
        'Employment ID',
        'Trigram',
        'Full Name',
        'Period',
        'WE Standby Hrs',
        'WD Standby Hrs',
        'BH Standby Hrs',
        'Hours on Standby Shifts @ £' + standbyRate + ' per hour <1164>',
        'Hours Worked while on Standby Shift @ ' + workedMult + 'x Basic hourly rate <2011>',
      ];

      const s4Rows = safeUsers.map(u => {
        const { oc, incHrs, upgradeHrs, bankHolHrs, overtimeHrs } = getUserData(u, exportStart, exportEnd);
        const weHrs       = oc.standbyWE || 0;
        const wdHrs       = oc.standbyWD || 0;
        const bhHrs       = bankHolHrs   || 0;
        const standbyTotal = weHrs + wdHrs + bhHrs;  // WE + WD + BH = total standby
        const workedTotal  = (incHrs || 0) + (overtimeHrs || 0) + (upgradeHrs || 0);
        return [
          u.employment_id || '—',
          u.id,
          u.name,
          rangeLabel,
          weHrs,
          wdHrs,
          bhHrs,
          standbyTotal,
          workedTotal,
        ];
      });

      // Totals row
      const s4TotRow = ['', 'TOTAL', `${safeUsers.length} engineers`, rangeLabel,
        +s4Rows.reduce((a,r) => a + (parseFloat(r[4]) || 0), 0).toFixed(1),
        +s4Rows.reduce((a,r) => a + (parseFloat(r[5]) || 0), 0).toFixed(1),
        +s4Rows.reduce((a,r) => a + (parseFloat(r[6]) || 0), 0).toFixed(1),
        +s4Rows.reduce((a,r) => a + (parseFloat(r[7]) || 0), 0).toFixed(1),
        +s4Rows.reduce((a,r) => a + (parseFloat(r[8]) || 0), 0).toFixed(1),
      ];

      const ws4Data = [s4Hdrs, ...s4Rows, s4TotRow];
      const ws4     = XLSX.utils.aoa_to_sheet(ws4Data);
      ws4['!cols']  = [14, 8, 22, 20, 14, 14, 14, 46, 52].map(w => ({wch:w}));
      ws4['!freeze']= { xSplit: 3, ySplit: 1 };

      const H4 = { font:{bold:true,color:{rgb:'FFFFFF'}}, fill:{fgColor:{rgb:'0F1629'}}, alignment:{horizontal:'center',wrapText:true}, border:{bottom:{style:'medium',color:{rgb:'10B981'}}} };
      styleRow(ws4, 0, s4Hdrs.length, H4);

      // Columns H (Standby <1164>) and I (Worked <2011>) are the two figures
      // payroll actually key into their system — highlighted green end to
      // end (header cells included) so they read as a matched, unmissable
      // pair rather than two differently-categorised columns.
      const PAYROLL_HDR  = { font:{bold:true,color:{rgb:'FFFFFF'}}, fill:{fgColor:{rgb:'15803D'}}, alignment:{horizontal:'center',wrapText:true}, border:{bottom:{style:'medium',color:{rgb:'22C55E'}}} };
      const PAYROLL_DATA = { fill:{fgColor:{rgb:'064E3B'}}, font:{color:{rgb:'6EE7B7'},bold:true} };
      [7,8].forEach(c => {
        const hdrAddr = XLSX.utils.encode_cell({r:0, c});
        if (ws4[hdrAddr]) ws4[hdrAddr].s = PAYROLL_HDR;
      });

      const standbyColour = PAYROLL_DATA;
      const workedColour  = PAYROLL_DATA;
      const weColour      = { fill:{fgColor:{rgb:'0C2D2D'}}, font:{color:{rgb:'6EE7B7'}} };
      const wdColour      = { fill:{fgColor:{rgb:'0C2820'}}, font:{color:{rgb:'86EFAC'}} };
      const bhColour      = { fill:{fgColor:{rgb:'2D0C0C'}}, font:{color:{rgb:'FCA5A5'}} };

      s4Rows.forEach((_, i) => {
        const bg = i % 2 === 0 ? '0F1629' : '111827';
        styleRow(ws4, i+1, s4Hdrs.length, { fill:{fgColor:{rgb:bg}}, font:{color:{rgb:'E2E8F0'}} });
        const r = i + 1;
        // WE col 4, WD col 5, BH col 6, standby total col 7, worked col 8
        const weAddr = XLSX.utils.encode_cell({r, c:4});
        if (ws4[weAddr]) ws4[weAddr].s = weColour;
        const wdAddr = XLSX.utils.encode_cell({r, c:5});
        if (ws4[wdAddr]) ws4[wdAddr].s = wdColour;
        const bhAddr = XLSX.utils.encode_cell({r, c:6});
        if (ws4[bhAddr]) ws4[bhAddr].s = bhColour;
        const sAddr = XLSX.utils.encode_cell({r, c:7});
        if (ws4[sAddr]) ws4[sAddr].s = standbyColour;
        const wAddr = XLSX.utils.encode_cell({r, c:8});
        if (ws4[wAddr]) ws4[wAddr].s = workedColour;
      });
      styleRow(ws4, s4Rows.length+1, s4Hdrs.length, { fill:{fgColor:{rgb:'1E3A5F'}}, font:{bold:true,color:{rgb:'6EE7B7'}}, border:{top:{style:'medium',color:{rgb:'10B981'}}} });

      // ─────────────────────────────────────────────────────────────────────
      // Build workbook — 4 sheets
      // ─────────────────────────────────────────────────────────────────────
      // ─────────────────────────────────────────────────────────────────────
      // SHEET 5 — Manual Adjustments Audit Trail
      // ─────────────────────────────────────────────────────────────────────
      const s5Hdrs = ['Employment ID','Trigram','Full Name','Date','Category','Hours (+/-)','Reason','Internal Note','Created At'];
      const s5Rows = safeAdj
        .filter(a => (!exportStart || a.date >= exportStart) && (!exportEnd || a.date <= exportEnd))
        .sort((a,b) => (a.date||'').localeCompare(b.date||''))
        .map(a => {
          const u = safeUsers.find(x => x.id === a.userId);
          const cat = [
            { value:'standbyWD', label:'Standby Weekday' }, { value:'workedWD', label:'Worked Weekday' },
            { value:'standbyWE', label:'Standby Weekend' }, { value:'workedWE', label:'Worked Weekend' },
            { value:'incidentHrs', label:'Incident Hours' }, { value:'upgradeHrs', label:'Upgrade Hours' },
            { value:'bankHolHrs', label:'Bank Holiday' },   { value:'overtimeHrs', label:'Overtime' },
          ].find(c => c.value === a.category)?.label || a.category;
          return [
            u?.employment_id || '—', a.userId, u?.name || a.userId,
            fmtUK(a.date), cat,
            (a.hours >= 0 ? '+' : '') + a.hours,
            a.reason || '', a.note || '',
            a.createdAt ? new Date(a.createdAt).toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : '—',
          ];
        });

      const ws5Data = [s5Hdrs, ...s5Rows];
      if (s5Rows.length === 0) ws5Data.push(['No manual adjustments in this period', '', '', '', '', '', '', '', '']);
      const ws5 = XLSX.utils.aoa_to_sheet(ws5Data);
      ws5['!cols'] = [14,8,22,12,18,12,50,30,18].map(w=>({wch:w}));
      ws5['!freeze'] = { xSplit: 3, ySplit: 1 };
      const H5 = { font:{bold:true,color:{rgb:'FFFFFF'}}, fill:{fgColor:{rgb:'78350F'}}, alignment:{horizontal:'center',wrapText:true}, border:{bottom:{style:'medium',color:{rgb:'F59E0B'}}} };
      styleRow(ws5, 0, s5Hdrs.length, H5);
      s5Rows.forEach((r, i) => {
        const bg = i % 2 === 0 ? '0F1629' : '131D35';
        styleRow(ws5, i+1, s5Hdrs.length, { fill:{fgColor:{rgb:bg}}, font:{color:{rgb:'E2E8F0'}} });
        const hrsCell = XLSX.utils.encode_cell({r:i+1, c:5});
        if (ws5[hrsCell]) {
          const isPos = !String(r[5]).startsWith('-');
          ws5[hrsCell].s = { font:{bold:true, color:{rgb: isPos ? '22C55E' : 'EF4444'}}, fill:{fgColor:{rgb:bg}} };
        }
      });

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws3, '📊 Dashboard');
      XLSX.utils.book_append_sheet(wb, ws1, '📋 Hours Summary');
      XLSX.utils.book_append_sheet(wb, ws4, 'Standby & Worked Hours Payroll');
      XLSX.utils.book_append_sheet(wb, ws5, '✏️ Adjustments Audit');
      XLSX.utils.book_append_sheet(wb, ws2, '📅 Daily Detail');

      const fname = `CloudOps-Hours-${(exportStart||'all').replace(/-/g,'')}-${(exportEnd||'time').replace(/-/g,'')}.xlsx`;

      // ── Write to file and also upload to Drive ───────────────────────────────
      const wbBuf = XLSX.write(wb, { bookType:'xlsx', type:'array' });
      XLSX.writeFile(wb, fname);

      // Build log entry
      const logEntry = {
        id:           'exp-' + Date.now(),
        exportedAt:   new Date().toISOString(),
        exportedBy:   safeUsers[0]?.id || 'manager',
        filename:     fname,
        rangeStart:   exportStart || 'all',
        rangeEnd:     exportEnd   || 'all',
        engineerCount: safeUsers.length,
        totalHrs:     s1Rows.reduce((a,r)=>a+(parseFloat(r[5])||0)+(parseFloat(r[6])||0)+(parseFloat(r[7])||0)+(parseFloat(r[8])||0),0),
        driveFileId:  null, // filled in below if Drive upload succeeds
      };

      // Cap logs at 12 (drop oldest)
      const updatedLogs = [logEntry, ...exportLogs].slice(0, 12);

      if (driveToken) {
        try {
          const folderId = await driveGetOrCreateSubfolder(driveToken, 'CloudOps-Payroll-Exports');
          // Upload the .xlsx file to Drive
          const xlsxBlob = new Blob([wbBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
          const uploaded = await driveUploadBlob(driveToken, fname, xlsxBlob, folderId).catch(() => null);
          if (uploaded?.id) updatedLogs[0].driveFileId = uploaded.id;
          // Save the log JSON
          await driveWriteJson(driveToken, 'export_log.json', updatedLogs, folderId);
          setLogMsg(`✅ Exported & saved to Drive — CloudOps-Rota/CloudOps-Payroll-Exports/${fname}`);
        } catch(e) { console.warn('Payroll export Drive save failed:', e); setLogMsg('⚠ Downloaded locally — Drive save failed.'); }
      }
      setExportLogs(updatedLogs);
      setShowExport(false);
      setTab('log'); // Switch to log tab to show the new entry
    } finally {
      setExporting(false);
    }
  };

  // ── Delete a single log entry (and its Drive file) ────────────────────────
  const deleteLogEntry = async (logId) => {
    setDeletingLog(logId);
    try {
      const entry = exportLogs.find(l => l.id === logId);
      if (entry?.driveFileId && driveToken) {
        await driveDeleteFile(driveToken, entry.driveFileId).catch(() => {});
      }
      const updatedLogs = exportLogs.filter(l => l.id !== logId);
      setExportLogs(updatedLogs);
      if (driveToken) {
        const folderId = await driveGetOrCreateSubfolder(driveToken, 'CloudOps-Payroll-Exports');
        await driveWriteJson(driveToken, 'export_log.json', updatedLogs, folderId);
      }
      setLogMsg('🗑 Log entry deleted.');
      setTimeout(() => setLogMsg(''), 4000);
    } catch(e) { console.warn('Delete log entry failed:', e); }
    finally { setDeletingLog(null); }
  };

  // ── Clear all log entries ─────────────────────────────────────────────────
  const clearAllLogs = async () => {
    if (!window.confirm('Delete all export logs and their Drive files? This cannot be undone.')) return;
    setDeletingLog('all');
    try {
      if (driveToken) {
        await Promise.allSettled(
          exportLogs.filter(l => l.driveFileId).map(l => driveDeleteFile(driveToken, l.driveFileId))
        );
        const folderId = await driveGetOrCreateSubfolder(driveToken, 'CloudOps-Payroll-Exports');
        await driveWriteJson(driveToken, 'export_log.json', [], folderId);
      }
      setExportLogs([]);
      setLogMsg('🗑 All logs cleared.');
      setTimeout(() => setLogMsg(''), 4000);
    } catch(e) { console.warn('Clear all logs failed:', e); }
    finally { setDeletingLog(null); }
  };

  // ── Adjustment CRUD ──────────────────────────────────────────────────────
  const ADJ_CATEGORIES = [
    { value: 'standbyWD',   label: 'Standby Weekday',   color: '#93c5fd' },
    { value: 'workedWD',    label: 'Worked Weekday',    color: '#60a5fa' },
    { value: 'standbyWE',   label: 'Standby Weekend',   color: '#a78bfa' },
    { value: 'workedWE',    label: 'Worked Weekend',    color: '#c084fc' },
    { value: 'incidentHrs', label: 'Incident Hours',    color: '#fcd34d' },
    { value: 'upgradeHrs',  label: 'Upgrade Hours',     color: '#6ee7b7' },
    { value: 'bankHolHrs',  label: 'Bank Holiday',      color: '#fca5a5' },
    { value: 'overtimeHrs', label: 'Overtime',          color: '#f472b6' },
  ];

  const openAddAdj = (userId = '') => {
    setEditAdjId(null);
    setAdjForm({ userId: userId || (users[0]?.id || ''), date: new Date().toISOString().slice(0,10), category: 'standbyWD', hours: '', reason: '', note: '' });
    setShowAdjModal(true);
  };

  const openEditAdj = (adj) => {
    setEditAdjId(adj.id);
    setAdjForm({ userId: adj.userId, date: adj.date, category: adj.category, hours: String(adj.hours), reason: adj.reason || '', note: adj.note || '' });
    setShowAdjModal(true);
  };

  const saveAdj = () => {
    if (!adjForm.userId || !adjForm.date || !adjForm.hours || !adjForm.reason.trim()) return;
    const entry = {
      id:          editAdjId || 'adj-' + Date.now(),
      userId:      adjForm.userId,
      date:        adjForm.date,
      category:    adjForm.category,
      hours:       parseFloat(adjForm.hours),
      reason:      adjForm.reason.trim(),
      note:        adjForm.note.trim(),
      createdAt:   editAdjId ? (safeAdj.find(a => a.id === editAdjId)?.createdAt || new Date().toISOString()) : new Date().toISOString(),
      updatedAt:   new Date().toISOString(),
    };
    const updated = editAdjId
      ? safeAdj.map(a => a.id === editAdjId ? entry : a)
      : [...safeAdj, entry];
    if (setPayrollAdjustments) setPayrollAdjustments(updated);
    setShowAdjModal(false);
  };

  const deleteAdj = (id) => {
    if (setPayrollAdjustments) setPayrollAdjustments(safeAdj.filter(a => a.id !== id));
    setAdjConfirmDel(null);
  };

  // ── Summary stats (all time) ──────────────────────────────────────────────
  const totalOCPay       = safeUsers.reduce((s, u) => { const { oc } = getUserData(u); return s + oc.total; }, 0);
  const totalIncidentHrs = safeUsers.reduce((s, u) => { const { incHrs } = getUserData(u); return s + incHrs; }, 0);
  const totalUpgradeHrs  = safeUsers.reduce((s, u) => { const { upgradeHrs } = getUserData(u); return s + upgradeHrs; }, 0);
  const totalOvertimeHrs = safeUsers.reduce((s, u) => { const { overtimeHrs } = getUserData(u); return s + overtimeHrs; }, 0);
  const pendingOTCount   = safeOT.filter(o => o.status === 'pending').length;

  // ── Recalc: purge orphaned INC timesheet entries not linked to any live incident ──
  const [recalcMsg, setRecalcMsg] = useState('');
  const recalcPayroll = () => {
    const liveIds = liveIncidentKeys(safeInc);
    let removed = 0;
    setTimesheets(prev => {
      const updated = {};
      Object.entries(prev || {}).forEach(([uid, entries]) => {
        const before = (entries || []).length;
        updated[uid] = (entries || []).filter(e => {
          if (!e.week || !e.week.startsWith('INC')) return true;
          return liveIds.has(e.week.slice(4).trim());
        });
        removed += before - updated[uid].length;
      });
      return updated;
    });
    const msg = removed > 0
      ? `✅ Removed ${removed} orphaned incident entr${removed === 1 ? 'y' : 'ies'} — figures updated.`
      : '✅ All incident entries match live incidents — nothing to remove.';
    setRecalcMsg(msg);
    setTimeout(() => setRecalcMsg(''), 6000);
  };

  // ── Cycle label helper ─────────────────────────────────────────────────────
  const fmtD = ds => ds ? new Date(ds + 'T12:00:00').toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}) : '—';
  const cycleLabel = `${fmtD(cycleStart)} – ${fmtD(cycleEnd)}`;

  // ── All available payroll cycles from Jan 2026 onwards ────────────────────
  const allCycles = useMemo(() => {
    const cycles = [];
    const now = new Date();
    // Go from Jan 2026 up to 12 months in the future
    let y = 2026, m = 0; // Jan 2026
    while (y < now.getFullYear() + 2 || (y === now.getFullYear() + 1 && m <= now.getMonth())) {
      const cm   = m;
      const cy   = y;
      const endM = cm + 1 >= 12 ? 0 : cm + 1;
      const endY = cm + 1 >= 12 ? cy + 1 : cy;
      const start = `${cy}-${String(cm + 1).padStart(2,'0')}-10`;
      const end   = `${endY}-${String(endM + 1).padStart(2,'0')}-09`;
      const label = new Date(cy, cm, 10).toLocaleDateString('en-GB',{month:'long',year:'numeric'}) + ` (10 ${String(cm+1).padStart(2,'0')} – 09 ${String(endM+1).padStart(2,'0')})`;
      cycles.push({ start, end, label });
      m++; if (m >= 12) { m = 0; y++; }
    }
    return cycles.reverse(); // most recent first
  }, []);

  // Which cycle is currently selected in the overview tab
  const [viewCycleStart, setViewCycleStart] = useState(cycleStart);
  const [viewCycleEnd,   setViewCycleEnd]   = useState(cycleEnd);
  const viewCycleLabel = `${fmtD(viewCycleStart)} – ${fmtD(viewCycleEnd)}`;

  const tabIcons = { overview: '📋', oncall: '🌙', takehome: '💷', adjustments: '✏️', log: '📁', reports: '📊' };

  // ── Engineer self-service view (non-managers) — after all hooks & helpers ──
  if (!isManager) {
    const me = (users || []).find(u => u.id === currentUser);
    if (!me) return <Alert type="warning">⚠ Your profile was not found. Contact MBA47.</Alert>;
    return <EngineerPayrollView
      user={me}
      getUserData={getUserData}
      allCycles={allCycles}
      cycleStart={cycleStart}
      cycleEnd={cycleEnd}
      toil={safeToil}
      timesheets={safeTS}
    />;
  }

  return (
    <div>
      <PageHeader title="Payroll" sub={`Cycle: ${cycleLabel} · manager only`}
        actions={<div style={{ display:'flex', gap:8 }}>
          <button className="btn btn-secondary btn-sm" onClick={runOcCheck}
            title="Re-work every OnCall incident with the 1-hour-minimum rule, update payroll and show the breakdown">
            🔍 Check OnCall Calc
          </button>
          <button className="btn btn-secondary btn-sm" onClick={recalcPayroll}
            title="Cross-check incident timesheet entries against live incidents and remove orphans">
            ♻ Recalc
          </button>
          <button className="btn btn-primary" onClick={() => setShowExport(true)}>📥 Export to Excel</button>
        </div>} />

      {/* Auto-export deadline banner */}
      {autoExportBanner && (
        <div style={{ background: autoExportBanner.isPast ? 'rgba(239,68,68,0.12)' : 'rgba(245,158,11,0.12)',
          border: `1px solid ${autoExportBanner.isPast ? 'rgba(239,68,68,0.35)' : 'rgba(245,158,11,0.35)'}`,
          borderRadius:8, padding:'10px 16px', marginBottom:14, display:'flex', alignItems:'center', gap:12, fontSize:13 }}>
          <span style={{ fontSize:20 }}>{autoExportBanner.isPast ? '🚨' : '⚠️'}</span>
          <div style={{ flex:1 }}>
            <strong style={{ color: autoExportBanner.isPast ? '#fca5a5' : '#fcd34d' }}>
              {autoExportBanner.isPast ? 'Payroll submission overdue!' : 'Payroll due today!'}
            </strong>
            <span style={{ color:'var(--text-secondary)', marginLeft:8, fontSize:12 }}>
              The 11th business day deadline {autoExportBanner.isPast ? `was ${fmtD(autoExportBanner.deadline)}` : 'is today'} — export to Excel and submit to payroll.
            </span>
          </div>
          <button className="btn btn-primary btn-sm" onClick={() => setShowExport(true)}>📥 Export Now</button>
        </div>
      )}

      {recalcMsg && <Alert type="success" style={{ marginBottom:12 }}>{recalcMsg}</Alert>}
      {logMsg    && <Alert type="success" style={{ marginBottom:12 }}>{logMsg}</Alert>}

      {/* KPI bar — always visible */}
      <div className="grid-4 mb-16">
        <StatCard label="Incident Hours"   value={`${totalIncidentHrs}h`} sub="Auto-logged from incidents"  accent="#f59e0b" icon="🚨"
          onClick={goToIncidents ? () => goToIncidents({ uid: 'all', dateFrom: viewCycleStart, dateTo: viewCycleEnd, status: 'all' }) : undefined} />
        <StatCard label="Upgrade Hours"    value={`${totalUpgradeHrs}h`}  sub="Approved upgrade days"       accent="#818cf8" icon="⬆" />
        <StatCard label="Overtime Hours"   value={`${totalOvertimeHrs}h`} sub="Approved overtime"           accent="#10b981" icon="🕐" />
        <StatCard label="Pending OT"       value={pendingOTCount}          sub="Awaiting approval"           accent="#f59e0b" icon="⏳" />
      </div>

      {/* ── Tab buttons ───────────────────────────────────────────────────── */}
      <div className="payroll-tab-bar">
        {[
          { id:'overview',     label:'Hours Summary' },
          { id:'oncall',       label:'On-Call Breakdown' },
          { id:'takehome',     label:'Take-Home' },
          { id:'adjustments',  label:'Adjustments', badge: safeAdj.length || null },
          { id:'log',          label:'Export Log', badge: exportLogs.length || null },
          { id:'reports',      label:'Reports' },
        ].map(({ id, label, badge }) => (
          <div key={id} className={`payroll-tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>
            <span>{tabIcons[id]}</span>
            <span>{label}</span>
            {badge != null && <span className="tab-badge">{badge}</span>}
          </div>
        ))}
      </div>

      {/* ── TAB: Overview ─────────────────────────────────────────────────── */}
      {tab === 'overview' && (
        <div className="card mb-16" style={{ overflowX:'auto' }}>
          {/* Cycle selector */}
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:14, flexWrap:'wrap', gap:10 }}>
            <div style={{ display:'flex', alignItems:'center', gap:10 }}>
              <div className="card-title" style={{ marginBottom:0 }}>On-Call Hours</div>
              <div style={{ fontSize:11, color:'var(--text-muted)', fontFamily:'DM Mono', background:'rgba(0,194,255,0.07)', border:'1px solid rgba(0,194,255,0.15)', borderRadius:5, padding:'2px 8px' }}>
                {viewCycleLabel}
              </div>
            </div>
            <div style={{ display:'flex', alignItems:'center', gap:8 }}>
              <label style={{ fontSize:11, color:'var(--text-muted)', fontFamily:'DM Mono', whiteSpace:'nowrap' }}>Cycle:</label>
              <select className="input" style={{ fontSize:12, padding:'5px 10px', minWidth:260, fontFamily:'DM Mono' }}
                value={viewCycleStart}
                onChange={e => {
                  const c = allCycles.find(c => c.start === e.target.value);
                  if (c) { setViewCycleStart(c.start); setViewCycleEnd(c.end); }
                }}>
                {allCycles.map(c => (
                  <option key={c.start} value={c.start}
                    style={{ background:'var(--bg-card)', color:'var(--text-primary)' }}>
                    {c.start === cycleStart ? `▶ ` : ''}{c.label}
                  </option>
                ))}
              </select>
              {viewCycleStart !== cycleStart && (
                <button className="btn btn-secondary btn-sm" onClick={() => { setViewCycleStart(cycleStart); setViewCycleEnd(cycleEnd); }}>
                  ↩ Current
                </button>
              )}
            </div>
          </div>
          <table style={{ minWidth:950, tableLayout:'fixed', width:'100%' }}>
            <colgroup>
              <col style={{ width:200 }} /><col style={{ width:90 }} /><col style={{ width:90 }} />
              <col style={{ width:90 }} /><col style={{ width:90 }} /><col style={{ width:80 }} />
              <col style={{ width:80 }} /><col style={{ width:80 }} /><col style={{ width:80 }} />
              <col style={{ width:75 }} />
            </colgroup>
            <thead>
              <tr>
                <th style={{ textAlign:'left' }}>Engineer</th>
                <th style={{ textAlign:'right', color:'#93c5fd' }}>Standby WD</th>
                <th style={{ textAlign:'right', color:'#93c5fd' }}>Worked WD</th>
                <th style={{ textAlign:'right', color:'#a78bfa' }}>Standby WE</th>
                <th style={{ textAlign:'right', color:'#a78bfa' }}>Worked WE</th>
                <th style={{ textAlign:'right', color:'#f59e0b' }}>Incidents</th>
                <th style={{ textAlign:'right', color:'#818cf8' }}>Upgrades</th>
                <th style={{ textAlign:'right', color:'#fca5a5' }}>Bank Hol</th>
                <th style={{ textAlign:'right', color:'#e879f9' }}>Overtime</th>
                <th style={{ textAlign:'right' }}>TOIL Bal.</th>
              </tr>
            </thead>
            <tbody>
              {safeUsers.map(u => {
                const { oc, tb, incHrs, upgradeHrs, bankHolHrs, overtimeHrs, userAdj } = getUserData(u, viewCycleStart, viewCycleEnd);
                const hasAdj = userAdj && userAdj.length > 0;
                const netAdj = hasAdj ? userAdj.reduce((s,a) => s + (+a.hours||0), 0) : 0;
                return (
                  <tr key={u.id}>
                    <td><div style={{ display:'flex', gap:8, alignItems:'center' }}><Avatar user={u} size={24} /><div><div style={{ display:'flex', gap:5, alignItems:'center', fontSize:12 }}>{u.name}{hasAdj && <span title={`${userAdj.length} manual adjustment(s): net ${netAdj >= 0 ? '+' : ''}${Math.round(netAdj*10)/10}h`} style={{ background:'rgba(245,158,11,0.15)', color:'#fcd34d', border:'1px solid rgba(245,158,11,0.3)', padding:'1px 5px', borderRadius:4, fontSize:9, fontWeight:700, cursor:'pointer' }} onClick={() => setTab('adjustments')}>✎ {userAdj.length}</span>}</div><div style={{ fontSize:10, color:'var(--text-muted)', fontFamily:'DM Mono' }}>{u.id}</div></div></div></td>
                    <td style={{ fontFamily:'DM Mono', fontSize:12, color:'#93c5fd', textAlign:'right' }}>{oc.standbyWD}h</td>
                    <td style={{ fontFamily:'DM Mono', fontSize:12, color:'#93c5fd', textAlign:'right' }}>{oc.workedWD}h</td>
                    <td style={{ fontFamily:'DM Mono', fontSize:12, color:'#a78bfa', textAlign:'right' }}>{oc.standbyWE}h</td>
                    <td style={{ fontFamily:'DM Mono', fontSize:12, color:'#a78bfa', textAlign:'right' }}>{oc.workedWE}h</td>
                    <td
                      style={{
                        fontFamily:'DM Mono', fontSize:12, color:incHrs>0?'#f59e0b':'var(--text-muted)', textAlign:'right',
                        cursor: incHrs>0 && goToIncidents ? 'pointer' : 'default',
                        textDecoration: incHrs>0 && goToIncidents ? 'underline' : 'none',
                        textDecorationStyle: 'dotted', textUnderlineOffset: 3,
                      }}
                      title={incHrs>0 && goToIncidents ? `View ${u.name}'s incidents for this cycle` : undefined}
                      onClick={() => {
                        if (incHrs<=0 || !goToIncidents) return;
                        goToIncidents({ uid: u.id, dateFrom: viewCycleStart, dateTo: viewCycleEnd, status: 'all' });
                      }}
                    >{incHrs>0?`${incHrs}h`:'—'}</td>
                    <td style={{ fontFamily:'DM Mono', fontSize:12, color:upgradeHrs>0?'#818cf8':'var(--text-muted)', textAlign:'right' }}>{upgradeHrs>0?`${upgradeHrs}h`:'—'}</td>
                    <td style={{ fontFamily:'DM Mono', fontSize:12, color:bankHolHrs>0?'#fca5a5':'var(--text-muted)', textAlign:'right' }}>{bankHolHrs>0?`${bankHolHrs}h`:'—'}</td>
                    <td style={{ fontFamily:'DM Mono', fontSize:12, color:overtimeHrs>0?'#e879f9':'var(--text-muted)', fontWeight:overtimeHrs>0?700:400, textAlign:'right' }}>{overtimeHrs>0?`${overtimeHrs}h`:'—'}</td>
                    <td style={{ fontFamily:'DM Mono', fontSize:12, color:tb.balance>0?'#38bdf8':'#fca5a5', textAlign:'right' }}>{tb.balance}h</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div style={{ marginTop:10, fontSize:11, color:'var(--text-muted)' }}>
            Daily: 10am–7pm · Weekday OC: 7pm–7am · Weekend OC: Fri 7pm–Mon 7am · Bank Hol OC: 9am–7am · Overtime: manager-approved only
          </div>
        </div>
      )}

      {/* ── TAB: On-Call Breakdown ────────────────────────────────────────── */}
      {tab === 'oncall' && (
        <OnCallBreakdownTab
          users={safeUsers} rota={safeRota} holidays={safeHolidays} bhList={bhList}
          viewCycleStart={viewCycleStart} viewCycleEnd={viewCycleEnd}
          setViewCycleStart={setViewCycleStart} setViewCycleEnd={setViewCycleEnd}
          allCycles={allCycles} fmtD={fmtD} standbyRate={ONCALL_STANDBY_RATE}
        />
      )}

      {/* ── TAB: Take-Home ────────────────────────────────────────────────── */}
      {tab === 'takehome' && (
        <>
          <div style={{ fontSize:12, color:'var(--text-muted)', marginBottom:14 }}>
            💷 Estimated take-home after UK Income Tax, National Insurance (2025-26), pension and student loan. Based on annualised on-call pay.
          </div>
          <div className="grid-2 mb-16">
            {safeUsers.map(u => {
              const { p, annual, oc, incHrs } = getUserData(u, cycleStart, cycleEnd);
              const annualOC = oc.total * 12;
              const tx = calcUKTax(annual + annualOC, { pensionPct:p.pensionPct||0, studentLoan:p.studentLoan||false });
              return (
                <div key={u.id} className="card">
                  <div style={{ display:'flex', gap:10, alignItems:'center', marginBottom:10 }}>
                    <Avatar user={u} size={28} />
                    <div style={{ flex:1 }}>
                      <div style={{ fontSize:13, fontWeight:600 }}>{u.name}</div>
                      <div style={{ fontSize:11, color:'var(--text-muted)' }}>
                        £{annual.toLocaleString()}/yr base · Eff. rate: {(tx.effectiveRate*100).toFixed(1)}%
                        {incHrs>0 && <span style={{ color:'#f59e0b', marginLeft:6 }}>· 🚨 {incHrs}h incident</span>}
                      </div>
                    </div>
                  </div>
                  <div style={{ background:'rgba(30,64,175,0.1)', borderRadius:8, padding:'8px 12px', marginBottom:10, fontSize:11 }}>
                    <div style={{ display:'flex', justifyContent:'space-between', marginBottom:3 }}><span style={{ color:'var(--text-muted)' }}>Annual gross (inc. OC)</span><span style={{ fontFamily:'DM Mono' }}>£{Math.round(tx.annualGross).toLocaleString()}</span></div>
                    <div style={{ display:'flex', justifyContent:'space-between', marginBottom:3 }}><span style={{ color:'#fca5a5' }}>Income Tax</span><span style={{ fontFamily:'DM Mono', color:'#fca5a5' }}>-£{Math.round(tx.incomeTax).toLocaleString()}</span></div>
                    <div style={{ display:'flex', justifyContent:'space-between', marginBottom:3 }}><span style={{ color:'#fcd34d' }}>National Insurance</span><span style={{ fontFamily:'DM Mono', color:'#fcd34d' }}>-£{Math.round(tx.ni).toLocaleString()}</span></div>
                    {(p.pensionPct||0)>0 && <div style={{ display:'flex', justifyContent:'space-between', marginBottom:3 }}><span style={{ color:'#93c5fd' }}>Pension ({p.pensionPct}%)</span><span style={{ fontFamily:'DM Mono', color:'#93c5fd' }}>-£{Math.round(tx.pension).toLocaleString()}</span></div>}
                    {p.studentLoan && <div style={{ display:'flex', justifyContent:'space-between', marginBottom:3 }}><span style={{ color:'#c4b5fd' }}>Student Loan Plan 2</span><span style={{ fontFamily:'DM Mono', color:'#c4b5fd' }}>-£{Math.round(tx.slRepay).toLocaleString()}</span></div>}
                    <div style={{ display:'flex', justifyContent:'space-between', borderTop:'1px solid var(--border)', paddingTop:4, marginTop:4 }}><span style={{ fontWeight:600 }}>Annual take-home</span><span style={{ fontFamily:'DM Mono', fontWeight:700, color:'#6ee7b7' }}>£{Math.round(tx.annualNet).toLocaleString()}</span></div>
                  </div>
                  <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:6, fontSize:11 }}>
                    {[['Monthly','monthly'],['Weekly','weekly'],['Daily','daily'],['Hourly','hourly']].map(([label,key]) => (
                      <div key={key} style={{ background:'rgba(30,64,175,0.15)', borderRadius:6, padding:'6px 8px', textAlign:'center' }}>
                        <div style={{ color:'var(--text-muted)', marginBottom:2, fontSize:10 }}>{label}</div>
                        <div style={{ fontWeight:700, color:'#10b981', fontFamily:'DM Mono', fontSize:12 }}>£{tx[key].net.toFixed(key==='hourly'?2:0)}</div>
                        <div style={{ color:'var(--text-muted)', fontSize:9 }}>gross £{tx[key].gross.toFixed(key==='hourly'?2:0)}</div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ── TAB: Export Log ───────────────────────────────────────────────── */}
      {tab === 'log' && (
        <div className="card mb-16">
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:12 }}>
            <div className="card-title">📁 Payroll Export Log</div>
            <div style={{ display:'flex', gap:8, alignItems:'center' }}>
              <span style={{ fontSize:11, color:'var(--text-muted)', fontFamily:'DM Mono' }}>
                {exportLogs.length}/12 entries · Files saved to Drive
              </span>
              {exportLogs.length > 0 && (
                <button className="btn btn-danger btn-sm" onClick={clearAllLogs} disabled={deletingLog === 'all'}>
                  {deletingLog === 'all' ? '⏳…' : '🗑 Clear All'}
                </button>
              )}
            </div>
          </div>
          {exportLogs.length === 0 ? (
            <div style={{ color:'var(--text-muted)', fontSize:13, padding:'24px 0', textAlign:'center' }}>
              <div style={{ fontSize:32, marginBottom:8 }}>📭</div>
              No exports yet. Each Excel export is automatically logged here and saved to
              <code style={{ margin:'0 4px' }}>CloudOps-Rota/CloudOps-Payroll-Exports/</code> in Google Drive.
            </div>
          ) : (
            <div style={{ overflowX:'auto' }}>
              <table style={{ width:'100%' }}>
                <thead>
                  <tr>
                    <th>Date / Time</th>
                    <th>File Name</th>
                    <th>Period</th>
                    <th style={{ textAlign:'center' }}>Engineers</th>
                    <th style={{ textAlign:'right' }}>Total Hrs</th>
                    <th style={{ textAlign:'center' }}>Drive</th>
                    <th style={{ textAlign:'center' }}>Delete</th>
                  </tr>
                </thead>
                <tbody>
                  {exportLogs.map(log => (
                    <tr key={log.id}>
                      <td style={{ fontFamily:'DM Mono', fontSize:11, color:'var(--text-muted)', whiteSpace:'nowrap' }}>
                        {new Date(log.exportedAt).toLocaleString('en-GB',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'})}
                      </td>
                      <td style={{ fontFamily:'DM Mono', fontSize:11, color:'#93c5fd' }}>{log.filename}</td>
                      <td style={{ fontSize:11, whiteSpace:'nowrap' }}>
                        {log.rangeStart === 'all' ? 'All time' : `${fmtD(log.rangeStart)} → ${fmtD(log.rangeEnd)}`}
                      </td>
                      <td style={{ textAlign:'center', fontFamily:'DM Mono', fontSize:12 }}>{log.engineerCount}</td>
                      <td style={{ textAlign:'right', fontFamily:'DM Mono', fontSize:12, color:'#6ee7b7' }}>{Math.round(log.totalHrs)}h</td>
                      <td style={{ textAlign:'center' }}>
                        {log.driveFileId
                          ? <span title="Saved in Google Drive" style={{ fontSize:16 }}>✅</span>
                          : <span title="No Drive file" style={{ fontSize:14, color:'var(--text-muted)' }}>—</span>
                        }
                      </td>
                      <td style={{ textAlign:'center' }}>
                        <button className="btn btn-danger btn-sm"
                          onClick={() => deleteLogEntry(log.id)}
                          disabled={deletingLog === log.id}
                          title="Delete this log entry and its Drive file">
                          {deletingLog === log.id ? '⏳' : '🗑'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ marginTop:10, fontSize:11, color:'var(--text-muted)' }}>
                Deleting an entry also permanently removes the .xlsx file from Google Drive.
                Max 12 entries stored — oldest are auto-removed on each new export.
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── TAB: Reports ──────────────────────────────────────────────────── */}
      {tab === 'reports' && (
        <PayrollReports
          users={safeUsers}
          timesheets={safeTS}
          incidents={safeInc}
          upgrades={safeUpgrades}
          overtime={safeOT}
          toil={safeToil}
          rota={safeRota}
          holidays={safeHolidays}
          payconfig={safePay}
          allCycles={allCycles}
          cycleStart={cycleStart}
          cycleEnd={cycleEnd}
          getUserData={getUserData}
          fmtD={fmtD}
        />
      )}

      {/* ── TAB: Adjustments ──────────────────────────────────────────────── */}
      {tab === 'adjustments' && (
        <div>
          {/* Header row */}
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:16, flexWrap:'wrap', gap:10 }}>
            <div>
              <div style={{ fontSize:15, fontWeight:700, color:'var(--text-primary)' }}>Manual Hour Adjustments</div>
              <div style={{ fontSize:11, color:'var(--text-muted)', marginTop:3 }}>
                Add or correct hours for any category. Each adjustment requires a written justification and is shown as an audit trail.
              </div>
            </div>
            <button className="btn btn-primary" onClick={() => openAddAdj()}>
              ＋ Add Adjustment
            </button>
          </div>

          {/* Info banner */}
          <div style={{ background:'rgba(245,158,11,0.08)', border:'1px solid rgba(245,158,11,0.22)', borderRadius:8, padding:'10px 14px', marginBottom:16, fontSize:12, color:'#fcd34d', display:'flex', gap:10, alignItems:'flex-start' }}>
            <span style={{ fontSize:18, flexShrink:0 }}>⚠️</span>
            <div>
              <strong>Adjustments directly modify payroll figures.</strong> Use only to correct genuine errors (e.g. missed rota entries, system import failures). Every adjustment is logged with the reason and timestamp and appears in Excel exports.
            </div>
          </div>

          {/* Filters */}
          <div style={{ display:'flex', gap:8, flexWrap:'wrap', alignItems:'center', marginBottom:14, background:'rgba(255,255,255,0.03)', border:'1px solid rgba(255,255,255,0.08)', borderRadius:8, padding:'10px 14px' }}>
            <select className="input" style={{ fontSize:12, padding:'5px 8px', minWidth:160 }}
              value={adjFilter.user} onChange={e => setAdjFilter(f => ({ ...f, user: e.target.value }))}>
              <option value="all">All Engineers</option>
              {users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
            <select className="input" style={{ fontSize:12, padding:'5px 8px', minWidth:180 }}
              value={adjFilter.category} onChange={e => setAdjFilter(f => ({ ...f, category: e.target.value }))}>
              <option value="all">All Categories</option>
              {ADJ_CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            <div style={{ marginLeft:'auto', fontSize:11, color:'var(--text-muted)', fontFamily:'DM Mono' }}>
              {safeAdj.filter(a =>
                (adjFilter.user === 'all' || a.userId === adjFilter.user) &&
                (adjFilter.category === 'all' || a.category === adjFilter.category)
              ).length} entries
            </div>
          </div>

          {/* Adjustments table */}
          {(() => {
            const filtered = safeAdj
              .filter(a =>
                (adjFilter.user === 'all' || a.userId === adjFilter.user) &&
                (adjFilter.category === 'all' || a.category === adjFilter.category)
              )
              .sort((a,b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

            if (filtered.length === 0) return (
              <div style={{ textAlign:'center', padding:'52px 20px', color:'var(--text-muted)' }}>
                <div style={{ fontSize:36, marginBottom:10 }}>✏️</div>
                <div style={{ fontSize:14, fontWeight:600, color:'var(--text-secondary)' }}>No adjustments yet</div>
                <div style={{ fontSize:12, marginTop:4 }}>Click "Add Adjustment" to manually correct hours for any engineer.</div>
              </div>
            );

            return (
              <div style={{ overflowX:'auto', border:'1px solid rgba(255,255,255,0.08)', borderRadius:10 }}>
                <table style={{ width:'100%', borderCollapse:'collapse', minWidth:780 }}>
                  <thead>
                    <tr style={{ background:'rgba(255,255,255,0.03)' }}>
                      {['Engineer','Date','Category','Hours','Reason','Note','Created',''].map(h => (
                        <th key={h} style={{ padding:'9px 12px', borderBottom:'1px solid rgba(255,255,255,0.08)', fontSize:10, fontWeight:700, color:'var(--text-muted)', textTransform:'uppercase', letterSpacing:'0.5px', textAlign: h === 'Hours' ? 'right' : 'left', whiteSpace:'nowrap' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map(adj => {
                      const u   = users.find(x => x.id === adj.userId);
                      const cat = ADJ_CATEGORIES.find(c => c.value === adj.category);
                      const isPos = adj.hours >= 0;
                      return (
                        <tr key={adj.id} style={{ borderBottom:'1px solid rgba(255,255,255,0.04)' }}>
                          <td style={{ padding:'9px 12px' }}>
                            <div style={{ display:'flex', alignItems:'center', gap:7 }}>
                              <Avatar user={u} size={22} />
                              <span style={{ fontSize:12 }}>{u?.name || adj.userId}</span>
                            </div>
                          </td>
                          <td style={{ padding:'9px 12px', fontFamily:'DM Mono', fontSize:11, color:'var(--text-secondary)', whiteSpace:'nowrap' }}>
                            {adj.date ? new Date(adj.date + 'T12:00:00').toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}) : '—'}
                          </td>
                          <td style={{ padding:'9px 12px' }}>
                            <span style={{ background: (cat?.color || '#888') + '20', color: cat?.color || '#888', border:`1px solid ${(cat?.color||'#888')}40`, padding:'2px 8px', borderRadius:5, fontSize:11, fontWeight:700 }}>
                              {cat?.label || adj.category}
                            </span>
                          </td>
                          <td style={{ padding:'9px 12px', fontFamily:'DM Mono', fontSize:13, textAlign:'right', fontWeight:800, color: isPos ? '#22c55e' : '#ef4444' }}>
                            {isPos ? '+' : ''}{adj.hours}h
                          </td>
                          <td style={{ padding:'9px 12px', fontSize:12, color:'var(--text-secondary)', maxWidth:220 }}>
                            <div style={{ display:'flex', alignItems:'flex-start', gap:6 }}>
                              <span style={{ flexShrink:0, color: isPos ? '#22c55e' : '#f59e0b', fontSize:13 }}>{isPos ? '✎' : '⚠'}</span>
                              <span style={{ wordBreak:'break-word' }}>{adj.reason}</span>
                            </div>
                          </td>
                          <td style={{ padding:'9px 12px', fontSize:11, color:'var(--text-muted)', maxWidth:160, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                            {adj.note || '—'}
                          </td>
                          <td style={{ padding:'9px 12px', fontSize:10, color:'var(--text-muted)', fontFamily:'DM Mono', whiteSpace:'nowrap' }}>
                            {adj.createdAt ? new Date(adj.createdAt).toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}) : '—'}
                            {adj.updatedAt && adj.updatedAt !== adj.createdAt && (
                              <div style={{ fontSize:9, opacity:0.6 }}>edited</div>
                            )}
                          </td>
                          <td style={{ padding:'9px 12px' }}>
                            <div style={{ display:'flex', gap:4 }}>
                              <button onClick={() => openEditAdj(adj)}
                                style={{ padding:'3px 8px', background:'rgba(255,255,255,0.05)', border:'1px solid rgba(255,255,255,0.1)', borderRadius:5, color:'var(--text-secondary)', fontSize:11, cursor:'pointer' }}>✏</button>
                              <button onClick={() => setAdjConfirmDel(adj.id)}
                                style={{ padding:'3px 8px', background:'rgba(239,68,68,0.07)', border:'1px solid rgba(239,68,68,0.18)', borderRadius:5, color:'#ef4444', fontSize:11, cursor:'pointer' }}>🗑</button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            );
          })()}

          {/* Per-engineer summary of adjustments */}
          {safeAdj.length > 0 && (
            <div style={{ marginTop:18 }}>
              <div style={{ fontSize:13, fontWeight:700, color:'var(--text-primary)', marginBottom:8 }}>Net Adjustment by Engineer</div>
              <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(260px, 1fr))', gap:10 }}>
                {users.map(u => {
                  const uAdj = safeAdj.filter(a => a.userId === u.id);
                  if (uAdj.length === 0) return null;
                  const net = uAdj.reduce((s, a) => s + (+a.hours || 0), 0);
                  const byCategory = {};
                  uAdj.forEach(a => { byCategory[a.category] = (byCategory[a.category] || 0) + (+a.hours || 0); });
                  return (
                    <div key={u.id} style={{ background:'rgba(255,255,255,0.03)', border:'1px solid rgba(255,255,255,0.08)', borderRadius:10, padding:'12px 14px' }}>
                      <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10 }}>
                        <Avatar user={u} size={26} />
                        <div>
                          <div style={{ fontSize:12, fontWeight:700 }}>{u.name}</div>
                          <div style={{ fontSize:10, color:'var(--text-muted)' }}>{uAdj.length} adjustment{uAdj.length !== 1 ? 's' : ''} · net <span style={{ color: net >= 0 ? '#22c55e' : '#ef4444', fontFamily:'DM Mono', fontWeight:700 }}>{net >= 0 ? '+' : ''}{Math.round(net*10)/10}h</span></div>
                        </div>
                      </div>
                      {Object.entries(byCategory).map(([cat, hrs]) => {
                        const catDef = ADJ_CATEGORIES.find(c => c.value === cat);
                        return (
                          <div key={cat} style={{ display:'flex', justifyContent:'space-between', fontSize:11, marginBottom:4, alignItems:'center' }}>
                            <span style={{ color:'var(--text-muted)' }}>{catDef?.label || cat}</span>
                            <span style={{ fontFamily:'DM Mono', fontWeight:700, color: hrs >= 0 ? '#22c55e' : '#ef4444' }}>{hrs >= 0 ? '+' : ''}{Math.round(hrs*10)/10}h</span>
                          </div>
                        );
                      })}
                      <button onClick={() => openAddAdj(u.id)}
                        style={{ marginTop:8, width:'100%', padding:'5px 0', background:'rgba(255,255,255,0.04)', border:'1px solid rgba(255,255,255,0.08)', borderRadius:6, color:'var(--text-muted)', fontSize:11, cursor:'pointer', fontWeight:600 }}>
                        + Add for {u.name.split(' ')[0]}
                      </button>
                    </div>
                  );
                }).filter(Boolean)}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── OnCall incident calc check ───────────────────────────────────── */}
      {ocCheck && (
        <Modal title="🔍 OnCall Incident Calculation" onClose={() => setOcCheck(null)} wide>
          <div style={{ display:'flex', flexDirection:'column', gap:12, paddingTop:8 }}>
            <Alert type={ocCheck.changes.length ? 'warning' : 'success'}>
              {ocCheck.changes.length
                ? <>Payroll was out of date for <strong>{ocCheck.changes.length}</strong> engineer-day{ocCheck.changes.length !== 1 ? 's' : ''} and has now been <strong>updated</strong>.</>
                : <>✅ Payroll already matches the rules — nothing needed changing.</>}
              {' '}Total incident hours across all history: <strong>{Math.round(ocCheck.total * 10) / 10}h</strong>.
            </Alert>
            <div style={{ fontSize:11, color:'var(--text-muted)' }}>
              Rules: only OnCall time counts (Mon–Fri 18:00–09:00, weekends, bank holidays) · 1 hour minimum per call-out · incidents starting inside an hour already being paid are one call-out, paid from the earliest start to the latest finish rounded UP to the next whole hour.
            </div>
            {ocCheck.changes.length > 0 && (
              <div className="card" style={{ padding:10 }}>
                <div style={{ fontSize:12, fontWeight:700, marginBottom:6 }}>Changed</div>
                {ocCheck.changes.slice(0, 40).map(c => (
                  <div key={c.uid + c.date} style={{ display:'flex', justifyContent:'space-between', fontSize:12, padding:'2px 0' }}>
                    <span>{safeUsers.find(u => u.id === c.uid)?.name || c.uid} · {c.date}</span>
                    <span style={{ fontFamily:'DM Mono' }}><span style={{ color:'#fca5a5' }}>{Math.round(c.was*100)/100}h</span> → <span style={{ color:'#6ee7b7', fontWeight:700 }}>{Math.round(c.now*100)/100}h</span></span>
                  </div>
                ))}
              </div>
            )}
            <div style={{ fontSize:12, fontWeight:700 }}>Breakdown (newest first)</div>
            <div style={{ maxHeight:340, overflowY:'auto' }}>
              <table style={{ width:'100%', fontSize:11 }}>
                <thead><tr><th style={{ textAlign:'left' }}>Engineer</th><th style={{ textAlign:'left' }}>Date</th><th style={{ textAlign:'left' }}>Incidents</th><th style={{ textAlign:'left' }}>Call-outs paid</th><th style={{ textAlign:'right' }}>Hours</th></tr></thead>
                <tbody>
                  {ocCheck.detail.slice(0, 120).map(d => (
                    <tr key={d.uid + d.date}>
                      <td>{safeUsers.find(u => u.id === d.uid)?.name?.split(' ')[0] || d.uid}</td>
                      <td style={{ fontFamily:'DM Mono', whiteSpace:'nowrap' }}>{d.date}</td>
                      <td style={{ maxWidth:260 }}>
                        {d.incidents.map(i => (
                          <div key={i.id} style={{ overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', color: i.inWindow === false ? '#f59e0b' : 'inherit' }} title={i.title}>
                            {(i.start || '').slice(11, 16)}–{(i.end || '').slice(11, 16)} {i.title}{i.inWindow === false ? ' (standard hours — not paid)' : ''}
                          </div>
                        ))}
                      </td>
                      <td style={{ fontFamily:'DM Mono' }}>
                        {d.clusters.map((c, k) => <div key={k}>{fmtAbs(c.start)}–{fmtAbs(c.end)} → {c.paid / 60}h</div>)}
                        {d.untimedHrs > 0 && <div>untimed → {d.untimedHrs}h</div>}
                        {d.clusters.length === 0 && d.untimedHrs === 0 && <div style={{ color:'var(--text-muted)' }}>none in OnCall window</div>}
                      </td>
                      <td style={{ textAlign:'right', fontFamily:'DM Mono', fontWeight:700, color:'#6ee7b7' }}>{d.hours}h</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ display:'flex', justifyContent:'flex-end' }}><button className="btn btn-primary" onClick={() => setOcCheck(null)}>Close</button></div>
          </div>
        </Modal>
      )}

      {/* ── Adjustment add/edit modal ───────────────────────────────────────── */}
      {showAdjModal && (
        <Modal title={editAdjId ? 'Edit Adjustment' : 'Add Manual Hour Adjustment'} onClose={() => setShowAdjModal(false)}>
          <div style={{ display:'flex', flexDirection:'column', gap:14 }}>

            <div style={{ background:'rgba(245,158,11,0.07)', border:'1px solid rgba(245,158,11,0.2)', borderRadius:7, padding:'8px 12px', fontSize:12, color:'#fcd34d' }}>
              ⚠ Adjustments are permanently logged. A clear reason is mandatory for audit purposes.
            </div>

            <div>
              <div style={{ fontSize:11, color:'var(--text-muted)', marginBottom:5, fontWeight:700, textTransform:'uppercase', letterSpacing:'0.6px' }}>Engineer</div>
              <select className="input" value={adjForm.userId} onChange={e => setAdjForm(f => ({ ...f, userId: e.target.value }))}>
                {users.map(u => <option key={u.id} value={u.id}>{u.name} ({u.id})</option>)}
              </select>
            </div>

            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12 }}>
              <div>
                <div style={{ fontSize:11, color:'var(--text-muted)', marginBottom:5, fontWeight:700, textTransform:'uppercase', letterSpacing:'0.6px' }}>Date</div>
                <input type="date" className="input" value={adjForm.date} onChange={e => setAdjForm(f => ({ ...f, date: e.target.value }))} />
              </div>
              <div>
                <div style={{ fontSize:11, color:'var(--text-muted)', marginBottom:5, fontWeight:700, textTransform:'uppercase', letterSpacing:'0.6px' }}>Hours <span style={{ color:'var(--text-muted)', fontWeight:400, textTransform:'none' }}>(negative to deduct)</span></div>
                <input type="number" className="input" step="0.5" value={adjForm.hours} onChange={e => setAdjForm(f => ({ ...f, hours: e.target.value }))} placeholder="e.g. 4 or -2" />
              </div>
            </div>

            <div>
              <div style={{ fontSize:11, color:'var(--text-muted)', marginBottom:8, fontWeight:700, textTransform:'uppercase', letterSpacing:'0.6px' }}>Category</div>
              <div style={{ display:'grid', gridTemplateColumns:'repeat(4, 1fr)', gap:6 }}>
                {ADJ_CATEGORIES.map(c => (
                  <div key={c.value} onClick={() => setAdjForm(f => ({ ...f, category: c.value }))}
                    style={{ padding:'7px 4px', textAlign:'center', borderRadius:7, cursor:'pointer', fontSize:10, fontWeight:700, lineHeight:1.3,
                      background: adjForm.category === c.value ? c.color + '22' : 'rgba(255,255,255,0.03)',
                      border: `1.5px solid ${adjForm.category === c.value ? c.color + '80' : 'rgba(255,255,255,0.08)'}`,
                      color: adjForm.category === c.value ? c.color : 'var(--text-muted)',
                      transition:'all 0.15s' }}>
                    {c.label}
                  </div>
                ))}
              </div>
            </div>

            <div>
              <div style={{ fontSize:11, color:'var(--text-muted)', marginBottom:5, fontWeight:700, textTransform:'uppercase', letterSpacing:'0.6px' }}>
                Reason <span style={{ color:'#ef4444' }}>*</span> <span style={{ fontWeight:400, textTransform:'none', letterSpacing:0 }}>(required — will appear in Excel export)</span>
              </div>
              <input type="text" className="input" value={adjForm.reason}
                onChange={e => setAdjForm(f => ({ ...f, reason: e.target.value }))}
                placeholder="e.g. Rota entry missing for week of 3 Feb — engineer was on evening standby confirmed by team lead"
                style={{ width:'100%', boxSizing:'border-box' }} />
              {adjForm.reason.trim().length > 0 && adjForm.reason.trim().length < 10 && (
                <div style={{ fontSize:10, color:'#f59e0b', marginTop:3 }}>Please provide a more detailed justification (min. 10 characters)</div>
              )}
            </div>

            <div>
              <div style={{ fontSize:11, color:'var(--text-muted)', marginBottom:5, fontWeight:700, textTransform:'uppercase', letterSpacing:'0.6px' }}>Internal Note <span style={{ fontWeight:400, textTransform:'none', letterSpacing:0 }}>(optional)</span></div>
              <input type="text" className="input" value={adjForm.note}
                onChange={e => setAdjForm(f => ({ ...f, note: e.target.value }))}
                placeholder="e.g. Approved by Meetul — see Slack thread #payroll-corrections"
                style={{ width:'100%', boxSizing:'border-box' }} />
            </div>

            {/* Preview */}
            {adjForm.hours && adjForm.userId && adjForm.category && (() => {
              const u = users.find(x => x.id === adjForm.userId);
              const cat = ADJ_CATEGORIES.find(c => c.value === adjForm.category);
              const hrs = parseFloat(adjForm.hours) || 0;
              const isPos = hrs >= 0;
              return (
                <div style={{ background: isPos ? 'rgba(34,197,94,0.07)' : 'rgba(239,68,68,0.07)', border: `1px solid ${isPos ? 'rgba(34,197,94,0.2)' : 'rgba(239,68,68,0.2)'}`, borderRadius:7, padding:'8px 12px', fontSize:12 }}>
                  <strong style={{ color: isPos ? '#22c55e' : '#ef4444' }}>{isPos ? '+' : ''}{hrs}h</strong>
                  <span style={{ color:'var(--text-secondary)' }}> will be {isPos ? 'added to' : 'deducted from'} </span>
                  <strong style={{ color: cat?.color }}>{cat?.label}</strong>
                  <span style={{ color:'var(--text-secondary)' }}> for </span>
                  <strong>{u?.name || adjForm.userId}</strong>
                  <span style={{ color:'var(--text-secondary)' }}> on {adjForm.date ? new Date(adjForm.date + 'T12:00:00').toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}) : '—'}</span>
                </div>
              );
            })()}

            <div style={{ display:'flex', gap:8, justifyContent:'flex-end', marginTop:4 }}>
              <button className="btn btn-secondary" onClick={() => setShowAdjModal(false)}>Cancel</button>
              <button className="btn btn-primary"
                disabled={!adjForm.userId || !adjForm.date || !adjForm.hours || adjForm.reason.trim().length < 10}
                onClick={saveAdj}
                style={{ opacity: (!adjForm.userId || !adjForm.date || !adjForm.hours || adjForm.reason.trim().length < 10) ? 0.45 : 1 }}>
                {editAdjId ? 'Save Changes' : 'Add Adjustment'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* ── Adjustment delete confirmation ──────────────────────────────────── */}
      {adjConfirmDel && (
        <Modal title="Delete Adjustment" onClose={() => setAdjConfirmDel(null)}>
          <div style={{ fontSize:13, color:'var(--text-secondary)', marginBottom:18 }}>
            Are you sure you want to delete this adjustment? This will immediately affect payroll figures for the affected engineer.
          </div>
          <div style={{ display:'flex', gap:8, justifyContent:'flex-end' }}>
            <button className="btn btn-secondary" onClick={() => setAdjConfirmDel(null)}>Cancel</button>
            <button className="btn" style={{ background:'rgba(239,68,68,0.15)', border:'1px solid rgba(239,68,68,0.3)', color:'#ef4444', fontWeight:700 }} onClick={() => deleteAdj(adjConfirmDel)}>Delete</button>
          </div>
        </Modal>
      )}

      {/* Export date-range modal */}
      {showExport && (
        <Modal title="Export Payroll to Excel" onClose={() => setShowExport(false)}>
          <div style={{ display:'flex', flexDirection:'column', gap:16, padding:'8px 0' }}>
            <Alert type="info">
              📅 Current payroll cycle: <strong>{cycleLabel}</strong>.
              Dates default to the 11th of the previous month → 10th of the current month.
            </Alert>
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12 }}>
              <div>
                <div style={{ fontSize:12, color:'var(--text-muted)', marginBottom:6 }}>From (11th of prev. month)</div>
                <input type="date" className="input" value={exportStart} onChange={e => setExportStart(e.target.value)} />
              </div>
              <div>
                <div style={{ fontSize:12, color:'var(--text-muted)', marginBottom:6 }}>To (10th of curr. month)</div>
                <input type="date" className="input" value={exportEnd} onChange={e => setExportEnd(e.target.value)} />
              </div>
            </div>
            <div>
              <div style={{ fontSize:11, color:'var(--text-muted)', marginBottom:6 }}>Quick ranges</div>
              <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
                {[
                  ['Current cycle', () => { setExportStart(cycleStart); setExportEnd(cycleEnd); }],
                  ['Prev. cycle', () => {
                    const n=new Date(); const y=n.getFullYear(), m=n.getMonth();
                    const pc = m - 2; const pcy = pc < 0 ? y-1 : y; const pcm = ((pc%12)+12)%12;
                    setExportStart(`${pcy}-${String(pcm+1).padStart(2,'0')}-10`);
                    const endM = pcm+1>=12?0:pcm+1; const endY = pcm+1>=12?pcy+1:pcy;
                    setExportEnd(`${endY}-${String(endM+1).padStart(2,'0')}-09`);
                  }],
                  ['Last 4 weeks', () => { const e=new Date(); const s=new Date(); s.setDate(e.getDate()-28); setExportStart(s.toISOString().slice(0,10)); setExportEnd(e.toISOString().slice(0,10)); }],
                  ['This year',    () => { const y=new Date().getFullYear(); setExportStart(`${y}-01-11`); setExportEnd(`${y}-12-10`); }],
                  ['All time',     () => { setExportStart(''); setExportEnd(''); }],
                ].map(([label, fn]) => (
                  <button key={label} className="btn btn-secondary btn-sm" onClick={fn}>{label}</button>
                ))}
              </div>
            </div>
            {(exportStart || exportEnd) && (
              <div style={{ fontSize:12, color:'var(--text-secondary)', background:'rgba(59,130,246,0.1)', borderRadius:8, padding:'8px 12px' }}>
                📅 Exporting: <strong>{exportStart ? fmtD(exportStart) : 'start'}</strong> → <strong>{exportEnd ? fmtD(exportEnd) : 'end'}</strong>
                &nbsp;· {safeUsers.length} engineers · File will be saved to Google Drive automatically.
              </div>
            )}
            <div style={{ display:'flex', gap:8, justifyContent:'flex-end', marginTop:4 }}>
              <button className="btn btn-secondary" onClick={() => setShowExport(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={doExportExcel} disabled={exporting}>
                {exporting ? '⏳ Exporting…' : '📥 Download & Save to Drive'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}


// ── OnCallBreakdownTab ───────────────────────────────────────────────────────
// Full visual breakdown of every engineer's on-call hours for the selected
// cycle: WD nights, WE blocks (with the Fri/Sat/Sun/Mon split shown day by
// day), Bank Holiday exclusions, and any block missing its Monday handover.
function OnCallBreakdownTab({ users, rota, holidays, bhList, viewCycleStart, viewCycleEnd,
                              setViewCycleStart, setViewCycleEnd, allCycles, fmtD, standbyRate }) {
  const [engFilter, setEngFilter] = useState('all');

  const perUser = useMemo(() => {
    return (users || []).map(u => {
      const userHols = (holidays || []).filter(h => h.userId === u.id);
      const { wdNights, weBlocks } = analyzeOncallBlocks(rota?.[u.id] || {}, bhList, userHols);

      const inRange = (d) => (!viewCycleStart || d >= viewCycleStart) && (!viewCycleEnd || d <= viewCycleEnd);

      const wdInRange = wdNights.filter(n => inRange(n.date));
      const weBlocksInRange = weBlocks
        .filter(b => b.days.some(d => inRange(d.date)))
        .map(b => ({ ...b, days: b.days, cycleHours: b.days.filter(d => inRange(d.date)).reduce((s, d) => s + d.hours, 0) }));

      const wdHours = wdInRange.reduce((s, n) => s + n.hours, 0);
      const weHours = weBlocksInRange.reduce((s, b) => s + b.cycleHours, 0);
      const gaps = weBlocksInRange.filter(b => b.missingMonday);
      const shortfallHrs = gaps.reduce((s, b) => s + b.shortfallHrs, 0);

      return { u, wdNights: wdInRange, weBlocks: weBlocksInRange, wdHours, weHours, gaps, shortfallHrs };
    });
  }, [users, rota, holidays, bhList, viewCycleStart, viewCycleEnd]);

  const visible = engFilter === 'all' ? perUser : perUser.filter(p => p.u.id === engFilter);
  const totalWD = perUser.reduce((s, p) => s + p.wdHours, 0);
  const totalWE = perUser.reduce((s, p) => s + p.weHours, 0);
  const totalGapBlocks = perUser.reduce((s, p) => s + p.gaps.length, 0);
  const totalShortfall = perUser.reduce((s, p) => s + p.shortfallHrs, 0);

  const dayChip = (d) => {
    const bg = d.excludedReason ? 'rgba(148,163,184,0.15)' : (d.hours > 0 ? 'rgba(167,139,250,0.15)' : 'rgba(239,68,68,0.12)');
    const fg = d.excludedReason ? '#94a3b8' : (d.hours > 0 ? '#a78bfa' : '#fca5a5');
    return (
      <div key={d.date} title={d.excludedReason || ''} style={{
        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
        background: bg, color: fg, borderRadius: 8, padding: '6px 10px', minWidth: 64,
      }}>
        <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.5 }}>{d.dowLabel.toUpperCase()}</span>
        <span style={{ fontFamily: 'DM Mono', fontSize: 13, fontWeight: 700 }}>{d.excludedReason ? '0h' : `${d.hours}h`}</span>
        <span style={{ fontSize: 9, color: 'var(--text-muted)' }}>{d.date.slice(5)}</span>
      </div>
    );
  };

  return (
    <div>
      {/* Cycle + engineer filters */}
      <div className="card mb-16" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <div>
          <label style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>Cycle</label>
          <select className="input" value={viewCycleStart} onChange={e => {
            const c = allCycles.find(c => c.start === e.target.value);
            if (c) { setViewCycleStart(c.start); setViewCycleEnd(c.end); }
          }}>
            {allCycles.map(c => <option key={c.start} value={c.start}>{c.label}</option>)}
          </select>
        </div>
        <div>
          <label style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>Engineer</label>
          <select className="input" value={engFilter} onChange={e => setEngFilter(e.target.value)}>
            <option value="all">All engineers</option>
            {users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </div>
      </div>

      {/* Summary stat cards */}
      <div className="grid-4 mb-16">
        <StatCard label="WD Standby" value={`${Math.round(totalWD * 10) / 10}h`} sub="12h/night, Mon–Thu" accent="#6ee7b7" icon="🌙" />
        <StatCard label="WE Standby" value={`${Math.round(totalWE * 10) / 10}h`} sub="Fri 19:00 – Mon 07:00" accent="#a78bfa" icon="🏠" />
        <StatCard label="Flagged Gaps" value={totalGapBlocks} sub="Blocks missing Mon handover" accent={totalGapBlocks ? '#fca5a5' : '#6ee7b7'} icon="⚠️" />
        <StatCard label="Est. Shortfall" value={`£${Math.round(totalShortfall * standbyRate)}`} sub={`${totalShortfall}h not yet paid`} accent="#fcd34d" icon="💸" />
      </div>

      {totalGapBlocks > 0 && (
        <Alert type="warning" style={{ marginBottom: 16 }}>
          {totalGapBlocks} weekend on-call block{totalGapBlocks !== 1 ? 's' : ''} in this cycle {totalGapBlocks !== 1 ? 'are' : 'is'} missing the Monday 00:00–07:00 handover entry — add the "Weekend On-Call" shift on that Monday in the Rota to capture the full 60h.
        </Alert>
      )}

      {/* Per-engineer breakdown */}
      {visible.map(({ u, wdNights, weBlocks, wdHours, weHours, shortfallHrs }) => (
        <div key={u.id} className="card mb-16">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
            <strong style={{ fontSize: 14 }}>{u.name}</strong>
            <div style={{ display: 'flex', gap: 8, fontSize: 11 }}>
              <span style={{ background: 'rgba(110,231,183,0.15)', color: '#6ee7b7', borderRadius: 6, padding: '3px 8px' }}>WD {wdHours}h</span>
              <span style={{ background: 'rgba(167,139,250,0.15)', color: '#a78bfa', borderRadius: 6, padding: '3px 8px' }}>WE {weHours}h</span>
              {shortfallHrs > 0 && <span style={{ background: 'rgba(239,68,68,0.15)', color: '#fca5a5', borderRadius: 6, padding: '3px 8px' }}>-{shortfallHrs}h gap</span>}
            </div>
          </div>

          {wdNights.length === 0 && weBlocks.length === 0 && (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No on-call shifts this cycle.</div>
          )}

          {wdNights.length > 0 && (
            <div style={{ marginBottom: weBlocks.length ? 14 : 0 }}>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>Weekday On-Call nights (19:00–07:00, 12h each)</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {wdNights.map(n => (
                  <div key={n.date} style={{ background: 'rgba(110,231,183,0.12)', color: '#6ee7b7', borderRadius: 8, padding: '5px 10px', fontSize: 11, fontFamily: 'DM Mono' }}>
                    {n.dowLabel} {n.date.slice(5)} · 12h{n.anomaly ? ' ⚠' : ''}
                  </div>
                ))}
              </div>
            </div>
          )}

          {weBlocks.map((b, i) => (
            <div key={i} style={{
              marginTop: 10, padding: 10, borderRadius: 10,
              background: b.missingMonday ? 'rgba(239,68,68,0.06)' : 'rgba(167,139,250,0.06)',
              border: `1px solid ${b.missingMonday ? 'rgba(239,68,68,0.25)' : 'rgba(167,139,250,0.18)'}`,
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>Weekend block · {fmtD(b.startDate)} – {fmtD(b.endDate)}</span>
                <span style={{ fontSize: 12, fontFamily: 'DM Mono', color: b.missingMonday ? '#fca5a5' : '#a78bfa' }}>
                  {b.cycleHours}h {b.missingMonday ? '(expected 60h)' : b.complete ? '✅' : ''}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {b.days.map(dayChip)}
                {b.missingMonday && (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2,
                    background: 'rgba(239,68,68,0.12)', color: '#fca5a5', borderRadius: 8, padding: '6px 10px', minWidth: 64, border: '1px dashed rgba(239,68,68,0.4)' }}>
                    <span style={{ fontSize: 10, fontWeight: 700 }}>MON</span>
                    <span style={{ fontFamily: 'DM Mono', fontSize: 13, fontWeight: 700 }}>?</span>
                    <span style={{ fontSize: 9 }}>missing</span>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      ))}

      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
        WD = Mon–Thu 19:00–07:00, 12h/night. WE = Fri 19:00 → Mon 07:00, split 5h (Fri) + 24h (Sat) + 24h (Sun) + 7h (Mon), £{standbyRate}/hr standby rate. Days shaded grey were excluded because they fall on a Bank Holiday or approved leave (paid separately, not a gap).
      </div>
    </div>
  );
}

// ── PayrollReports ─────────────────────────────────────────────────────────
function PayrollReports({ users, timesheets, incidents, upgrades, overtime, toil, rota, holidays,
                          payconfig, allCycles, cycleStart, cycleEnd, getUserData, fmtD }) {

  const [view,          setView]          = useState('overview');
  const [selCycleStart, setSelCycleStart] = useState(cycleStart);
  const [selCycleEnd,   setSelCycleEnd]   = useState(cycleEnd);
  const [engFilter,     setEngFilter]     = useState('all');
  const [chartLoaded,   setChartLoaded]   = useState(false);
  const chartRefs = React.useRef({});

  React.useEffect(() => {
    if (window.Chart) { setChartLoaded(true); return; }
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.js';
    s.onload = () => setChartLoaded(true);
    document.head.appendChild(s);
  }, []);

  const visUsers = engFilter === 'all' ? users : users.filter(u => u.id === engFilter);

  const cycleData = useMemo(() => visUsers.map(u => ({ u, ...getUserData(u, selCycleStart, selCycleEnd) })),
    [visUsers, selCycleStart, selCycleEnd, getUserData]);

  const totals = useMemo(() => ({
    standbyWD: cycleData.reduce((a,r)=>a+(r.oc.standbyWD||0),0),
    workedWD:  cycleData.reduce((a,r)=>a+(r.oc.workedWD||0),0),
    standbyWE: cycleData.reduce((a,r)=>a+(r.oc.standbyWE||0),0),
    workedWE:  cycleData.reduce((a,r)=>a+(r.oc.workedWE||0),0),
    incidents: cycleData.reduce((a,r)=>a+(r.incHrs||0),0),
    upgrades:  cycleData.reduce((a,r)=>a+(r.upgradeHrs||0),0),
    bankHol:   cycleData.reduce((a,r)=>a+(r.bankHolHrs||0),0),
    overtime:  cycleData.reduce((a,r)=>a+(r.overtimeHrs||0),0),
    toil:      cycleData.reduce((a,r)=>a+(r.tb?.balance||0),0),
  }), [cycleData]);

  const totalHrs = totals.standbyWD+totals.workedWD+totals.standbyWE+totals.workedWE+totals.incidents+totals.upgrades+totals.bankHol+totals.overtime;

  const trendCycles = useMemo(() => allCycles.slice(0,4).reverse(), [allCycles]);
  const trendData   = useMemo(() => trendCycles.map(c => {
    const rows = users.map(u => getUserData(u, c.start, c.end));
    return {
      label:     c.label.split(' (')[0],
      standby:   rows.reduce((a,r)=>a+(r.oc.standbyWD||0)+(r.oc.standbyWE||0)+(r.bankHolHrs||0),0),
      incidents: rows.reduce((a,r)=>a+(r.incHrs||0),0),
      overtime:  rows.reduce((a,r)=>a+(r.overtimeHrs||0),0),
      upgrades:  rows.reduce((a,r)=>a+(r.upgradeHrs||0),0),
    };
  }), [trendCycles, users, getUserData]);

  const mkChart = React.useCallback((id, config) => {
    if (!window.Chart) return;
    const el = document.getElementById(id);
    if (!el) return;
    if (chartRefs.current[id]) { try { chartRefs.current[id].destroy(); } catch(e){} }
    chartRefs.current[id] = new window.Chart(el, config);
  }, []);

  React.useEffect(() => {
    if (!chartLoaded) return;
    const grid = 'rgba(148,163,184,0.1)';
    const tick = '#64748b';
    const base = { responsive:true, maintainAspectRatio:false, plugins:{ legend:{ display:false }, tooltip:{ callbacks:{ label: ctx=>`${ctx.raw}h` } } } };

    if (view === 'overview') {
      mkChart('rpt-mix',{ type:'doughnut',
        data:{ labels:['Standby WD','Worked WD','Standby WE','Worked WE','Incidents','Upgrades','Bank Hol','Overtime'],
          datasets:[{ data:[totals.standbyWD,totals.workedWD,totals.standbyWE,totals.workedWE,totals.incidents,totals.upgrades,totals.bankHol,totals.overtime],
            backgroundColor:['#93C5FD','#60A5FA','#A78BFA','#818CF8','#FCD34D','#6EE7B7','#FCA5A5','#F472B6'], borderWidth:0 }] },
        options:{ ...base, cutout:'60%', plugins:{ legend:{ display:false }, tooltip:{ callbacks:{ label:ctx=>`${ctx.label}: ${ctx.raw}h` } } } } });

      mkChart('rpt-eng',{ type:'bar',
        data:{ labels:cycleData.map(r=>r.u.name.split(' ')[0]),
          datasets:[{ data:cycleData.map(r=>Math.round(((r.oc.standbyWD||0)+(r.oc.workedWD||0)+(r.oc.standbyWE||0)+(r.oc.workedWE||0)+(r.incHrs||0)+(r.upgradeHrs||0)+(r.bankHolHrs||0)+(r.overtimeHrs||0))*10)/10),
            backgroundColor:cycleData.map(r=>r.u.color||'#378ADD'), borderRadius:4, borderWidth:0 }] },
        options:{ ...base, indexAxis:'y', scales:{ x:{ grid:{ color:grid }, ticks:{ color:tick, font:{ size:11 } } }, y:{ grid:{ display:false }, ticks:{ color:tick, font:{ size:11 } } } } } });

      mkChart('rpt-stack',{ type:'bar',
        data:{ labels:cycleData.map(r=>r.u.name.split(' ').map((w,i)=>i===0?w:w[0]+'.').join(' ')),
          datasets:[
            { label:'Standby WD', data:cycleData.map(r=>r.oc.standbyWD||0), backgroundColor:'#93C5FD', borderWidth:0 },
            { label:'Standby WE', data:cycleData.map(r=>r.oc.standbyWE||0), backgroundColor:'#A78BFA', borderWidth:0 },
            { label:'Worked WD',  data:cycleData.map(r=>r.oc.workedWD||0),  backgroundColor:'#60A5FA', borderWidth:0 },
            { label:'Incidents',  data:cycleData.map(r=>r.incHrs||0),        backgroundColor:'#FCD34D', borderWidth:0 },
            { label:'Overtime',   data:cycleData.map(r=>r.overtimeHrs||0),   backgroundColor:'#F472B6', borderWidth:0 },
            { label:'Upgrades',   data:cycleData.map(r=>r.upgradeHrs||0),    backgroundColor:'#6EE7B7', borderWidth:0 },
            { label:'Bank Hol',   data:cycleData.map(r=>r.bankHolHrs||0),    backgroundColor:'#FCA5A5', borderWidth:0 },
          ] },
        options:{ ...base, indexAxis:'y',
          plugins:{ legend:{ display:false }, tooltip:{ callbacks:{ label:ctx=>`${ctx.dataset.label}: ${ctx.raw}h` } } },
          scales:{ x:{ stacked:true, grid:{ color:grid }, ticks:{ color:tick, font:{ size:11 } } }, y:{ stacked:true, grid:{ display:false }, ticks:{ color:tick, font:{ size:11 } } } } } });
    }

    if (view === 'trend') {
      mkChart('rpt-trend',{ type:'line',
        data:{ labels:trendData.map(d=>d.label),
          datasets:[
            { label:'Standby',   data:trendData.map(d=>d.standby),   borderColor:'#93C5FD', backgroundColor:'rgba(147,197,253,.1)', fill:true,  tension:.35, borderWidth:2, pointRadius:4 },
            { label:'Incidents', data:trendData.map(d=>d.incidents),  borderColor:'#FCD34D', borderDash:[5,4], fill:false, tension:.35, borderWidth:2, pointRadius:4 },
            { label:'Overtime',  data:trendData.map(d=>d.overtime),   borderColor:'#F472B6', fill:false, tension:.35, borderWidth:2, pointRadius:4 },
            { label:'Upgrades',  data:trendData.map(d=>d.upgrades),   borderColor:'#6EE7B7', fill:false, tension:.35, borderWidth:2, pointRadius:4 },
          ] },
        options:{ ...base, scales:{ x:{ grid:{ color:grid }, ticks:{ color:tick } }, y:{ grid:{ color:grid }, ticks:{ color:tick, callback:v=>v+'h' } } } } });

      mkChart('rpt-eng-trend',{ type:'line',
        data:{ labels:trendData.map(d=>d.label),
          datasets:users.map(u=>({
            label:u.name.split(' ')[0],
            data:trendCycles.map(c=>{ const d=getUserData(u,c.start,c.end); return Math.round(((d.oc.standbyWD||0)+(d.oc.standbyWE||0)+(d.incHrs||0)+(d.overtimeHrs||0))*10)/10; }),
            borderColor:u.color||'#94a3b8', fill:false, tension:.35, borderWidth:1.5, pointRadius:3,
          })) },
        options:{ ...base, scales:{ x:{ grid:{ color:grid }, ticks:{ color:tick } }, y:{ grid:{ color:grid }, ticks:{ color:tick, callback:v=>v+'h' } } } } });
    }

    if (view === 'incidents') {
      const safeInc = Array.isArray(incidents) ? incidents : [];
      const fi = engFilter==='all' ? safeInc : safeInc.filter(i=>i.assigned_to===engFilter);
      const bySev = {};
      fi.forEach(i=>{ bySev[i.severity||'Unknown']=(bySev[i.severity||'Unknown']||0)+1; });
      const sevKeys   = Object.keys(bySev).sort();
      const sevColors = { Disaster:'#D85A30', Critical:'#BA7517', High:'#378ADD', Medium:'#1D9E75', Low:'#888780', Unknown:'#888780' };
      mkChart('rpt-inc-sev',{ type:'doughnut',
        data:{ labels:sevKeys, datasets:[{ data:sevKeys.map(k=>bySev[k]), backgroundColor:sevKeys.map(k=>sevColors[k]||'#888780'), borderWidth:0 }] },
        options:{ ...base, cutout:'55%', plugins:{ legend:{ display:false }, tooltip:{ callbacks:{ label:ctx=>`${ctx.label}: ${ctx.raw}` } } } } });
      mkChart('rpt-inc-eng',{ type:'bar',
        data:{ labels:users.map(u=>u.name.split(' ')[0]),
          datasets:[{ data:users.map(u=>fi.filter(i=>i.assigned_to===u.id).length), backgroundColor:users.map(u=>u.color||'#378ADD'), borderRadius:4, borderWidth:0 }] },
        options:{ ...base, indexAxis:'y', scales:{ x:{ grid:{ color:grid }, ticks:{ color:tick, stepSize:1 } }, y:{ grid:{ display:false }, ticks:{ color:tick } } } } });
    }
  }, [chartLoaded, view, cycleData, totals, trendData, trendCycles, users, engFilter, incidents, mkChart, getUserData]);

  const fmt = n => Math.round((n||0)*10)/10;
  const SEV_PILL = { Disaster:['rgba(216,90,48,0.2)','#fca5a5'], Critical:['rgba(186,117,23,0.2)','#fcd34d'], High:['rgba(55,138,221,0.2)','#93c5fd'], Medium:['rgba(29,158,117,0.2)','#6ee7b7'], Low:['rgba(136,135,128,0.2)','#94a3b8'] };
  const selLabel = allCycles.find(c=>c.start===selCycleStart)?.label?.split(' (')[0] || selCycleStart;

  const card  = { background:'rgba(15,22,41,0.6)', border:'1px solid rgba(148,163,184,0.1)', borderRadius:10, padding:16, marginBottom:14 };
  const kpiG  = { display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(130px,1fr))', gap:10, marginBottom:18 };
  const kpiC  = { background:'rgba(15,22,41,0.6)', border:'1px solid rgba(148,163,184,0.1)', borderRadius:8, padding:'12px 14px' };
  const g2    = { display:'grid', gridTemplateColumns:'1fr 1fr', gap:14, marginBottom:14 };
  const tbl   = { width:'100%', fontSize:12, borderCollapse:'collapse' };
  const thS   = { textAlign:'left', fontWeight:500, fontSize:11, color:'var(--text-muted)', padding:'4px 8px', borderBottom:'1px solid rgba(148,163,184,0.12)' };
  const tdS   = { padding:'7px 8px', borderBottom:'1px solid rgba(148,163,184,0.08)', color:'var(--text-primary)' };
  const tdNum = { padding:'7px 8px', borderBottom:'1px solid rgba(148,163,184,0.08)', textAlign:'right', fontFamily:'DM Mono, monospace', fontSize:11 };
  const leg   = { display:'flex', flexWrap:'wrap', gap:10, marginBottom:10, fontSize:11, color:'var(--text-muted)' };
  const dot   = bg => ({ width:10, height:10, borderRadius:2, background:bg, display:'inline-block', marginRight:4, flexShrink:0 });
  const pill  = (bg,fg) => ({ display:'inline-block', fontSize:10, padding:'2px 7px', borderRadius:10, background:bg, color:fg, fontWeight:600 });

  const KPI = ({ label, val, color }) => (
    <div style={kpiC}>
      <div style={{ fontSize:11, color:'var(--text-muted)', marginBottom:4 }}>{label}</div>
      <div style={{ fontSize:22, fontWeight:700, color: color||'var(--text-primary)', lineHeight:1 }}>{val}</div>
    </div>
  );

  const ChartCard = ({ title, sub, legend, height, id, children }) => (
    <div style={card}>
      <div style={{ fontSize:13, fontWeight:600, color:'var(--text-primary)', marginBottom:3 }}>{title}</div>
      <div style={{ fontSize:11, color:'var(--text-muted)', marginBottom:10 }}>{sub}</div>
      {legend && <div style={leg}>{legend.map(([l,c])=><span key={l} style={{ display:'flex', alignItems:'center' }}><span style={dot(c)}/>{l}</span>)}</div>}
      <div style={{ position:'relative', height: height||220 }}>
        <canvas id={id} role="img" aria-label={title}>{children}</canvas>
      </div>
    </div>
  );

  // ── Overview ───────────────────────────────────────────────────────────────
  const renderOverview = () => (
    <>
      <div style={kpiG}>
        <KPI label="Standby total"  val={`${fmt(totals.standbyWD+totals.standbyWE+totals.bankHol)}h`} color="#93c5fd"/>
        <KPI label="Incident hours" val={`${fmt(totals.incidents)}h`}  color="#fcd34d"/>
        <KPI label="Upgrade hours"  val={`${fmt(totals.upgrades)}h`}   color="#6ee7b7"/>
        <KPI label="Overtime"       val={`${fmt(totals.overtime)}h`}   color="#f472b6"/>
        <KPI label="TOIL balance"   val={`${fmt(totals.toil)}h`}       color="#a78bfa"/>
        <KPI label="Total hrs"      val={`${fmt(totalHrs)}h`}/>
      </div>
      <div style={g2}>
        <ChartCard title="Hours mix" sub={`${selLabel} — all categories`} id="rpt-mix" height={200}
          legend={[['Standby WD','#93C5FD'],['Standby WE','#A78BFA'],['Incidents','#FCD34D'],['Overtime','#F472B6'],['Upgrades','#6EE7B7'],['Bank Hol','#FCA5A5']]}/>
        <ChartCard title="Hours by engineer" sub="Total on-call hours this cycle" id="rpt-eng" height={Math.max(160, visUsers.length*40+60)}/>
      </div>
      <ChartCard title="Category breakdown" sub="Stacked hours per category per engineer" id="rpt-stack" height={Math.max(180, visUsers.length*46+60)}
        legend={[['Standby WD','#93C5FD'],['Standby WE','#A78BFA'],['Worked WD','#60A5FA'],['Incidents','#FCD34D'],['Overtime','#F472B6'],['Upgrades','#6EE7B7'],['Bank Hol','#FCA5A5']]}/>
    </>
  );

  // ── By Engineer ────────────────────────────────────────────────────────────
  const renderEngineers = () => {
    const maxT = Math.max(...cycleData.map(r=>fmt((r.oc.standbyWD||0)+(r.oc.workedWD||0)+(r.oc.standbyWE||0)+(r.oc.workedWE||0)+(r.incHrs||0)+(r.upgradeHrs||0)+(r.bankHolHrs||0)+(r.overtimeHrs||0))),1);
    return (
      <div style={card}>
        <div style={{ fontSize:13, fontWeight:600, color:'var(--text-primary)', marginBottom:3 }}>Engineer breakdown — {selLabel}</div>
        <div style={{ fontSize:11, color:'var(--text-muted)', marginBottom:12 }}>Full breakdown per team member</div>
        <div style={{ overflowX:'auto' }}>
          <table style={tbl}>
            <thead><tr>
              {['Engineer','Standby WD','Standby WE','Worked WD','Incidents','Overtime','TOIL','Total'].map(h=>(
                <th key={h} style={{ ...thS, textAlign:h==='Engineer'?'left':'right' }}>{h}</th>
              ))}
            </tr></thead>
            <tbody>
              {cycleData.map(({ u, oc, incHrs, upgradeHrs, bankHolHrs, overtimeHrs, tb }) => {
                const total = fmt((oc.standbyWD||0)+(oc.workedWD||0)+(oc.standbyWE||0)+(oc.workedWE||0)+(incHrs||0)+(upgradeHrs||0)+(bankHolHrs||0)+(overtimeHrs||0));
                const barW  = Math.round(total/maxT*70);
                const ini   = u.name.split(' ').map(w=>w[0]).join('').slice(0,2);
                return (
                  <React.Fragment key={u.id}>
                    <tr>
                      <td style={tdS}>
                        <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                          <div style={{ width:28, height:28, borderRadius:'50%', background:`${u.color||'#1d4ed8'}22`, border:`1.5px solid ${u.color||'#1d4ed8'}`, display:'flex', alignItems:'center', justifyContent:'center', fontSize:10, fontWeight:700, color:u.color||'#1d4ed8', flexShrink:0 }}>{ini}</div>
                          <div><div style={{ fontSize:12, fontWeight:500 }}>{u.name}</div><div style={{ fontSize:10, color:'var(--text-muted)', fontFamily:'DM Mono,monospace' }}>{u.id}</div></div>
                        </div>
                      </td>
                      <td style={tdNum}>{oc.standbyWD||0}h</td>
                      <td style={tdNum}>{oc.standbyWE||0}h</td>
                      <td style={tdNum}>{oc.workedWD||0}h</td>
                      <td style={{ ...tdNum, color:incHrs>0?'#fcd34d':'var(--text-muted)' }}>{incHrs>0?`${incHrs}h`:'—'}</td>
                      <td style={{ ...tdNum, color:overtimeHrs>0?'#f472b6':'var(--text-muted)' }}>{overtimeHrs>0?`${overtimeHrs}h`:'—'}</td>
                      <td style={{ ...tdNum, color:(tb?.balance||0)>0?'#38bdf8':'var(--text-muted)' }}>{tb?.balance||0}h</td>
                      <td style={tdNum}>
                        <div style={{ display:'flex', alignItems:'center', justifyContent:'flex-end', gap:6 }}>
                          <span style={{ fontWeight:700 }}>{total}h</span>
                          <div style={{ width:70, height:6, background:'rgba(148,163,184,0.15)', borderRadius:3 }}>
                            <div style={{ width:barW, height:6, borderRadius:3, background:u.color||'#378ADD' }}/>
                          </div>
                        </div>
                      </td>
                    </tr>
                    <tr>
                      <td colSpan={8} style={{ padding:'2px 8px 10px 44px', borderBottom:'1px solid rgba(148,163,184,0.08)', fontSize:11 }}>
                        {[incHrs>0 && <span key="i" style={pill('rgba(252,211,77,0.15)','#fcd34d')}>{incHrs}h incidents</span>,
                          overtimeHrs>0 && <span key="o" style={pill('rgba(244,114,182,0.15)','#f472b6')}>{overtimeHrs}h overtime</span>,
                          (tb?.balance||0)>0 && <span key="t" style={pill('rgba(56,189,248,0.15)','#38bdf8')}>{tb.balance}h TOIL</span>,
                          upgradeHrs>0 && <span key="u" style={pill('rgba(110,231,183,0.15)','#6ee7b7')}>{upgradeHrs}h upgrades</span>,
                          bankHolHrs>0 && <span key="b" style={pill('rgba(252,165,165,0.15)','#fca5a5')}>{bankHolHrs}h bank hol</span>,
                        ].filter(Boolean).map((el,i,a)=>[el, i<a.length-1?<span key={`s${i}`}> </span>:null]).flat().filter(Boolean)}
                        {[incHrs,overtimeHrs,tb?.balance,upgradeHrs,bankHolHrs].every(v=>!v) && <span style={{ color:'var(--text-muted)' }}>No flagged items</span>}
                      </td>
                    </tr>
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  // ── Trend ──────────────────────────────────────────────────────────────────
  const renderTrend = () => (
    <>
      <div style={kpiG}>
        <KPI label="Avg standby / cycle"   val={`${fmt(trendData.reduce((a,d)=>a+d.standby,0)/Math.max(trendData.length,1))}h`}   color="#93c5fd"/>
        <KPI label="Avg incidents / cycle" val={`${fmt(trendData.reduce((a,d)=>a+d.incidents,0)/Math.max(trendData.length,1))}h`} color="#fcd34d"/>
        <KPI label="Avg overtime / cycle"  val={`${fmt(trendData.reduce((a,d)=>a+d.overtime,0)/Math.max(trendData.length,1))}h`}  color="#f472b6"/>
        <KPI label="Cycles tracked"        val={trendData.length}/>
      </div>
      <ChartCard title={`Hours trend — last ${trendData.length} cycles`} sub="Standby, incidents and overtime" id="rpt-trend" height={260}
        legend={[['Standby','#93C5FD'],['Incidents','#FCD34D'],['Overtime','#F472B6'],['Upgrades','#6EE7B7']]}/>
      <ChartCard title="Per-engineer trend" sub="Total on-call hours per engineer across cycles" id="rpt-eng-trend" height={280}/>
    </>
  );

  // ── Incidents ──────────────────────────────────────────────────────────────
  const renderIncidents = () => {
    const safeInc = Array.isArray(incidents) ? incidents : [];
    const fi      = engFilter==='all' ? safeInc : safeInc.filter(i=>i.assigned_to===engFilter);
    const sevOrd  = { Disaster:0, Critical:1, High:2, Medium:3, Low:4 };
    const sorted  = [...fi].sort((a,b)=>(sevOrd[a.severity]??9)-(sevOrd[b.severity]??9));
    const bySev   = {};
    fi.forEach(i=>{ bySev[i.severity||'Unknown']=(bySev[i.severity||'Unknown']||0)+1; });
    const totIncHrs = fi.reduce((a,i)=>a+(i.hours||0),0);
    return (
      <>
        <div style={kpiG}>
          <KPI label="Disasters"         val={bySev.Disaster||0}  color="#fca5a5"/>
          <KPI label="Critical"          val={bySev.Critical||0}  color="#fcd34d"/>
          <KPI label="High"              val={bySev.High||0}      color="#93c5fd"/>
          <KPI label="Total incident hrs" val={`${totIncHrs}h`}   color="#6ee7b7"/>
        </div>
        <div style={g2}>
          <ChartCard title="Incidents by engineer" sub="Total count assigned" id="rpt-inc-eng" height={Math.max(140, users.length*38+50)}/>
          <ChartCard title="Severity distribution" sub="All incidents logged" id="rpt-inc-sev" height={200}
            legend={Object.keys(bySev).map(k=>([k+': '+bySev[k], SEV_PILL[k]?.[1]||'#888']))}/>
        </div>
        <div style={card}>
          <div style={{ fontSize:13, fontWeight:600, color:'var(--text-primary)', marginBottom:3 }}>Incident log</div>
          <div style={{ fontSize:11, color:'var(--text-muted)', marginBottom:12 }}>{sorted.length} incidents — sorted by severity</div>
          <div style={{ overflowX:'auto' }}>
            <table style={tbl}>
              <thead><tr>
                {['Date','Severity','Title','Assignee','Hours','Status'].map(h=>(
                  <th key={h} style={{ ...thS, textAlign:h==='Hours'?'right':'left' }}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {sorted.map(inc => {
                  const eng = users.find(u=>u.id===inc.assigned_to);
                  const [bg, fg] = SEV_PILL[inc.severity]||['rgba(136,135,128,0.15)','#94a3b8'];
                  const d = (inc.date||inc.created_at||'').slice(0,10);
                  return (
                    <tr key={inc.id}>
                      <td style={{ ...tdS, fontSize:11, color:'var(--text-muted)', whiteSpace:'nowrap' }}>{d?fmtD(d):'—'}</td>
                      <td style={tdS}><span style={pill(bg,fg)}>{inc.severity||'Unknown'}</span></td>
                      <td style={{ ...tdS, maxWidth:200, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{inc.title||'—'}</td>
                      <td style={{ ...tdS, fontSize:11 }}>{eng?.name?.split(' ')[0]||inc.assigned_to||'—'}</td>
                      <td style={{ ...tdNum, color:(inc.hours||0)>0?'#fcd34d':'var(--text-muted)' }}>{(inc.hours||0)>0?`${inc.hours}h`:'—'}</td>
                      <td style={tdS}><span style={{ fontSize:11, color:inc.status==='resolved'||inc.status==='Resolved'?'#6ee7b7':'#fcd34d' }}>{inc.status||'—'}</span></td>
                    </tr>
                  );
                })}
                {sorted.length===0 && <tr><td colSpan={6} style={{ ...tdS, textAlign:'center', color:'var(--text-muted)', padding:'24px 0' }}>No incidents found</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </>
    );
  };

  return (
    <div>
      {/* Toolbar */}
      <div style={{ display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', padding:'14px 0', borderBottom:'1px solid rgba(148,163,184,0.15)', marginBottom:16 }}>
        <span style={{ fontSize:12, color:'var(--text-muted)' }}>View</span>
        <div style={{ display:'flex', border:'1px solid rgba(148,163,184,0.2)', borderRadius:6, overflow:'hidden' }}>
          {[['overview','Overview'],['engineers','By engineer'],['trend','Trend'],['incidents','Incidents']].map(([v,l])=>(
            <button key={v} onClick={()=>setView(v)} style={{ fontSize:12, padding:'5px 12px', border:'none', borderRight:'1px solid rgba(148,163,184,0.15)',
              background:view===v?'rgba(59,130,246,0.15)':'transparent', color:view===v?'#60a5fa':'var(--text-secondary)',
              cursor:'pointer', fontWeight:view===v?600:400 }}>{l}</button>
          ))}
        </div>
        <span style={{ fontSize:12, color:'var(--text-muted)', marginLeft:8 }}>Cycle</span>
        <select className="input" style={{ fontSize:12, padding:'5px 8px', minWidth:220, fontFamily:'DM Mono,monospace' }}
          value={selCycleStart} onChange={e=>{ const c=allCycles.find(c=>c.start===e.target.value); if(c){setSelCycleStart(c.start);setSelCycleEnd(c.end);} }}>
          {allCycles.map(c=><option key={c.start} value={c.start}>{c.start===cycleStart?'▶ ':''}{c.label}</option>)}
        </select>
        <span style={{ fontSize:12, color:'var(--text-muted)', marginLeft:8 }}>Engineer</span>
        <select className="input" style={{ fontSize:12, padding:'5px 8px' }} value={engFilter} onChange={e=>setEngFilter(e.target.value)}>
          <option value="all">All engineers</option>
          {users.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </div>
      {view==='overview'  && renderOverview()}
      {view==='engineers' && renderEngineers()}
      {view==='trend'     && renderTrend()}
      {view==='incidents' && renderIncidents()}
    </div>
  );
}


export default Payroll;
