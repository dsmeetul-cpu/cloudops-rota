// src/Security.js
// CloudOps Rota — manager two-factor (TOTP) + simple sign-in lockout.
//
// TOTP is the standard 6-digit, 30-second code used by Google Authenticator, Microsoft
// Authenticator, Authy, 1Password etc. The secret is kept in security.json inside the
// 3D Drive folder, encrypted by the storage layer (see ENCRYPTED_KEYS).
//
// Honest limit: the app runs in the browser, so this check is made on the user's own
// machine. It stops someone who only has the manager's password (the realistic case —
// shared or guessed passwords). It does NOT stop a technical person who is determined to
// modify the app's code or the files on the drive. A server would be needed for that.

import { driveRead, driveWrite } from './hooks/useGoogleDrive';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function randomSecret(bytes = 20) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  let bits = '', out = '';
  b.forEach(x => { bits += x.toString(2).padStart(8, '0'); });
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}
function b32decode(str) {
  let bits = '';
  str.replace(/=+$/, '').toUpperCase().split('').forEach(c => { const v = B32.indexOf(c); if (v >= 0) bits += v.toString(2).padStart(5, '0'); });
  const out = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return out;
}
async function hotp(secret, counter) {
  const key = await crypto.subtle.importKey('raw', b32decode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new ArrayBuffer(8); const dv = new DataView(msg);
  dv.setUint32(0, Math.floor(counter / 4294967296)); dv.setUint32(4, counter >>> 0);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[19] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1000000).padStart(6, '0');
}
// Accepts the current code and one step either side (clock drift).
export async function verifyTotp(secret, code) {
  if (!secret || !/^\d{6}$/.test(String(code || ''))) return false;
  const step = Math.floor(Date.now() / 30000);
  for (const d of [0, -1, 1]) { if (await hotp(secret, step + d) === code) return true; }
  return false;
}
export const otpauthUri = (secret, account = 'MBA47') =>
  `otpauth://totp/${encodeURIComponent('CloudOps Rota:' + account)}?secret=${secret}&issuer=${encodeURIComponent('CloudOps Rota')}&digits=6&period=30`;

// ── Storage (encrypted, folder only) ─────────────────────────────────────────
export async function loadManagerSecret() {
  const d = await driveRead(null, 'security');          // throws if the folder is unreadable
  return d && d.totp && d.totp.secret ? d.totp.secret : null;
}
export async function saveManagerSecret(secret) {
  await driveWrite(null, 'security', { totp: { secret, enabledAt: new Date().toISOString() } });
}

// ── Sign-in lockout (per username, per browser) ──────────────────────────────
// 5 wrong attempts → 15 minutes. Stored in this browser only, so it slows down guessing
// on one machine but is not a global lock. Failed attempts from every machine are in the log.
const LOCK_KEY = 'cro_login_fails', MAX_FAILS = 5, LOCK_MS = 15 * 60 * 1000;
const readFails = () => { try { return JSON.parse(localStorage.getItem(LOCK_KEY) || '{}'); } catch (_) { return {}; } };
export function lockRemainingMs(uid) {
  const f = (readFails()[uid] || []).filter(t => Date.now() - t < LOCK_MS);
  return f.length >= MAX_FAILS ? LOCK_MS - (Date.now() - f[f.length - MAX_FAILS]) : 0;
}
export function noteFailedLogin(uid) {
  try { const all = readFails(); all[uid] = [...(all[uid] || []).filter(t => Date.now() - t < LOCK_MS), Date.now()]; localStorage.setItem(LOCK_KEY, JSON.stringify(all)); } catch (_) {}
}
export function clearFailedLogins(uid) {
  try { const all = readFails(); delete all[uid]; localStorage.setItem(LOCK_KEY, JSON.stringify(all)); } catch (_) {}
}
