// src/Incidents.js
// CloudOps Rota — Incidents (Redesign)
// Meetul Bhundia (MBA47) · Cloud Run Operations · December 2026

import React, { useState, useRef, useEffect, useMemo } from 'react';

// ── Constants ──────────────────────────────────────────────────────────────
const SEVERITIES    = ['Disaster', 'Critical', 'High', 'Medium', 'Low'];
const STATUSES      = ['Investigating', 'Identified', 'Monitoring', 'Resolved'];
const HOURS_OPTIONS = [1,2,3,4,5,6,7,8,9,10,11,12];

const DAILY_TYPES = [
  { id:'deployment',   label:'Deployment',   icon:'🚀' },
  { id:'service_down', label:'Service Down',  icon:'🔴' },
  { id:'performance',  label:'Performance',   icon:'📉' },
  { id:'security',     label:'Security',      icon:'🔐' },
  { id:'data',         label:'Data Issue',    icon:'🗄️' },
  { id:'network',      label:'Network',       icon:'🌐' },
  { id:'config',       label:'Config Change', icon:'⚙️' },
  { id:'other',        label:'Other',         icon:'📌' },
];

const SEV = {
  Disaster:{ bg:'rgba(239,68,68,0.1)',   text:'#fca5a5', border:'#ef4444', dot:'#ef4444' },
  Critical:{ bg:'rgba(245,158,11,0.1)',  text:'#fcd34d', border:'#f59e0b', dot:'#f59e0b' },
  High:    { bg:'rgba(59,130,246,0.1)',  text:'#93c5fd', border:'#3b82f6', dot:'#3b82f6' },
  Medium:  { bg:'rgba(16,185,129,0.1)',  text:'#6ee7b7', border:'#10b981', dot:'#10b981' },
  Low:     { bg:'rgba(100,116,139,0.1)', text:'#94a3b8', border:'#64748b', dot:'#64748b' },
};
const STA = {
  Investigating:{ text:'#fca5a5', border:'#ef4444', bg:'rgba(239,68,68,0.08)'  },
  Identified:   { text:'#fcd34d', border:'#f59e0b', bg:'rgba(245,158,11,0.08)' },
  Monitoring:   { text:'#93c5fd', border:'#3b82f6', bg:'rgba(59,130,246,0.08)' },
  Resolved:     { text:'#86efac', border:'#22c55e', bg:'rgba(34,197,94,0.08)'  },
};

const SEV_COLORS={Disaster:'#ef4444',Critical:'#f97316',High:'#f59e0b',Medium:'#eab308',Low:'#84cc16'};
const STA_COLORS={Investigating:'#ef4444',Identified:'#f59e0b',Monitoring:'#3b82f6',Resolved:'#22c55e'};

const BLANK = {
  title:'', severity:'High', status:'Investigating', assigned_to:'',
  date: new Date().toISOString().slice(0,10),
  hours:1, isDaily:false, dailyType:'other',
  co_responders:[], // array of user IDs who also worked this incident (manager adds themselves here)
  created_by:'',
  issueContent:'', diagnosticsContent:'', resolutionContent:'',
  startTime:'', endTime:'', whoCalled:'', env:'', supLink:'', screenshot:'',
  issueShots:[], diagnosticsShots:[], resolutionShots:[],
  kbUsed:'', sreContacted:'', sreResponse:'', escalated:'',
  servicesBackToNormal:'', other:'',
  impact:'', urgency:'',
  isMajor:false, majorDeclaredAt:'', majorBridgeLink:'', majorCommsLog:[],
  majorNextUpdateDue:'',
};

const IMPACT_URGENCY_MATRIX = {
  'High|High':'Disaster', 'High|Medium':'Critical', 'High|Low':'High',
  'Medium|High':'Critical', 'Medium|Medium':'High', 'Medium|Low':'Medium',
  'Low|High':'High', 'Low|Medium':'Medium', 'Low|Low':'Low',
};

const SLA_HOURS = { Disaster:1, Critical:4, High:8, Medium:24, Low:72 };

const WAR_ROOM_TEMPLATES = [
  'Investigating',
  'Root cause identified',
  'Fix in progress',
  'Fix deployed, monitoring',
  'Resolved',
  'Escalated to vendor',
  'No update — still investigating',
];

function slaRisk(inc){
  if(inc.status==='Resolved') return null;
  const threshold = SLA_HOURS[inc.severity];
  if(!threshold || !inc.date) return null;
  const started = inc.startTime ? new Date(inc.startTime) : new Date(inc.date+'T12:00:00');
  if(isNaN(started)) return null;
  const hoursOpen = (Date.now()-started.getTime())/3600000;
  if(hoursOpen<0) return null;
  const pct = hoursOpen/threshold;
  if(pct>=1) return {level:'breached', hoursOpen, threshold};
  if(pct>=0.7) return {level:'at-risk', hoursOpen, threshold};
  return null;
}

const EDITOR_TABS = [
  { id:'issue',       label:'Issue',       icon:'🚨', field:'issueContent',
    hint:'Describe what happened, impact, and timeline',
    ph:'Summary, impact (services/users affected, duration), and a timeline of key events…' },
  { id:'diagnostics', label:'Diagnostics', icon:'🔍', field:'diagnosticsContent',
    hint:'Investigation steps, logs, and root cause',
    ph:'Investigation steps, relevant logs, and root cause…' },
  { id:'resolution',  label:'Resolution',  icon:'✅', field:'resolutionContent',
    hint:'Fix applied, follow-ups, and post-incident review',
    ph:'Fix applied, follow-up actions, and post-incident review notes…' },
  { id:'email',       label:'Email Summary', icon:'📧', field:null,
    hint:'Auto-built from the fields on the other tabs — copy and paste straight into an Outlook email.' },
];

const STRUCTURED_FIELDS = {
  issue: [
    { key:'startTime', label:'Start Time', type:'datetime', w:190 },
    { key:'whoCalled',  label:'Who Called',        type:'text',   placeholder:'L1 or France', w:140 },
    { key:'env',        label:'Env',                type:'text',   placeholder:'e.g. PRD', w:110 },
    { key:'impact',      label:'Impact',             type:'select', options:['','High','Medium','Low'], w:100 },
    { key:'urgency',     label:'Urgency',            type:'select', options:['','High','Medium','Low'], w:100 },
    { key:'supLink',     label:'SUP Link',           type:'text',   placeholder:'https://…', w:220 },
    { key:'issueShots',  label:'Screenshots',        type:'images', legacyKey:'screenshot' },
  ],
  diagnostics: [
    { key:'kbUsed',       label:'KB Used',                  type:'text',   placeholder:'KB article ID or link', w:200 },
    { key:'sreContacted', label:'SRE Contacted?',           type:'select', options:['','No','Yes'], w:110 },
    { key:'sreResponse',  label:'SRE Response',             type:'text',   placeholder:'What SRE said/did', w:220 },
    { key:'escalated',    label:'Escalated? If so who?',    type:'text',   placeholder:'No, or name of escalation contact', w:220 },
    { key:'diagnosticsShots', label:'Screenshots',          type:'images' },
  ],
  resolution: [
    { key:'endTime',               label:'End Time',                    type:'datetime', w:190 },
    { key:'duration',              label:'Duration',                     type:'computed', compute:f=>durationBetween(f.startTime,f.endTime), w:110 },
    { key:'servicesBackToNormal',  label:'Service(s) back to normal',   type:'select', options:['','Yes','No'], w:150 },
    { key:'other',                 label:'Other',                        type:'text',   placeholder:'Anything else worth noting', w:220 },
    { key:'resolutionShots',       label:'Screenshots',                  type:'images' },
  ],
};

function readShots(obj, key, legacyKey){
  const list = Array.isArray(obj[key]) ? obj[key] : [];
  const legacy = legacyKey && obj[legacyKey] ? [obj[legacyKey]] : [];
  return [...legacy, ...list];
}

function fieldDisplayValue(f, obj){
  if (f.type==='computed') return f.compute(obj) || '';
  if (f.type==='datetime') return fmtUTC(obj[f.key]);
  if (f.type==='images')   { const n = readShots(obj, f.key, f.legacyKey).length; return n ? `${n}` : ''; }
  return obj[f.key] || '';
}

function nowLocalDateTime(){
  const d = new Date();
  const pad = n => String(n).padStart(2,'0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ── OnCall hours detection ─────────────────────────────────────────────────
// OnCall window: Mon–Fri 18:00→next-day 09:00, all day Sat & Sun
function isOnCallHours(dateStr, timeStr) {
  // dateStr: 'YYYY-MM-DD', timeStr: 'HH:MM' or 'YYYY-MM-DDTHH:MM' or ''
  if (!dateStr) return false;
  const date = new Date(dateStr + 'T12:00:00'); // noon local — avoids DST edge
  const dow = date.getDay(); // 0=Sun, 6=Sat
  if (dow === 0 || dow === 6) return true; // whole weekend = OnCall
  // Weekday: OnCall if time ≥ 18:00 OR time < 09:00
  if (!timeStr) return false;
  const timePart = timeStr.includes('T') ? timeStr.split('T')[1].slice(0,5) : timeStr.slice(0,5);
  const [h, m] = timePart.split(':').map(Number);
  if (isNaN(h)) return false;
  const mins = h * 60 + m;
  return mins >= 18 * 60 || mins < 9 * 60;
}

// Given a startTime datetime-local string, detect and return { isDaily, label, reason }
function detectIncidentType(startTime) {
  if (!startTime) return { isOnCall: false, reason: '' };
  const dateStr = startTime.slice(0,10);
  const timeStr = startTime.slice(11,16);
  const onCall = isOnCallHours(dateStr, timeStr);
  const date = new Date(dateStr + 'T12:00:00');
  const dow = date.getDay();
  const dayNames = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  let reason = '';
  if (dow === 0 || dow === 6) {
    reason = `${dayNames[dow]} — all day is OnCall`;
  } else if (onCall) {
    const [h] = timeStr.split(':').map(Number);
    reason = h >= 18
      ? `${timeStr} on ${dayNames[dow]} is after 18:00 — OnCall hours`
      : `${timeStr} on ${dayNames[dow]} is before 09:00 — OnCall hours`;
  } else {
    reason = `${timeStr} on ${dayNames[dow]} is between 09:00–18:00 — Daily hours`;
  }
  return { isOnCall: onCall, reason };
}

// ── OnCall time clipping for payroll / TOIL ────────────────────────────────
// Only time that falls INSIDE the OnCall window earns payroll / TOIL:
//   Mon–Fri 18:00 → 09:00, all day Sat & Sun, all day on weekday bank holidays.
// Any part of an incident that falls in standard hours (Mon–Fri 09:00–18:00)
// is Daily work and is NOT counted, even if the incident was logged as OnCall.
const MINS_PER_DAY = 1440;

// 'YYYY-MM-DD[T ]HH:MM' → absolute minutes (timezone-free). Returns null if unparseable.
function absMins(str) {
  if (!str) return null;
  const m = String(str).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) / 60000;
}

// OnCall windows (absolute minutes) overlapping [fromAbs, toAbs]
function onCallSegments(fromAbs, toAbs, bhSet) {
  const segs = [];
  const firstDay = Math.floor(fromAbs / MINS_PER_DAY) - 1;
  const lastDay  = Math.floor(toAbs   / MINS_PER_DAY) + 1;
  for (let d = firstDay; d <= lastDay; d++) {
    const base = d * MINS_PER_DAY;
    const dt   = new Date(base * 60000);
    const dow  = dt.getUTCDay();
    const ds   = dt.toISOString().slice(0, 10);
    if (dow === 0 || dow === 6 || (bhSet && bhSet.has(ds))) {
      segs.push([base, base + MINS_PER_DAY]);
    } else {
      segs.push([base, base + 9 * 60]);                 // 00:00–09:00
      segs.push([base + 18 * 60, base + MINS_PER_DAY]); // 18:00–24:00
    }
  }
  return segs;
}

// Parts of [start, end] that lie inside the OnCall window
function clipToOnCall([start, end], bhSet) {
  const out = [];
  onCallSegments(start, end, bhSet).forEach(([a, b]) => {
    const x = Math.max(start, a), y = Math.min(end, b);
    if (y > x) out.push([x, y]);
  });
  return out;
}

function fmtUTC(v){
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d)) return v;
  const pad = n => String(n).padStart(2,'0');
  const month = d.toLocaleString('en-GB', {month:'short', timeZone:'UTC'});
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC, ${pad(d.getUTCDate())} ${month} ${d.getUTCFullYear()}`;
}

function durationBetween(startV, endV){
  if (!startV || !endV) return '';
  const s = new Date(startV), e = new Date(endV);
  if (isNaN(s) || isNaN(e)) return '';
  const mins = Math.round((e - s) / 60000);
  if (mins < 0) return '';
  const h = Math.floor(mins/60), m = mins%60;
  return h>0 ? `${h}h ${m}m` : `${m}m`;
}

const EMAIL_ROWS = [
  { tab:'Issue',       topic:'Incident summary',          get:f=>f.title },
  { tab:'Issue',       topic:'Start time',                get:f=>fmtUTC(f.startTime) },
  { tab:'Resolution',  topic:'End Time',                  get:f=>fmtUTC(f.endTime) },
  { tab:'Issue',       topic:'Who Called',                get:f=>f.whoCalled },
  { tab:'Resolution',  topic:'Service(s) back to normal', get:f=>f.servicesBackToNormal },
  { tab:'Diagnostics', topic:'Analysis',                  get:f=>f.diagnosticsContent, md:true },
  { tab:'Issue',       topic:'Env',                       get:f=>f.env },
  { tab:'Issue',       topic:'Screenshot',                get:f=>readShots(f,'issueShots','screenshot'), images:true },
  { tab:'Diagnostics', topic:'KB used',                   get:f=>f.kbUsed },
  { tab:'Issue',       topic:'SUP Link',                  get:f=>f.supLink },
  { tab:'Diagnostics', topic:'SRE Contacted?',            get:f=>f.sreContacted },
  { tab:'Diagnostics', topic:'SRE Response',              get:f=>f.sreResponse },
  { tab:'Diagnostics', topic:'Escalated? If so who?',     get:f=>f.escalated },
  { tab:'Diagnostics', topic:'Diagnostics Screenshots',   get:f=>readShots(f,'diagnosticsShots'), images:true },
  { tab:'Resolution',  topic:'Other',                     get:f=>f.other },
  { tab:'Resolution',  topic:'Resolution Screenshots',    get:f=>readShots(f,'resolutionShots'), images:true },
];

const EMAIL_ACCENT = '#5b6af0';
const EMAIL_TD      = 'border:1px solid #d7dbf5;padding:7px 11px;vertical-align:top;font-family:Calibri,Arial,sans-serif;font-size:13px;color:#1a1a2e;';
const EMAIL_TD_ALT  = EMAIL_TD + 'background:#f3f4fd;';
const EMAIL_TH       = `border:1px solid ${EMAIL_ACCENT};padding:8px 11px;background:${EMAIL_ACCENT};color:#fff;text-align:left;font-family:Calibri,Arial,sans-serif;font-size:13px;font-weight:bold;`;

function buildEmailHtml(form){
  const rows = EMAIL_ROWS.map((r,i)=>{
    const val = r.get(form) || '';
    const td = i%2 ? EMAIL_TD_ALT : EMAIL_TD;
    let cell;
    if (r.images) {
      cell = (val||[]).map(src=>`<img src="${src}" style="max-width:420px;max-height:280px;display:block;border:1px solid #ccc;margin-bottom:6px;"/>`).join('');
    } else if (r.md) {
      cell = val ? contentToHtml(val).replace(/ class="[^"]*"/g,'') : '';
    } else {
      cell = esc(val).replace(/\n/g,'<br/>');
    }
    return `<tr><td style="${td}"><b>${esc(r.topic)}</b></td><td style="${td}">${cell}</td></tr>`;
  }).join('');
  return `<table style="border-collapse:collapse;width:100%;max-width:760px;">`
    + `<thead><tr><th style="${EMAIL_TH}">Topic</th><th style="${EMAIL_TH}">Details</th></tr></thead>`
    + `<tbody>${rows}</tbody></table>`;
}

function buildEmailPlainText(form){
  return EMAIL_ROWS.map(r=>{
    if(r.images){
      const n=(r.get(form)||[]).length;
      return `${r.topic}: ${n?`[${n} screenshot${n!==1?'s':''} attached]`:''}`;
    }
    return `${r.topic}: ${r.get(form)||''}`;
  }).join('\n');
}

async function copyEmailSummary(form){
  const html = buildEmailHtml(form), plain = buildEmailPlainText(form);
  try {
    if (navigator.clipboard && window.ClipboardItem) {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html':  new Blob([html],  {type:'text/html'}),
        'text/plain': new Blob([plain], {type:'text/plain'}),
      })]);
      return true;
    }
  } catch(e) { /* fall through */ }
  try {
    const container = document.createElement('div');
    container.innerHTML = html;
    container.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;';
    document.body.appendChild(container);
    const range = document.createRange();
    range.selectNodeContents(container);
    const sel = window.getSelection();
    sel.removeAllRanges(); sel.addRange(range);
    const ok = document.execCommand('copy');
    sel.removeAllRanges();
    document.body.removeChild(container);
    return ok;
  } catch(e) { return false; }
}

