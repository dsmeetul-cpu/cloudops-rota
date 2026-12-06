// src/UpgradeDays.js
// CloudOps Rota — Upgrade Days Component
// Meetul Bhundia (MBA47) · Cloud Run Operations · Redesigned Dec 2026

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { driveRead, driveWrite } from './hooks/useGoogleDrive';

// ── Shared UI primitives ───────────────────────────────────────────────────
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

function Modal({ title, onClose, children, wide }) {
  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={wide ? { width: 720 } : {}}>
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

function Alert({ type = 'info', children, style }) {
  const colors = { info: '#1d4ed8', warning: '#92400e', success: '#166534', error: '#991b1b' };
  return (
    <div style={{ background: colors[type] + '33', border: `1px solid ${colors[type]}66`, borderRadius: 8, padding: '10px 14px', fontSize: 13, color: 'var(--text-secondary)', ...style }}>
      {children}
    </div>
  );
}

function useBulkSelect(items) {
  const [selected, setSelected] = useState(new Set());
  const toggleOne = (id) => setSelected(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleAll = () => setSelected(prev => prev.size === items.length ? new Set() : new Set(items.map(i => i.id)));
  const clearAll  = () => setSelected(new Set());
  return { selected, toggleOne, toggleAll, clearAll };
}

// ── Helpers ────────────────────────────────────────────────────────────────
const localISO = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function daysUntil(dateStr) {
  if (!dateStr) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date();
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(t.getFullYear(), t.getMonth(), t.getDate())) / 86400000);
}

function countdownInfo(dateStr) {
  const n = daysUntil(dateStr);
  if (n === null) return null;
  if (n === 0) return { n, tag: 'TODAY',     line: 'Happening today',               color: '#10b981' };
  if (n < 0)   return { n, tag: `D+${-n}`,  line: n === -1 ? 'Yesterday' : `${-n} days ago`, color: '#6b7280' };
  const color = n <= 3 ? '#ef4444' : n <= 7 ? '#f59e0b' : '#38bdf8';
  return { n, tag: `D-${n}`, line: n === 1 ? 'Tomorrow' : `${n} days to go`, color };
}

function upgradeStatus(up) {
  const today = localISO();
  if (up.date > today) return 'upcoming';
  if (up.date === today) return 'today';
  return 'past';
}

function formatDate(dateStr, opts = {}) {
  return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', ...opts,
  });
}

function formatDateShort(dateStr) {
  return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short',
  });
}

// ── Design tokens ──────────────────────────────────────────────────────────
const C = {
  upcoming: { border: '#3b82f6', bg: 'rgba(59,130,246,0.06)', badge: 'rgba(59,130,246,0.15)', badgeText: '#93c5fd' },
  today:    { border: '#10b981', bg: 'rgba(16,185,129,0.06)', badge: 'rgba(16,185,129,0.15)', badgeText: '#6ee7b7' },
  past:     { border: '#374151', bg: 'rgba(55,65,81,0.04)',   badge: 'rgba(55,65,81,0.3)',    badgeText: '#6b7280' },
};

// ── Countdown Ring ─────────────────────────────────────────────────────────
function CountdownRing({ date, size = 80 }) {
  const c = countdownInfo(date);
  if (!c) return null;
  const radius = (size - 8) / 2;
  const circumference = 2 * Math.PI * radius;
  const daysMax = 90;
  const pct = c.n <= 0 ? 1 : Math.max(0, 1 - c.n / daysMax);
  const dash = circumference * pct;

  return (
    <div style={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
        <circle cx={size/2} cy={size/2} r={radius} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth={4} />
        <circle cx={size/2} cy={size/2} r={radius} fill="none" stroke={c.color} strokeWidth={4}
          strokeDasharray={`${dash} ${circumference}`} strokeLinecap="round" />
      </svg>
      <div style={{
        position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', gap: 0,
      }}>
        <span style={{ fontSize: c.n === 0 ? 10 : 16, fontWeight: 800, color: c.color, fontFamily: 'DM Mono, monospace', lineHeight: 1 }}>
          {c.n === 0 ? 'TODAY' : c.n < 0 ? `+${-c.n}` : c.n}
        </span>
        {c.n !== 0 && <span style={{ fontSize: 8, color: 'var(--text-muted)', fontWeight: 600, letterSpacing: 0.5 }}>DAYS</span>}
      </div>
    </div>
  );
}

// ── Status pill ────────────────────────────────────────────────────────────
function StatusPill({ status }) {
  const map = {
    upcoming: { icon: '📅', label: 'Upcoming', color: '#93c5fd', bg: 'rgba(59,130,246,0.15)' },
    today:    { icon: '⚡', label: 'Live Today', color: '#6ee7b7', bg: 'rgba(16,185,129,0.15)' },
    past:     { icon: '✓',  label: 'Completed',  color: '#6b7280', bg: 'rgba(107,114,128,0.15)' },
  };
  const s = map[status] || map.upcoming;
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 5,
      background: s.bg, color: s.color, padding: '3px 10px',
      borderRadius: 20, fontSize: 11, fontWeight: 700, letterSpacing: 0.3,
    }}>
      {s.icon} {s.label}
    </span>
  );
}

// ── Progress bar ───────────────────────────────────────────────────────────
function ProgressBar({ done, total, color = '#10b981' }) {
  const pct = total === 0 ? 0 : (done / total) * 100;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <div style={{ flex: 1, height: 5, background: 'rgba(255,255,255,0.08)', borderRadius: 3, overflow: 'hidden' }}>
        <div style={{ height: '100%', width: `${pct}%`, background: pct === 100 ? '#10b981' : color, borderRadius: 3, transition: 'width 0.4s ease' }} />
      </div>
      <span style={{ fontSize: 11, fontFamily: 'DM Mono', color: pct === 100 ? '#10b981' : 'var(--text-muted)', fontWeight: 600, minWidth: 32 }}>
        {done}/{total}
      </span>
    </div>
  );
}

// ── Mini stat tile ─────────────────────────────────────────────────────────
function Tile({ icon, label, value, color = '#38bdf8', onClick }) {
  return (
    <div onClick={onClick} style={{
      background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)',
      borderRadius: 14, padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 6,
      cursor: onClick ? 'pointer' : 'default', transition: 'all 0.15s',
    }}
      onMouseEnter={e => onClick && (e.currentTarget.style.background = 'rgba(255,255,255,0.055)')}
      onMouseLeave={e => onClick && (e.currentTarget.style.background = 'rgba(255,255,255,0.03)')}>
      <span style={{ fontSize: 22 }}>{icon}</span>
      <span style={{ fontSize: 26, fontWeight: 800, color, fontFamily: 'DM Mono, monospace', lineHeight: 1 }}>{value}</span>
      <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, letterSpacing: 0.3, textTransform: 'uppercase' }}>{label}</span>
    </div>
  );
}