function compressScreenshot(file){
  return new Promise((resolve,reject)=>{
    const reader = new FileReader();
    reader.onerror = ()=>reject(new Error('Could not read file'));
    reader.onload = ()=>{
      const img = new Image();
      img.onerror = ()=>reject(new Error('Not a valid image'));
      img.onload = ()=>{
        const maxW = 1000;
        const scale = img.width > maxW ? maxW/img.width : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width*scale);
        canvas.height = Math.round(img.height*scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img,0,0,canvas.width,canvas.height);
        resolve(canvas.toDataURL('image/jpeg',0.82));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

const TOOLBAR_ITEMS = [
  { label:'B',   title:'Bold',          cmd:()=>document.execCommand('bold'),                              s:{fontWeight:800} },
  { label:'I',   title:'Italic',        cmd:()=>document.execCommand('italic'),                            s:{fontStyle:'italic'} },
  { sep:true },
  { label:'H1',  title:'Heading 1',     cmd:()=>document.execCommand('formatBlock',false,'H1'),            s:{fontSize:10,fontWeight:700} },
  { label:'H2',  title:'Heading 2',     cmd:()=>document.execCommand('formatBlock',false,'H2'),            s:{fontSize:10,fontWeight:700} },
  { label:'H3',  title:'Heading 3',     cmd:()=>document.execCommand('formatBlock',false,'H3'),            s:{fontSize:10,fontWeight:700} },
  { label:'P',   title:'Paragraph',     cmd:()=>document.execCommand('formatBlock',false,'P'),             s:{fontSize:10,fontWeight:700} },
  { sep:true },
  { label:'``',  title:'Inline code (select text first)', cmd:()=>wrapSelectionWithTag('code'),             s:{fontFamily:'monospace',fontSize:11} },
  { sep:true },
  { label:'❝',   title:'Blockquote',    cmd:()=>document.execCommand('formatBlock',false,'BLOCKQUOTE'),    s:{} },
  { label:'•',   title:'Bullet list',   cmd:()=>document.execCommand('insertUnorderedList'),               s:{fontSize:15} },
  { label:'1.',  title:'Numbered list', cmd:()=>document.execCommand('insertOrderedList'),                 s:{} },
  { label:'──',  title:'Divider',       cmd:()=>document.execCommand('insertHorizontalRule'),               s:{letterSpacing:-1} },
];

function esc(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

const SEARCH_FIELDS = [
  'title','issueContent','diagnosticsContent','resolutionContent',
  'env','whoCalled','supLink','kbUsed','sreResponse','escalated','other',
];
function incidentMatchesSearch(inc, query, userName){
  if(!query) return true;
  const hay = (SEARCH_FIELDS.map(k=>inc[k]||'').join(' ') + ' ' + (userName||'')).toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every(word=>hay.includes(word));
}

const RECUR_STOPWORDS = new Set([
  'a','an','the','on','in','at','to','of','for','and','or','is','was','are',
  'with','by','from','this','that','has','have','had','been','be','it','its',
  'oncall','disaster','alert','issue','incident','service','health',
]);
function titleSignature(title){
  return (title||'')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g,' ')
    .split(/\s+/)
    .filter(w => w.length>2 && !RECUR_STOPWORDS.has(w) && !/^\d+$/.test(w))
    .sort()
    .join(' ');
}
function representativeTitle(items){
  const counts = new Map();
  items.forEach(i=>counts.set(i.title, (counts.get(i.title)||0)+1));
  let best=null, bestN=0;
  counts.forEach((n,t)=>{ if(n>bestN){ bestN=n; best=t; } });
  return bestN>1 ? best : [...items].sort((a,b)=>(b.date||'').localeCompare(a.date||''))[0]?.title;
}
function findSimilarIncidents(inc, allIncidents, limit=5){
  const sig = titleSignature(inc.title);
  if(!sig) return [];
  return allIncidents
    .filter(o=>o.id!==inc.id && titleSignature(o.title)===sig)
    .sort((a,b)=>(b.date||'').localeCompare(a.date||''))
    .slice(0,limit);
}

function findMatchingRunbooks(incidentTitle, wiki, limit=3){
  const words = (incidentTitle||'').toLowerCase().replace(/[^a-z0-9\s]/g,' ')
    .split(/\s+/).filter(w=>w.length>3 && !RECUR_STOPWORDS.has(w));
  if(words.length===0 || !Array.isArray(wiki) || wiki.length===0) return [];
  return wiki
    .map(entry=>{
      const hay = `${entry.title||''} ${entry.cat||''}`.toLowerCase();
      const score = words.filter(w=>hay.includes(w)).length;
      return {entry,score};
    })
    .filter(s=>s.score>0)
    .sort((a,b)=>b.score-a.score)
    .slice(0,limit)
    .map(s=>s.entry);
}

function RunbookSuggestions({incidentTitle,wiki,diagnosticsContent,onInsert}){
  const matches = useMemo(()=>findMatchingRunbooks(incidentTitle,wiki),[incidentTitle,wiki]);
  if(matches.length===0) return null;
  return (
    <div style={{padding:'10px 20px',borderBottom:'1px solid rgba(255,255,255,0.06)',background:'rgba(167,139,250,0.05)'}}>
      <div style={{fontSize:10,color:'rgba(167,139,250,0.7)',textTransform:'uppercase',letterSpacing:'0.6px',fontWeight:700,marginBottom:6}}>📚 Suggested runbooks</div>
      <div style={{display:'flex',flexWrap:'wrap',gap:8}}>
        {matches.map(entry=>(
          <div key={entry.id} style={{display:'flex',alignItems:'center',gap:8,background:'rgba(255,255,255,0.04)',border:'1px solid rgba(255,255,255,0.1)',borderRadius:20,padding:'4px 6px 4px 12px'}}>
            <span style={{fontSize:12,color:'rgba(255,255,255,0.75)'}}>{entry.title}</span>
            <button onClick={()=>onInsert(entry)} style={{
              background:'rgba(167,139,250,0.15)',border:'1px solid rgba(167,139,250,0.35)',borderRadius:16,
              padding:'3px 10px',cursor:'pointer',color:'#c4b5fd',fontSize:11,fontWeight:700,
            }}>Insert</button>
          </div>
        ))}
      </div>
    </div>
  );
}

function toCsvValue(v){
  const s = (v===null||v===undefined) ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g,'""')}"` : s;
}
function downloadCsv(rows, columns, filename){
  const header = columns.map(c=>toCsvValue(c.label)).join(',');
  const body = rows.map(r=>columns.map(c=>toCsvValue(c.get(r))).join(',')).join('\n');
  const blob = new Blob([header+'\n'+body], {type:'text/csv;charset=utf-8;'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const MD_TABLE_STYLE = 'border-collapse:collapse;width:100%;margin:10px 0;font-size:13px;';
const MD_TABLE_TH = 'text-align:left;padding:6px 10px;border:1px solid rgba(255,255,255,0.15);background:rgba(255,255,255,0.07);font-weight:700;color:rgba(255,255,255,0.85);';
const MD_TABLE_TD = 'padding:6px 10px;border:1px solid rgba(255,255,255,0.08);color:rgba(255,255,255,0.7);';
function convertMdTables(md){
  const lines = md.split('\n');
  const isRow = l => /^\s*\|.*\|\s*$/.test(l);
  const isSep = l => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(l);
  const cells = l => l.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(s=>s.trim());
  const out = [];
  let i = 0;
  while(i < lines.length){
    if(isRow(lines[i]) && isSep(lines[i+1]||'')){
      const header = cells(lines[i]);
      let j = i+2;
      const rows = [];
      while(j<lines.length && isRow(lines[j])){ rows.push(cells(lines[j])); j++; }
      const thead = `<thead><tr>${header.map(h=>`<th style="${MD_TABLE_TH}">${esc(h)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows.map(r=>`<tr>${header.map((_,ci)=>`<td style="${MD_TABLE_TD}">${esc(r[ci]||'')}</td>`).join('')}</tr>`).join('')}</tbody>`;
      out.push(`<table style="${MD_TABLE_STYLE}">${thead}${tbody}</table>`);
      i = j;
    } else {
      out.push(lines[i]);
      i++;
    }
  }
  return out.join('\n');
}
function renderMd(md){
  if(!md) return '';
  let h = convertMdTables(md)
    .replace(/```(\w*)\n?([\s\S]*?)```/g,(_,l,c)=>`<pre class="ipr"${l?` data-lang="${l}"`:''}><code>${esc(c.trimEnd())}</code></pre>`)
    .replace(/`([^`]+)`/g,(_,c)=>`<code class="iic">${esc(c)}</code>`)
    .replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>')
    .replace(/\*(.+?)\*/g,'<em>$1</em>')
    .replace(/^### (.+)$/gm,'<h3 class="ih3">$1</h3>')
    .replace(/^## (.+)$/gm,'<h2 class="ih2">$1</h2>')
    .replace(/^# (.+)$/gm,'<h1 class="ih1">$1</h1>')
    .replace(/^---$/gm,'<hr class="ihr"/>')
    .replace(/^\[x\] (.+)$/gim,'<li class="ick done">$1</li>')
    .replace(/^\[ \] (.+)$/gim,'<li class="ick">$1</li>')
    .replace(/^[-*] (.+)$/gm,'<li>$1</li>')
    .replace(/^\d+\. (.+)$/gm,'<li class="iol">$1</li>')
    .replace(/^> (.+)$/gm,'<blockquote class="ibq">$1</blockquote>')
    .replace(/\n\n/g,'</p><p class="ipp">')
    .replace(/\n/g,'<br/>')
    .replace(/<br\/>(<table)/g,'$1').replace(/(<\/table>)<br\/>/g,'$1');
  return `<p class="ipp">${h}</p>`;
}

function looksLikeHtml(s){ return /<[a-z][\s\S]*>/i.test(s||''); }
function contentToHtml(raw){ return !raw ? '' : (looksLikeHtml(raw) ? raw : renderMd(raw)); }
function stripToPlainText(raw){
  if(!raw) return '';
  if(looksLikeHtml(raw)){
    const doc = new DOMParser().parseFromString(raw,'text/html');
    return (doc.body.textContent||'').replace(/\s+/g,' ').trim();
  }
  return raw.replace(/[#*`>_\-]/g,'').replace(/\s+/g,' ').trim();
}

function wrapSelectionWithTag(tag){
  const sel = window.getSelection();
  if(!sel || sel.rangeCount===0 || sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  const el = document.createElement(tag);
  try{ range.surroundContents(el); }catch(e){ /* skip */ }
}

function isDataTable(table){
  const rows = [...table.rows];
  if(rows.length===0) return false;
  if(!rows.every(tr => tr.cells.length>0 && [...tr.cells].every(c => !c.querySelector('table')))) return false;
  return rows.length>1 || rows[0].cells.length>1;
}
function htmlTableToCleanHtml(table){
  const cell = s => esc(s.replace(/ /g,' ').replace(/[ \t\r\n]+/g,' ').trim());
  const rows = [...table.rows].map(tr => [...tr.cells].map(c => cell(c.textContent)));
  if(rows.length===0) return '';
  const [header, ...body] = rows;
  const th = header.map(h=>`<th style="${MD_TABLE_TH}">${h}</th>`).join('');
  const tb = body.map(r=>`<tr>${header.map((_,i)=>`<td style="${MD_TABLE_TD}">${r[i]||''}</td>`).join('')}</tr>`).join('');
  return `<table style="${MD_TABLE_STYLE}"><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table>`;
}
function cleanPastedHtml(html){
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const walk = (node) => {
    if(node.nodeType===3) return esc(node.textContent.replace(/ /g,' ').replace(/[ \t\r\n]+/g,' '));
    if(node.nodeType!==1) return '';
    const kids = () => [...node.childNodes].map(walk).join('').trim();
    switch(node.tagName.toLowerCase()){
      case 'script': case 'style': return '';
      case 'br': return '<br/>';
      case 'table': return isDataTable(node) ? htmlTableToCleanHtml(node) : kids();
      case 'tr': return kids();
      case 'td': case 'th': return kids()+' ';
      case 'p': case 'div': { const t=kids(); return t ? `<p>${t}</p>` : ''; }
      case 'h1': return `<h1>${kids()}</h1>`;
      case 'h2': return `<h2>${kids()}</h2>`;
      case 'h3': return `<h3>${kids()}</h3>`;
      case 'b': case 'strong': { const t=kids(); return t ? `<strong>${t}</strong>` : ''; }
      case 'i': case 'em': { const t=kids(); return t ? `<em>${t}</em>` : ''; }
      case 'u': return kids();
      case 'a': { const href=node.getAttribute('href'), t=kids(); return (href && t) ? `<a href="${esc(href)}" target="_blank" rel="noreferrer">${t}</a>` : t; }
      case 'li': return `<li>${kids()}</li>`;
      case 'ul': return `<ul>${kids()}</ul>`;
      case 'ol': return `<ol>${kids()}</ol>`;
      case 'blockquote': return `<blockquote>${kids()}</blockquote>`;
      case 'code': return `<code>${kids()}</code>`;
      case 'img': return '';
      default: return kids();
    }
  };
  return walk(doc.body);
}

async function extractDocx(buf){
  const b=new Uint8Array(buf), entries=[];
  let i=0;
  while(i<b.length-30){
    if(b[i]===0x50&&b[i+1]===0x4B&&b[i+2]===0x03&&b[i+3]===0x04){
      const comp=b[i+8]|(b[i+9]<<8), cs=b[i+18]|(b[i+19]<<8)|(b[i+20]<<16)|(b[i+21]<<24);
      const nl=b[i+26]|(b[i+27]<<8), el=b[i+28]|(b[i+29]<<8);
      const name=new TextDecoder().decode(b.slice(i+30,i+30+nl));
      const off=i+30+nl+el;
      entries.push({name,comp,cs,off}); i=off+cs;
    } else i++;
  }
  const doc=entries.find(e=>e.name==='word/document.xml');
  if(!doc) throw new Error('Not a valid .docx');
  let xb=b.slice(doc.off,doc.off+doc.cs);
  if(doc.comp===8){
    const ds=new DecompressionStream('deflate-raw');
    const w=ds.writable.getWriter(), r=ds.readable.getReader();
    w.write(xb); w.close();
    const chunks=[]; let done=false;
    while(!done){const{value,done:d}=await r.read(); if(value)chunks.push(value); done=d;}
    const tot=chunks.reduce((a,c)=>a+c.length,0);
    const out=new Uint8Array(tot); let of2=0;
    for(const c of chunks){out.set(c,of2);of2+=c.length;}
    xb=out;
  }
  const xml=new TextDecoder().decode(xb), lines=[];
  const pr=/<w:p[ >][\s\S]*?<\/w:p>/g; let pm;
  while((pm=pr.exec(xml))!==null){
    const p=pm[0], sm=p.match(/w:styleId="([^"]+)"/), st=sm?sm[1]:'';
    const ts=[]; const tr=/<w:t[^>]*>([\s\S]*?)<\/w:t>/g; let tm;
    while((tm=tr.exec(p))!==null) ts.push(tm[1]);
    const l=ts.join('').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
    if(!l.trim()){lines.push('');continue;}
    if(/Heading1/i.test(st)) lines.push(`# ${l}`);
    else if(/Heading2/i.test(st)) lines.push(`## ${l}`);
    else if(/Heading3/i.test(st)) lines.push(`### ${l}`);
    else lines.push(l);
  }
  return lines.join('\n').replace(/\n{3,}/g,'\n\n').trim();
}

// ── Mini components ────────────────────────────────────────────────────────
function Avatar({user,size=28}){
  if(!user) return null;
  return <div style={{width:size,height:size,borderRadius:Math.round(size*.28),background:user.color||'#1d4ed8',display:'flex',alignItems:'center',justifyContent:'center',fontSize:Math.round(size*.38),fontWeight:700,color:'#fff',flexShrink:0}}>{user.avatar||user.id?.slice(0,2)}</div>;
}
function SevPill({s}){
  const c=SEV[s]||SEV.Low;
  return <span style={{display:'inline-flex',alignItems:'center',gap:5,background:c.bg,border:`1px solid ${c.border}`,color:c.text,borderRadius:20,padding:'2px 9px',fontSize:10,fontWeight:700,letterSpacing:'0.3px'}}>
    <span style={{width:5,height:5,borderRadius:'50%',background:c.dot,flexShrink:0}}/>
    {s}
  </span>;
}
function StaPill({s}){
  const c=STA[s]||STA.Investigating;
  return <span style={{background:c.bg,border:`1px solid ${c.border}`,color:c.text,borderRadius:6,padding:'2px 8px',fontSize:10,fontWeight:600}}>{s}</span>;
}
function TypeBadge({isDaily,dailyType}){
  if(isDaily){
    const t=DAILY_TYPES.find(d=>d.id===dailyType);
    return <span style={{fontSize:10,background:'rgba(99,102,241,0.12)',border:'1px solid rgba(99,102,241,0.3)',color:'#a5b4fc',borderRadius:20,padding:'1px 8px',fontWeight:600,whiteSpace:'nowrap'}}>{t?.icon||'📋'} Daily{t?` — ${t.label}`:''}</span>;
  }
  return <span style={{fontSize:10,background:'rgba(239,68,68,0.1)',border:'1px solid rgba(239,68,68,0.28)',color:'#fca5a5',borderRadius:20,padding:'1px 8px',fontWeight:600,whiteSpace:'nowrap'}}>🚨 On-Call</span>;
}

// ── Shared layout helpers ────────────────────────────────────────────────────
function Card({title,sub,children,style={}}){
  return (
    <div style={{background:'rgba(255,255,255,0.02)',border:'1px solid rgba(255,255,255,0.07)',borderRadius:12,padding:'14px 16px',...style}}>
      {title && <div style={{fontSize:12,fontWeight:700,color:'rgba(255,255,255,0.6)',marginBottom:sub?2:10,textTransform:'uppercase',letterSpacing:'0.5px'}}>{title}</div>}
      {sub && <div style={{fontSize:11,color:'rgba(255,255,255,0.3)',marginBottom:10}}>{sub}</div>}
      {children}
    </div>
  );
}
function Stat({label,value,sub,color='#fff',accent}){
  return (
    <div style={{background:'rgba(255,255,255,0.02)',border:'1px solid rgba(255,255,255,0.07)',borderRadius:12,padding:'14px 16px'}}>
      <div style={{fontSize:9,color:'rgba(255,255,255,0.35)',textTransform:'uppercase',letterSpacing:'1px',marginBottom:4,fontWeight:700}}>{label}</div>
      <div style={{fontSize:24,fontWeight:700,color:accent||color,lineHeight:1,marginBottom:2}}>{value}</div>
      {sub && <div style={{fontSize:10,color:'rgba(255,255,255,0.3)'}}>{sub}</div>}
    </div>
  );
}
function Muted({children}){ return <div style={{fontSize:12,color:'rgba(255,255,255,0.25)'}}>{children}</div>; }
function EmptyState({icon,title,sub}){
  return (
    <div style={{textAlign:'center',padding:'60px 0',background:'rgba(255,255,255,0.02)',border:'1px solid rgba(255,255,255,0.06)',borderRadius:12}}>
      <div style={{fontSize:40,marginBottom:12}}>{icon}</div>
      <div style={{fontSize:15,fontWeight:600,color:'rgba(255,255,255,0.4)',marginBottom:4}}>{title}</div>
      <div style={{fontSize:12,color:'rgba(255,255,255,0.2)'}}>{sub}</div>
    </div>
  );
}

function BarRow({label,count,max,color='#00c2ff',sub}){
  const pct = max>0 ? Math.max(2,(count/max)*100) : 0;
  return (
    <div style={{marginBottom:10}}>
      <div style={{display:'flex',justifyContent:'space-between',fontSize:12,marginBottom:3}}>
        <span style={{color:'rgba(255,255,255,0.7)',fontWeight:500}}>{label}{sub&&<span style={{color:'rgba(255,255,255,0.3)',fontWeight:400}}> · {sub}</span>}</span>
        <span style={{color:'rgba(255,255,255,0.5)',fontFamily:'DM Mono',fontWeight:700}}>{count}</span>
      </div>
      <div style={{height:6,background:'rgba(255,255,255,0.05)',borderRadius:4,overflow:'hidden'}}>
        <div style={{height:'100%',width:`${pct}%`,background:color,borderRadius:4,transition:'width .3s'}}/>
      </div>
    </div>
  );
}

// ── Rich Editor ────────────────────────────────────────────────────────────
function RichEditor({value,onChange,placeholder}){
  const editorRef=useRef(null), fi=useRef(null);
  const lastEmitted=useRef(undefined);

  useEffect(()=>{
    const el=editorRef.current; if(!el) return;
    if(value===lastEmitted.current) return;
    el.innerHTML = contentToHtml(value);
    lastEmitted.current = value;
  },[value]);

  const emit=()=>{
    const html = editorRef.current?.innerHTML || '';
    lastEmitted.current = html;
    onChange(html);
  };

  const insertHtmlAtCursor=(html)=>{
    editorRef.current?.focus();
    document.execCommand('insertHTML', false, html);
    emit();
  };

  const handleFile=async(e)=>{
    const f=e.target.files?.[0]; if(!f) return; e.target.value='';
    const n=f.name.toLowerCase();
    let md='';
    if(n.endsWith('.md')||n.endsWith('.txt')||n.endsWith('.markdown')){ md = await f.text(); }
    else if(n.endsWith('.docx')){
      try{ md = await extractDocx(await f.arrayBuffer()); }
      catch(err){ alert('Could not parse .docx\n'+err.message); return; }
    } else { alert('Supported: .md  .txt  .docx'); return; }
    insertHtmlAtCursor(renderMd(md));
  };

  return (
    <div style={{display:'flex',flexDirection:'column',flex:1,minHeight:0,background:'#0d1117'}}>
      <div style={{
        display:'flex',alignItems:'center',gap:2,padding:'0 10px',
        height:40,background:'rgba(255,255,255,0.03)',
        borderBottom:'1px solid rgba(255,255,255,0.07)',flexShrink:0,flexWrap:'nowrap',
      }}>
        {TOOLBAR_ITEMS.map((t,i)=> t.sep
          ? <div key={i} style={{width:1,height:16,background:'rgba(255,255,255,0.1)',margin:'0 3px',flexShrink:0}}/>
          : <button key={i} title={t.title}
              onMouseDown={ev=>{ev.preventDefault(); editorRef.current?.focus(); t.cmd(); emit();}}
              style={{background:'transparent',border:'none',borderRadius:5,padding:'3px 7px',
                cursor:'pointer',color:'rgba(255,255,255,0.45)',flexShrink:0,...t.s}}
              onMouseEnter={e=>e.currentTarget.style.color='rgba(255,255,255,0.85)'}
              onMouseLeave={e=>e.currentTarget.style.color='rgba(255,255,255,0.45)'}
            >{t.label}</button>
        )}
        <div style={{flex:1}}/>
        <button onClick={()=>fi.current?.click()} style={{
          display:'flex',alignItems:'center',gap:5,
          background:'rgba(59,130,246,0.12)',border:'1px solid rgba(59,130,246,0.3)',
          borderRadius:6,padding:'4px 11px',cursor:'pointer',
          color:'#60a5fa',fontSize:11,fontWeight:600,flexShrink:0,
        }}>↑ Import</button>
        <input ref={fi} type="file" accept=".md,.txt,.markdown,.docx" style={{display:'none'}} onChange={handleFile}/>
      </div>
      <div
        ref={editorRef}
        contentEditable
        suppressContentEditableWarning
        className="inc-pv"
        onInput={emit}
        onPaste={e=>{
          const html = e.clipboardData?.getData('text/html');
          if(!html) return;
          let cleaned='';
          try{ cleaned = cleanPastedHtml(html); }catch(err){ cleaned=''; }
          if(cleaned){ e.preventDefault(); insertHtmlAtCursor(cleaned); return; }
          const plain = e.clipboardData.getData('text/plain');
          if(plain){ e.preventDefault(); document.execCommand('insertText', false, plain); emit(); }
        }}
        data-placeholder={placeholder}
        style={{flex:1,overflowY:'auto',outline:'none',padding:'18px 24px',fontSize:13,lineHeight:1.8,color:'rgba(255,255,255,0.82)'}}
      />
      <style>{`
        [contenteditable]:empty:before{content:attr(data-placeholder);color:rgba(255,255,255,0.2)}
        .inc-pv h1{font-size:20px;font-weight:700;color:#fff;margin:16px 0 8px;border-bottom:1px solid rgba(255,255,255,0.1);padding-bottom:6px}
        .inc-pv h2{font-size:16px;font-weight:700;color:#fff;margin:14px 0 6px}
        .inc-pv h3{font-size:13px;font-weight:600;color:rgba(255,255,255,0.7);margin:10px 0 4px}
        .inc-pv p{margin:0 0 10px}
        .inc-pv ul,.inc-pv ol{margin:0 0 10px;padding-left:22px}
        .inc-pv li{margin-bottom:3px;color:rgba(255,255,255,0.75)}
        .inc-pv blockquote{border-left:3px solid var(--accent);padding:4px 14px;color:rgba(255,255,255,0.45);margin:8px 0;font-style:italic;background:rgba(59,130,246,0.06);border-radius:0 4px 4px 0}
        .inc-pv hr{border:none;border-top:1px solid rgba(255,255,255,0.08);margin:14px 0}
        .inc-pv code{background:#161b22;border:1px solid rgba(255,255,255,0.1);border-radius:4px;padding:1px 6px;font-family:"DM Mono",monospace;font-size:12px;color:#79c0ff}
        .inc-pv table{border-collapse:collapse;margin:10px 0}
        .inc-pv a{color:var(--accent)}
        .inc-pv .ih1{font-size:20px;font-weight:700;color:#fff;margin:16px 0 8px;border-bottom:1px solid rgba(255,255,255,0.1);padding-bottom:6px}
        .inc-pv .ih2{font-size:16px;font-weight:700;color:#fff;margin:14px 0 6px}
        .inc-pv .ih3{font-size:13px;font-weight:600;color:rgba(255,255,255,0.7);margin:10px 0 4px}
        .inc-pv .ipp{margin:0 0 10px}
        .inc-pv .iol{list-style:decimal}
        .inc-pv .ick{list-style:none;margin-left:4px;padding-left:20px;position:relative}
        .inc-pv .ick::before{content:"☐";position:absolute;left:0;color:rgba(255,255,255,0.3)}
        .inc-pv .ick.done{text-decoration:line-through;color:rgba(255,255,255,0.35)}
        .inc-pv .ick.done::before{content:"☑";color:#22c55e}
        .inc-pv .ibq{border-left:3px solid var(--accent);padding:4px 14px;color:rgba(255,255,255,0.45);margin:8px 0;font-style:italic;background:rgba(59,130,246,0.06);border-radius:0 4px 4px 0}
        .inc-pv .ihr{border:none;border-top:1px solid rgba(255,255,255,0.08);margin:14px 0}
        .inc-pv pre.ipr{background:#161b22;border:1px solid rgba(255,255,255,0.08);border-radius:8px;padding:14px 16px;overflow-x:auto;margin:10px 0}
        .inc-pv pre.ipr::before{content:attr(data-lang);display:block;font-size:9px;color:rgba(255,255,255,0.3);margin-bottom:8px;text-transform:uppercase;letter-spacing:1.5px;font-family:monospace}
        .inc-pv pre.ipr code{font-family:"DM Mono",monospace;font-size:12px;color:#e6edf3;white-space:pre}
        .inc-pv code.iic{background:#161b22;border:1px solid rgba(255,255,255,0.1);border-radius:4px;padding:1px 6px;font-family:"DM Mono",monospace;font-size:12px;color:#79c0ff}
      `}</style>
    </div>
  );
}

// ── Screenshot gallery ──────────────────────────────────────────────────────
function ScreenshotGallery({field,form,setForm}){
  const fi = useRef(null);
  const [busy,setBusy] = useState(false);
  const shots = readShots(form, field.key, field.legacyKey);

  const addFiles = async(fileList)=>{
    const files = [...fileList].filter(f=>f.type.startsWith('image/'));
    if(files.length===0) return;
    setBusy(true);
    try{
      const compressed = await Promise.all(files.map(f=>compressScreenshot(f)));
      setForm(f=>({...f,[field.key]:[...(Array.isArray(f[field.key])?f[field.key]:[]), ...compressed]}));
    }catch(err){ alert('Could not read one of those images.\n'+err.message); }
    finally{ setBusy(false); }
  };

  const removeAt = (i)=>{
    const legacyCount = (field.legacyKey && form[field.legacyKey]) ? 1 : 0;
    if(i < legacyCount){ setForm(f=>({...f,[field.legacyKey]:''})); return; }
    const arrIdx = i - legacyCount;
    setForm(f=>({...f,[field.key]:(Array.isArray(f[field.key])?f[field.key]:[]).filter((_,n)=>n!==arrIdx)}));
  };

  return (
    <div style={{gridColumn: shots.length>0 ? '1 / -1' : 'auto'}}>
      <div style={{display:'flex',alignItems:'center',gap:8,marginBottom:5}}>
        <span style={fieldLabelStyle}>{field.label}</span>
        {shots.length>0 && <span style={{fontSize:10,color:'rgba(255,255,255,0.3)'}}>{shots.length} attached</span>}
      </div>
      <div
        onPaste={e=>{ const f=e.clipboardData?.files; if(f?.length) addFiles(f); }}
        onDragOver={e=>e.preventDefault()}
        onDrop={e=>{ e.preventDefault(); if(e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files); }}
        style={{display:'flex',flexWrap:'wrap',gap:8,alignItems:'flex-start'}}
      >
        {shots.map((src,i)=>(
          <div key={i} style={{position:'relative'}}>
            <img src={src} alt={`Screenshot ${i+1}`} onClick={()=>window.open(src,'_blank')}
              style={{height:64,borderRadius:8,border:'1px solid rgba(255,255,255,0.15)',cursor:'zoom-in',display:'block'}}/>
            <button onClick={()=>removeAt(i)} style={{
              position:'absolute',top:-6,right:-6,width:20,height:20,borderRadius:'50%',
              background:'#1a1a2e',border:'1px solid rgba(239,68,68,0.5)',color:'#fca5a5',
              cursor:'pointer',fontSize:11,lineHeight:1,display:'flex',alignItems:'center',justifyContent:'center',padding:0,
            }}>✕</button>
          </div>
        ))}
        {shots.length>0 ? (
          <button onClick={()=>fi.current?.click()} disabled={busy} style={{
            height:64,minWidth:64,borderRadius:8,cursor:busy?'default':'pointer',
            background:'rgba(255,255,255,0.03)',border:'1px dashed rgba(255,255,255,0.2)',
            color:'rgba(255,255,255,0.45)',fontSize:16,
            display:'flex',alignItems:'center',justifyContent:'center',
          }}>{busy?'…':'⬆'}</button>
        ) : (
          <button onClick={()=>fi.current?.click()} disabled={busy} style={{...structFieldBtn,width:'100%',display:'flex',alignItems:'center',justifyContent:'center',gap:6}}>
            {busy ? '…' : '⬆ Add'}
          </button>
        )}
        <input ref={fi} type="file" accept="image/*" multiple style={{display:'none'}}
          onChange={e=>{ addFiles(e.target.files); e.target.value=''; }}/>
      </div>
    </div>
  );
}

function StructuredFieldsBar({fields,form,setForm}){
  const set = (key,v)=>setForm(f=>({...f,[key]:v}));
  return (
    <div style={{
      display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(150px, 1fr))', gap:10,
      padding:'10px 20px', flexShrink:0,
      borderBottom:'1px solid rgba(255,255,255,0.06)',
      background:'rgba(255,255,255,0.015)',
    }}>
      {fields.map(field=>(
        field.type==='images' ? (
          <ScreenshotGallery key={field.key} field={field} form={form} setForm={setForm}/>
        ) : (
        <div key={field.key} style={{display:'flex',flexDirection:'column',gap:5}}>
          <span style={fieldLabelStyle}>{field.label}</span>
          {field.type==='select' ? (
            IMPACT_COLORS[form[field.key]] ? (
              <select value={form[field.key]||''} onChange={e=>set(field.key,e.target.value)} style={pillSelectStyle(IMPACT_COLORS[form[field.key]])}>
                {field.options.map(o=><option key={o} value={o}>{o||'Select…'}</option>)}
              </select>
            ) : (
              <select value={form[field.key]||''} onChange={e=>set(field.key,e.target.value)} style={structFieldSel}>
                {field.options.map(o=><option key={o} value={o}>{o||'Select…'}</option>)}
              </select>
            )
          ) : field.type==='datetime' ? (
            <div style={{display:'flex',flexDirection:'column',gap:2}}>
              <input type="datetime-local" value={form[field.key]||''} onChange={e=>set(field.key,e.target.value)} style={{...structFieldInput,colorScheme:'dark'}}/>
              {form[field.key] && <span style={{fontSize:9.5,color:'rgba(255,255,255,0.35)'}}>→ {fmtUTC(form[field.key])}</span>}
            </div>
          ) : field.type==='computed' ? (
            <div style={{...structFieldInput,background:'transparent',border:'1px solid transparent',padding:'8px 0',color:'rgba(255,255,255,0.5)',fontStyle:'italic'}}>
              {field.compute(form) || '—'}
            </div>
          ) : (
            <input value={form[field.key]||''} onChange={e=>set(field.key,e.target.value)} placeholder={field.placeholder} style={structFieldInput}/>
          )}
        </div>
        )
      ))}
    </div>
  );
}

function pillSelectStyle(c){
  return {
    width:'100%', background:c.bg, border:`1px solid ${c.border}`, borderRadius:20,
    outline:'none', color:c.text, fontSize:12.5, fontWeight:700,
    fontFamily:'DM Sans,sans-serif', cursor:'pointer', padding:'8px 12px', textAlign:'center',
  };
}
const IMPACT_COLORS = {
  High:  {bg:'rgba(239,68,68,0.14)',  border:'rgba(239,68,68,0.4)',  text:'#fca5a5'},
  Medium:{bg:'rgba(245,158,11,0.12)', border:'rgba(245,158,11,0.35)',text:'#fcd34d'},
  Low:   {bg:'rgba(34,197,94,0.12)',  border:'rgba(34,197,94,0.35)', text:'#86efac'},
};
const structFieldInput={background:'rgba(255,255,255,0.05)',border:'1px solid rgba(255,255,255,0.1)',borderRadius:8,padding:'8px 10px',color:'#fff',fontSize:12.5,outline:'none',width:'100%'};
const structFieldSel={...structFieldInput,cursor:'pointer'};
const structFieldBtn={background:'rgba(255,255,255,0.06)',border:'1px solid rgba(255,255,255,0.12)',borderRadius:8,padding:'8px 10px',color:'rgba(255,255,255,0.6)',fontSize:12,cursor:'pointer',fontWeight:600};

// ── Email Summary panel ────────────────────────────────────────────────────
function EmailSummaryPanel({form}){
  const [copied,setCopied] = useState(false);
  const html = buildEmailHtml(form);
  const handleCopy = async()=>{
    const ok = await copyEmailSummary(form);
    setCopied(ok);
    setTimeout(()=>setCopied(false),2200);
  };
  return (
    <div style={{flex:1,display:'flex',flexDirection:'column',minHeight:0}}>
      <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',padding:'10px 16px',flexShrink:0,borderBottom:'1px solid rgba(255,255,255,0.07)'}}>
        <span style={{fontSize:11,color:'rgba(255,255,255,0.35)'}}>Built from the fields on the Issue / Diagnostics / Resolution tabs</span>
        <button onClick={handleCopy} style={{
          background: copied?'rgba(34,197,94,0.15)':'rgba(255,255,255,0.06)',
          border:`1px solid ${copied?'#22c55e':'rgba(255,255,255,0.15)'}`,
          borderRadius:8,padding:'7px 14px',cursor:'pointer',
          color: copied?'#86efac':'#fff',fontSize:12,fontWeight:700,
        }}>{copied?'✓ Copied!':'📋 Copy for Outlook'}</button>
      </div>
      <div style={{flex:1,overflow:'auto',padding:20,background:'rgba(255,255,255,0.02)'}}>
        <div style={{background:'#fff',borderRadius:6,padding:16}} dangerouslySetInnerHTML={{__html: html}}/>
      </div>
    </div>
  );
}

// ── War Room panel ─────────────────────────────────────────────────────────
function WarRoomPanel({inc, onQuickUpdate}){
  const [msg,setMsg] = useState('');
  const [bridge,setBridge] = useState(inc.majorBridgeLink||'');
  const [nextUpdate,setNextUpdate] = useState(inc.majorNextUpdateDue||'');
  const log = inc.majorCommsLog||[];
  const msgRef = useRef(null);

  const post = (text)=>{
    const m = (text!==undefined ? text : msg).trim();
    if(!m) return;
    const entry = { time:new Date().toISOString(), message:m };
    onQuickUpdate(inc.id, { majorCommsLog:[...log, entry] });
    setMsg('');
  };

  if(!onQuickUpdate) return <div style={{padding:20}}><Muted>War Room actions aren't available from this view.</Muted></div>;

  return (
    <div style={{flex:1,overflow:'auto',padding:'20px 24px',display:'flex',flexDirection:'column',gap:16}}>
      <div style={{display:'flex',gap:12,flexWrap:'wrap'}}>
        <div style={{flex:1,minWidth:200}}>
          <div style={{fontSize:9,color:'rgba(255,255,255,0.3)',textTransform:'uppercase',letterSpacing:'0.6px',fontWeight:600,marginBottom:4}}>Bridge / War Room Link</div>
          <div style={{display:'flex',gap:6}}>
            <input value={bridge} onChange={e=>setBridge(e.target.value)} placeholder="https://meet…"
              style={{flex:1,background:'rgba(255,255,255,0.05)',border:'1px solid rgba(255,255,255,0.12)',borderRadius:6,padding:'6px 10px',color:'#fff',fontSize:12}}/>
            <button onClick={()=>onQuickUpdate(inc.id,{majorBridgeLink:bridge})} style={{...structFieldBtn}}>Save</button>
            {inc.majorBridgeLink && <a href={inc.majorBridgeLink} target="_blank" rel="noreferrer" style={{...structFieldBtn,textDecoration:'none',display:'flex',alignItems:'center'}}>Open ↗</a>}
          </div>
        </div>
        <div style={{minWidth:200}}>
          <div style={{fontSize:9,color:'rgba(255,255,255,0.3)',textTransform:'uppercase',letterSpacing:'0.6px',fontWeight:600,marginBottom:4}}>Next Update Due</div>
          <div style={{display:'flex',gap:6}}>
            <input type="datetime-local" value={nextUpdate} onChange={e=>setNextUpdate(e.target.value)}
              style={{background:'rgba(255,255,255,0.05)',border:'1px solid rgba(255,255,255,0.12)',borderRadius:6,padding:'6px 10px',color:'#fff',fontSize:12,colorScheme:'dark'}}/>
            <button onClick={()=>onQuickUpdate(inc.id,{majorNextUpdateDue:nextUpdate})} style={{...structFieldBtn}}>Save</button>
          </div>
        </div>
      </div>
      <div>
        <div style={{fontSize:9,color:'rgba(255,255,255,0.3)',textTransform:'uppercase',letterSpacing:'0.6px',fontWeight:600,marginBottom:8}}>Stakeholder Update Log</div>
        <div style={{display:'flex',gap:6,flexWrap:'wrap',marginBottom:10}}>
          {WAR_ROOM_TEMPLATES.map(t=>(
            <button key={t} onClick={()=>{ setMsg(t); msgRef.current?.focus(); }} style={{
              background:'rgba(255,255,255,0.04)',border:'1px solid rgba(255,255,255,0.1)',borderRadius:16,
              padding:'4px 12px',cursor:'pointer',color:'rgba(255,255,255,0.55)',fontSize:11,fontWeight:600,
            }}>{t}</button>
          ))}
        </div>
        <div style={{display:'flex',gap:8,marginBottom:14}}>
          <input ref={msgRef} value={msg} onChange={e=>setMsg(e.target.value)} onKeyDown={e=>e.key==='Enter'&&post()}
            placeholder="Post an update for stakeholders…"
            style={{flex:1,background:'rgba(255,255,255,0.05)',border:'1px solid rgba(255,255,255,0.12)',borderRadius:6,padding:'8px 12px',color:'#fff',fontSize:12}}/>
          <button onClick={()=>post()} disabled={!msg.trim()} className="btn btn-primary btn-sm">Post</button>
        </div>
        {log.length===0 ? <Muted>No updates posted yet.</Muted> : (
          <div style={{display:'flex',flexDirection:'column',gap:10}}>
            {[...log].reverse().map((e,i)=>(
              <div key={i} style={{display:'flex',gap:10,paddingBottom:10,borderBottom:'1px solid rgba(255,255,255,0.05)'}}>
                <div style={{width:6,height:6,borderRadius:'50%',background:'#ef4444',marginTop:6,flexShrink:0}}/>
                <div>
                  <div style={{fontSize:10,color:'rgba(255,255,255,0.3)',fontFamily:'DM Mono'}}>{new Date(e.time).toLocaleString('en-GB',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'})}</div>
                  <div style={{fontSize:13,color:'rgba(255,255,255,0.8)'}}>{e.message}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Insights panel ─────────────────────────────────────────────────────────
function InsightsPanel({inc, allIncidents, onQuickUpdate}){
  const similar = useMemo(()=>findSimilarIncidents(inc, allIncidents||[]), [inc, allIncidents]);
  const sla = slaRisk(inc);
  const suggestedSeverity = (inc.impact && inc.urgency) ? IMPACT_URGENCY_MATRIX[`${inc.impact}|${inc.urgency}`] : null;
  const suggestedKb = similar.find(s=>s.kbUsed?.trim())?.kbUsed;

  return (
    <div style={{flex:1,overflow:'auto',padding:'20px 24px',display:'flex',flexDirection:'column',gap:16}}>
      <div style={{fontSize:11,color:'rgba(255,255,255,0.3)'}}>Rule-based suggestions from your incident history.</div>
      {sla && (
        <Card title={sla.level==='breached' ? '⏰ SLA breached' : '⏰ SLA at risk'}>
          <div style={{fontSize:13,color:'rgba(255,255,255,0.7)'}}>
            Open {sla.hoursOpen.toFixed(1)}h against a {sla.threshold}h target for {inc.severity} severity.
          </div>
        </Card>
      )}
      {suggestedSeverity && suggestedSeverity!==inc.severity && (
        <Card title="💡 Suggested severity">
          <div style={{fontSize:13,color:'rgba(255,255,255,0.7)',marginBottom:10}}>
            Impact <b>{inc.impact}</b> × Urgency <b>{inc.urgency}</b> usually maps to <b>{suggestedSeverity}</b> (currently {inc.severity}).
          </div>
          {onQuickUpdate && (
            <button onClick={()=>onQuickUpdate(inc.id,{severity:suggestedSeverity})} className="btn btn-secondary btn-sm">Apply {suggestedSeverity}</button>
          )}
        </Card>
      )}
      <Card title="🔁 Similar past incidents" sub={similar.length===0?undefined:`${similar.length} found by title similarity`}>
        {similar.length===0 ? <Muted>No similarly-titled incidents found.</Muted> : (
          <div style={{display:'flex',flexDirection:'column',gap:8}}>
            {similar.map(s=>(
              <div key={s.id} style={{padding:'8px 0',borderBottom:'1px solid rgba(255,255,255,0.05)'}}>
                <div style={{fontSize:12,color:'rgba(255,255,255,0.75)',fontWeight:500}}>{s.title}</div>
                <div style={{fontSize:10,color:'rgba(255,255,255,0.3)',marginTop:2}}>{s.date} · {s.status}{s.kbUsed?` · KB: ${s.kbUsed}`:''}</div>
                {s.resolutionContent && <div style={{fontSize:11,color:'rgba(255,255,255,0.45)',marginTop:3,fontStyle:'italic'}}>{stripToPlainText(s.resolutionContent).slice(0,140)}</div>}
              </div>
            ))}
          </div>
        )}
      </Card>
      {suggestedKb && (
        <Card title="📚 Suggested KB article">
          <div style={{fontSize:13,color:'rgba(255,255,255,0.7)'}}>{suggestedKb}</div>
        </Card>
      )}
    </div>
  );
}

// ── Major Incident banner ─────────────────────────────────────────────────
function MajorIncidentBanner({incidents,onView}){
  const active = incidents.filter(i=>i.isMajor && i.status!=='Resolved');
  if(active.length===0) return null;
  return (
    <div style={{
      display:'flex',alignItems:'center',gap:12,flexWrap:'wrap',
      background:'rgba(239,68,68,0.1)',border:'1px solid rgba(239,68,68,0.35)',
      borderRadius:10,padding:'10px 16px',marginBottom:16,
    }}>
      <span style={{fontSize:13,fontWeight:800,color:'#fca5a5',flexShrink:0}}>🔴 {active.length} Active Major Incident{active.length!==1?'s':''}</span>
      <div style={{display:'flex',gap:8,flexWrap:'wrap',flex:1}}>
        {active.map(inc=>(
          <button key={inc.id} onClick={()=>onView(inc)} style={{
            background:'rgba(255,255,255,0.06)',border:'1px solid rgba(255,255,255,0.15)',
            borderRadius:20,padding:'4px 12px',cursor:'pointer',color:'#fff',fontSize:11,fontWeight:600,
            whiteSpace:'nowrap',maxWidth:260,overflow:'hidden',textOverflow:'ellipsis',
          }}>{inc.title}</button>
        ))}
      </div>
    </div>
  );
}

// ── Incident card ──────────────────────────────────────────────────────────
function IncCard({inc,users,isManager,currentUser,onEdit,onDelete,onResolve,onView,onClone}){
  const assignee=users.find(u=>u.id===inc.assigned_to);
  const canEdit=isManager||inc.assigned_to===currentUser;
  const snippet=stripToPlainText(inc.issueContent||inc.description||'').slice(0,140);
  const sevC=SEV[inc.severity]||SEV.Low;
  const sla=slaRisk(inc);

  return (
    <div
      onClick={()=>onView(inc)}
      style={{
        background:'var(--bg-card)',border:`1px solid ${inc.isMajor?'rgba(239,68,68,0.35)':'var(--border)'}`,
        borderLeft:`3px solid ${inc.isMajor?'#ef4444':sevC.border}`,borderRadius:10,
        padding:'14px 16px',cursor:'pointer',
        transition:'transform .18s,box-shadow .2s,border-color .2s',
      }}
      onMouseEnter={e=>{e.currentTarget.style.transform='translateY(-1px)';e.currentTarget.style.boxShadow='0 6px 24px rgba(0,0,0,.3)';}}
      onMouseLeave={e=>{e.currentTarget.style.transform='';e.currentTarget.style.boxShadow='';}}
    >
      <div style={{display:'flex',gap:12,alignItems:'flex-start'}}>
        <div style={{width:8,height:8,borderRadius:'50%',background:sevC.dot,marginTop:6,flexShrink:0,boxShadow:`0 0 6px ${sevC.dot}`}}/>
        <div style={{flex:1,minWidth:0}}>
          <div style={{display:'flex',gap:6,alignItems:'center',flexWrap:'wrap',marginBottom:5}}>
            {inc.isMajor&&<span style={{fontSize:10,background:'rgba(239,68,68,0.18)',border:'1px solid rgba(239,68,68,0.5)',color:'#fca5a5',borderRadius:20,padding:'1px 8px',fontWeight:800,letterSpacing:'0.3px'}}>🔴 MAJOR</span>}
            <TypeBadge isDaily={inc.isDaily} dailyType={inc.dailyType}/>
            <SevPill s={inc.severity}/>
            <StaPill s={inc.status}/>
            {sla&&<span style={{
              fontSize:10,fontWeight:700,borderRadius:20,padding:'1px 8px',
              background:sla.level==='breached'?'rgba(239,68,68,0.14)':'rgba(245,158,11,0.12)',
              border:`1px solid ${sla.level==='breached'?'rgba(239,68,68,0.4)':'rgba(245,158,11,0.3)'}`,
              color:sla.level==='breached'?'#fca5a5':'#fcd34d',
            }}>⏰ {sla.level==='breached'?'SLA breached':'SLA at risk'}</span>}
            {!inc.isDaily&&inc.hours>0&&<span style={{fontSize:10,background:'rgba(245,158,11,0.1)',border:'1px solid rgba(245,158,11,0.25)',color:'#fcd34d',borderRadius:20,padding:'1px 8px'}}>⏱ {inc.hours}h</span>}
            {inc.resolutionContent&&<span style={{fontSize:10,color:'#4ade80'}}>✓ Fixed</span>}
          </div>
          <div style={{fontSize:14,fontWeight:600,color:'var(--text-primary)',marginBottom:3,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{inc.title}</div>
          {snippet&&<div style={{fontSize:12,color:'var(--text-muted)',lineHeight:1.5,marginBottom:8,display:'-webkit-box',WebkitLineClamp:2,WebkitBoxOrient:'vertical',overflow:'hidden'}}>{snippet}{snippet.length>=140?'…':''}</div>}
          <div style={{display:'flex',alignItems:'center',gap:10,flexWrap:'wrap'}}>
            <div style={{display:'flex',alignItems:'center',gap:6}}>
              <Avatar user={assignee} size={18}/>
              <span style={{fontSize:11,color:'var(--text-muted)'}}>{assignee?.name||inc.assigned_to}</span>
            </div>
            {/* Co-responders */}
            {Array.isArray(inc.co_responders)&&inc.co_responders.length>0&&(
              <div style={{display:'flex',alignItems:'center',gap:4}}>
                <span style={{fontSize:10,color:'rgba(255,255,255,0.2)'}}>+</span>
                {inc.co_responders.map(uid=>{
                  const u=users.find(x=>x.id===uid);
                  return u?<Avatar key={uid} user={u} size={16}/>:null;
                })}
                <span style={{fontSize:10,color:'rgba(245,158,11,0.6)',fontWeight:600}}>co-resp.</span>
              </div>
            )}
            <span style={{fontSize:10,color:'rgba(255,255,255,0.2)'}}>·</span>
            <span style={{fontSize:10,color:'var(--text-muted)',fontFamily:'DM Mono'}}>{(inc.date||'').slice(0,10)}</span>
          </div>
        </div>
        <div style={{display:'flex',gap:6,flexShrink:0,alignItems:'center'}} onClick={e=>e.stopPropagation()}>
          {canEdit&&inc.status!=='Resolved'&&(
            <button onClick={()=>onResolve(inc.id)} style={{background:'rgba(34,197,94,0.1)',border:'1px solid rgba(34,197,94,0.25)',borderRadius:7,padding:'5px 10px',cursor:'pointer',color:'#4ade80',fontSize:11,fontWeight:600}}>✓ Resolve</button>
          )}
          {canEdit&&(
            <button onClick={()=>onEdit(inc)} style={{background:'rgba(255,255,255,0.05)',border:'1px solid rgba(255,255,255,0.1)',borderRadius:7,padding:'5px 10px',cursor:'pointer',color:'rgba(255,255,255,0.55)',fontSize:11}}>✏ Edit</button>
          )}
          {onClone&&(
            <button onClick={()=>onClone(inc)} style={{background:'rgba(255,255,255,0.05)',border:'1px solid rgba(255,255,255,0.1)',borderRadius:7,padding:'5px 10px',cursor:'pointer',color:'rgba(255,255,255,0.55)',fontSize:11}}>📋 Clone</button>
          )}
          {(isManager||inc.created_by===currentUser)&&(
            <button onClick={()=>onDelete(inc.id)} style={{background:'transparent',border:'1px solid transparent',borderRadius:7,padding:'5px 8px',cursor:'pointer',color:'rgba(239,68,68,0.45)',fontSize:11}}
              onMouseEnter={e=>{e.currentTarget.style.color='#f87171';e.currentTarget.style.background='rgba(239,68,68,0.1)';}}
              onMouseLeave={e=>{e.currentTarget.style.color='rgba(239,68,68,0.45)';e.currentTarget.style.background='transparent';}}>✕</button>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Detail view tabs ───────────────────────────────────────────────────────
function getDetailTabs(inc){
  const tabs = [
    { id:'issue',       label:'🚨 Issue',       field:'issueContent' },
    { id:'diagnostics', label:'🔍 Diagnostics', field:'diagnosticsContent' },
    { id:'resolution',  label:'✅ Resolution',  field:'resolutionContent' },
  ];
  if(inc.isMajor) tabs.push({ id:'warroom', label:'🔴 War Room', field:null });
  tabs.push({ id:'insights', label:'💡 Insights', field:null });
  tabs.push({ id:'email', label:'📧 Email Summary', field:null });
  return tabs;
}

function IncidentDetailBody({inc, tab, setTab, canEdit, onEditRequest, allIncidents, onQuickUpdate}){
  const tabs = getDetailTabs(inc);
  const activeTab = tabs.find(t => t.id === tab) || tabs[0];
  return (
    <>
      <div style={{
        display:'flex', borderBottom:'1px solid rgba(255,255,255,0.07)',
        background:'rgba(255,255,255,0.015)', flexShrink:0, overflowX:'auto',
      }}>
        {tabs.map(t => {
          const hasContent = t.field ? !!(inc[t.field]||'').trim() : t.id==='warroom' ? (inc.majorCommsLog||[]).length>0 : false;
          return (
            <button key={t.id} onClick={()=>setTab(t.id)} style={{
              padding:'10px 22px', border:'none', cursor:'pointer', whiteSpace:'nowrap',
              background:tab===t.id?'rgba(255,255,255,0.05)':'transparent',
              color:tab===t.id?'#fff':'rgba(255,255,255,0.35)',
              borderBottom:`2px solid ${tab===t.id?(t.id==='warroom'?'#ef4444':'var(--accent)'):'transparent'}`,
              fontSize:13, fontWeight:tab===t.id?700:400,
              display:'flex', alignItems:'center', gap:7, transition:'all .15s',
            }}>
              {t.label}
              {hasContent && <span style={{width:6,height:6,borderRadius:'50%',background:t.id==='resolution'?'#22c55e':t.id==='warroom'?'#ef4444':'var(--accent)',flexShrink:0}}/>}
            </button>
          );
        })}
      </div>
      <div style={{flex:1, overflowY:'auto', minHeight:0, display:'flex', flexDirection:'column'}}>
        {tab==='email' ? (
          <EmailSummaryPanel form={inc}/>
        ) : tab==='warroom' ? (
          <WarRoomPanel inc={inc} onQuickUpdate={onQuickUpdate}/>
        ) : tab==='insights' ? (
          <InsightsPanel inc={inc} allIncidents={allIncidents} onQuickUpdate={onQuickUpdate}/>
        ) : (
          <div style={{flex:1, overflowY:'auto', padding:'24px 28px'}}>
            {STRUCTURED_FIELDS[tab] && STRUCTURED_FIELDS[tab].some(f=>fieldDisplayValue(f,inc).toString().trim()) && (
              <div style={{display:'flex',flexWrap:'wrap',gap:'10px 28px',marginBottom:20,paddingBottom:18,borderBottom:'1px solid rgba(255,255,255,0.08)'}}>
                {STRUCTURED_FIELDS[tab].filter(f=>fieldDisplayValue(f,inc).toString().trim()).map(f=>(
                  <div key={f.key} style={f.type==='images'?{width:'100%'}:{minWidth:100}}>
                    <div style={{fontSize:9,color:'rgba(255,255,255,0.3)',textTransform:'uppercase',letterSpacing:'0.6px',fontWeight:600,marginBottom:3}}>{f.label}</div>
                    {f.type==='images' ? (
                      <div style={{display:'flex',flexWrap:'wrap',gap:8}}>
                        {readShots(inc,f.key,f.legacyKey).map((src,i)=>(
                          <img key={i} src={src} alt={`Screenshot ${i+1}`} onClick={()=>window.open(src,'_blank')}
                            style={{maxHeight:80,borderRadius:6,border:'1px solid rgba(255,255,255,0.12)',cursor:'zoom-in'}}/>
                        ))}
                      </div>
                    ) : (
                      <div style={{fontSize:13,color:'rgba(255,255,255,0.8)',fontWeight:500}}>{fieldDisplayValue(f,inc)}</div>
                    )}
                  </div>
                ))}
              </div>
            )}
            {activeTab && (inc[activeTab.field]||'').trim() ? (
              <div className="inc-pv" style={{fontSize:14, lineHeight:1.8, color:'rgba(255,255,255,0.75)'}}
                dangerouslySetInnerHTML={{__html: contentToHtml(inc[activeTab.field])}}
              />
            ) : (
              <div style={{display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',height:'100%',gap:10,color:'rgba(255,255,255,0.2)'}}>
                <div style={{fontSize:36}}>{tab==='issue'?'📋':tab==='diagnostics'?'🔍':'✅'}</div>
                <div style={{fontSize:14, fontWeight:600}}>No {tab} notes yet</div>
                {canEdit && (
                  <button onClick={onEditRequest} style={{marginTop:8,background:'rgba(0,194,255,0.1)',border:'1px solid rgba(0,194,255,0.25)',borderRadius:8,padding:'7px 16px',cursor:'pointer',color:'var(--accent)',fontSize:12,fontWeight:600}}>✏ Add notes in editor</button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function DetailView({inc, users, isManager, currentUser, onClose, onEdit, onResolve, onClone, onDelete, allIncidents, onQuickUpdate}){
  const [tab, setTab] = React.useState('issue');
  if (!inc) return null;
  const assignee = users.find(u => u.id === inc.assigned_to);
  const canEdit  = isManager || inc.assigned_to === currentUser;
  const sevC     = SEV[inc.severity] || SEV.Low;

  return (
    <div style={{position:'fixed',inset:0,zIndex:9000,background:'rgba(0,0,0,0.85)',backdropFilter:'blur(8px)',WebkitBackdropFilter:'blur(8px)',display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
      <div style={{width:'100%',maxWidth:900,height:'min(88vh,780px)',display:'flex',flexDirection:'column',background:'#0d1117',border:'1px solid rgba(255,255,255,0.1)',borderRadius:16,overflow:'hidden',boxShadow:'0 40px 120px rgba(0,0,0,0.8)',animation:'slideUpModal .25s cubic-bezier(.34,1.4,.64,1)'}}>
        <div style={{display:'flex',alignItems:'flex-start',gap:12,padding:'16px 20px',flexShrink:0,background:'rgba(255,255,255,0.02)',borderBottom:'1px solid rgba(255,255,255,0.07)'}}>
          <div style={{width:10,height:10,borderRadius:'50%',background:sevC.dot,marginTop:6,flexShrink:0,boxShadow:`0 0 8px ${sevC.dot}`}}/>
          <div style={{flex:1,minWidth:0}}>
            <div style={{fontSize:18,fontWeight:700,color:'#fff',marginBottom:8,lineHeight:1.3}}>{inc.title}</div>
            <div style={{display:'flex',gap:6,flexWrap:'wrap',alignItems:'center'}}>
              {inc.isMajor && <span style={{fontSize:10,background:'rgba(239,68,68,0.18)',border:'1px solid rgba(239,68,68,0.5)',color:'#fca5a5',borderRadius:20,padding:'2px 9px',fontWeight:800}}>🔴 MAJOR</span>}
              <TypeBadge isDaily={inc.isDaily} dailyType={inc.dailyType}/>
              <SevPill s={inc.severity}/>
              <StaPill s={inc.status}/>
              {!inc.isDaily && inc.hours > 0 && <span style={{fontSize:10,background:'rgba(245,158,11,0.1)',border:'1px solid rgba(245,158,11,0.25)',color:'#fcd34d',borderRadius:20,padding:'2px 9px'}}>⏱ {inc.hours}h payroll</span>}
            </div>
          </div>
          <div style={{display:'flex',gap:8,flexShrink:0,alignItems:'center'}}>
            {canEdit && inc.status !== 'Resolved' && (
              <button onClick={()=>{onResolve(inc.id); onClose();}} style={{background:'rgba(34,197,94,0.12)',border:'1px solid rgba(34,197,94,0.3)',borderRadius:8,padding:'7px 14px',cursor:'pointer',color:'#4ade80',fontSize:12,fontWeight:600}}>✓ Resolve</button>
            )}
            {canEdit && (
              <button onClick={()=>{onClose(); setTimeout(()=>onEdit(inc),50);}} style={{background:'rgba(0,194,255,0.1)',border:'1px solid rgba(0,194,255,0.3)',borderRadius:8,padding:'7px 14px',cursor:'pointer',color:'var(--accent)',fontSize:12,fontWeight:600}}>✏ Edit</button>
            )}
            {onClone && (
              <button onClick={()=>{onClose(); setTimeout(()=>onClone(inc),50);}} style={{background:'rgba(255,255,255,0.06)',border:'1px solid rgba(255,255,255,0.1)',borderRadius:8,padding:'7px 14px',cursor:'pointer',color:'rgba(255,255,255,0.6)',fontSize:12,fontWeight:600}}>📋 Clone</button>
            )}
            {canEdit && onQuickUpdate && (
              inc.isMajor ? (
                <button onClick={()=>{ if(window.confirm('Stand down this Major Incident?')) onQuickUpdate(inc.id,{isMajor:false}); }} style={{background:'rgba(255,255,255,0.06)',border:'1px solid rgba(255,255,255,0.1)',borderRadius:8,padding:'7px 14px',cursor:'pointer',color:'rgba(255,255,255,0.6)',fontSize:12,fontWeight:600}}>🔓 Stand Down</button>
              ) : (
                <button onClick={()=>{
                  if(!window.confirm('Declare this a Major Incident?\n\nThis opens a War Room tab for coordinated stakeholder updates.')) return;
                  onQuickUpdate(inc.id,{isMajor:true,majorDeclaredAt:new Date().toISOString(),severity:(inc.severity==='Disaster'||inc.severity==='Critical')?inc.severity:'Critical'});
                }} style={{background:'rgba(239,68,68,0.12)',border:'1px solid rgba(239,68,68,0.35)',borderRadius:8,padding:'7px 14px',cursor:'pointer',color:'#fca5a5',fontSize:12,fontWeight:700}}>🔴 Declare Major</button>
              )
            )}
            {onDelete && (isManager||inc.created_by===currentUser) && (
              <button onClick={()=>{ onClose(); onDelete(inc.id); }} style={{background:'rgba(239,68,68,0.08)',border:'1px solid rgba(239,68,68,0.25)',borderRadius:8,padding:'7px 14px',cursor:'pointer',color:'rgba(239,68,68,0.7)',fontSize:12,fontWeight:600}}>🗑 Delete</button>
            )}
            <button onClick={onClose} style={{background:'rgba(255,255,255,0.06)',border:'1px solid rgba(255,255,255,0.1)',borderRadius:8,width:34,height:34,cursor:'pointer',color:'rgba(255,255,255,0.5)',fontSize:18,display:'flex',alignItems:'center',justifyContent:'center'}}>✕</button>
          </div>
        </div>
        <div style={{display:'flex',gap:0,flexShrink:0,background:'rgba(255,255,255,0.015)',borderBottom:'1px solid rgba(255,255,255,0.07)',overflowX:'auto'}}>
          {[
            { label:'Assigned To', value: assignee ? (
              <span style={{display:'flex',alignItems:'center',gap:5}}><Avatar user={assignee} size={16}/><span>{assignee.name}</span></span>
            ) : inc.assigned_to || '—' },
            ...(!inc.isDaily && Array.isArray(inc.co_responders) && inc.co_responders.length>0 ? [{
              label:'Co-responders',
              value:(
                <span style={{display:'flex',alignItems:'center',gap:4}}>
                  {inc.co_responders.map(uid=>{ const u=users.find(x=>x.id===uid); return u?<span key={uid} style={{display:'flex',alignItems:'center',gap:3}}><Avatar user={u} size={14}/><span style={{fontSize:11}}>{u.name}</span></span>:null; })}
                </span>
              )
            }] : []),
            { label:'Date', value: (inc.date||'').slice(0,10) || '—' },
            { label:'Logged', value: inc.created_at ? new Date(inc.created_at).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'2-digit',hour:'2-digit',minute:'2-digit'}) : '—' },
            { label:'Updated', value: inc.updated_at ? new Date(inc.updated_at).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'2-digit',hour:'2-digit',minute:'2-digit'}) : '—' },
            ...(!inc.isDaily ? [{ label:'Payroll Hours', value: `${inc.hours || 1}h each` }] : []),
          ].map(({label, value}, i) => (
            <div key={i} style={{display:'flex',flexDirection:'column',justifyContent:'center',padding:'8px 18px',borderRight:'1px solid rgba(255,255,255,0.06)',flexShrink:0}}>
              <div style={{fontSize:9,color:'rgba(255,255,255,0.3)',textTransform:'uppercase',letterSpacing:'0.8px',marginBottom:3,fontWeight:600}}>{label}</div>
              <div style={{fontSize:12,color:'rgba(255,255,255,0.75)',fontWeight:500,display:'flex',alignItems:'center',gap:4}}>{value}</div>
            </div>
          ))}
        </div>
        <IncidentDetailBody inc={inc} tab={tab} setTab={setTab} canEdit={canEdit}
          onEditRequest={()=>{onClose(); setTimeout(()=>onEdit(inc),50);}}
          allIncidents={allIncidents} onQuickUpdate={onQuickUpdate}/>
      </div>
    </div>
  );
}

// ── Modal (Log / Edit Incident) ────────────────────────────────────────────
const fieldLabelStyle={fontSize:10,color:'rgba(255,255,255,0.4)',textTransform:'uppercase',letterSpacing:'0.6px',marginBottom:5,fontWeight:700};
const fieldSelStyle={width:'100%',background:'rgba(255,255,255,0.05)',border:'1px solid rgba(255,255,255,0.12)',borderRadius:8,outline:'none',color:'rgba(255,255,255,0.85)',fontSize:12.5,fontWeight:500,fontFamily:'DM Sans,sans-serif',cursor:'pointer',padding:'8px 10px'};

function Modal({editId,form,setForm,onSave,onClose,users,currentUser,isManager,wiki}){
  const [tab,setTab]=useState('issue');
  const active=EDITOR_TABS.find(t=>t.id===tab);
  const filled=EDITOR_TABS.reduce((a,t)=>({...a,[t.id]:!!(form[t.field]||'').trim()}),{});

  // OnCall / Daily validation
  const typeDetection = useMemo(()=>{
    if (!form.startTime) return null;
    return detectIncidentType(form.startTime);
  }, [form.startTime]);
  const typeMismatch = typeDetection && (
    (form.isDaily && typeDetection.isOnCall) ||
    (!form.isDaily && !typeDetection.isOnCall)
  );

  return (
    <div style={{position:'fixed',inset:0,zIndex:9000,background:'rgba(0,0,0,0.85)',backdropFilter:'blur(8px)',WebkitBackdropFilter:'blur(8px)',display:'flex',alignItems:'center',justifyContent:'center',padding:20,animation:'fadeInOverlay .2s ease'}}>
      <style>{`
        @keyframes fadeInOverlay{from{opacity:0}to{opacity:1}}
        @keyframes slideUpModal{from{opacity:0;transform:scale(.97) translateY(16px)}to{opacity:1;transform:scale(1) translateY(0)}}
        @keyframes slideInToast{from{opacity:0;transform:translateY(-10px)}to{opacity:1;transform:translateY(0)}}
      `}</style>
      <div style={{width:'100%',maxWidth:1080,height:'min(93vh,920px)',display:'flex',flexDirection:'column',background:'#0d1117',border:'1px solid rgba(255,255,255,0.1)',borderRadius:16,overflow:'hidden',boxShadow:'0 40px 120px rgba(0,0,0,0.8)',animation:'slideUpModal .28s cubic-bezier(.34,1.4,.64,1)'}}>
        <div style={{height:3,flexShrink:0,background:(SEV[form.severity]||SEV.Low).border}}/>
        <div style={{display:'flex',alignItems:'center',gap:10,padding:'14px 20px',flexShrink:0,background:'rgba(255,255,255,0.02)',borderBottom:'1px solid rgba(255,255,255,0.07)'}}>
          <span style={{fontSize:15,fontWeight:700,color:'#fff'}}>{editId?'✏️ Edit Incident':'🚨 Log New Incident'}</span>
          <div style={{flex:1}}/>
          <button onClick={onClose} style={{background:'rgba(255,255,255,0.06)',border:'1px solid rgba(255,255,255,0.1)',borderRadius:8,width:32,height:32,cursor:'pointer',color:'rgba(255,255,255,0.4)',fontSize:16,display:'flex',alignItems:'center',justifyContent:'center'}}>✕</button>
        </div>
        <div style={{padding:'12px 20px',flexShrink:0,background:'rgba(255,255,255,0.015)',borderBottom:'1px solid rgba(255,255,255,0.07)'}}>
          <div style={{marginBottom:10}}>
            <div style={fieldLabelStyle}>Title</div>
            <input value={form.title} onChange={e=>setForm(f=>({...f,title:e.target.value}))}
              placeholder="Brief, searchable summary of the incident…" autoFocus
              style={{width:'100%',background:'rgba(255,255,255,0.05)',border:'1px solid rgba(255,255,255,0.12)',borderRadius:8,padding:'8px 12px',outline:'none',fontSize:15,fontWeight:600,color:'#fff'}}
            />
          </div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill, minmax(150px, 1fr))',gap:14}}>
            <div>
              <div style={fieldLabelStyle}>Type</div>
              <div style={{display:'flex',background:'rgba(255,255,255,0.05)',border:'1px solid rgba(255,255,255,0.1)',borderRadius:8,padding:3,gap:2}}>
                {[{v:false,label:'🚨 On-Call'},{v:true,label:'📋 Daily'}].map(({v,label})=>(
                  <button key={String(v)} onClick={()=>setForm(f=>({...f,isDaily:v}))} style={{flex:1,padding:'6px 10px',borderRadius:6,border:'none',cursor:'pointer',fontSize:12,fontWeight:600,background:form.isDaily===v?'rgba(255,255,255,0.12)':'transparent',color:form.isDaily===v?'#fff':'rgba(255,255,255,0.4)',transition:'all .15s',whiteSpace:'nowrap'}}>{label}</button>
                ))}
              </div>
            </div>
            <div>
              <div style={fieldLabelStyle}>Severity</div>
              <select value={form.severity} onChange={e=>setForm(f=>({...f,severity:e.target.value}))} style={pillSelectStyle(SEV[form.severity]||SEV.Low)}>
                {SEVERITIES.map(s=><option key={s}>{s}</option>)}
              </select>
            </div>
            <div>
              <div style={fieldLabelStyle}>Status</div>
              <select value={form.status} onChange={e=>setForm(f=>({...f,status:e.target.value}))} style={pillSelectStyle(STA[form.status]||STA.Investigating)}>
                {STATUSES.map(s=><option key={s}>{s}</option>)}
              </select>
            </div>
            <div>
              <div style={fieldLabelStyle}>Assigned To</div>
              <select value={form.assigned_to} onChange={e=>setForm(f=>({...f,assigned_to:e.target.value}))} style={fieldSelStyle} disabled={!isManager}>
                <option value="">— pick —</option>
                {(isManager?users:users.filter(u=>u.id===currentUser)).map(u=><option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </div>
            <div>
              <div style={fieldLabelStyle}>Date</div>
              <input type="date" value={form.date} onChange={e=>setForm(f=>({...f,date:e.target.value}))} style={{...fieldSelStyle,colorScheme:'dark'}}/>
            </div>
            {!form.isDaily ? (
              <div>
                <div style={fieldLabelStyle}>Hours (payroll)</div>
                <select value={form.hours} onChange={e=>setForm(f=>({...f,hours:Number(e.target.value)}))} style={fieldSelStyle}>
                  {HOURS_OPTIONS.map(h=><option key={h} value={h}>{h}h</option>)}
                </select>
              </div>
            ) : (
              <div>
                <div style={fieldLabelStyle}>Daily Type</div>
                <select value={form.dailyType} onChange={e=>setForm(f=>({...f,dailyType:e.target.value}))} style={fieldSelStyle}>
                  {DAILY_TYPES.map(t=><option key={t.id} value={t.id}>{t.icon} {t.label}</option>)}
                </select>
              </div>
            )}
          </div>
          {/* Co-responders — anyone logging an OnCall incident */}
          {!form.isDaily && (
            <div style={{marginTop:12,padding:'10px 14px',background:'rgba(245,158,11,0.06)',border:'1px solid rgba(245,158,11,0.2)',borderRadius:8}}>
              <div style={{...fieldLabelStyle,color:'rgba(245,158,11,0.7)',marginBottom:8}}>⚡ Co-responders — also add to payroll</div>
              <div style={{display:'flex',flexWrap:'wrap',gap:6}}>
                {users.filter(u=>u.id!==form.assigned_to).map(u=>{
                  const coR = Array.isArray(form.co_responders) ? form.co_responders : [];
                  const active = coR.includes(u.id);
                  return (
                    <button key={u.id} type="button" onClick={()=>setForm(f=>{
                      const cur = Array.isArray(f.co_responders) ? f.co_responders : [];
                      return {...f, co_responders: active ? cur.filter(id=>id!==u.id) : [...cur, u.id]};
                    })} style={{
                      display:'flex',alignItems:'center',gap:6,
                      padding:'5px 10px',borderRadius:20,cursor:'pointer',
                      border:`1px solid ${active?'rgba(245,158,11,0.5)':'rgba(255,255,255,0.1)'}`,
                      background:active?'rgba(245,158,11,0.15)':'rgba(255,255,255,0.03)',
                      color:active?'#fcd34d':'rgba(255,255,255,0.45)',
                      fontSize:12,fontWeight:active?700:400,transition:'all .15s',
                    }}>
                      <Avatar user={u} size={18}/>
                      {u.name}
                      {active && <span style={{fontSize:10}}>✓</span>}
                    </button>
                  );
                })}
              </div>
              {Array.isArray(form.co_responders) && form.co_responders.length > 0 && (
                <div style={{marginTop:8,fontSize:11,color:'rgba(245,158,11,0.6)'}}>
                  ⏱ Each co-responder will receive <b>{form.hours}h</b> on their payroll for this incident.
                </div>
              )}
            </div>
          )}
          {/* OnCall / Daily validation warning */}
          {typeDetection && typeMismatch && (
            <div style={{
              marginTop:10,padding:'9px 14px',borderRadius:8,
              background: typeDetection.isOnCall ? 'rgba(239,68,68,0.08)' : 'rgba(99,102,241,0.08)',
              border: `1px solid ${typeDetection.isOnCall ? 'rgba(239,68,68,0.3)' : 'rgba(99,102,241,0.3)'}`,
              display:'flex',alignItems:'center',gap:10,flexWrap:'wrap',
            }}>
              <span style={{fontSize:13}}>{typeDetection.isOnCall ? '⚠️' : 'ℹ️'}</span>
              <span style={{flex:1,fontSize:12,color:'rgba(255,255,255,0.75)'}}>
                <b style={{color: typeDetection.isOnCall ? '#fca5a5' : '#a5b4fc'}}>
                  {typeDetection.isOnCall ? 'Looks like OnCall hours' : 'Looks like Daily hours'}
                </b>
                {' — '}{typeDetection.reason}.
                {' Type is set to '}
                <b style={{color:'rgba(255,255,255,0.9)'}}>{form.isDaily ? 'Daily' : 'On-Call'}</b>.
              </span>
              <button
                onClick={()=>setForm(f=>({...f,isDaily:!typeDetection.isOnCall}))}
                style={{
                  background: typeDetection.isOnCall ? 'rgba(239,68,68,0.15)' : 'rgba(99,102,241,0.15)',
                  border: `1px solid ${typeDetection.isOnCall ? 'rgba(239,68,68,0.4)' : 'rgba(99,102,241,0.4)'}`,
                  borderRadius:6,padding:'4px 12px',cursor:'pointer',
                  color: typeDetection.isOnCall ? '#fca5a5' : '#a5b4fc',
                  fontSize:11,fontWeight:700,whiteSpace:'nowrap',
                }}>
                Switch to {typeDetection.isOnCall ? '🚨 On-Call' : '📋 Daily'}
              </button>
            </div>
          )}
          {/* Confirmation hint when type matches */}
          {typeDetection && !typeMismatch && (
            <div style={{marginTop:8,fontSize:11,color:'rgba(255,255,255,0.3)',paddingLeft:2}}>
              ✓ {typeDetection.reason}
            </div>
          )}
        </div>
        <div style={{flex:1,display:'flex',minHeight:0}}>
          <div style={{width:160,flexShrink:0,background:'rgba(255,255,255,0.02)',borderRight:'1px solid rgba(255,255,255,0.07)',display:'flex',flexDirection:'column',paddingTop:8,gap:2}}>
            {EDITOR_TABS.map(t=>(
              <button key={t.id} onClick={()=>setTab(t.id)} style={{display:'flex',alignItems:'center',gap:8,padding:'9px 14px',border:'none',cursor:'pointer',background:tab===t.id?'rgba(255,255,255,0.07)':'transparent',color:tab===t.id?'#fff':'rgba(255,255,255,0.35)',fontSize:12,fontWeight:tab===t.id?600:400,textAlign:'left',width:'100%',borderLeft:`2px solid ${tab===t.id?'var(--accent)':'transparent'}`,transition:'all .15s',position:'relative'}}>
                <span style={{fontSize:14}}>{t.icon}</span>
                <span>{t.label}</span>
                {filled[t.id]&&<span style={{position:'absolute',right:10,width:6,height:6,borderRadius:'50%',background:t.id==='resolution'?'#22c55e':'var(--accent)'}}/>}
              </button>
            ))}
            {active&&<div style={{padding:'12px 14px 0',marginTop:'auto'}}>
              <div style={{fontSize:10,color:'rgba(255,255,255,0.2)',lineHeight:1.5}}>{active.hint}</div>
            </div>}
          </div>
          <div style={{flex:1,display:'flex',flexDirection:'column',minHeight:0}}>
            {active && active.id==='diagnostics' && (
              <RunbookSuggestions incidentTitle={form.title} wiki={wiki} diagnosticsContent={form.diagnosticsContent}
                onInsert={entry=>setForm(f=>({...f,diagnosticsContent:contentToHtml(f.diagnosticsContent)+`<blockquote><strong>📚 From runbook "${esc(entry.title)}":</strong><br/>${renderMd(entry.content)}</blockquote>`}))}/>
            )}
            {active && active.id!=='email' && STRUCTURED_FIELDS[active.id] && (
              <StructuredFieldsBar fields={STRUCTURED_FIELDS[active.id]} form={form} setForm={setForm}/>
            )}
            {active && active.id!=='email' && (
              <RichEditor key={tab} value={form[active.field]||''} onChange={v=>setForm(f=>({...f,[active.field]:v}))} placeholder={active.ph}/>
            )}
            {active && active.id==='email' && <EmailSummaryPanel form={form}/>}
          </div>
        </div>
        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',padding:'10px 16px',flexShrink:0,background:'rgba(255,255,255,0.02)',borderTop:'1px solid rgba(255,255,255,0.07)'}}>
          <div style={{display:'flex',gap:12,alignItems:'center'}}>
            <span style={{fontSize:10,color:'rgba(255,255,255,0.2)'}}>Rich text · ↑ Import .md / .txt / .docx · Paste from Outlook/Word keeps formatting</span>
            <div style={{display:'flex',gap:6}}>
              {EDITOR_TABS.map(t=>(
                <div key={t.id} style={{display:'flex',alignItems:'center',gap:3,fontSize:10,color:filled[t.id]?'rgba(255,255,255,0.45)':'rgba(255,255,255,0.15)'}}>
                  <span style={{width:5,height:5,borderRadius:'50%',background:filled[t.id]?(t.id==='resolution'?'#22c55e':'var(--accent)'):'rgba(255,255,255,0.12)',flexShrink:0}}/>
                  {t.label}
                </div>
              ))}
            </div>
          </div>
          <div style={{display:'flex',gap:8}}>
            <button onClick={onClose} style={{background:'rgba(255,255,255,0.05)',border:'1px solid rgba(255,255,255,0.1)',borderRadius:8,padding:'7px 16px',cursor:'pointer',color:'rgba(255,255,255,0.5)',fontSize:13}}>Cancel</button>
            <button onClick={onSave} style={{background:'linear-gradient(135deg,var(--accent) 0%,color-mix(in srgb,var(--accent) 80%,#fff) 100%)',border:'none',borderRadius:8,padding:'7px 18px',cursor:'pointer',color:'#000',fontSize:13,fontWeight:700,boxShadow:'0 2px 12px rgba(0,194,255,0.3)'}}>{editId?'Save Changes':'🚨 Log Incident'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── CSV export columns ─────────────────────────────────────────────────────
const CSV_COLUMNS = [
  {label:'ID', get:i=>i.id}, {label:'Title', get:i=>i.title},
  {label:'Severity', get:i=>i.severity}, {label:'Status', get:i=>i.status},
  {label:'Assigned To', get:(i,users)=>users.find(u=>u.id===i.assigned_to)?.name||i.assigned_to},
  {label:'Date', get:i=>i.date}, {label:'Start (UTC)', get:i=>fmtUTC(i.startTime)},
  {label:'End (UTC)', get:i=>fmtUTC(i.endTime)}, {label:'Hours', get:i=>i.hours},
  {label:'Env', get:i=>i.env}, {label:'Who Called', get:i=>i.whoCalled},
  {label:'SUP Link', get:i=>i.supLink}, {label:'KB Used', get:i=>i.kbUsed},
  {label:'SRE Contacted', get:i=>i.sreContacted}, {label:'Escalated', get:i=>i.escalated},
  {label:'Service(s) back to normal', get:i=>i.servicesBackToNormal}, {label:'Other', get:i=>i.other},
];

// ── Recurring groups ───────────────────────────────────────────────────────
function buildRecurringGroups(incidents){
  const map=new Map();
  incidents.forEach(inc=>{
    const sig=titleSignature(inc.title);
    if(!sig) return;
    if(!map.has(sig)) map.set(sig,[]);
    map.get(sig).push(inc);
  });
  return [...map.values()]
    .filter(g=>g.length>=2)
    .map(g=>{
      const items=[...g].sort((a,b)=>(b.date||'').localeCompare(a.date||''));
      return {
        items, count:g.length,
        title: representativeTitle(g),
        totalHours: g.reduce((s,i)=>s+(Number(i.hours)||0),0),
        severities: [...new Set(g.map(i=>i.severity))],
        engineers: [...new Set(g.map(i=>i.assigned_to).filter(Boolean))],
        lastDate: items[0]?.date,
      };
    })
    .sort((a,b)=>b.count-a.count)
    .slice(0,20);
}

// ═══════════════════════════════════════════════════════════════════════════
//  NEW TAB PANELS
// ═══════════════════════════════════════════════════════════════════════════

// ── DASHBOARD TAB ─────────────────────────────────────────────────────────
// Full integrated analytics: KPIs + charts + engineer breakdown + SLA risks
function DashboardTab({ incidents, allIncidents, users, onView, onAdd }) {
  const safe = Array.isArray(allIncidents) ? allIncidents : [];
  const filtered = Array.isArray(incidents) ? incidents : [];
  const todayS = new Date().toISOString().slice(0,10);

  const stats = useMemo(()=>{
    const bySeverity={}, byStatus={}, byEngineer={}, byEnv={}, byWho={};
    let sreContacted=0, sreTotal=0, escalated=0, totalHours=0, durSum=0, durCount=0, dailyCount=0;
    const weekBuckets = new Map();
    filtered.forEach(inc=>{
      bySeverity[inc.severity]=(bySeverity[inc.severity]||0)+1;
      byStatus[inc.status]=(byStatus[inc.status]||0)+1;
      if(inc.assigned_to) byEngineer[inc.assigned_to]=(byEngineer[inc.assigned_to]||0)+1;
      if(inc.env?.trim()) byEnv[inc.env.trim()]=(byEnv[inc.env.trim()]||0)+1;
      if(inc.whoCalled?.trim()) byWho[inc.whoCalled.trim()]=(byWho[inc.whoCalled.trim()]||0)+1;
      if(inc.sreContacted){ sreTotal++; if(inc.sreContacted==='Yes') sreContacted++; }
      if(inc.escalated?.trim() && inc.escalated.trim().toLowerCase()!=='no') escalated++;
      totalHours += Number(inc.hours)||0;
      if(inc.isDaily) dailyCount++;
      const dur = durationBetween(inc.startTime, inc.endTime);
      if(dur){
        const m = dur.match(/(?:(\d+)h)?\s*(?:(\d+)m)?/);
        const mins = (Number(m?.[1]||0)*60)+Number(m?.[2]||0);
        if(mins>0){ durSum+=mins; durCount++; }
      }
      if(inc.date){
        const d = new Date(inc.date+'T12:00:00');
        const onejan = new Date(d.getFullYear(),0,1);
        const week = Math.ceil((((d-onejan)/86400000)+onejan.getDay()+1)/7);
        const key = `${d.getFullYear()}-W${String(week).padStart(2,'0')}`;
        weekBuckets.set(key,(weekBuckets.get(key)||0)+1);
      }
    });
    const weeks = [...weekBuckets.entries()].sort((a,b)=>a[0].localeCompare(b[0])).slice(-12);
    return {
      bySeverity, byStatus, byEngineer, byEnv, byWho,
      sreContacted, sreTotal, escalated, totalHours, dailyCount,
      avgMins: durCount>0 ? Math.round(durSum/durCount) : null,
      durCount, weeks,
      openCount: filtered.filter(i=>i.status!=='Resolved').length,
      resolvedCount: filtered.filter(i=>i.status==='Resolved').length,
      todayCount: filtered.filter(i=>(i.date||'').slice(0,10)===todayS).length,
      slaRisks: filtered.filter(i=>slaRisk(i)),
    };
  }, [filtered]);

  const maxWeek = Math.max(1,...stats.weeks.map(([,v])=>v));
  const engRows = Object.entries(stats.byEngineer).sort((a,b)=>b[1]-a[1]);
  const maxEng = Math.max(1,...engRows.map(([,v])=>v));

  const kpiCards = [
    { label:'Total', value:filtered.length, sub:'In current view', color:'var(--accent)', bg:'rgba(0,194,255,0.08)', bd:'rgba(0,194,255,0.2)' },
    { label:'Open', value:stats.openCount, sub:'Investigating / Active', color:'#ef4444', bg:'rgba(239,68,68,0.08)', bd:'rgba(239,68,68,0.2)' },
    { label:'Resolved', value:stats.resolvedCount, sub:'Closed incidents', color:'#22c55e', bg:'rgba(34,197,94,0.08)', bd:'rgba(34,197,94,0.2)' },
    { label:'Today', value:stats.todayCount, sub:'Logged today', color:'#f59e0b', bg:'rgba(245,158,11,0.08)', bd:'rgba(245,158,11,0.2)' },
    { label:'On-Call', value:filtered.filter(i=>!i.isDaily).length, sub:'Non-daily incidents', color:'#fca5a5', bg:'rgba(239,68,68,0.06)', bd:'rgba(239,68,68,0.15)' },
    { label:'Daily Ops', value:stats.dailyCount, sub:'Daily ops tickets', color:'#a5b4fc', bg:'rgba(99,102,241,0.08)', bd:'rgba(99,102,241,0.2)' },
    { label:'Total Hours', value:stats.totalHours.toFixed(1)+'h', sub:'On-call payroll', color:'#fcd34d', bg:'rgba(245,158,11,0.06)', bd:'rgba(245,158,11,0.15)' },
    { label:'SLA Risk', value:stats.slaRisks.length, sub:'Breached or at risk', color:stats.slaRisks.length>0?'#ef4444':'#22c55e', bg:stats.slaRisks.length>0?'rgba(239,68,68,0.08)':'rgba(34,197,94,0.06)', bd:stats.slaRisks.length>0?'rgba(239,68,68,0.2)':'rgba(34,197,94,0.15)' },
  ];

  if(filtered.length===0) return (
    <div style={{display:'flex',flexDirection:'column',gap:20}}>
      <EmptyState icon="📊" title="Nothing to analyze yet" sub="Log your first incident to see the dashboard come to life."/>
      <div style={{display:'flex',justifyContent:'center'}}>
        <button onClick={onAdd} className="btn btn-primary" style={{display:'flex',alignItems:'center',gap:6}}>
          <span style={{fontSize:16,fontWeight:300}}>+</span> Log first incident
        </button>
      </div>
    </div>
  );

  return (
    <div style={{display:'flex',flexDirection:'column',gap:20}}>
      {/* KPI strip */}
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill, minmax(130px, 1fr))',gap:10}}>
        {kpiCards.map(({label,value,sub,color,bg,bd})=>(
          <div key={label} style={{background:bg,border:`1px solid ${bd}`,borderRadius:12,padding:'14px 16px'}}>
            <div style={{fontSize:9,color:'rgba(255,255,255,0.35)',textTransform:'uppercase',letterSpacing:'1px',marginBottom:4,fontWeight:700}}>{label}</div>
            <div style={{fontSize:26,fontWeight:700,color,lineHeight:1,marginBottom:2}}>{value}</div>
            <div style={{fontSize:10,color:'rgba(255,255,255,0.3)'}}>{sub}</div>
          </div>
        ))}
      </div>

      {/* SLA risk callout */}
      {stats.slaRisks.length > 0 && (
        <div style={{background:'rgba(239,68,68,0.06)',border:'1px solid rgba(239,68,68,0.25)',borderRadius:12,padding:'14px 16px'}}>
          <div style={{fontSize:12,fontWeight:700,color:'#fca5a5',marginBottom:10,textTransform:'uppercase',letterSpacing:'0.5px'}}>⏰ SLA Risks — {stats.slaRisks.length} incident{stats.slaRisks.length!==1?'s':''} need attention</div>
          <div style={{display:'flex',flexDirection:'column',gap:6}}>
            {stats.slaRisks.map(inc=>{
              const r=slaRisk(inc);
              return (
                <div key={inc.id} onClick={()=>onView(inc)} style={{display:'flex',gap:12,alignItems:'center',padding:'8px 12px',background:'rgba(255,255,255,0.03)',borderRadius:8,cursor:'pointer',border:'1px solid rgba(239,68,68,0.15)'}}>
                  <SevPill s={inc.severity}/>
                  <span style={{fontSize:13,color:'rgba(255,255,255,0.8)',flex:1,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{inc.title}</span>
                  <span style={{fontSize:11,fontWeight:700,flexShrink:0,color:r.level==='breached'?'#fca5a5':'#fcd34d'}}>
                    {r.level==='breached'?'🔴 Breached':'🟡 At risk'} · {r.hoursOpen.toFixed(1)}h/{r.threshold}h
                  </span>
                  <span style={{fontSize:11,color:'rgba(255,255,255,0.3)',flexShrink:0}}>{users.find(u=>u.id===inc.assigned_to)?.name||inc.assigned_to}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Weekly trend */}
      <Card title="📈 Incidents per week" sub="Last 12 weeks with activity">
        <div style={{display:'flex',alignItems:'flex-end',gap:4,height:90,paddingTop:6}}>
          {stats.weeks.map(([wk,v])=>(
            <div key={wk} style={{flex:1,display:'flex',flexDirection:'column',alignItems:'center',gap:4}} title={`${wk}: ${v}`}>
              <div style={{width:'100%',height:Math.max(4,(v/maxWeek)*70),background:'#00c2ff',borderRadius:'3px 3px 0 0',opacity:0.85}}/>
              <span style={{fontSize:8,color:'rgba(255,255,255,0.25)',whiteSpace:'nowrap'}}>{wk.slice(6)}</span>
            </div>
          ))}
          {stats.weeks.length===0 && <span style={{fontSize:12,color:'rgba(255,255,255,0.3)'}}>No dated incidents in range.</span>}
        </div>
      </Card>

      {/* Grid: severity + status + engineers */}
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit, minmax(260px, 1fr))',gap:16}}>
        <Card title="By Severity">
          {SEVERITIES.map(s=><BarRow key={s} label={s} count={stats.bySeverity[s]||0} max={filtered.length} color={SEV_COLORS[s]||'#00c2ff'}/>)}
        </Card>
        <Card title="By Status">
          {STATUSES.map(s=><BarRow key={s} label={s} count={stats.byStatus[s]||0} max={filtered.length} color={STA_COLORS[s]||'#00c2ff'}/>)}
        </Card>
        <Card title="By Engineer">
          {engRows.length===0 ? <Muted>No assignments yet.</Muted> : engRows.map(([uid,c])=>(
            <BarRow key={uid} label={users.find(u=>u.id===uid)?.name||uid} count={c} max={maxEng}/>
          ))}
        </Card>
        {Object.keys(stats.byEnv).length>0 && (
          <Card title="By Environment">
            {Object.entries(stats.byEnv).sort((a,b)=>b[1]-a[1]).map(([env,c])=>(
              <BarRow key={env} label={env} count={c} max={filtered.length} color="#a78bfa"/>
            ))}
          </Card>
        )}
      </div>

      {/* KPI stat row */}
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit, minmax(180px, 1fr))',gap:12}}>
        <Stat label="Avg resolution time" value={stats.avgMins!=null ? `${Math.floor(stats.avgMins/60)}h ${stats.avgMins%60}m` : '—'} sub={`${stats.durCount} with both times logged`}/>
        <Stat label="SRE contacted" value={stats.sreTotal>0 ? `${Math.round(stats.sreContacted/stats.sreTotal*100)}%` : '—'} sub={`${stats.sreContacted}/${stats.sreTotal} logged`}/>
        <Stat label="Escalated" value={`${stats.escalated}`} sub={`of ${filtered.length} total`}/>
        <Stat label="Payroll hours" value={stats.totalHours.toFixed(1)+'h'} sub={`${stats.dailyCount} daily · ${filtered.length-stats.dailyCount} on-call`}/>
      </div>

      {/* Who called */}
      {Object.keys(stats.byWho).length>0 && (
        <Card title="Who Called">
          {Object.entries(stats.byWho).sort((a,b)=>b[1]-a[1]).map(([who,c])=>(
            <BarRow key={who} label={who} count={c} max={filtered.length} color="#f59e0b"/>
          ))}
        </Card>
      )}

      {/* Recurring patterns preview */}
      {(() => {
        const groups = buildRecurringGroups(filtered).slice(0,3);
        if(groups.length===0) return null;
        return (
          <Card title="🔁 Top Recurring Patterns" sub="Incidents grouped by title similarity — sanity-check before treating as confirmed repeats">
            {groups.map((g,idx)=>(
              <div key={idx} style={{display:'flex',gap:12,alignItems:'center',padding:'8px 0',borderBottom:'1px solid rgba(255,255,255,0.05)'}}>
                <div style={{width:30,height:30,borderRadius:8,background:'rgba(239,68,68,0.12)',border:'1px solid rgba(239,68,68,0.3)',display:'flex',alignItems:'center',justifyContent:'center',fontWeight:800,fontSize:13,color:'#fca5a5',flexShrink:0}}>{g.count}×</div>
                <div style={{flex:1,minWidth:0}}>
                  <div style={{fontSize:12,fontWeight:600,color:'rgba(255,255,255,0.8)',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{g.title}</div>
                  <div style={{fontSize:10,color:'rgba(255,255,255,0.3)',marginTop:1}}>{g.totalHours.toFixed(1)}h total · last {g.lastDate||'—'}</div>
                </div>
              </div>
            ))}
          </Card>
        );
      })()}
    </div>
  );
}

// ── LOG TAB ───────────────────────────────────────────────────────────────
// Full incident list with inline filters, grouping, workspace quick-view
const WORKSPACE_VIEWS = [
  { id:'open',   label:'Open',       test:(i)=>i.status!=='Resolved' },
  { id:'mine',   label:'👤 Mine',     test:(i,ctx)=>i.assigned_to===ctx.currentUser },
  { id:'major',  label:'🔴 Major',    test:(i)=>i.isMajor },
  { id:'sla',    label:'⏰ SLA Risk', test:(i)=>!!slaRisk(i) },
  { id:'oncall', label:'🚨 On-Call',  test:(i)=>!i.isDaily },
  { id:'daily',  label:'📋 Daily',   test:(i)=>i.isDaily },
  { id:'all',    label:'All',        test:()=>true },
];

function LogTab({ incidents, allIncidents, users, isManager, currentUser, onEdit, onDelete, onResolve, onView, onClone, onQuickUpdate }) {
  const [workspaceView, setWorkspaceView] = useState('all');
  const [groupBy, setGroupBy] = useState('none');
  const [selectedId, setSelectedId] = useState(null);
  const [detailTab, setDetailTab] = useState('issue');
  const [viewMode, setViewMode] = useState('table'); // 'card' | 'table'
  const ctx = { currentUser };

  const viewDef = WORKSPACE_VIEWS.find(v=>v.id===workspaceView) || WORKSPACE_VIEWS[0];
  const scoped = (Array.isArray(incidents)?incidents:[]).filter(i=>viewDef.test(i,ctx));
  const selected = scoped.find(i=>i.id===selectedId) || null;
  const canEdit = selected && (isManager || selected.assigned_to===currentUser);

  useEffect(()=>{ if(selected&&!scoped.find(i=>i.id===selectedId)) setSelectedId(null); },[workspaceView, incidents]); // eslint-disable-line

  const GROUP_LABELS = {severity:'Severity',status:'Status',assigned_to:'Engineer',date:'Date',dailyType:'Type'};
  const groupKeyOf=(inc)=>{
    if(groupBy==='date') return (inc.date||'').slice(0,10)||'No date';
    if(groupBy==='assigned_to') return inc.assigned_to||'__unassigned';
    if(groupBy==='dailyType') return inc.isDaily?(inc.dailyType||'other'):'__oncall';
    return inc[groupBy]||'—';
  };
  const groupLabelOf=(key)=>{
    if(groupBy==='assigned_to') return key==='__unassigned'?'Unassigned':(users.find(u=>u.id===key)?.name||key);
    if(groupBy==='dailyType') return key==='__oncall'?'On-Call':(DAILY_TYPES.find(t=>t.id===key)?.label||key);
    return key;
  };
  let groups=null;
  if(groupBy!=='none'){
    const map=new Map();
    scoped.forEach(inc=>{ const k=groupKeyOf(inc); if(!map.has(k)) map.set(k,[]); map.get(k).push(inc); });
    let keys=[...map.keys()];
    if(groupBy==='severity') keys.sort((a,b)=>SEVERITIES.indexOf(a)-SEVERITIES.indexOf(b));
    else if(groupBy==='status') keys.sort((a,b)=>STATUSES.indexOf(a)-STATUSES.indexOf(b));
    else if(groupBy==='date') keys.sort((a,b)=>b.localeCompare(a));
    else keys.sort((a,b)=>groupLabelOf(a).localeCompare(groupLabelOf(b)));
    groups=keys.map(k=>({key:k,label:groupLabelOf(k),items:map.get(k)}));
  }

  return (
    <div>
      {/* Quick view chips */}
      <div style={{display:'flex',gap:6,marginBottom:14,flexWrap:'wrap',alignItems:'center'}}>
        {WORKSPACE_VIEWS.map(v=>{
          const count = (Array.isArray(incidents)?incidents:[]).filter(i=>v.test(i,ctx)).length;
          return (
            <button key={v.id} onClick={()=>{ setWorkspaceView(v.id); setSelectedId(null); }} style={{
              display:'flex',alignItems:'center',gap:6,padding:'6px 12px',borderRadius:20,cursor:'pointer',fontSize:12,fontWeight:600,
              background:workspaceView===v.id?'rgba(0,194,255,0.12)':'rgba(255,255,255,0.03)',
              border:`1px solid ${workspaceView===v.id?'rgba(0,194,255,0.4)':'rgba(255,255,255,0.08)'}`,
              color:workspaceView===v.id?'#00c2ff':'rgba(255,255,255,0.5)',
              transition:'all .15s',
            }}>
              {v.label}
              <span style={{fontSize:10,fontWeight:700,padding:'0 6px',borderRadius:10,background:workspaceView===v.id?'rgba(0,194,255,0.2)':'rgba(255,255,255,0.08)',color:workspaceView===v.id?'#00c2ff':'rgba(255,255,255,0.35)'}}>{count}</span>
            </button>
          );
        })}
        <div style={{marginLeft:'auto',display:'flex',alignItems:'center',gap:6}}>
          {/* View mode toggle */}
          <div style={{display:'flex',background:'rgba(255,255,255,0.04)',borderRadius:8,padding:3,gap:2}}>
            {[{id:'card',icon:'▤',title:'Card view'},{id:'table',icon:'☰',title:'Table view'}].map(({id,icon,title})=>(
              <button key={id} title={title} onClick={()=>{ setViewMode(id); setSelectedId(null); }} style={{
                width:30,height:26,borderRadius:6,border:'none',cursor:'pointer',fontSize:14,
                background:viewMode===id?'rgba(255,255,255,0.12)':'transparent',
                color:viewMode===id?'#fff':'rgba(255,255,255,0.35)',transition:'all .15s',
              }}>{icon}</button>
            ))}
          </div>
          <span style={{width:1,height:16,background:'rgba(255,255,255,0.1)',margin:'0 2px'}}/>
          <span style={{fontSize:11,color:'rgba(255,255,255,0.3)'}}>Group by</span>
          <select className="form-input" style={{width:118,fontSize:12}} value={groupBy} onChange={e=>setGroupBy(e.target.value)} disabled={viewMode==='table'}>
            <option value="none">None</option>
            <option value="severity">Severity</option>
            <option value="status">Status</option>
            <option value="assigned_to">Engineer</option>
            <option value="date">Date</option>
            <option value="dailyType">Type</option>
          </select>
        </div>
        <span style={{fontSize:11,color:'rgba(255,255,255,0.25)'}}>{scoped.length} incident{scoped.length!==1?'s':''}</span>
      </div>

      {scoped.length===0 ? (
        <EmptyState icon="🎉" title="Nothing in this view" sub="All clear — or try a different view filter above."/>
      ) : viewMode==='table' ? (
        // ── Table view ───────────────────────────────────────────────────────
        <div style={{overflowX:'auto',borderRadius:12,border:'1px solid rgba(255,255,255,0.08)'}}>
          <table style={{width:'100%',borderCollapse:'collapse',fontSize:12.5}}>
            <thead>
              <tr style={{background:'rgba(255,255,255,0.04)',borderBottom:'1px solid rgba(255,255,255,0.1)'}}>
                {[
                  {label:'Severity', w:100},
                  {label:'Title',    w:'auto'},
                  {label:'Type',     w:110},
                  {label:'Status',   w:110},
                  {label:'Assigned', w:120},
                  {label:'Date',     w:90},
                  {label:'Start',    w:90},
                  {label:'Hours',    w:60},
                  {label:'Env',      w:70},
                  {label:'SLA',      w:90},
                  {label:'',         w:90},
                ].map(({label,w},i)=>(
                  <th key={i} style={{
                    padding:'10px 12px',textAlign:'left',fontWeight:700,
                    fontSize:10,color:'rgba(255,255,255,0.4)',letterSpacing:'0.5px',
                    textTransform:'uppercase',whiteSpace:'nowrap',
                    width:w==='auto'?undefined:w,
                  }}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {scoped.map((inc,idx)=>{
                const sevC=SEV[inc.severity]||SEV.Low;
                const staC=STA[inc.status]||STA.Investigating;
                const assignee=users.find(u=>u.id===inc.assigned_to);
                const sla=slaRisk(inc);
                const canEditRow=isManager||inc.assigned_to===currentUser;
                return (
                  <tr key={inc.id}
                    onClick={()=>onView(inc)}
                    style={{
                      borderBottom:'1px solid rgba(255,255,255,0.05)',
                      background:idx%2===0?'transparent':'rgba(255,255,255,0.015)',
                      cursor:'pointer',transition:'background .12s',
                    }}
                    onMouseEnter={e=>e.currentTarget.style.background='rgba(0,194,255,0.05)'}
                    onMouseLeave={e=>e.currentTarget.style.background=idx%2===0?'transparent':'rgba(255,255,255,0.015)'}
                  >
                    <td style={{padding:'9px 12px',whiteSpace:'nowrap'}}>
                      <div style={{display:'flex',alignItems:'center',gap:6}}>
                        <span style={{width:7,height:7,borderRadius:'50%',background:sevC.dot,flexShrink:0,boxShadow:`0 0 5px ${sevC.dot}`}}/>
                        <span style={{fontSize:11,color:sevC.text,fontWeight:700}}>{inc.severity}</span>
                        {inc.isMajor&&<span style={{fontSize:9,fontWeight:800,color:'#fca5a5'}}>MAJ</span>}
                      </div>
                    </td>
                    <td style={{padding:'9px 12px',maxWidth:300}}>
                      <div style={{fontWeight:600,color:'rgba(255,255,255,0.9)',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',maxWidth:300}}>{inc.title}</div>
                      {inc.env&&<div style={{fontSize:10,color:'rgba(255,255,255,0.3)',marginTop:1}}>{inc.env}</div>}
                    </td>
                    <td style={{padding:'9px 12px',whiteSpace:'nowrap'}}>
                      <TypeBadge isDaily={inc.isDaily} dailyType={inc.dailyType}/>
                    </td>
                    <td style={{padding:'9px 12px',whiteSpace:'nowrap'}}>
                      <span style={{fontSize:11,background:staC.bg,border:`1px solid ${staC.border}`,color:staC.text,borderRadius:6,padding:'2px 7px',fontWeight:600}}>{inc.status}</span>
                    </td>
                    <td style={{padding:'9px 12px',whiteSpace:'nowrap'}}>
                      <div style={{display:'flex',alignItems:'center',gap:5}}>
                        <Avatar user={assignee} size={16}/>
                        <span style={{color:'rgba(255,255,255,0.65)',fontSize:11}}>{assignee?.name||inc.assigned_to||'—'}</span>
                      </div>
                    </td>
                    <td style={{padding:'9px 12px',color:'rgba(255,255,255,0.5)',fontFamily:'DM Mono',whiteSpace:'nowrap',fontSize:11}}>{(inc.date||'').slice(0,10)||'—'}</td>
                    <td style={{padding:'9px 12px',color:'rgba(255,255,255,0.5)',fontFamily:'DM Mono',whiteSpace:'nowrap',fontSize:11}}>
                      {inc.startTime ? inc.startTime.slice(11,16) : '—'}
                    </td>
                    <td style={{padding:'9px 12px',textAlign:'center',whiteSpace:'nowrap'}}>
                      {!inc.isDaily&&inc.hours>0?(
                        <span style={{fontSize:11,color:'#fcd34d',fontWeight:700}}>{inc.hours}h</span>
                      ):<span style={{color:'rgba(255,255,255,0.2)'}}>—</span>}
                    </td>
                    <td style={{padding:'9px 12px',color:'rgba(255,255,255,0.45)',fontSize:11,whiteSpace:'nowrap'}}>{inc.env||'—'}</td>
                    <td style={{padding:'9px 12px',whiteSpace:'nowrap'}}>
                      {sla?(
                        <span style={{fontSize:10,fontWeight:700,color:sla.level==='breached'?'#fca5a5':'#fcd34d'}}>
                          {sla.level==='breached'?'🔴 Breached':'🟡 At risk'}
                        </span>
                      ):(
                        inc.status==='Resolved'
                          ?<span style={{fontSize:10,color:'#4ade80'}}>✓ OK</span>
                          :<span style={{fontSize:10,color:'rgba(255,255,255,0.2)'}}>—</span>
                      )}
                    </td>
                    <td style={{padding:'9px 12px',whiteSpace:'nowrap'}} onClick={e=>e.stopPropagation()}>
                      <div style={{display:'flex',gap:4}}>
                        {canEditRow&&inc.status!=='Resolved'&&(
                          <button onClick={()=>onResolve(inc.id)} style={{background:'rgba(34,197,94,0.1)',border:'1px solid rgba(34,197,94,0.25)',borderRadius:5,padding:'3px 8px',cursor:'pointer',color:'#4ade80',fontSize:10,fontWeight:600}}>✓</button>
                        )}
                        {canEditRow&&(
                          <button onClick={()=>onEdit(inc)} style={{background:'rgba(255,255,255,0.05)',border:'1px solid rgba(255,255,255,0.1)',borderRadius:5,padding:'3px 8px',cursor:'pointer',color:'rgba(255,255,255,0.5)',fontSize:10}}>✏</button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : selectedId && selected ? (
        // Split view: list on left, detail on right
        <div style={{display:'flex',gap:16,minHeight:600}}>
          {/* List pane */}
          <div style={{width:320,flexShrink:0,overflowY:'auto',display:'flex',flexDirection:'column',gap:6,paddingRight:4,maxHeight:'72vh'}}>
            {scoped.map(inc=>{
              const sevC=SEV[inc.severity]||SEV.Low;
              const sla=slaRisk(inc);
              const assignee=users.find(u=>u.id===inc.assigned_to);
              return (
                <div key={inc.id} onClick={()=>setSelectedId(inc.id)} style={{
                  padding:'10px 12px',borderRadius:8,cursor:'pointer',
                  background:selectedId===inc.id?'rgba(0,194,255,0.08)':'rgba(255,255,255,0.02)',
                  border:`1px solid ${selectedId===inc.id?'rgba(0,194,255,0.35)':'rgba(255,255,255,0.06)'}`,
                  borderLeft:`3px solid ${inc.isMajor?'#ef4444':sevC.border}`,
                }}>
                  <div style={{display:'flex',gap:5,alignItems:'center',marginBottom:3,flexWrap:'wrap'}}>
                    {inc.isMajor && <span style={{fontSize:9,fontWeight:800,color:'#fca5a5'}}>🔴 MAJOR</span>}
                    <SevPill s={inc.severity}/>
                    {sla && <span style={{fontSize:9,fontWeight:700,color:sla.level==='breached'?'#fca5a5':'#fcd34d'}}>⏰</span>}
                  </div>
                  <div style={{fontSize:12.5,fontWeight:600,color:'#fff',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{inc.title}</div>
                  <div style={{display:'flex',alignItems:'center',gap:5,marginTop:3}}>
                    <TypeBadge isDaily={inc.isDaily} dailyType={inc.dailyType}/>
                    <span style={{fontSize:10,color:'rgba(255,255,255,0.35)',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{assignee?.name||inc.assigned_to||'Unassigned'} · {inc.status}</span>
                  </div>
                </div>
              );
            })}
          </div>
          {/* Work pane */}
          <div style={{flex:1,minWidth:0,display:'flex',flexDirection:'column',background:'#0d1117',border:'1px solid rgba(255,255,255,0.1)',borderRadius:12,overflow:'hidden',maxHeight:'72vh'}}>
            <div style={{padding:'14px 18px',borderBottom:'1px solid rgba(255,255,255,0.07)',background:'rgba(255,255,255,0.02)'}}>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',gap:10}}>
                <div style={{minWidth:0,flex:1}}>
                  <div style={{fontSize:16,fontWeight:700,color:'#fff',marginBottom:6}}>{selected.title}</div>
                  <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
                    {selected.isMajor && <span style={{fontSize:10,background:'rgba(239,68,68,0.18)',border:'1px solid rgba(239,68,68,0.5)',color:'#fca5a5',borderRadius:20,padding:'2px 9px',fontWeight:800}}>🔴 MAJOR</span>}
                    <TypeBadge isDaily={selected.isDaily} dailyType={selected.dailyType}/>
                    <SevPill s={selected.severity}/><StaPill s={selected.status}/>
                  </div>
                </div>
                <div style={{display:'flex',gap:6,flexShrink:0}}>
                  {canEdit && selected.status!=='Resolved' && <button onClick={()=>onResolve(selected.id)} className="btn btn-secondary btn-sm">✓ Resolve</button>}
                  {canEdit && <button onClick={()=>onEdit(selected)} className="btn btn-secondary btn-sm">✏ Edit</button>}
                  <button onClick={()=>onView(selected)} className="btn btn-secondary btn-sm">⤢ Expand</button>
                  <button onClick={()=>setSelectedId(null)} style={{background:'transparent',border:'none',cursor:'pointer',color:'rgba(255,255,255,0.4)',fontSize:16}}>✕</button>
                </div>
              </div>
            </div>
            <IncidentDetailBody inc={selected} tab={detailTab} setTab={setDetailTab} canEdit={canEdit}
              onEditRequest={()=>onEdit(selected)} allIncidents={allIncidents} onQuickUpdate={onQuickUpdate}/>
          </div>
        </div>
      ) : groupBy==='none' ? (
        <div style={{display:'flex',flexDirection:'column',gap:8}}>
          {scoped.map(inc=>(
            <IncCard key={inc.id} inc={inc} users={users} isManager={isManager} currentUser={currentUser}
              onEdit={onEdit} onDelete={onDelete} onResolve={onResolve} onClone={onClone}
              onView={(inc)=>{ setSelectedId(inc.id); setDetailTab('issue'); }}/>
          ))}
        </div>
      ) : (
        <div style={{display:'flex',flexDirection:'column',gap:22}}>
          {(groups||[]).map(g=>(
            <div key={g.key}>
              <div style={{display:'flex',alignItems:'center',gap:8,marginBottom:8,paddingBottom:6,borderBottom:'1px solid rgba(255,255,255,0.08)'}}>
                <span style={{fontSize:12,fontWeight:700,color:'rgba(255,255,255,0.65)',textTransform:'uppercase',letterSpacing:'0.5px'}}>
                  {GROUP_LABELS[groupBy]}: {g.label}
                </span>
                <span style={{fontSize:10,fontWeight:700,color:'rgba(255,255,255,0.4)',background:'rgba(255,255,255,0.06)',borderRadius:10,padding:'1px 8px'}}>{g.items.length}</span>
              </div>
              <div style={{display:'flex',flexDirection:'column',gap:8}}>
                {g.items.map(inc=>(
                  <IncCard key={inc.id} inc={inc} users={users} isManager={isManager} currentUser={currentUser}
                    onEdit={onEdit} onDelete={onDelete} onResolve={onResolve} onClone={onClone}
                    onView={(inc)=>{ setSelectedId(inc.id); setDetailTab('issue'); }}/>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── SEARCH TAB ────────────────────────────────────────────────────────────
function SearchTab({ allIncidents, users, isManager, currentUser, onView, onEdit, onDelete, onResolve, onClone }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState({ status:'all', severity:'all', uid:'all', dateFrom:'', dateTo:'', hoursMin:'', hoursMax:'' });
  const [groupBy, setGroupBy] = useState('none');
  const inputRef = useRef(null);

  const safe = Array.isArray(allIncidents) ? allIncidents : [];

  const results = useMemo(()=>{
    return safe.filter(i=>{
      if(filter.status!=='all'&&i.status!==filter.status) return false;
      if(filter.severity!=='all'&&i.severity!==filter.severity) return false;
      if(filter.uid!=='all'&&i.assigned_to!==filter.uid) return false;
      if(filter.dateFrom&&(i.date||'')<filter.dateFrom) return false;
      if(filter.dateTo&&(i.date||'')>filter.dateTo) return false;
      if(filter.hoursMin!==''&&(Number(i.hours)||0)<Number(filter.hoursMin)) return false;
      if(filter.hoursMax!==''&&(Number(i.hours)||0)>Number(filter.hoursMax)) return false;
      if(!incidentMatchesSearch(i, query, users.find(u=>u.id===i.assigned_to)?.name)) return false;
      return true;
    }).sort((a,b)=>{
      const sO={Investigating:0,Identified:1,Monitoring:2,Resolved:3};
      const vO={Disaster:0,Critical:1,High:2,Medium:3,Low:4};
      if(sO[a.status]!==sO[b.status]) return (sO[a.status]??9)-(sO[b.status]??9);
      return (vO[a.severity]??9)-(vO[b.severity]??9);
    });
  }, [safe, query, filter]);

  const hasFilters = query || filter.status!=='all'||filter.severity!=='all'||filter.uid!=='all'||filter.dateFrom||filter.dateTo||filter.hoursMin!==''||filter.hoursMax!=='';
  const clearAll = () => { setQuery(''); setFilter({status:'all',severity:'all',uid:'all',dateFrom:'',dateTo:'',hoursMin:'',hoursMax:''}); };

  const GROUP_LABELS = {severity:'Severity',status:'Status',assigned_to:'Engineer',date:'Date',dailyType:'Type'};
  const groupKeyOf=(inc)=>{
    if(groupBy==='date') return (inc.date||'').slice(0,10)||'No date';
    if(groupBy==='assigned_to') return inc.assigned_to||'__unassigned';
    if(groupBy==='dailyType') return inc.isDaily?(inc.dailyType||'other'):'__oncall';
    return inc[groupBy]||'—';
  };
  const groupLabelOf=(key)=>{
    if(groupBy==='assigned_to') return key==='__unassigned'?'Unassigned':(users.find(u=>u.id===key)?.name||key);
    if(groupBy==='dailyType') return key==='__oncall'?'On-Call':(DAILY_TYPES.find(t=>t.id===key)?.label||key);
    return key;
  };
  let groups=null;
  if(groupBy!=='none'){
    const map=new Map();
    results.forEach(inc=>{ const k=groupKeyOf(inc); if(!map.has(k)) map.set(k,[]); map.get(k).push(inc); });
    let keys=[...map.keys()];
    if(groupBy==='severity') keys.sort((a,b)=>SEVERITIES.indexOf(a)-SEVERITIES.indexOf(b));
    else if(groupBy==='status') keys.sort((a,b)=>STATUSES.indexOf(a)-STATUSES.indexOf(b));
    else if(groupBy==='date') keys.sort((a,b)=>b.localeCompare(a));
    else keys.sort((a,b)=>groupLabelOf(a).localeCompare(groupLabelOf(b)));
    groups=keys.map(k=>({key:k,label:groupLabelOf(k),items:map.get(k)}));
  }

  return (
    <div style={{display:'flex',flexDirection:'column',gap:16}}>
      {/* Search bar */}
      <div style={{position:'relative'}}>
        <span style={{position:'absolute',left:14,top:'50%',transform:'translateY(-50%)',fontSize:16,color:'rgba(255,255,255,0.3)',pointerEvents:'none'}}>🔍</span>
        <input
          ref={inputRef}
          autoFocus
          value={query}
          onChange={e=>setQuery(e.target.value)}
          placeholder="Search across title, notes, env, KB, engineer name… (AND across multiple words)"
          style={{
            width:'100%',background:'rgba(255,255,255,0.05)',border:'1px solid rgba(255,255,255,0.15)',
            borderRadius:10,padding:'12px 16px 12px 42px',outline:'none',
            fontSize:14,color:'#fff',boxSizing:'border-box',
          }}
        />
        {query && (
          <button onClick={()=>setQuery('')} style={{position:'absolute',right:12,top:'50%',transform:'translateY(-50%)',background:'transparent',border:'none',cursor:'pointer',color:'rgba(255,255,255,0.4)',fontSize:16}}>✕</button>
        )}
      </div>

      {/* Filters row */}
      <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'}}>
        <select className="form-input" style={{width:138,fontSize:12}} value={filter.status} onChange={e=>setFilter(f=>({...f,status:e.target.value}))}>
          <option value="all">All Statuses</option>
          {STATUSES.map(s=><option key={s}>{s}</option>)}
        </select>
        <select className="form-input" style={{width:120,fontSize:12}} value={filter.severity} onChange={e=>setFilter(f=>({...f,severity:e.target.value}))}>
          <option value="all">All Severities</option>
          {SEVERITIES.map(s=><option key={s}>{s}</option>)}
        </select>
        <select className="form-input" style={{width:148,fontSize:12}} value={filter.uid} onChange={e=>setFilter(f=>({...f,uid:e.target.value}))}>
          <option value="all">All Engineers</option>
          {users.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <div style={{display:'flex',alignItems:'center',gap:4}}>
          <input type="date" className="form-input" style={{width:130,fontSize:12}} value={filter.dateFrom} onChange={e=>setFilter(f=>({...f,dateFrom:e.target.value}))} title="From date"/>
          <span style={{color:'rgba(255,255,255,0.25)',fontSize:11}}>→</span>
          <input type="date" className="form-input" style={{width:130,fontSize:12}} value={filter.dateTo} onChange={e=>setFilter(f=>({...f,dateTo:e.target.value}))} title="To date"/>
        </div>
        <div style={{display:'flex',alignItems:'center',gap:4}}>
          <input type="number" min="0" step="0.5" placeholder="Min h" className="form-input" style={{width:70,fontSize:12}} value={filter.hoursMin} onChange={e=>setFilter(f=>({...f,hoursMin:e.target.value}))}/>
          <span style={{color:'rgba(255,255,255,0.25)',fontSize:11}}>–</span>
          <input type="number" min="0" step="0.5" placeholder="Max h" className="form-input" style={{width:70,fontSize:12}} value={filter.hoursMax} onChange={e=>setFilter(f=>({...f,hoursMax:e.target.value}))}/>
        </div>
        <div style={{marginLeft:'auto',display:'flex',gap:6,alignItems:'center'}}>
          <select className="form-input" style={{width:118,fontSize:12}} value={groupBy} onChange={e=>setGroupBy(e.target.value)}>
            <option value="none">Group: None</option>
            <option value="severity">Severity</option>
            <option value="status">Status</option>
            <option value="assigned_to">Engineer</option>
            <option value="date">Date</option>
            <option value="dailyType">Type</option>
          </select>
          <button className="btn btn-secondary btn-sm" onClick={()=>downloadCsv(results, CSV_COLUMNS.map(c=>({label:c.label,get:r=>c.get(r,users)})), `incidents_${new Date().toISOString().slice(0,10)}.csv`)}>
            📥 Export CSV
          </button>
          {hasFilters && <button className="btn btn-secondary btn-sm" onClick={clearAll}>✕ Clear</button>}
        </div>
      </div>

      {/* Results count */}
      <div style={{display:'flex',alignItems:'center',justifyContent:'space-between'}}>
        <span style={{fontSize:12,color:'rgba(255,255,255,0.4)'}}>
          {hasFilters ? `${results.length} of ${safe.length} incidents match` : `${safe.length} total incidents`}
        </span>
        {results.length===0 && hasFilters && (
          <button onClick={clearAll} style={{fontSize:12,color:'var(--accent)',background:'transparent',border:'none',cursor:'pointer',textDecoration:'underline'}}>Clear all filters</button>
        )}
      </div>

      {/* Results */}
      {!hasFilters && safe.length===0 ? (
        <EmptyState icon="🔍" title="No incidents logged yet" sub="Use Log Incident to record your first one."/>
      ) : results.length===0 ? (
        <EmptyState icon="🤷" title="No matches" sub="Try different search terms or filters."/>
      ) : groupBy==='none' ? (
        <div style={{display:'flex',flexDirection:'column',gap:8}}>
          {results.map(inc=>(
            <IncCard key={inc.id} inc={inc} users={users} isManager={isManager} currentUser={currentUser}
              onEdit={onEdit} onDelete={onDelete} onResolve={onResolve} onClone={onClone} onView={onView}/>
          ))}
        </div>
      ) : (
        <div style={{display:'flex',flexDirection:'column',gap:22}}>
          {(groups||[]).map(g=>(
            <div key={g.key}>
              <div style={{display:'flex',alignItems:'center',gap:8,marginBottom:8,paddingBottom:6,borderBottom:'1px solid rgba(255,255,255,0.08)'}}>
                <span style={{fontSize:12,fontWeight:700,color:'rgba(255,255,255,0.65)',textTransform:'uppercase',letterSpacing:'0.5px'}}>
                  {GROUP_LABELS[groupBy]}: {g.label}
                </span>
                <span style={{fontSize:10,fontWeight:700,color:'rgba(255,255,255,0.4)',background:'rgba(255,255,255,0.06)',borderRadius:10,padding:'1px 8px'}}>{g.items.length}</span>
              </div>
              <div style={{display:'flex',flexDirection:'column',gap:8}}>
                {g.items.map(inc=>(
                  <IncCard key={inc.id} inc={inc} users={users} isManager={isManager} currentUser={currentUser}
                    onEdit={onEdit} onDelete={onDelete} onResolve={onResolve} onClone={onClone} onView={onView}/>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
//  MAIN COMPONENT
// ═══════════════════════════════════════════════════════════════════════════

export default function Incidents({
  incidents, setIncidents,
  users, currentUser, isManager,
  driveToken, addLog,
  timesheets, setTimesheets,
  initialFilter, onConsumeInitialFilter,
  wiki, UK_BANK_HOLIDAYS,
}){
  // Top-level tab: 'dashboard' | 'log' | 'search'
  const [pageView, setPageView] = useState('dashboard');
  // Global type filter (all / daily / oncall) — applied across all tabs
  const [view, setView] = useState('all');
  // Global field filters — shared between Dashboard and Log, cleared in Search
  const [filter, setFilter] = useState({ status:'all', severity:'all', uid:'all', dateFrom:'', dateTo:'', hoursMin:'', hoursMax:'' });
  const [showModal, setShowModal] = useState(false);
  const [editId, setEditId] = useState(null);
  const [detailInc, setDetailInc] = useState(null);
  const [form, setForm] = useState({...BLANK});
  const [notify, setNotify] = useState('');
  const notifyTimer = useRef(null);

  // Apply an incoming pre-filter from another page
  useEffect(() => {
    if (!initialFilter) return;
    setFilter(f => ({ ...f, ...initialFilter }));
    setPageView('search');
    onConsumeInitialFilter?.();
  }, [initialFilter]); // eslint-disable-line

  const safe = Array.isArray(incidents) ? incidents : [];

  const bhSet = useMemo(
    () => new Set((Array.isArray(UK_BANK_HOLIDAYS) ? UK_BANK_HOLIDAYS : []).map(b => b.date)),
    [UK_BANK_HOLIDAYS]
  );

  // ── Sync incident hours → timesheets (Payroll reads these) ─────────────
  //
  // Overlapping incidents on the same date for the same person are merged
  // using a union-of-intervals approach so only unique on-call time is paid.
  //
  // Example: Inc1 21:00–00:00 (3h) + Inc2 22:00–22:30 (0.5h, fully inside)
  //   → merged span 21:00–00:00 = 3h total (not 3.5h)
  //
  // Intervals are built from startTime/endTime when present, otherwise the
  // incident's `hours` field is treated as a block anchored at startTime (or
  // just used as-is when no time info exists, to preserve backward compat).
  //
  // Overnight spans (e.g. 22:00–02:00) are stored as [1320, 1560+] where
  // values ≥ 1440 represent minutes into the next day — this lets the merge
  // algorithm treat them as a single continuous interval per night.
  useEffect(() => {
    if (typeof setTimesheets !== 'function') return;

    // Absolute-minute interval for an incident, CLIPPED to the OnCall window.
    // Returns an array of [start, end] pieces (possibly empty when the whole
    // incident fell in standard hours), or null when there are no usable times
    // (then the logged `hours` figure is used as-is).
    const incIntervals = (inc) => {
      const hrs = Number(inc.hours) || 0;
      let s = absMins(inc.startTime);
      if (s === null) {
        // legacy "HH:MM" start — anchor to the incident date
        const m = String(inc.startTime || '').match(/^(\d{2}):(\d{2})/);
        const base = absMins(inc.date);
        if (!m || base === null) return null;
        s = base + (+m[1]) * 60 + (+m[2]);
      }
      let e = absMins(inc.endTime);
      if (e === null || e <= s) {
        // no usable end time — derive from the hours field
        if (hrs <= 0) return null;
        e = s + hrs * 60;
      }
      return clipToOnCall([s, e], bhSet);
    };

    // ── Payroll hours: 1-hour minimum per call-out, clustered, rounded UP to whole hours ──
    // Each incident is paid a minimum of 1 hour. Incidents that start inside an hour
    // that is already being paid are part of the same call-out: the paid time runs from
    // the earliest start to the latest finish, rounded UP to the next whole hour.
    //   10:15–10:30, 10:30–10:50, 10:45–11:30  → 10:15 to 11:30 = 75 min → 2h
    //   one incident 23:23–23:52               → 29 min → 1h (minimum)
    // Only on-call minutes count (pieces are already clipped to the OnCall window).
    // Returns total billable MINUTES (always a multiple of 60).
    const mergeIntervals = (intervals) => {
      if (!intervals.length) return 0;
      const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
      const paidMins = (st, en) => Math.max(60, Math.ceil((en - st) / 60) * 60);
      let total = 0;
      let cStart = sorted[0][0];
      let cEnd   = sorted[0][1];
      for (let i = 1; i < sorted.length; i++) {
        const [st, en] = sorted[i];
        const coveredUntil = cStart + paidMins(cStart, cEnd);  // end of the hour(s) already paid
        if (st < coveredUntil) {
          cEnd = Math.max(cEnd, en);                           // same call-out — extend
        } else {
          total += paidMins(cStart, cEnd);                     // close it, start a new call-out
          cStart = st; cEnd = en;
        }
      }
      total += paidMins(cStart, cEnd);
      return total;
    };

    setTimesheets(prev => {
      const ts = prev && typeof prev === 'object' ? prev : {};

      // Collect per-person per-date incident lists
      // rawByUser[uid][date] = [ { hrs, interval } ]
      const rawByUser = {};
      const addToUser = (uid, date, hrs, pieces) => {
        ((rawByUser[uid] ||= {})[date] ||= []).push({ hrs, pieces });
      };

      safe.forEach(inc => {
        if (inc.isDaily) return;
        const hrs = Number(inc.hours) || 0;
        if (hrs <= 0 || !inc.date) return;
        const pieces = incIntervals(inc); // OnCall-only [start,end] pieces, or null if untimed
        const people = [
          inc.assigned_to,
          ...((Array.isArray(inc.co_responders) ? inc.co_responders : [])
            .filter(uid => uid && uid !== inc.assigned_to)),
        ].filter(Boolean);
        people.forEach(uid => addToUser(uid, inc.date, hrs, pieces));
      });

      // Convert rawByUser → wanted rows with merged hours
      const wanted = {};
      Object.entries(rawByUser).forEach(([uid, byDate]) => {
        Object.entries(byDate).forEach(([date, entries]) => {
          const dow = new Date(date + 'T12:00:00').getDay();
          const isWeekend = dow === 0 || dow === 6;

          // Timed incidents: union of their OnCall-only pieces (overlaps counted once,
          // standard-hours time already removed). Untimed incidents have no times to
          // clip or overlap, so take the largest logged figure (never summed).
          const timed   = entries.filter(e => e.pieces !== null);
          const untimed = entries.filter(e => e.pieces === null);
          const timedHrs   = mergeIntervals(timed.flatMap(e => e.pieces)) / 60;
          const untimedHrs = untimed.length ? Math.max(1, Math.ceil(Math.max(...untimed.map(e => e.hrs)))) : 0;
          let mergedHrs = Math.max(timedHrs, untimedHrs);

          mergedHrs = Math.round(mergedHrs * 100) / 100; // 2dp
          if (mergedHrs <= 0) return;

          (wanted[uid] ||= []).push({
            week: `INC ${date}`, // keyed by date so all incidents on same day collapse to one row
            date,
            worked_wd: isWeekend ? 0 : mergedHrs,
            worked_we: isWeekend ? mergedHrs : 0,
          });
        });
      });

      let changed = false;
      const next = { ...ts };
      const touchedUsers = new Set([...Object.keys(wanted), ...Object.keys(ts)]);
      touchedUsers.forEach(uid => {
        const existing   = Array.isArray(ts[uid]) ? ts[uid] : [];
        const nonIncRows = existing.filter(e => !(e.week || '').startsWith('INC '));
        const newRows    = wanted[uid] || [];
        const merged     = [...nonIncRows, ...newRows];
        if (JSON.stringify(existing) !== JSON.stringify(merged)) {
          next[uid] = merged;
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [safe, setTimesheets, bhSet]);

  const toast = (msg) => {
    setNotify(msg);
    clearTimeout(notifyTimer.current);
    notifyTimer.current = setTimeout(() => setNotify(''), 3500);
  };

  const openAdd = () => {
    const startTime = nowLocalDateTime();
    const { isOnCall } = detectIncidentType(startTime);
    // Auto-detect type unless a specific view filter is active
    const autoIsDaily = view === 'daily' ? true : view === 'oncall' ? false : !isOnCall;
    setForm({...BLANK,
      assigned_to: isManager ? (users[0]?.id || currentUser) : currentUser,
      isDaily: autoIsDaily,
      date: new Date().toISOString().slice(0,10),
      startTime,
    });
    setEditId(null); setShowModal(true);
  };

  const openEdit = (inc) => { setForm({...BLANK,...inc}); setEditId(inc.id); setShowModal(true); };

  const openClone = (inc) => {
    setForm({
      ...BLANK, ...inc,
      id: undefined,
      title: `${inc.title} (Copy)`,
      status: 'Investigating',
      assigned_to: isManager ? inc.assigned_to : currentUser,
      date: new Date().toISOString().slice(0,10),
      startTime: nowLocalDateTime(),
      endTime: '',
      created_at: undefined, updated_at: undefined,
      isMajor: false, majorDeclaredAt:'', majorBridgeLink:'',
      majorCommsLog: [], majorNextUpdateDue:'',
    });
    setEditId(null); setShowModal(true);
  };

  const saveIncident = () => {
    if(!form.title.trim()){ toast('⚠ Title is required.'); return; }
    if(!form.assigned_to){ toast('⚠ Assignee is required.'); return; }
    if(!isManager && form.assigned_to !== currentUser){ toast('⚠ You can only log incidents for yourself.'); return; }
    const entry = {
      ...form,
      id: editId || `inc_${Date.now()}_${Math.random().toString(36).slice(2,6)}`,
      hours: Number(form.hours) || 1,
      updated_at: new Date().toISOString(),
      created_at: editId ? (safe.find(i=>i.id===editId)?.created_at || new Date().toISOString()) : new Date().toISOString(),
      created_by: editId ? (safe.find(i=>i.id===editId)?.created_by || '') : currentUser,
    };
    setIncidents(editId ? safe.map(i=>i.id===editId?entry:i) : [entry,...safe]);
    setShowModal(false);
    toast(editId ? '✅ Incident updated — saving to Drive…' : '✅ Incident logged — saving to Drive…');
    addLog?.({section:'incidents',level:'info',action:editId?'Edit incident':'Log incident',detail:`${entry.severity} — "${entry.title}"`});
  };

  const deleteIncident = (id) => {
    const entry = safe.find(i=>i.id===id);
    if(!isManager && entry?.created_by !== currentUser){ toast('⚠ You can only delete incidents you logged yourself.'); return; }
    if(!window.confirm('Delete this incident?')) return;
    setIncidents(safe.filter(i=>i.id!==id));
    toast('🗑 Deleted.');
    addLog?.({section:'incidents',level:'warning',action:'Delete incident',detail:`"${entry?.title||id}"`});
  };

  const resolveIncident = (id) => {
    setIncidents(safe.map(i=>i.id===id?{...i,status:'Resolved',updated_at:new Date().toISOString()}:i));
    toast('✅ Resolved.');
  };

  const quickUpdateIncident = (id, patch) => {
    setIncidents(safe.map(i=>i.id===id?{...i,...patch,updated_at:new Date().toISOString()}:i));
    setDetailInc(prev=>prev&&prev.id===id?{...prev,...patch,updated_at:new Date().toISOString()}:prev);
  };

  // Filter logic (applies globally for Dashboard + Log tabs)
  const vf = safe.filter(i=>{
    if(view==='daily') return i.isDaily===true;
    if(view==='oncall') return !i.isDaily;
    return true;
  });
  const filtered = vf.filter(i=>{
    if(filter.status!=='all'&&i.status!==filter.status) return false;
    if(filter.severity!=='all'&&i.severity!==filter.severity) return false;
    if(filter.uid!=='all'&&i.assigned_to!==filter.uid) return false;
    if(filter.dateFrom&&(i.date||'')<filter.dateFrom) return false;
    if(filter.dateTo&&(i.date||'')>filter.dateTo) return false;
    if(filter.hoursMin!==''&&filter.hoursMin!=null&&(Number(i.hours)||0)<Number(filter.hoursMin)) return false;
    if(filter.hoursMax!==''&&filter.hoursMax!=null&&(Number(i.hours)||0)>Number(filter.hoursMax)) return false;
    return true;
  });
  const sorted = [...filtered].sort((a,b)=>{
    const sO={Investigating:0,Identified:1,Monitoring:2,Resolved:3};
    const vO={Disaster:0,Critical:1,High:2,Medium:3,Low:4};
    if(sO[a.status]!==sO[b.status]) return (sO[a.status]??9)-(sO[b.status]??9);
    return (vO[a.severity]??9)-(vO[b.severity]??9);
  });

  const hasFilters = filter.status!=='all'||filter.severity!=='all'||filter.uid!=='all'||filter.dateFrom||filter.dateTo||filter.hoursMin!==''||filter.hoursMax!=='';

  const TOP_TABS = [
    { id:'dashboard', label:'📊 Dashboard', desc:'KPIs, analytics & trends' },
    { id:'log',       label:'📋 Log',       desc:'Browse & work incidents' },
    { id:'search',    label:'🔍 Search',    desc:'Full-text & filtered search' },
  ];

  return (
    <div>
      {/* Toast */}
      {notify && (
        <div style={{
          position:'fixed',top:20,right:20,zIndex:99999,
          background:'rgba(14,21,37,0.92)',backdropFilter:'blur(20px)',
          border:'1px solid rgba(0,194,255,0.25)',borderRadius:12,
          padding:'11px 16px',fontSize:13,fontWeight:500,color:'var(--text-primary)',
          boxShadow:'0 8px 32px rgba(0,0,0,0.5)',
          animation:'slideInToast .3s cubic-bezier(.34,1.4,.64,1)',
        }}>{notify}</div>
      )}
      <style>{`@keyframes slideInToast{from{opacity:0;transform:translateY(-10px)}to{opacity:1;transform:translateY(0)}}`}</style>

      {/* Page header */}
      <div className="page-header">
        <div className="flex-between">
          <div>
            <div className="page-title">🚨 Incidents</div>
            <div className="page-sub">On-call &amp; daily incident log · auto-saves to Drive</div>
          </div>
          <button className="btn btn-primary" onClick={openAdd} style={{display:'flex',alignItems:'center',gap:6}}>
            <span style={{fontSize:16,fontWeight:300}}>+</span> Log Incident
          </button>
        </div>
      </div>

      {/* Major Incident banner — always visible */}
      <MajorIncidentBanner incidents={safe} onView={setDetailInc}/>

      {/* Top-level tabs */}
      <div style={{display:'flex',gap:0,marginBottom:20,background:'rgba(255,255,255,0.03)',border:'1px solid rgba(255,255,255,0.08)',borderRadius:12,overflow:'hidden'}}>
        {TOP_TABS.map(({id,label,desc})=>(
          <button key={id} onClick={()=>setPageView(id)} style={{
            flex:1,padding:'14px 16px',border:'none',cursor:'pointer',
            background:pageView===id?'rgba(0,194,255,0.08)':'transparent',
            borderBottom:`2px solid ${pageView===id?'var(--accent)':'transparent'}`,
            transition:'all .15s',textAlign:'left',
          }}>
            <div style={{fontSize:13,fontWeight:700,color:pageView===id?'#fff':'rgba(255,255,255,0.5)',marginBottom:2}}>{label}</div>
            <div style={{fontSize:11,color:pageView===id?'rgba(255,255,255,0.4)':'rgba(255,255,255,0.25)'}}>{desc}</div>
          </button>
        ))}
      </div>

      {/* Global filter bar — shown for Dashboard and Log only */}
      {pageView !== 'search' && (
        <div style={{
          display:'flex',gap:8,marginBottom:16,flexWrap:'wrap',alignItems:'center',
          padding:'10px 14px',
          background:'rgba(255,255,255,0.025)',
          border:'1px solid rgba(255,255,255,0.07)',
          borderRadius:10,
        }}>
          {/* Type toggle */}
          <div style={{display:'flex',background:'rgba(255,255,255,0.04)',borderRadius:8,padding:3,gap:2}}>
            {[{id:'all',label:'All'},{id:'daily',label:'📋 Daily'},{id:'oncall',label:'🚨 On-Call'}].map(t=>(
              <button key={t.id} onClick={()=>setView(t.id)} style={{
                padding:'4px 12px',borderRadius:6,border:'none',cursor:'pointer',fontSize:12,fontWeight:600,
                background:view===t.id?'rgba(255,255,255,0.1)':'transparent',
                color:view===t.id?'#fff':'rgba(255,255,255,0.35)',
                transition:'all .15s',
              }}>{t.label}</button>
            ))}
          </div>
          <select className="form-input" style={{width:138,fontSize:12}} value={filter.status} onChange={e=>setFilter(f=>({...f,status:e.target.value}))}>
            <option value="all">All Statuses</option>
            {STATUSES.map(s=><option key={s}>{s}</option>)}
          </select>
          <select className="form-input" style={{width:120,fontSize:12}} value={filter.severity} onChange={e=>setFilter(f=>({...f,severity:e.target.value}))}>
            <option value="all">All Severities</option>
            {SEVERITIES.map(s=><option key={s}>{s}</option>)}
          </select>
          <select className="form-input" style={{width:148,fontSize:12}} value={filter.uid} onChange={e=>setFilter(f=>({...f,uid:e.target.value}))}>
            <option value="all">All Engineers</option>
            {users.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
          <div style={{display:'flex',alignItems:'center',gap:4}}>
            <input type="date" className="form-input" style={{width:130,fontSize:12}} value={filter.dateFrom} onChange={e=>setFilter(f=>({...f,dateFrom:e.target.value}))} title="From date"/>
            <span style={{color:'rgba(255,255,255,0.25)',fontSize:11}}>→</span>
            <input type="date" className="form-input" style={{width:130,fontSize:12}} value={filter.dateTo} onChange={e=>setFilter(f=>({...f,dateTo:e.target.value}))} title="To date"/>
          </div>
          <span style={{marginLeft:'auto',fontSize:11,color:'rgba(255,255,255,0.3)'}}>{sorted.length} incident{sorted.length!==1?'s':''}</span>
          {hasFilters && (
            <button className="btn btn-secondary btn-sm" onClick={()=>setFilter({status:'all',severity:'all',uid:'all',dateFrom:'',dateTo:'',hoursMin:'',hoursMax:''})}>✕ Clear</button>
          )}
        </div>
      )}

      {/* Tab content */}
      {pageView === 'dashboard' && (
        <DashboardTab
          incidents={sorted}
          allIncidents={safe}
          users={users}
          onView={setDetailInc}
          onAdd={openAdd}
        />
      )}

      {pageView === 'log' && (
        <LogTab
          incidents={sorted}
          allIncidents={safe}
          users={users}
          isManager={isManager}
          currentUser={currentUser}
          onEdit={openEdit}
          onDelete={deleteIncident}
          onResolve={resolveIncident}
          onView={setDetailInc}
          onClone={openClone}
          onQuickUpdate={quickUpdateIncident}
        />
      )}

      {pageView === 'search' && (
        <SearchTab
          allIncidents={safe}
          users={users}
          isManager={isManager}
          currentUser={currentUser}
          onView={setDetailInc}
          onEdit={openEdit}
          onDelete={deleteIncident}
          onResolve={resolveIncident}
          onClone={openClone}
        />
      )}

      {/* Detail modal */}
      {showModal && (
        <Modal editId={editId} form={form} setForm={setForm}
          onSave={saveIncident} onClose={()=>setShowModal(false)}
          users={users} currentUser={currentUser} isManager={isManager} wiki={wiki}/>
      )}
      {detailInc && (
        <DetailView
          inc={detailInc}
          users={users}
          isManager={isManager}
          currentUser={currentUser}
          onClose={()=>setDetailInc(null)}
          onEdit={(inc)=>{ setDetailInc(null); openEdit(inc); }}
          onResolve={(id)=>{ resolveIncident(id); setDetailInc(prev=>prev&&prev.id===id?{...prev,status:'Resolved'}:prev); }}
          onClone={(inc)=>{ setDetailInc(null); openClone(inc); }}
          onDelete={deleteIncident}
          allIncidents={safe}
          onQuickUpdate={quickUpdateIncident}
        />
      )}
    </div>
  );
}