// ── Next-up hero banner ────────────────────────────────────────────────────
function HeroBanner({ nextUp, later }) {
  if (!nextUp) return null;
  const c = countdownInfo(nextUp.date);
  const isToday = c.n === 0;

  return (
    <div style={{
      borderRadius: 20, padding: '28px 32px', marginBottom: 24, position: 'relative', overflow: 'hidden',
      background: isToday
        ? 'linear-gradient(135deg, rgba(16,185,129,0.15) 0%, rgba(5,150,105,0.08) 100%)'
        : 'linear-gradient(135deg, rgba(59,130,246,0.12) 0%, rgba(37,99,235,0.06) 100%)',
      border: `1px solid ${isToday ? 'rgba(16,185,129,0.25)' : 'rgba(59,130,246,0.2)'}`,
    }}>
      {/* Decorative glow */}
      <div style={{
        position: 'absolute', top: -60, right: -60, width: 200, height: 200, borderRadius: '50%',
        background: isToday ? 'rgba(16,185,129,0.08)' : 'rgba(59,130,246,0.08)',
        filter: 'blur(40px)', pointerEvents: 'none',
      }} />

      <div style={{ display: 'flex', gap: 28, alignItems: 'center', flexWrap: 'wrap', position: 'relative' }}>
        {/* Countdown ring */}
        <CountdownRing date={nextUp.date} size={96} />

        {/* Main info */}
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, flexWrap: 'wrap' }}>
            <StatusPill status={upgradeStatus(nextUp)} />
            <span style={{ fontSize: 11, fontWeight: 700, color: c.color, letterSpacing: 0.5, fontFamily: 'DM Mono' }}>
              {c.line.toUpperCase()}
            </span>
          </div>
          <div style={{ fontSize: 22, fontWeight: 800, color: '#f1f5f9', marginBottom: 6, lineHeight: 1.2 }}>
            {nextUp.name}
          </div>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
              📅 {formatDate(nextUp.date)}
            </span>
            {nextUp.startTime && (
              <span style={{ fontSize: 13, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
                🕐 {nextUp.startTime}
              </span>
            )}
            <span style={{ fontSize: 13, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
              👥 {(nextUp.attendees || []).length} attending
            </span>
          </div>
          {nextUp.desc && (
            <div style={{ marginTop: 10, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5, maxWidth: 480 }}>
              {nextUp.desc}
            </div>
          )}
        </div>

        {/* Upcoming pipeline */}
        {later.length > 0 && (
          <div style={{
            minWidth: 200, background: 'rgba(0,0,0,0.2)', borderRadius: 12, padding: '14px 16px',
          }}>
            <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1.2, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 10 }}>
              Coming up
            </div>
            {later.map(u => {
              const lc = countdownInfo(u.date);
              return (
                <div key={u.id} style={{
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                  padding: '6px 0', borderBottom: '1px solid rgba(255,255,255,0.05)',
                  gap: 10, fontSize: 12,
                }}>
                  <span style={{ color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 150 }}>
                    {u.name}
                  </span>
                  <span style={{ color: lc.color, fontFamily: 'DM Mono', fontWeight: 700, fontSize: 11, flexShrink: 0 }}>
                    {lc.tag}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Upgrade Card ───────────────────────────────────────────────────────────
function UpgradeCard({ up, users, currentUser, isManager, selected, toggleOne, openEdit, deleteOne, openComplete, openEditEngineerTime, approveTime, toggleStep, openSteps }) {
  const [expanded, setExpanded] = useState(false);
  const status        = upgradeStatus(up);
  const col           = C[status] || C.upcoming;
  const c             = countdownInfo(up.date);
  const myTime        = (up.engineerTimes || []).find(e => e.engineerId === currentUser);
  const approvedTimes = (up.engineerTimes || []).filter(e => e.approved);
  const pendingTimes  = (up.engineerTimes || []).filter(e => !e.approved);
  const totalHrs      = approvedTimes.reduce((a, e) => a + (e.hours || 0), 0);
  const iAmAttending  = (up.attendees || []).includes(currentUser);
  const preDone       = (up.preSteps || []).filter(s => s.done).length;
  const preTotal      = (up.preSteps || []).length;
  const stDone        = (up.steps || []).filter(s => s.done).length;
  const stTotal       = (up.steps || []).length;
  const hasSteps      = preTotal > 0 || stTotal > 0;

  return (
    <div style={{
      borderRadius: 16, border: `1px solid ${col.border}40`,
      borderLeft: `4px solid ${col.border}`,
      background: col.bg,
      marginBottom: 12, overflow: 'hidden', transition: 'box-shadow 0.2s',
    }}
      onMouseEnter={e => e.currentTarget.style.boxShadow = `0 4px 24px ${col.border}18`}
      onMouseLeave={e => e.currentTarget.style.boxShadow = 'none'}>

      {/* ── Card top row ─────────────────────────────────────── */}
      <div style={{ padding: '18px 20px', display: 'flex', gap: 16, alignItems: 'flex-start' }}>
        {/* Checkbox */}
        {isManager && (
          <input type="checkbox" checked={selected.has(up.id)} onChange={() => toggleOne(up.id)}
            style={{ marginTop: 6, flexShrink: 0, accentColor: col.border }} />
        )}

        {/* Countdown ring */}
        <CountdownRing date={up.date} size={64} />

        {/* Main content */}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }}>
            <StatusPill status={status} />
            {pendingTimes.length > 0 && isManager && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'rgba(245,158,11,0.15)', color: '#fcd34d', padding: '3px 10px', borderRadius: 20, fontSize: 11, fontWeight: 700 }}>
                ⏳ {pendingTimes.length} pending
              </span>
            )}
          </div>
          <div style={{ fontSize: 16, fontWeight: 700, color: '#f1f5f9', marginBottom: 4, lineHeight: 1.3 }}>
            {up.name}
          </div>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 4 }}>
              📅 {formatDateShort(up.date)}
              {c && c.n > 0 && <span style={{ color: c.color, fontFamily: 'DM Mono', fontWeight: 700, fontSize: 11 }}> · {c.line}</span>}
            </span>
            {up.startTime && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>🕐 {up.startTime}</span>}
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              👥 {(up.attendees || []).length} attending
            </span>
            {totalHrs > 0 && (
              <span style={{ fontSize: 12, color: '#6ee7b7', fontFamily: 'DM Mono' }}>✅ {totalHrs}h</span>
            )}
          </div>

          {/* Step progress inline */}
          {hasSteps && (
            <div style={{ marginTop: 10, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
              {preTotal > 0 && (
                <div style={{ minWidth: 160 }}>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 600, marginBottom: 4, letterSpacing: 0.3 }}>🔧 PRE-STEPS</div>
                  <ProgressBar done={preDone} total={preTotal} color="#f59e0b" />
                </div>
              )}
              {stTotal > 0 && (
                <div style={{ minWidth: 160 }}>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 600, marginBottom: 4, letterSpacing: 0.3 }}>⚡ STEPS</div>
                  <ProgressBar done={stDone} total={stTotal} color="#38bdf8" />
                </div>
              )}
            </div>
          )}
        </div>

        {/* Action buttons */}
        <div style={{ display: 'flex', gap: 6, flexShrink: 0, alignItems: 'center' }}>
          {isManager && (
            <>
              <button className="btn btn-secondary btn-sm" onClick={e => { e.stopPropagation(); openSteps(up); }} title="Checklist">📋</button>
              <button className="btn btn-secondary btn-sm" onClick={e => openEdit(up, e)} title="Edit">✏</button>
              <button className="btn btn-danger btn-sm" onClick={e => deleteOne(up.id, e)} title="Delete">🗑</button>
            </>
          )}
          <button
            onClick={() => setExpanded(x => !x)}
            style={{
              background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)',
              borderRadius: 8, padding: '5px 10px', cursor: 'pointer', color: 'var(--text-muted)',
              fontSize: 12, transition: 'all 0.15s', display: 'flex', alignItems: 'center', gap: 4,
            }}>
            {expanded ? '▲' : '▼'} {expanded ? 'Less' : 'Details'}
          </button>
        </div>
      </div>

      {/* ── Expanded panel ───────────────────────────────────── */}
      {expanded && (
        <div style={{ borderTop: '1px solid rgba(255,255,255,0.07)', background: 'rgba(0,0,0,0.15)' }}>
          {/* Description */}
          {up.desc && (
            <div style={{ padding: '14px 20px 0', fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
              {up.desc}
            </div>
          )}

          {/* Attendees grid */}
          <div style={{ padding: '16px 20px' }}>
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 10 }}>
              Attendees {isManager ? '— click to toggle' : ''}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 8 }}>
              {users.map(u => {
                const attending = (up.attendees || []).includes(u.id);
                const eTime     = (up.engineerTimes || []).find(e => e.engineerId === u.id);
                const borderColor = attending ? (eTime?.approved ? '#10b981' : eTime ? '#f59e0b' : col.border) : 'rgba(255,255,255,0.08)';
                const bgColor     = attending ? (eTime?.approved ? 'rgba(16,185,129,0.1)' : eTime ? 'rgba(245,158,11,0.08)' : `${col.border}10`) : 'rgba(255,255,255,0.03)';
                return (
                  <div key={u.id}
                    onClick={() => isManager && toggleOne !== undefined && (function(){ /* handled by parent */ })()}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px',
                      borderRadius: 10, border: `1px solid ${borderColor}`,
                      background: bgColor, transition: 'all 0.15s', position: 'relative',
                    }}>
                    <Avatar user={u} size={28} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: attending ? '#e2e8f0' : 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 4 }}>
                        {u.name.split(' ')[0]}
                        {attending && !eTime && <span style={{ color: col.border, fontSize: 10 }}>✓</span>}
                      </div>
                      {eTime ? (
                        <div style={{ fontSize: 10, fontFamily: 'DM Mono', color: eTime.approved ? '#6ee7b7' : '#fcd34d', marginTop: 2 }}>
                          {eTime.startTime || up.startTime} → {eTime.completedTime} · {eTime.hours}h {eTime.approved ? '✅' : '⏳'}
                        </div>
                      ) : attending ? (
                        <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>No time logged</div>
                      ) : (
                        <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.15)', marginTop: 2 }}>Not attending</div>
                      )}
                    </div>
                    {isManager && attending && (
                      <button
                        onClick={e => { e.stopPropagation(); openEditEngineerTime(up.id, u.id); }}
                        title="Edit time"
                        style={{
                          flexShrink: 0, background: 'rgba(255,255,255,0.07)', border: '1px solid rgba(255,255,255,0.12)',
                          borderRadius: 6, padding: '3px 8px', cursor: 'pointer', fontSize: 10,
                          color: 'var(--text-muted)', fontWeight: 600, transition: 'all 0.12s',
                        }}
                        onMouseEnter={e => { e.currentTarget.style.color = '#fff'; e.currentTarget.style.borderColor = 'rgba(255,255,255,0.3)'; }}
                        onMouseLeave={e => { e.currentTarget.style.color = 'var(--text-muted)'; e.currentTarget.style.borderColor = 'rgba(255,255,255,0.12)'; }}>
                        Edit
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Checklist details */}
          {hasSteps && (
            <div style={{ padding: '0 20px 16px', display: 'flex', gap: 24, flexWrap: 'wrap' }}>
              {[['preSteps', '🔧 Pre-steps', '#f59e0b'], ['steps', '⚡ Steps', '#38bdf8']].map(([key, label, color]) => {
                const list = up[key] || [];
                if (list.length === 0) return null;
                return (
                  <div key={key} style={{ flex: 1, minWidth: 220 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color, textTransform: 'uppercase', letterSpacing: 0.7, marginBottom: 8 }}>{label}</div>
                    {list.map(s => (
                      <div key={s.id}
                        onClick={() => toggleStep(up.id, key, s.id)}
                        style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '6px 0', cursor: 'pointer', borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                        <div style={{
                          width: 16, height: 16, borderRadius: 4, flexShrink: 0, marginTop: 1,
                          background: s.done ? '#10b981' : 'transparent',
                          border: `2px solid ${s.done ? '#10b981' : 'rgba(255,255,255,0.2)'}`,
                          display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: '#fff',
                        }}>{s.done ? '✓' : ''}</div>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: 12, color: s.done ? 'var(--text-muted)' : 'var(--text-secondary)', textDecoration: s.done ? 'line-through' : 'none' }}>
                            {s.label}
                          </div>
                          {s.done && s.doneAt && (
                            <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                              ✓ {new Date(s.doneAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} by {s.doneBy}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          )}

          {/* Log time / My time */}
          {(iAmAttending || isManager) && (
            <div style={{ padding: '12px 20px 16px', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
              {myTime ? (
                <div style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10,
                  padding: '12px 16px', borderRadius: 10,
                  background: myTime.approved ? 'rgba(16,185,129,0.1)' : 'rgba(245,158,11,0.08)',
                  border: `1px solid ${myTime.approved ? 'rgba(16,185,129,0.3)' : 'rgba(245,158,11,0.3)'}`,
                }}>
                  <div style={{ fontSize: 13, color: myTime.approved ? '#6ee7b7' : '#fcd34d', fontWeight: 500 }}>
                    {myTime.approved
                      ? `✅ ${myTime.startTime || up.startTime} → ${myTime.completedTime} · ${myTime.hours}h — approved & added to payroll`
                      : `⏳ ${myTime.startTime || up.startTime} → ${myTime.completedTime} · ${myTime.hours}h — awaiting approval`}
                  </div>
                  <button className="btn btn-secondary btn-sm" onClick={() => openComplete(up.id)}>✏ Update</button>
                </div>
              ) : (
                <button className="btn btn-primary btn-sm" onClick={() => openComplete(up.id)}>
                  🕐 Log {isManager ? 'Your' : 'My'} Time
                </button>
              )}
            </div>
          )}

          {/* Pending approvals (manager) */}
          {isManager && pendingTimes.length > 0 && (
            <div style={{ padding: '0 20px 16px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#fcd34d', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 10 }}>
                ⏳ Pending — {pendingTimes.length} submission{pendingTimes.length > 1 ? 's' : ''}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {pendingTimes.map(e => {
                  const eng = users.find(u => u.id === e.engineerId);
                  return (
                    <div key={e.engineerId} style={{
                      display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px',
                      background: 'rgba(252,211,77,0.06)', borderRadius: 10,
                      border: '1px solid rgba(252,211,77,0.15)',
                    }}>
                      <Avatar user={eng} size={30} />
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0' }}>{eng?.name}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'DM Mono' }}>
                          {e.startTime || up.startTime} → {e.completedTime} · <strong style={{ color: '#fcd34d' }}>{e.hours}h</strong>
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button className="btn btn-secondary btn-sm" onClick={() => openEditEngineerTime(up.id, e.engineerId)}>Edit</button>
                        <button className="btn btn-success btn-sm" onClick={() => approveTime(up.id, e.engineerId, true)}>✓ Approve</button>
                        <button className="btn btn-danger btn-sm" onClick={() => approveTime(up.id, e.engineerId, false)}>✗</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Main Component ─────────────────────────────────────────────────────────
export default function UpgradeDays({ users, upgrades, setUpgrades, isManager, currentUser, timesheets, setTimesheets, setRota, driveToken }) {
  const [showModal,         setShowModal]         = useState(false);
  const [editId,            setEditId]            = useState(null);
  const [form,              setForm]              = useState({ date: '', startTime: '', name: '', desc: '' });
  const [showCompleteModal, setShowCompleteModal] = useState(false);
  const [completeForm,      setCompleteForm]      = useState({ upgradeId: '', startTime: '', completedTime: '' });
  const [showEditEngModal,  setShowEditEngModal]  = useState(false);
  const [editEngForm,       setEditEngForm]       = useState({ upgradeId: '', engineerId: '', startTime: '', completedTime: '' });
  const [filter,            setFilter]            = useState('upcoming');   // ← default upcoming
  const [search,            setSearch]            = useState('');
  const [isSaving,          setIsSaving]          = useState(false);
  const [isRefreshing,      setIsRefreshing]      = useState(false);
  const [showStepsModal,    setShowStepsModal]    = useState(false);
  const [stepsUpgradeId,    setStepsUpgradeId]    = useState(null);
  const [stepsForm,         setStepsForm]         = useState({ preSteps: [], steps: [] });

  const saveInProgress = useRef(false);
  const pendingSave    = useRef(null);
  const hasFetched     = useRef(false);   // ← tracks whether we've done the initial fetch
  const { selected, toggleOne, clearAll } = useBulkSelect(upgrades);

  // ── Drive persistence ──────────────────────────────────────────────────
  const persistUpgrades = useCallback(async (data) => {
    if (!driveToken) return;
    if (saveInProgress.current) { pendingSave.current = data; return; }
    saveInProgress.current = true;
    setIsSaving(true);
    try {
      await driveWrite(driveToken, 'upgrades', data);
    } catch (e) {
      console.warn('UpgradeDays: Drive write failed', e?.message || e);
    } finally {
      saveInProgress.current = false;
      setIsSaving(false);
      if (pendingSave.current) {
        const next = pendingSave.current;
        pendingSave.current = null;
        persistUpgrades(next);
      }
    }
  }, [driveToken]);

  // ── Fresh load from Drive ──────────────────────────────────────────────
  // FIX: runs whenever driveToken becomes available OR on explicit refresh.
  // Uses hasFetched ref so the initial load always fires even if the token
  // was already set before this component mounted (tab-switch scenario).
  const fetchFromDrive = useCallback(async () => {
    if (!driveToken) return;
    setIsRefreshing(true);
    try {
      const data = await driveRead(driveToken, 'upgrades');
      if (Array.isArray(data) && data.length > 0) {
        setUpgrades(data);
      }
    } catch (e) {
      console.warn('UpgradeDays: Drive read failed', e?.message || e);
    } finally {
      setIsRefreshing(false);
    }
  }, [driveToken, setUpgrades]);

  // Always fetch on mount (covers tab-switch with existing token)
  useEffect(() => {
    if (!hasFetched.current) {
      hasFetched.current = true;
      fetchFromDrive();
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Also re-fetch when driveToken changes (new sign-in)
  useEffect(() => {
    if (!driveToken) return;
    fetchFromDrive();
  }, [driveToken]); // eslint-disable-line react-hooks/exhaustive-deps

  const today = localISO();

  // ── Derived data ───────────────────────────────────────────────────────
  const upcoming           = upgrades.filter(u => u.date >= today);
  const past               = upgrades.filter(u => u.date < today);
  const byWhen             = (a, b) => a.date.localeCompare(b.date) || (a.startTime || '').localeCompare(b.startTime || '');
  const nextUps            = [...upcoming].sort(byWhen);
  const nextUp             = nextUps[0];
  const laterUps           = nextUps.slice(1, 4);
  const pendingAll         = upgrades.flatMap(u => (u.engineerTimes || []).filter(e => !e.approved));
  const totalHrsApproved   = upgrades.flatMap(u => (u.engineerTimes || []).filter(e => e.approved)).reduce((a, e) => a + (e.hours || 0), 0);
  const myUpcomingCount    = upcoming.filter(u => (u.attendees || []).includes(currentUser)).length;

  // ── Filter + sort ──────────────────────────────────────────────────────
  const FILTERS = [
    { id: 'upcoming', label: 'Upcoming',  count: upcoming.length },
    { id: 'today',    label: 'Today',     count: upgrades.filter(u => u.date === today).length },
    { id: 'mine',     label: 'Mine',      count: upgrades.filter(u => (u.attendees || []).includes(currentUser)).length },
    { id: 'pending',  label: 'Pending',   count: pendingAll.length },
    { id: 'past',     label: 'Past',      count: past.length },
    { id: 'all',      label: 'All',       count: upgrades.length },
  ];

  const filtered = upgrades
    .filter(u => {
      if (filter === 'upcoming') return u.date >= today;
      if (filter === 'today')    return u.date === today;
      if (filter === 'past')     return u.date < today;
      if (filter === 'pending')  return (u.engineerTimes || []).some(e => !e.approved);
      if (filter === 'mine')     return (u.attendees || []).includes(currentUser);
      return true;
    })
    .filter(u => !search || u.name.toLowerCase().includes(search.toLowerCase()) || (u.desc || '').toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => {
      if (a.date >= today && b.date >= today) return a.date.localeCompare(b.date);
      if (a.date < today  && b.date < today)  return b.date.localeCompare(a.date);
      return a.date >= today ? -1 : 1;
    });

  // ── CRUD ───────────────────────────────────────────────────────────────
  const openAdd  = () => { setForm({ date: '', startTime: '', name: '', desc: '' }); setEditId(null); setShowModal(true); };
  const openEdit = (up, e) => { e.stopPropagation(); setForm({ date: up.date, startTime: up.startTime || '', name: up.name, desc: up.desc || '' }); setEditId(up.id); setShowModal(true); };

  const save = () => {
    if (!form.date || !form.name || !form.startTime) return;
    let next;
    if (editId) {
      const existing = upgrades.find(u => u.id === editId);
      if (setRota && existing && existing.date !== form.date && (existing.attendees || []).length > 0) {
        setRota(prev => {
          const n = { ...prev };
          (existing.attendees || []).forEach(uid => {
            if (n[uid]?.[existing.date] === 'upgrade') { n[uid] = { ...n[uid] }; delete n[uid][existing.date]; }
            n[uid] = { ...(n[uid] || {}), [form.date]: 'upgrade' };
          });
          return n;
        });
      }
      next = upgrades.map(u => u.id === editId ? { ...u, ...form } : u);
    } else {
      next = [...upgrades, { id: 'u' + Date.now(), ...form, attendees: [], engineerTimes: [] }];
    }
    setUpgrades(next);
    persistUpgrades(next);
    setShowModal(false);
  };

  const deleteOne = (id, e) => {
    e.stopPropagation();
    if (!window.confirm('Delete this upgrade day?')) return;
    const upgrade = upgrades.find(u => u.id === id);
    if (setRota && upgrade && (upgrade.attendees || []).length > 0) {
      setRota(prev => {
        const next = { ...prev };
        (upgrade.attendees || []).forEach(uid => {
          if (next[uid]?.[upgrade.date] === 'upgrade') { next[uid] = { ...next[uid] }; delete next[uid][upgrade.date]; }
        });
        return next;
      });
    }
    const next = upgrades.filter(u => u.id !== id);
    setUpgrades(next);
    persistUpgrades(next);
  };

  const deleteBulk = () => {
    if (!window.confirm(`Delete ${selected.size} upgrade days?`)) return;
    const toDelete = upgrades.filter(u => selected.has(u.id));
    if (setRota && toDelete.length > 0) {
      setRota(prev => {
        const n = { ...prev };
        toDelete.forEach(upgrade => {
          (upgrade.attendees || []).forEach(uid => {
            if (n[uid]?.[upgrade.date] === 'upgrade') { n[uid] = { ...n[uid] }; delete n[uid][upgrade.date]; }
          });
        });
        return n;
      });
    }
    const next = upgrades.filter(u => !selected.has(u.id));
    setUpgrades(next);
    persistUpgrades(next);
    clearAll();
  };

  const toggleAttend = (upgradeId, uid) => {
    const upgrade = upgrades.find(u => u.id === upgradeId);
    if (!upgrade) return;
    const isAttending = (upgrade.attendees || []).includes(uid);
    const next = upgrades.map(u =>
      u.id !== upgradeId ? u : {
        ...u, attendees: isAttending
          ? (u.attendees || []).filter(x => x !== uid)
          : [...(u.attendees || []), uid],
      }
    );
    setUpgrades(next);
    persistUpgrades(next);
    if (setRota) {
      setRota(prev => {
        const userRota = { ...(prev[uid] || {}) };
        if (isAttending) { if (userRota[upgrade.date] === 'upgrade') delete userRota[upgrade.date]; }
        else { userRota[upgrade.date] = 'upgrade'; }
        return { ...prev, [uid]: userRota };
      });
    }
  };

  const openComplete = (upgradeId) => {
    const upgrade = upgrades.find(u => u.id === upgradeId);
    setCompleteForm({ upgradeId, startTime: upgrade?.startTime || '', completedTime: '' });
    setShowCompleteModal(true);
  };

  const openEditEngineerTime = (upgradeId, engineerId) => {
    const upgrade = upgrades.find(u => u.id === upgradeId);
    const entry   = (upgrade?.engineerTimes || []).find(e => e.engineerId === engineerId);
    setEditEngForm({ upgradeId, engineerId, startTime: entry?.startTime || upgrade?.startTime || '', completedTime: entry?.completedTime || '' });
    setShowEditEngModal(true);
  };

  const saveEngineerTime = () => {
    if (!editEngForm.startTime || !editEngForm.completedTime) return;
    const upgrade = upgrades.find(u => u.id === editEngForm.upgradeId);
    if (!upgrade) return;
    const [sh, sm] = editEngForm.startTime.split(':').map(Number);
    const [eh, em] = editEngForm.completedTime.split(':').map(Number);
    let hrs = (eh * 60 + em - sh * 60 - sm) / 60;
    if (hrs < 0) hrs += 24;
    hrs = Math.round(hrs * 4) / 4;
    const existing = (upgrade.engineerTimes || []).filter(e => e.engineerId !== editEngForm.engineerId);
    const prev     = (upgrade.engineerTimes || []).find(e => e.engineerId === editEngForm.engineerId);
    const updated  = {
      ...(prev || { engineerId: editEngForm.engineerId, submittedAt: new Date().toISOString() }),
      startTime: editEngForm.startTime, completedTime: editEngForm.completedTime,
      hours: hrs, approved: true, approvedAt: new Date().toISOString(),
    };
    const next = upgrades.map(u => u.id === editEngForm.upgradeId ? { ...u, engineerTimes: [...existing, updated] } : u);
    setUpgrades(next);
    persistUpgrades(next);
    applyUpgradeToTimesheet(upgrade, updated);
    setShowEditEngModal(false);
  };

  const saveCompletedTime = () => {
    if (!completeForm.completedTime || !completeForm.startTime) return;
    const upgrade = upgrades.find(u => u.id === completeForm.upgradeId);
    if (!upgrade) return;
    const [startH, startM] = completeForm.startTime.split(':').map(Number);
    const [endH, endM]     = completeForm.completedTime.split(':').map(Number);
    let hrs = (endH * 60 + endM - startH * 60 - startM) / 60;
    if (hrs < 0) hrs += 24;
    hrs = Math.round(hrs * 4) / 4;
    const existing = (upgrade.engineerTimes || []).filter(e => e.engineerId !== currentUser);
    const newEntry = { engineerId: currentUser, startTime: completeForm.startTime, completedTime: completeForm.completedTime, hours: hrs, approved: isManager, submittedAt: new Date().toISOString() };
    const updatedAttendees = (upgrade.attendees || []).includes(currentUser) ? upgrade.attendees : [...(upgrade.attendees || []), currentUser];
    const next = upgrades.map(u => u.id === completeForm.upgradeId ? { ...u, attendees: updatedAttendees, engineerTimes: [...existing, newEntry] } : u);
    setUpgrades(next);
    persistUpgrades(next);
    if (setRota && !upgrade.attendees?.includes(currentUser)) {
      setRota(prev => ({ ...prev, [currentUser]: { ...(prev[currentUser] || {}), [upgrade.date]: 'upgrade' } }));
    }
    setShowCompleteModal(false);
    if (isManager) applyUpgradeToTimesheet(upgrade, newEntry);
  };

  const applyUpgradeToTimesheet = (upgrade, entry) => {
    if (!setTimesheets) return;
    const dow   = new Date(upgrade.date).getDay();
    const isWE  = dow === 0 || dow === 6;
    const label = `UPG ${upgrade.id} ${upgrade.name.slice(0, 20)}`;
    setTimesheets(prev => ({
      ...prev,
      [entry.engineerId]: [
        {
          week: label, weekday_oncall: isWE ? 0 : entry.hours, weekend_oncall: isWE ? entry.hours : 0,
          worked_wd: isWE ? 0 : entry.hours, worked_we: isWE ? entry.hours : 0,
          standby_wd: 0, standby_we: 0, notes: `Upgrade: ${upgrade.name} on ${upgrade.date} (${entry.hours}h)`, upgradeId: upgrade.id,
        },
        ...(prev[entry.engineerId] || []).filter(e => e.upgradeId !== upgrade.id),
      ],
    }));
  };

  const approveTime = (upgradeId, engineerId, approve) => {
    const upgrade = upgrades.find(u => u.id === upgradeId);
    if (!upgrade) return;
    const updatedTimes = (upgrade.engineerTimes || []).map(e =>
      e.engineerId === engineerId ? { ...e, approved: approve, reviewedAt: new Date().toISOString() } : e
    );
    const next = upgrades.map(u => u.id === upgradeId ? { ...u, engineerTimes: updatedTimes } : u);
    setUpgrades(next);
    persistUpgrades(next);
    if (approve) {
      const entry = updatedTimes.find(e => e.engineerId === engineerId);
      if (entry) applyUpgradeToTimesheet(upgrade, entry);
    } else {
      if (setTimesheets) {
        setTimesheets(prev => ({ ...prev, [engineerId]: (prev[engineerId] || []).filter(e => e.upgradeId !== upgradeId) }));
      }
    }
  };

  const openSteps = (up) => {
    setStepsUpgradeId(up.id);
    setStepsForm({
      preSteps: up.preSteps ? up.preSteps.map(s => ({ ...s })) : [],
      steps:    up.steps    ? up.steps.map(s => ({ ...s }))    : [],
    });
    setShowStepsModal(true);
  };

  const saveSteps = () => {
    const next = upgrades.map(u => u.id !== stepsUpgradeId ? u : { ...u, preSteps: stepsForm.preSteps, steps: stepsForm.steps });
    setUpgrades(next);
    persistUpgrades(next);
    setShowStepsModal(false);
  };

  const toggleStep = (upgradeId, listKey, stepId) => {
    const upgrade = upgrades.find(u => u.id === upgradeId);
    if (!upgrade) return;
    const next = upgrades.map(u => u.id !== upgradeId ? u : {
      ...u,
      [listKey]: (u[listKey] || []).map(s => s.id !== stepId ? s : {
        ...s, done: !s.done, doneAt: !s.done ? new Date().toISOString() : null, doneBy: !s.done ? currentUser : null,
      }),
    });
    setUpgrades(next);
    persistUpgrades(next);
  };

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <div>
      {/* ── Page header ───────────────────────────────────────────── */}
      <div style={{ marginBottom: 24 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4 }}>
              <div className="page-title" style={{ margin: 0 }}>Upgrade Days</div>
              {isRefreshing ? (
                <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'DM Mono', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ display: 'inline-block', animation: 'spin 1s linear infinite' }}>⟳</span> refreshing…
                </span>
              ) : driveToken ? (
                <span style={{ fontSize: 11, color: '#22c55e', fontFamily: 'DM Mono' }}>✓ synced</span>
              ) : null}
              {isSaving && <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'DM Mono' }}>💾 saving…</span>}
            </div>
            <div className="page-sub">Schedule and track system upgrade days — hours auto-added to payroll on approval</div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              className="btn btn-secondary btn-sm"
              onClick={fetchFromDrive}
              disabled={isRefreshing || !driveToken}
              title="Refresh from Drive">
              {isRefreshing ? '⟳' : '↻'} Refresh
            </button>
            {isManager && selected.size > 0 && (
              <button className="btn btn-danger btn-sm" onClick={deleteBulk}>🗑 Delete {selected.size}</button>
            )}
            {isManager && (
              <button className="btn btn-primary" onClick={openAdd}>+ Add Upgrade Day</button>
            )}
          </div>
        </div>
      </div>

      {/* ── Stat tiles ────────────────────────────────────────────── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 10, marginBottom: 20 }}>
        <Tile icon="📅" label="Upcoming" value={upcoming.length} color="#38bdf8" onClick={() => setFilter('upcoming')} />
        <Tile icon="⚡" label="Today" value={upgrades.filter(u => u.date === today).length} color="#10b981" onClick={() => setFilter('today')} />
        <Tile icon="🙋" label="My Schedule" value={myUpcomingCount} color="#a78bfa" onClick={() => setFilter('mine')} />
        <Tile icon="⏳" label="Pending" value={pendingAll.length} color="#f59e0b" onClick={() => setFilter('pending')} />
        <Tile icon="✅" label="Hrs Approved" value={`${totalHrsApproved}h`} color="#6ee7b7" />
        <Tile icon="📋" label="Total" value={upgrades.length} color="#94a3b8" onClick={() => setFilter('all')} />
      </div>

      {/* ── Hero banner (next upcoming) ───────────────────────────── */}
      {(filter === 'upcoming' || filter === 'all') && nextUp && (
        <HeroBanner nextUp={nextUp} later={laterUps} />
      )}

      {/* ── Workflow hint ─────────────────────────────────────────── */}
      <Alert type="info" style={{ marginBottom: 16 }}>
        ℹ <strong>Workflow:</strong> Manager adds upgrade day → Engineers attend &amp; log completed time → Manager approves → Hours added to payroll automatically.
      </Alert>

      {/* ── Filter tabs + search ──────────────────────────────────── */}
      <div style={{
        display: 'flex', gap: 8, marginBottom: 16, alignItems: 'center',
        background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)',
        borderRadius: 12, padding: '8px 12px', flexWrap: 'wrap',
      }}>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', flex: 1 }}>
          {FILTERS.map(f => (
            <button key={f.id}
              onClick={() => setFilter(f.id)}
              style={{
                background: filter === f.id ? 'rgba(59,130,246,0.2)' : 'transparent',
                color: filter === f.id ? '#93c5fd' : 'var(--text-muted)',
                border: filter === f.id ? '1px solid rgba(59,130,246,0.4)' : '1px solid transparent',
                borderRadius: 8, padding: '5px 12px', fontSize: 12, fontWeight: 600,
                cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, transition: 'all 0.15s',
              }}>
              {f.label}
              {f.count > 0 && (
                <span style={{
                  background: filter === f.id ? 'rgba(59,130,246,0.3)' : 'rgba(255,255,255,0.1)',
                  color: filter === f.id ? '#bfdbfe' : 'var(--text-muted)',
                  borderRadius: 10, padding: '1px 7px', fontSize: 10, fontWeight: 700,
                }}>
                  {f.count}
                </span>
              )}
            </button>
          ))}
        </div>
        <input
          className="input"
          placeholder="🔍 Search upgrades…"
          value={search}
          onChange={e => setSearch(e.target.value)}
          style={{ width: 190, flexShrink: 0 }}
        />
      </div>

      {/* ── Empty state ───────────────────────────────────────────── */}
      {filtered.length === 0 && (
        <div style={{
          borderRadius: 16, border: '1px dashed rgba(255,255,255,0.1)',
          padding: '48px 24px', textAlign: 'center', color: 'var(--text-muted)',
        }}>
          <div style={{ fontSize: 40, marginBottom: 12 }}>⬆️</div>
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>
            {upgrades.length === 0 ? 'No upgrade days scheduled yet' : 'Nothing matches this filter'}
          </div>
          {isManager && upgrades.length === 0 && (
            <button className="btn btn-primary" style={{ marginTop: 14 }} onClick={openAdd}>+ Schedule First Upgrade Day</button>
          )}
        </div>
      )}

      {/* ── Upgrade cards ─────────────────────────────────────────── */}
      {filtered.map(up => (
        <UpgradeCard
          key={up.id}
          up={up}
          users={users}
          currentUser={currentUser}
          isManager={isManager}
          selected={selected}
          toggleOne={toggleOne}
          openEdit={openEdit}
          deleteOne={deleteOne}
          openComplete={openComplete}
          openEditEngineerTime={openEditEngineerTime}
          approveTime={approveTime}
          toggleStep={toggleStep}
          openSteps={openSteps}
        />
      ))}

      {/* ── Steps editor modal ────────────────────────────────────── */}
      {showStepsModal && isManager && (() => {
        const renderList = (listKey, label, color) => {
          const list = stepsForm[listKey];
          const addItem    = () => setStepsForm(f => ({ ...f, [listKey]: [...f[listKey], { id: 's' + Date.now(), label: '', done: false, doneAt: null, doneBy: null }] }));
          const removeItem = (id) => setStepsForm(f => ({ ...f, [listKey]: f[listKey].filter(s => s.id !== id) }));
          const updateLabel = (id, val) => setStepsForm(f => ({ ...f, [listKey]: f[listKey].map(s => s.id === id ? { ...s, label: val } : s) }));
          const moveUp = (idx) => { if (idx === 0) return; setStepsForm(f => { const arr = [...f[listKey]]; [arr[idx-1], arr[idx]] = [arr[idx], arr[idx-1]]; return { ...f, [listKey]: arr }; }); };
          const moveDown = (idx) => setStepsForm(f => { if (idx >= f[listKey].length - 1) return f; const arr = [...f[listKey]]; [arr[idx], arr[idx+1]] = [arr[idx+1], arr[idx]]; return { ...f, [listKey]: arr }; });
          return (
            <div style={{ flex: 1, minWidth: 280 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color, textTransform: 'uppercase', letterSpacing: 0.7, marginBottom: 10 }}>
                {label} ({list.length})
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {list.map((s, idx) => (
                  <div key={s.id} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <button onClick={() => moveUp(idx)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 10, padding: '1px 3px' }}>▲</button>
                      <button onClick={() => moveDown(idx)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 10, padding: '1px 3px' }}>▼</button>
                    </div>
                    <div style={{ width: 20, fontSize: 11, color: 'var(--text-muted)', textAlign: 'right', flexShrink: 0 }}>{idx + 1}.</div>
                    <input className="input" style={{ flex: 1, fontSize: 12, padding: '6px 10px' }} placeholder={`Step ${idx + 1}…`} value={s.label} onChange={e => updateLabel(s.id, e.target.value)} />
                    <button className="btn btn-danger btn-sm" onClick={() => removeItem(s.id)} style={{ padding: '4px 8px' }}>✕</button>
                  </div>
                ))}
              </div>
              <button className="btn btn-secondary btn-sm" style={{ marginTop: 10 }} onClick={addItem}>+ Add step</button>
            </div>
          );
        };
        return (
          <Modal title="📋 Pre-steps &amp; Steps Schedule" onClose={() => setShowStepsModal(false)} wide>
            <Alert type="info" style={{ marginBottom: 16 }}>
              <strong>Pre-steps</strong> are tasks to complete before the upgrade begins.
              <strong> Steps</strong> are live actions checked off during execution.
            </Alert>
            <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginBottom: 20 }}>
              {renderList('preSteps', '🔧 Pre-steps', '#f59e0b')}
              {renderList('steps', '⚡ Steps', '#38bdf8')}
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary" onClick={() => setShowStepsModal(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={saveSteps}>💾 Save Schedule</button>
            </div>
          </Modal>
        );
      })()}

      {/* ── Add / Edit modal ──────────────────────────────────────── */}
      {showModal && isManager && (
        <Modal title={editId ? 'Edit Upgrade Day' : 'Schedule Upgrade Day'} onClose={() => setShowModal(false)}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <FormGroup label="Date">
              <input className="input" type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} />
            </FormGroup>
            <FormGroup label="Start Time" hint="When the upgrade begins">
              <input className="input" type="time" value={form.startTime} onChange={e => setForm({ ...form, startTime: e.target.value })} />
            </FormGroup>
          </div>
          <FormGroup label="Upgrade Name">
            <input className="input" placeholder="e.g. Global Q3 System Upgrade" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
          </FormGroup>
          <FormGroup label="Description (optional)">
            <textarea className="textarea" rows={3} placeholder="Brief description of what will be upgraded…" value={form.desc} onChange={e => setForm({ ...form, desc: e.target.value })} />
          </FormGroup>
          {(!form.date || !form.startTime || !form.name) && (
            <Alert type="warning" style={{ marginTop: 8 }}>⚠ Date, start time and name are required.</Alert>
          )}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
            <button className="btn btn-secondary" onClick={() => setShowModal(false)}>Cancel</button>
            <button className="btn btn-primary" onClick={save} disabled={!form.date || !form.startTime || !form.name}>
              {editId ? 'Update' : 'Schedule Upgrade Day'}
            </button>
          </div>
        </Modal>
      )}

      {/* ── Log time modal ────────────────────────────────────────── */}
      {showCompleteModal && (() => {
        const up = upgrades.find(u => u.id === completeForm.upgradeId);
        let preview = null;
        if (completeForm.startTime && completeForm.completedTime) {
          const [sh, sm] = completeForm.startTime.split(':').map(Number);
          const [eh, em] = completeForm.completedTime.split(':').map(Number);
          let hrs = (eh * 60 + em - sh * 60 - sm) / 60;
          if (hrs < 0) hrs += 24;
          preview = Math.round(hrs * 4) / 4;
        }
        return (
          <Modal title="Log Completed Time" onClose={() => setShowCompleteModal(false)}>
            <div style={{ padding: '12px 16px', borderRadius: 10, background: 'rgba(59,130,246,0.1)', border: '1px solid rgba(59,130,246,0.25)', marginBottom: 16 }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: '#bfdbfe', marginBottom: 2 }}>{up?.name}</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', fontFamily: 'DM Mono' }}>📅 {up?.date}</div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <FormGroup label="Start Time" hint="When you began">
                <input className="input" type="time" value={completeForm.startTime} onChange={e => setCompleteForm({ ...completeForm, startTime: e.target.value })} />
              </FormGroup>
              <FormGroup label="Finish Time" hint="When you completed">
                <input className="input" type="time" value={completeForm.completedTime} onChange={e => setCompleteForm({ ...completeForm, completedTime: e.target.value })} />
              </FormGroup>
            </div>
            {preview !== null && preview > 0 && (
              <Alert type="info" style={{ marginBottom: 8 }}>
                ⏱ Duration: <strong>{preview}h</strong>
                {isManager ? ' — will be auto-approved and added to payroll.' : ' — will be submitted for manager approval.'}
              </Alert>
            )}
            {preview !== null && preview <= 0 && (
              <Alert type="warning" style={{ marginBottom: 8 }}>⚠ Finish time must be after start time.</Alert>
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
              <button className="btn btn-secondary" onClick={() => setShowCompleteModal(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={saveCompletedTime} disabled={!completeForm.startTime || !completeForm.completedTime}>
                Submit Time
              </button>
            </div>
          </Modal>
        );
      })()}

      {/* ── Edit engineer time modal ─────────────────────────────── */}
      {showEditEngModal && isManager && (() => {
        const up  = upgrades.find(u => u.id === editEngForm.upgradeId);
        const eng = users.find(u => u.id === editEngForm.engineerId);
        let preview = null;
        if (editEngForm.startTime && editEngForm.completedTime) {
          const [sh, sm] = editEngForm.startTime.split(':').map(Number);
          const [eh, em] = editEngForm.completedTime.split(':').map(Number);
          let hrs = (eh * 60 + em - sh * 60 - sm) / 60;
          if (hrs < 0) hrs += 24;
          preview = Math.round(hrs * 4) / 4;
        }
        return (
          <Modal title="Edit Engineer Time" onClose={() => setShowEditEngModal(false)}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '12px 16px', borderRadius: 10, background: 'var(--bg-card2)', border: '1px solid var(--border)', marginBottom: 16 }}>
              <Avatar user={eng} size={36} />
              <div>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{eng?.name}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{up?.name} · {up?.date}</div>
              </div>
            </div>
            <Alert type="warning" style={{ marginBottom: 14 }}>⚠ Saving will immediately approve and apply to payroll.</Alert>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <FormGroup label="Start Time">
                <input className="input" type="time" value={editEngForm.startTime} onChange={e => setEditEngForm({ ...editEngForm, startTime: e.target.value })} />
              </FormGroup>
              <FormGroup label="Finish Time">
                <input className="input" type="time" value={editEngForm.completedTime} onChange={e => setEditEngForm({ ...editEngForm, completedTime: e.target.value })} />
              </FormGroup>
            </div>
            {preview !== null && preview > 0 && (
              <Alert type="success" style={{ marginBottom: 8 }}>✅ Duration: <strong>{preview}h</strong> — will be approved &amp; added to payroll.</Alert>
            )}
            {preview !== null && preview <= 0 && (
              <Alert type="warning" style={{ marginBottom: 8 }}>⚠ Finish time must be after start time.</Alert>
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
              <button className="btn btn-secondary" onClick={() => setShowEditEngModal(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={saveEngineerTime} disabled={!editEngForm.startTime || !editEngForm.completedTime || !preview || preview <= 0}>
                💾 Save &amp; Approve
              </button>
            </div>
          </Modal>
        );
      })()}

    </div>
  );
}
