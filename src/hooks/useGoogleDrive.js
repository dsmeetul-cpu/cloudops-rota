// src/hooks/useGoogleDrive.js
// Google Drive API integration - stores all data as JSON files in Drive

// ── OAuth scope ───────────────────────────────────────────────────────────
// This USED to be 'drive.file', which only grants access to files the
// current Google account created (or explicitly opened via a Picker) —
// NOT files merely shared with them through Drive's normal Share dialog.
// Since the "CloudOps-Rota" folder was created under one person's account
// (whoever ran the app first), every other user got 403s on every file they
// didn't personally create, even after the folder was shared with them.
//
// Full 'drive' scope respects real Drive sharing/ACLs instead, so once the
// folder is actually shared (Editor) with each person's Google account,
// they can read/write it like any other shared Drive file.
//
// This is a "restricted" scope, so Google will show an "unverified app"
// warning to anyone who isn't listed as a Test user in the Cloud Console's
// OAuth consent screen (Audience tab) — add every engineer's email there.
// Test users can click through the warning; verification isn't required
// until this needs to scale past ~100 users.
const SCOPES = 'https://www.googleapis.com/auth/drive';
const FOLDER_NAME = 'CloudOps-Rota';
const FILES = {
  users:         'users.json',
  rota:          'rota.json',
  holidays:      'holidays.json',
  incidents:     'incidents.json',
  incidentLog:   'incident_log.json',   // small index only (no titles/notes/screenshots) — the one incident file on Google
  timesheets:    'timesheets.json',
  upgrades:      'upgrades.json',
  wiki:          'wiki.json',
  glossary:      'glossary.json',
  contacts:      'contacts.json',
  payconfig:     'payconfig.json',
  reports:       'reports.json',
  // ── These 8 keys were missing — every save/load for them silently failed ──
  swapRequests:  'swapRequests.json',
  toil:          'toil.json',
  absences:      'absences.json',
  overtime:      'overtime.json',
  logbook:       'logbook.json',
  documents:     'documents.json',
  obsidianNotes: 'obsidianNotes.json',
  whatsappChats: 'whatsappChats.json',
  // ── Permissions (added) ──────────────────────────────────────────────────
  permissions:   'permissions.json',
  permTemplates: 'permTemplates.json',
  timekeeping:   'timekeeping.json',
  announcements: 'announcements.json',
  handoverNotes: 'handoverNotes.json',
  calendarEvents:'calendarEvents.json',
  userCalendars: 'userCalendars.json',
  // ── FIX: payrollAdjustments is fully wired up in App.js (state, save
  // effect, manual sync, load) but was missing here — every save/load for
  // it was throwing "Unknown key: payrollAdjustments" ──────────────────────
  payrollAdjustments: 'payrollAdjustments.json',
  // ── onCallGapLog: resolve/dismiss audit trail for missing weekend-handover
  // gaps flagged on the Rota page. Wired up in App.js the same way as
  // payrollAdjustments (state, save effect, sync list, load) but was missing
  // here too — same "Unknown key" failure. ──────────────────────────────────
  onCallGapLog: 'onCallGapLog.json',
  // ── App-wide settings (schedule versions, pay rates, access control, etc.)
  // Managed by Settings.js (manager-only). Missing here caused every save to
  // throw "Unknown key: appSettings".
  appSettings:  'appSettings.json',
  // ── OnCall Planning DS workbook (oncallplanning.js) — stored as a real
  // .xlsx binary via driveReadBinary/driveWriteBinary below, NOT JSON, so
  // exceljs can preserve the original formatting/colours on every write.
  // NOTE: confirm this key name matches exactly what oncallplanning.js
  // actually calls driveReadBinary/driveWriteBinary with — rename here if not.
  oncallPlanning: 'OnCall Planning DS.xlsx',
  // ── TimeIssues.js: "I forgot to check in" requests, manager approvals/comments,
  // and the formal-email record (sent confirmations). Kept separate from
  // timekeeping.json so it can never overwrite check-in data.
  timeissues:   'timeissues.json',
  // Rota version history (manager-only snapshots for "Restore previous version").
  rotaHistory:  'rotaHistory.json',
  // Profile photos (base64, keyed by user id). FOLDER-ONLY: once a 3D Drive folder
  // is connected this file is read/written in the folder and no longer saved to
  // Google. (Same filename as the old Google copy, so it is seeded from it once.)
  profilePics:  'profile_pictures.json',
  // Activity / sign-in log (manager-only in the app, encrypted, folder-only) and the
  // manager's two-factor secret (encrypted, folder-only). Both are read on demand,
  // never as part of the start-up bulk load.
  eventsLog:    'events_log.json',
  security:     'security.json',
};
const FOLDER_ONLY_KEYS = new Set(['profilePics', 'eventsLog', 'security']);
const LAZY_KEYS = new Set(['eventsLog', 'security']);
// Google is used for LOGIN ONLY (the users list, the password registry and Google sign-in).
// All other data lives in the 3D Drive folder and is never written to / read from Google.
// (Set to true to bring back the old Google backup behaviour.)
const GOOGLE_FOR_DATA = false;

// ── Encrypted files (Pay Config) ────────────────────────────────────────────
// Stored in the folder (and the Google backup) as an AES-256-GCM envelope, so
// opening the file in 3D Drive / Explorer shows only scrambled text. The key is
// derived (PBKDF2) from a key built into the app, so everyone's app decrypts it
// automatically. This stops anyone reading the file in 3D Drive / Google Drive;
// it does NOT stop someone who digs the key out of the app's published code.
// Set REACT_APP_PAYCONFIG_KEY at build time to use your own key (changing it later
// makes the existing file unreadable — decrypt/re-save first).
// ── Time Keeping storage switch ──────────────────────────────────────────────
// true  → GOOGLE DRIVE leads: timekeeping.json is one shared, encrypted file that every open app
//         polls, so check-ins show up within seconds. The MANAGER's app mirrors every change into
//         the 3D Drive folder (Timekeeping_Secure/timekeeping.json + daily backups), compares each
//         change with the last accepted copy and raises an alert for suspicious edits (changed
//         check-in time/date/status, deleted entries, self-approvals), naming who last edited the
//         Google file. This DETECTS tampering and lets you restore; it cannot PREVENT it.
// false → the 3D Drive folder design (engineer inbox + sealed master): prevents tampering but only
//         updates while the manager's app is open.
// Flip this one constant to switch. The folder code below is kept, unused, while this is true.
const TK_ON_GOOGLE = true;
const ENCRYPTED_KEYS = new Set(['payconfig', 'toil', 'incidentLog', 'eventsLog', 'security', ...(TK_ON_GOOGLE ? ['timekeeping'] : [])]);
const ENC_PASS = (typeof process !== 'undefined' && process.env && process.env.REACT_APP_PAYCONFIG_KEY) || 'cloudops-rota|payconfig|v1|7f3c9a1e5b2d48c6';
export const isEncryptedUnlocked = () => true;
const isEnvelope = v => !!v && typeof v === 'object' && v.__enc === 1 && typeof v.data === 'string';
const b64 = u8 => { let s = ''; u8.forEach(b => { s += String.fromCharCode(b); }); return btoa(s); };
const unb64 = t => Uint8Array.from(atob(t), c => c.charCodeAt(0));
const keyCache = new Map();                       // salt -> derived key (PBKDF2 is slow; do it once per salt)
const SESSION_SALT = crypto.getRandomValues(new Uint8Array(16));
async function deriveKey(pass, salt) {
  const ck = b64(salt) + '|' + pass;
  if (keyCache.has(ck)) return keyCache.get(ck);
  const k = await deriveKeyRaw(pass, salt); keyCache.set(ck, k); return k;
}
async function deriveKeyRaw(pass, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 250000, hash: 'SHA-256' }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encryptEnvelope(data, pass = ENC_PASS) {
  if (!pass) throw new Error('Pay Config is locked — unlock it in Storage Admin first.');
  const salt = SESSION_SALT, iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveKey(pass, salt), new TextEncoder().encode(JSON.stringify(data)));
  return { __enc: 1, v: 1, note: 'Encrypted. Open in CloudOps Rota (Storage Admin) to read.', salt: b64(salt), iv: b64(iv), data: b64(new Uint8Array(ct)) };
}
async function decryptEnvelope(env, pass = ENC_PASS) {
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv) }, await deriveKey(pass, unb64(env.salt)), unb64(env.data));
    return JSON.parse(new TextDecoder().decode(pt));
  } catch (_) { throw new Error('Wrong passphrase (or the file is damaged).'); }
}
// Plain data passes straight through; an envelope is decrypted, or hidden (null) while locked.
async function decodeIfEnc(key, val) {
  if (!ENCRYPTED_KEYS.has(key) || val == null || !isEnvelope(val)) return val;
  if (!ENC_PASS) return null;
  return decryptEnvelope(val);
}

let folderId = null;
let fileIds = {};

// ── Conflict / concurrency tracking ──────────────────────────────────────────
// Drive's `modifiedTime` on each file lets us detect "someone else saved this
// file since I last read it" WITHOUT storing anything locally — we just ask
// Drive for the file's current metadata before we overwrite it.
let fileMeta = {}; // key -> { modifiedTime }

// Thrown when a write is about to clobber a change made by another session.
// Callers should re-read the file, merge their change on top of the latest
// version, and retry — never blind-overwrite.
export class DriveConflictError extends Error {
  constructor(key) {
    super(`Drive file for "${key}" was changed by another session since it was last read.`);
    this.name = 'DriveConflictError';
    this.key = key;
  }
}

// ── Per-key write queue ──────────────────────────────────────────────────────
// Every save() in App.js fires its own useEffect the instant state changes.
// Without a queue, two rapid edits to the SAME file produce two overlapping
// network requests, and whichever response lands last "wins" — even if it
// was the older write. That silently discards the newer data.
// This queue forces all writes to a given key to run strictly one-at-a-time,
// in the order they were requested.
let writeQueues = {};

function enqueue(key, task) {
  const prev = writeQueues[key] || Promise.resolve();
  const run = prev.then(task, task); // run task regardless of previous outcome
  // Swallow the error here so the QUEUE itself never gets stuck; the actual
  // error is still delivered to the caller via the returned promise below.
  writeQueues[key] = run.catch(() => {});
  return run;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ── Auth ────────────────────────────────────────────────────────────────────

export async function initGoogleAuth(clientId) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.onload = () => {
      window.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPES,
        callback: (resp) => {
          if (resp.error) reject(resp.error);
          else resolve(resp.access_token);
        },
      }).requestAccessToken();
    };
    script.onerror = reject;
    document.head.appendChild(script);
  });
}

// Silent token refresh — unlike initGoogleAuth() above, this NEVER shows an
// account-picker/consent popup, so it's safe to call automatically in the
// background while someone is mid-session. It only succeeds if the browser
// still has an active Google session and this app's Drive scope was already
// granted; otherwise it resolves to null (never throws/rejects) so the
// caller can fall back to asking the person to reconnect manually rather
// than crashing the app or interrupting their work with a surprise popup.
//
// Used to proactively refresh the access token every ~55 minutes — Google
// Drive OAuth access tokens are only valid for ~60 minutes, and previously
// nothing renewed it once the app was open: whatever token was issued at
// login just sat there until it expired, at which point every save started
// silently failing (surfaced only via the SyncErrorBanner) for the rest of
// that browser session.
export async function refreshGoogleAuthSilently(clientId) {
  return new Promise((resolve) => {
    const tryAuth = () => {
      try {
        window.google.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: SCOPES,
          prompt: '',
          callback: (resp) => resolve(resp?.access_token || null),
        }).requestAccessToken({ prompt: '' });
      } catch (_) { resolve(null); }
    };
    if (window.google?.accounts) {
      tryAuth();
    } else {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.onload = tryAuth;
      script.onerror = () => resolve(null);
      document.head.appendChild(script);
    }
    setTimeout(() => resolve(null), 8000); // don't hang forever if GIS never responds
  });
}

export async function gapiLoad() {
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://apis.google.com/js/api.js';
    script.onload = () => {
      window.gapi.load('client', async () => {
        await window.gapi.client.init({
          discoveryDocs: ['https://www.googleapis.com/discovery/v1/apis/drive/v3/rest'],
        });
        resolve();
      });
    };
    document.head.appendChild(script);
  });
}

// ── Folder helpers ───────────────────────────────────────────────────────────

async function getOrCreateFolder(token) {
  // ── BUG FIX: the q= parameter MUST be URL-encoded.
  // Unencoded apostrophes and spaces cause the Drive API query to fail silently,
  // so the search returns 0 results and a brand-new empty folder is created every
  // session — meaning saved files are never found on reload.
  const q = encodeURIComponent(
    `name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  const searchData = await searchRes.json();
  if (searchData.files && searchData.files.length > 0) {
    return searchData.files[0].id;
  }
  // Create folder
  const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
  });
  const createData = await createRes.json();
  return createData.id;
}

async function getFileId(token, filename, parentId) {
  // ── BUG FIX: q= must be URL-encoded (same issue as getOrCreateFolder above)
  const q = encodeURIComponent(
    `name='${filename}' and '${parentId}' in parents and trashed=false`
  );
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  const data = await res.json();
  return data.files && data.files.length > 0 ? data.files[0].id : null;
}

// ── OPTIMISATION: bulk-load all file IDs in one query ────────────────────────
// One files.list request returns every file in the folder and pre-warms the
// fileIds cache, so no individual getFileId searches are needed during load.
async function bulkLoadFileIds(token, parentId) {
  let pageToken = null;
  const all     = [];
  do {
    const url = `https://www.googleapis.com/drive/v3/files`
      + `?q=${encodeURIComponent(`'${parentId}' in parents and trashed=false`)}`
      + `&fields=nextPageToken,files(id,name,modifiedTime)&pageSize=100`
      + (pageToken ? `&pageToken=${pageToken}` : '');
    const res  = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    if (data.files) all.push(...data.files);
    pageToken = data.nextPageToken || null;
  } while (pageToken);

  // Populate fileIds + fileMeta cache from filename → key lookup.
  // Recording modifiedTime here means the very first write after login
  // already has a correct baseline for the conflict check in driveWrite.
  const byName = {};
  all.forEach(f => { byName[f.name] = f; });
  Object.entries(FILES).forEach(([key, filename]) => {
    const f = byName[filename];
    if (f) {
      fileIds[key] = f.id;
      if (f.modifiedTime) fileMeta[key] = { modifiedTime: f.modifiedTime };
    }
  });
}

// ── Read / Write ─────────────────────────────────────────────────────────────

// Fetch just the metadata (id + modifiedTime) for a file, cheap and fast —
// used to check "has this changed since I last read it?" before writing.
async function getFileMeta(token, fileId) {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?fields=id,modifiedTime`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) return null;
  return res.json();
}

async function googleRead(token, key) {
  try {
    if (!folderId) folderId = await getOrCreateFolder(token);
    const filename = FILES[key];
    if (!filename) throw new Error('Unknown key: ' + key);
    let fileId = fileIds[key] || await getFileId(token, filename, folderId);
    if (!fileId) return null; // File doesn't exist yet
    fileIds[key] = fileId;
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&_t=${Date.now()}`,
      { headers: { Authorization: `Bearer ${token}`, 'Cache-Control': 'no-cache' } }
    );
    if (!res.ok) return null;
    const data = await res.json();
    // Record what version of the file we just read, so a later write can
    // detect whether someone else has changed it in the meantime.
    const meta = await getFileMeta(token, fileId).catch(() => null);
    if (meta?.modifiedTime) fileMeta[key] = { modifiedTime: meta.modifiedTime };
    return data;
  } catch (e) {
    console.error('Drive read error:', e);
    return null;
  }
} 

// Single retryable write attempt. Throws on failure/conflict instead of
// swallowing the error, so callers (and the UI) know a save genuinely failed.
async function writeOnce(token, key, data, { skipConflictCheck = false } = {}) {
  if (!folderId) folderId = await getOrCreateFolder(token);
  const filename = FILES[key];
  if (!filename) throw new Error('Unknown key: ' + key);
  let fileId = fileIds[key] || await getFileId(token, filename, folderId);

  // ── Conflict check ─────────────────────────────────────────────────────
  // If we have a record of this file's last-known modifiedTime AND the live
  // Drive copy has a NEWER modifiedTime than that, another session/tab has
  // saved since we last read — overwriting now would silently discard their
  // change. Bail out with a DriveConflictError so the caller can re-read,
  // merge, and retry instead of blindly clobbering it.
  if (fileId && !skipConflictCheck && fileMeta[key]?.modifiedTime) {
    const liveMeta = await getFileMeta(token, fileId).catch(() => null);
    if (liveMeta?.modifiedTime && liveMeta.modifiedTime !== fileMeta[key].modifiedTime) {
      throw new DriveConflictError(key);
    }
  }

  const body = JSON.stringify(data, null, 2);
  const blob = new Blob([body], { type: 'application/json' });
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(
    fileId
      ? { name: filename }
      : { name: filename, parents: [folderId] }
  )], { type: 'application/json' }));
  form.append('file', blob);
  const url = fileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart&fields=id,modifiedTime`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime';
  const method = fileId ? 'PATCH' : 'POST';
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const result = await res.json();
  if (!res.ok) {
    const msg = result?.error?.message || res.statusText;
    console.error(`Drive: write failed for "${filename}":`, res.status, msg);
    throw new Error(`Drive write failed for ${filename}: ${msg}`);
  }
  if (result.id) fileIds[key] = result.id;
  if (result.modifiedTime) fileMeta[key] = { modifiedTime: result.modifiedTime };
  return result;
}

// Public driveWrite: queued (never overlaps another write to the same key)
// and retried with backoff on transient failures (network blips, 429s, etc).
// Throws (does not silently return null) if all retries are exhausted, so
// the UI can show the save actually failed instead of pretending it worked.
async function googleWrite(token, key, data, opts = {}) {
  return enqueue(key, async () => {
    const maxAttempts = 3;
    let lastErr;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await writeOnce(token, key, data, opts);
      } catch (e) {
        lastErr = e;
        // Conflicts aren't transient — retrying the SAME write will just
        // conflict again. Surface immediately so the caller can merge.
        if (e instanceof DriveConflictError) throw e;
        if (attempt < maxAttempts) await sleep(500 * Math.pow(3, attempt - 1)); // 500ms, 1.5s
      }
    }
    throw lastErr;
  });
}

// ── Binary read/write ─────────────────────────────────────────────────────
// For files that must stay real binary formats (e.g. the OnCall Planning DS
// .xlsx workbook, read/written with exceljs to preserve styling/formatting)
// rather than being parsed/serialised as JSON. Mirrors driveRead/driveWrite's
// folder lookup, conflict detection, and retry-with-backoff behaviour —
// the only difference is the payload is raw bytes, not JSON.

async function googleReadBinary(token, key) {
  try {
    if (!folderId) folderId = await getOrCreateFolder(token);
    const filename = FILES[key];
    if (!filename) throw new Error('Unknown key: ' + key);
    let fileId = fileIds[key] || await getFileId(token, filename, folderId);
    if (!fileId) return null; // File doesn't exist yet
    fileIds[key] = fileId;
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&_t=${Date.now()}`,
      { headers: { Authorization: `Bearer ${token}`, 'Cache-Control': 'no-cache' } }
    );
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const meta = await getFileMeta(token, fileId).catch(() => null);
    if (meta?.modifiedTime) fileMeta[key] = { modifiedTime: meta.modifiedTime };
    return buf;
  } catch (e) {
    console.error('Drive binary read error:', e);
    return null;
  }
}

// Single retryable binary write attempt — same conflict-check logic as
// writeOnce, but uploads a Blob built from an ArrayBuffer instead of
// JSON.stringify'd text.
async function writeOnceBinary(token, key, arrayBuffer, {
  skipConflictCheck = false,
  mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} = {}) {
  if (!folderId) folderId = await getOrCreateFolder(token);
  const filename = FILES[key];
  if (!filename) throw new Error('Unknown key: ' + key);
  let fileId = fileIds[key] || await getFileId(token, filename, folderId);

  if (fileId && !skipConflictCheck && fileMeta[key]?.modifiedTime) {
    const liveMeta = await getFileMeta(token, fileId).catch(() => null);
    if (liveMeta?.modifiedTime && liveMeta.modifiedTime !== fileMeta[key].modifiedTime) {
      throw new DriveConflictError(key);
    }
  }

  const blob = new Blob([arrayBuffer], { type: mimeType });
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(
    fileId
      ? { name: filename }
      : { name: filename, parents: [folderId] }
  )], { type: 'application/json' }));
  form.append('file', blob);
  const url = fileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart&fields=id,modifiedTime`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime';
  const method = fileId ? 'PATCH' : 'POST';
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const result = await res.json();
  if (!res.ok) {
    const msg = result?.error?.message || res.statusText;
    console.error(`Drive: binary write failed for "${filename}":`, res.status, msg);
    throw new Error(`Drive binary write failed for ${filename}: ${msg}`);
  }
  if (result.id) fileIds[key] = result.id;
  if (result.modifiedTime) fileMeta[key] = { modifiedTime: result.modifiedTime };
  return result;
}

// Public driveWriteBinary: same queueing + retry-with-backoff guarantees as
// driveWrite, for binary payloads (ArrayBuffer/Uint8Array).
async function googleWriteBinary(token, key, arrayBuffer, opts = {}) {
  return enqueue(key, async () => {
    const maxAttempts = 3;
    let lastErr;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await writeOnceBinary(token, key, arrayBuffer, opts);
      } catch (e) {
        lastErr = e;
        if (e instanceof DriveConflictError) throw e;
        if (attempt < maxAttempts) await sleep(500 * Math.pow(3, attempt - 1));
      }
    }
    throw lastErr;
  });
}

// ── Load all data from Drive ─────────────────────────────────────────────────
// Before: sequential for-loop  → 24 files × ~300 ms = ~7 s
// After:  1 folder list (pre-warms all IDs) + Promise.all = ~1-2 s

async function googleLoadAll(token, defaults) {
  // Step 1 — ensure folder ID is resolved
  if (!folderId) folderId = await getOrCreateFolder(token);

  // Step 2 — one query fetches all file IDs and pre-warms the cache
  await bulkLoadFileIds(token, folderId);

  // Step 3 — fetch all file contents in parallel
  const keys    = Object.keys(FILES);
  const results = await Promise.all(
    keys.map(async (key) => {
      try {
        const fileId = fileIds[key];
        if (!fileId) return null; // file doesn't exist yet (first run)
        const res = await fetch(
          `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      }
    })
  );

  // Step 4 — assemble result, falling back to defaults for missing files
  const result = {};
  keys.forEach((key, i) => {
    result[key] = results[i] !== null ? results[i] : (defaults[key] ?? null);
  });
  return result;
}


// ═══════════════════════════════════════════════════════════════════════════
//  STORAGE LAYER — 3DEXPERIENCE (primary) + Google Drive (temporary backup)
// ═══════════════════════════════════════════════════════════════════════════
//  App.js keeps calling driveRead / driveWrite / loadAllFromDrive exactly as
//  before — nothing there has to change. Behaviour:
//
//   • Every save goes to BOTH places. Google Drive is still written first-class,
//     so a 3DEXPERIENCE problem can never lose data.
//   • Reads come from 3DEXPERIENCE; if a file isn't there yet (or 3DX is
//     unreachable) the Google copy is used, and copied across automatically.
//   • 'users' (logins/accounts) stays on Google Drive only, as requested.
//   • Live updates: subscribeToChanges() polls and tells the app when another
//     session has saved, so screens refresh without a reload.
//   • Until configureThreeDX() is called with a token this behaves EXACTLY like
//     the old Google-only version, so it is safe to deploy first.
// ═══════════════════════════════════════════════════════════════════════════

// ── Storage mode ───────────────────────────────────────────────────────────
//  'lite' (default): like 'folder', plus a cheap freshness check — one small
//     request asks Google only for each file's last-changed time. The full Google
//     copy is downloaded ONLY if it is newer than the folder's (i.e. the sync
//     client is behind). Protects against stale-copy overwrites at almost no cost.
//  'folder': the synced 3D Drive folder is the MAIN store. Reads come
//     from it; Google Drive is written in the background as a backup and is only
//     READ for files the folder doesn't have (and for logins).
//  'newest': extra-safe — every read also checks the Google backup and uses the
//     newer copy. Slower, but protects against the sync client being behind.
let STORAGE_MODE = 'lite';
try { const m = localStorage.getItem('cr_storage_mode'); STORAGE_MODE = (m === 'newest' || m === 'folder') ? m : 'lite'; } catch (_) {}
export const getStorageMode = () => STORAGE_MODE;
export function setStorageMode(m) { STORAGE_MODE = (m === 'newest' || m === 'folder') ? m : 'lite'; try { localStorage.setItem('cr_storage_mode', STORAGE_MODE); } catch (_) {} emitStatus(); }

// Keys that never leave Google Drive (user logins / accounts).
const GOOGLE_ONLY_KEYS = new Set(['users', 'incidentLog', ...(TK_ON_GOOGLE ? ['timekeeping'] : [])]);

// modifiedTime values produced by OUR OWN saves, so live-update polling can
// tell "someone else saved" from "that was me" and not re-apply our own data.
const ownWrites = {};   // key -> Set(modifiedTime)
function noteOwnWrite(key) {
  const set = (ownWrites[key] = ownWrites[key] || new Set());
  if (fileMeta[key]?.modifiedTime) set.add(fileMeta[key].modifiedTime);
  if (tdxMeta[key]?.modifiedTime)  set.add(tdxMeta[key].modifiedTime);
  if (set.size > 20) set.delete(set.values().next().value);
}

// List Google folder modified-times WITHOUT touching fileMeta (that map is the
// "version I last read" baseline used for conflict detection — polling must
// never advance it, or other people's changes would stop being detected).
async function googleListMeta(token) {
  if (!folderId) folderId = await getOrCreateFolder(token);
  const out = {}; let pageToken = null; const byName = {};
  do {
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(`'${folderId}' in parents and trashed=false`)}`
      + `&fields=nextPageToken,files(id,name,modifiedTime)&pageSize=100` + (pageToken ? `&pageToken=${pageToken}` : '');
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    (data.files || []).forEach(f => { byName[f.name] = f; });
    pageToken = data.nextPageToken || null;
  } while (pageToken);
  Object.entries(FILES).forEach(([key, name]) => { if (byName[name]) out[key] = byName[name].modifiedTime; });
  return out;
}

// ── 3DEXPERIENCE connection settings ────────────────────────────────────────
// !! The `endpoints` below are PLACEHOLDERS. I could not verify the 3DDrive
// !! REST addresses for your tenant. Run `testThreeDXConnection()` (see the
// !! bottom of this section) and, if it fails, replace ONLY these four
// !! functions with the paths your 3DEXPERIENCE admin / web-services docs give.
const THREEDX = {
  baseUrl:  'https://dsext001-eu1-215dsi0708-ifwe.3dexperience.3ds.com',
  tenant:   'DSEXT001',
  folderId: '13554360243800006B2748A0000E1F20',   // the CloudOps-Rota folder
  token:    null,                                   // set via configureThreeDX()
  endpoints: {
    // list every file in the folder → [{ id, name, modifiedTime }]
    list:    (c)        => `${c.baseUrl}/3ddrive/v1/folders/${c.folderId}/files`,
    // download file content
    download:(c, id)    => `${c.baseUrl}/3ddrive/v1/files/${id}/content`,
    // create a new file inside the folder
    create:  (c)        => `${c.baseUrl}/3ddrive/v1/folders/${c.folderId}/files`,
    // replace an existing file's content
    update:  (c, id)    => `${c.baseUrl}/3ddrive/v1/files/${id}/content`,
  },
};
const tdxIds  = {};   // key -> 3DX file id
const tdxMeta = {};   // key -> { modifiedTime }

export function configureThreeDX(opts = {}) {
  Object.assign(THREEDX, opts, { endpoints: { ...THREEDX.endpoints, ...(opts.endpoints || {}) } });
  emitStatus();
}
export function setThreeDXToken(token) { THREEDX.token = token || null; emitStatus(); }
// ── Local synced folder (File System Access API) ────────────────────────────
// The manager picks a folder that the 3D Drive desktop sync client keeps in step
// with the shared 3DEXPERIENCE folder. The app reads/writes plain .json files in
// it; the sync client does the uploading / distributing to other engineers.
// Needs Chrome or Edge (Firefox / Safari don't support folder access).
const LOCAL = { dir: null, name: '', permission: 'none' };   // permission: none | ready | needs-permission
export const supportsSyncFolder = () => typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('cloudops-storage', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('handles');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idbPut(k, v) { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction('handles', 'readwrite'); t.objectStore('handles').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); }); }
async function idbGet(k)    { const db = await idb(); return new Promise((res, rej) => { const q = db.transaction('handles').objectStore('handles').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => rej(q.error); }); }
async function idbDel(k)    { const db = await idb(); return new Promise((res) => { const t = db.transaction('handles', 'readwrite'); t.objectStore('handles').delete(k); t.oncomplete = res; }); }

// Pick the synced folder (must be called from a click). Remembered on this computer.
export async function pickSyncFolder() {
  if (!supportsSyncFolder()) throw new Error('This browser cannot access folders. Use Chrome or Edge.');
  const h = await window.showDirectoryPicker({ id: 'cloudops-sync', mode: 'readwrite' });
  await idbPut('dir', h);
  LOCAL.dir = h; LOCAL.name = h.name; LOCAL.permission = 'ready';
  Object.keys(tdxIds).forEach(k => delete tdxIds[k]);
  emitStatus(); return h.name;
}
// Re-open the remembered folder. Browsers forget write permission between visits,
// so this may return 'needs-permission' until the user clicks (requestPermission: true).
export async function restoreSyncFolder({ requestPermission = false } = {}) {
  try {
    if (!supportsSyncFolder()) return 'unsupported';
    const h = LOCAL.dir || await idbGet('dir');
    if (!h) { LOCAL.permission = 'none'; emitStatus(); return 'none'; }
    let p = await h.queryPermission({ mode: 'readwrite' });
    if (p !== 'granted' && requestPermission) p = await h.requestPermission({ mode: 'readwrite' });
    if (p === 'granted') { LOCAL.dir = h; LOCAL.name = h.name; LOCAL.permission = 'ready'; }
    else { LOCAL.dir = null; LOCAL.name = h.name; LOCAL.permission = 'needs-permission'; }
    emitStatus(); return LOCAL.permission;
  } catch (e) { console.warn('restoreSyncFolder:', e); return 'none'; }
}
export async function disconnectSyncFolder() { await idbDel('dir').catch(() => {}); LOCAL.dir = null; LOCAL.name = ''; LOCAL.permission = 'none'; emitStatus(); }

const tdxEnabled = () => !!(LOCAL.dir || (THREEDX.token && THREEDX.folderId));
const usesTdx    = (key) => tdxEnabled() && !GOOGLE_ONLY_KEYS.has(key);

// ── Sync status (so the UI can show "saved to 3DX ✓ / Google ✓ / error") ────
const status = {
  threeDX: { enabled: false, lastOk: null, lastError: null, pending: 0, mode: 'none', folder: '', permission: 'none', conflicts: [] },
  google:  { lastOk: null, lastError: null },
};
const statusListeners = new Set();
function emitStatus() {
  status.threeDX.enabled = tdxEnabled();
  status.threeDX.mode = LOCAL.dir ? 'folder' : (THREEDX.token ? 'api' : 'none');
  status.threeDX.folder = LOCAL.name; status.threeDX.permission = LOCAL.permission;
  const snap = JSON.parse(JSON.stringify(status));
  statusListeners.forEach(fn => { try { fn(snap); } catch (_) {} });
}
export function getSyncStatus() { emitStatusSilent(); return JSON.parse(JSON.stringify(status)); }
function emitStatusSilent() {
  status.threeDX.enabled = tdxEnabled();
  status.threeDX.mode = LOCAL.dir ? 'folder' : (THREEDX.token ? 'api' : 'none');
  status.threeDX.folder = LOCAL.name; status.threeDX.permission = LOCAL.permission;
}
export function onSyncStatus(fn) { statusListeners.add(fn); return () => statusListeners.delete(fn); }

// ── 3DX low-level helpers ───────────────────────────────────────────────────
async function tdxFetch(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${THREEDX.token}`, ...(init.headers || {}) },
    credentials: 'include', // 3DPassport session cookie, if the tenant uses one
  });
  return res;
}
// Files the sync client creates when two people edit the same file at once,
// e.g. "toil (1).json", "toil-conflict-….json", "toil (conflicted copy).json".
function findConflicts(names) {
  const out = [];
  Object.entries(FILES).forEach(([key, fname]) => {
    const dot = fname.lastIndexOf('.'), base = fname.slice(0, dot), ext = fname.slice(dot);
    names.forEach(n => { if (n !== fname && n.startsWith(base) && n.endsWith(ext) && /conflict|\(\d+\)|copy|[-_ ]\d{4}/i.test(n.slice(base.length, -ext.length || undefined))) out.push(n); });
  });
  return out;
}
async function fsList() {
  const byName = {}, names = [];
  for await (const [name, h] of LOCAL.dir.entries()) {
    if (h.kind !== 'file') continue;
    names.push(name);
    const f = await h.getFile();
    byName[name] = { id: name, modifiedTime: String(f.lastModified) };
  }
  Object.entries(FILES).forEach(([key, filename]) => {
    const f = byName[filename];
    if (f) { tdxIds[key] = f.id; tdxMeta[key] = { modifiedTime: f.modifiedTime }; }
  });
  status.threeDX.conflicts = findConflicts(names);
  return byName;
}
async function fsRead(key, asBinary) {
  let fh;
  try { fh = await LOCAL.dir.getFileHandle(FILES[key]); } catch (e) { if (e.name === 'NotFoundError') return null; throw e; }
  const f = await fh.getFile();
  if (f.size === 0) return null;                                   // sync client still writing it
  tdxMeta[key] = { modifiedTime: String(f.lastModified) }; tdxIds[key] = FILES[key];
  if (asBinary) return f.arrayBuffer();
  try { return JSON.parse(await f.text()); }
  catch (_) { throw new Error(`${FILES[key]} is mid-sync or unreadable`); }   // caller falls back to Google
}
async function fsWrite(key, body) {
  const fh = await LOCAL.dir.getFileHandle(FILES[key], { create: true });
  const w = await fh.createWritable();            // writes to a temp copy, swapped in on close() = atomic
  await w.write(body); await w.close();
  const f = await fh.getFile();
  tdxIds[key] = FILES[key]; tdxMeta[key] = { modifiedTime: String(f.lastModified) };
  return {};
}
async function tdxList() {
  if (LOCAL.dir) return fsList();
  const res = await tdxFetch(THREEDX.endpoints.list(THREEDX));
  if (!res.ok) throw new Error(`3DX list failed (${res.status})`);
  const data = await res.json();
  const files = Array.isArray(data) ? data : (data.files || data.items || data.data || []);
  const byName = {};
  files.forEach(f => { byName[f.name || f.title] = { id: f.id, modifiedTime: f.modifiedTime || f.modified || f.lastModified }; });
  Object.entries(FILES).forEach(([key, filename]) => {
    const f = byName[filename];
    if (f) { tdxIds[key] = f.id; if (f.modifiedTime) tdxMeta[key] = { modifiedTime: f.modifiedTime }; }
  });
  return byName;
}
async function tdxReadRaw(key, asBinary) {
  if (LOCAL.dir) return fsRead(key, asBinary);
  if (!tdxIds[key]) await tdxList();
  const id = tdxIds[key];
  if (!id) return null;                                   // not there yet
  const res = await tdxFetch(THREEDX.endpoints.download(THREEDX, id) + `?_t=${Date.now()}`);
  if (!res.ok) throw new Error(`3DX read failed for ${FILES[key]} (${res.status})`);
  return asBinary ? res.arrayBuffer() : res.json();
}
async function tdxWriteRaw(key, body, mimeType) {
  if (LOCAL.dir) return fsWrite(key, body);
  if (!tdxIds[key]) await tdxList().catch(() => {});
  const id = tdxIds[key];
  const form = new FormData();
  form.append('file', new Blob([body], { type: mimeType }), FILES[key]);
  const res = id
    ? await tdxFetch(THREEDX.endpoints.update(THREEDX, id), { method: 'PUT', body: form })
    : await tdxFetch(THREEDX.endpoints.create(THREEDX),     { method: 'POST', body: form });
  if (!res.ok) throw new Error(`3DX write failed for ${FILES[key]} (${res.status})`);
  let out = {}; try { out = await res.json(); } catch (_) {}
  if (out.id) tdxIds[key] = out.id;
  tdxMeta[key] = { modifiedTime: out.modifiedTime || new Date().toISOString() };
  return out;
}

// ── Per-key 3DX write queue with automatic retry of failed writes ───────────
const tdxQueues = {};
function tdxWrite(key, body, mimeType) {
  status.threeDX.pending++; emitStatus();
  const prev = tdxQueues[key] || Promise.resolve();
  const run = prev.then(async () => {
    let last;
    for (let a = 1; a <= 3; a++) {
      try { return await tdxWriteRaw(key, body, mimeType); }
      catch (e) { last = e; if (a < 3) await sleep(500 * Math.pow(3, a - 1)); }
    }
    throw last;
  });
  tdxQueues[key] = run.catch(() => {});
  return run.then(
    r => { status.threeDX.pending--; status.threeDX.lastOk = Date.now(); status.threeDX.lastError = null; noteOwnWrite(key); emitStatus(); return r; },
    e => { status.threeDX.pending--; status.threeDX.lastError = `${FILES[key]}: ${e.message}`; emitStatus(); console.error('3DX write error:', e); throw e; }
  );
}

// Run the Google write; record result in status. Throws exactly as before.
async function googleTracked(fn) {
  try { const r = await fn(); status.google.lastOk = Date.now(); status.google.lastError = null; emitStatus(); return r; }
  catch (e) { status.google.lastError = e.message; emitStatus(); throw e; }
}

// ═══ Public API (same names/signatures App.js already uses) ═════════════════

// ── Incident log (Google) vs incident details (3D Drive folder) ──────────────────────────────────
// incidents.json (titles, notes, screenshots, customers) stays in the folder only. Google holds a
// small encrypted index: id, date, times, hours, engineer(s), status, daily/major flags. Without the
// folder, the app shows that index with the details locked.
const INC_LOG_FIELDS = ['id', 'date', 'startTime', 'endTime', 'hours', 'assigned_to', 'co_responders', 'status', 'isDaily', 'isMajor'];
export function incidentLogFrom(list) {
  return (Array.isArray(list) ? list : []).filter(i => i && !i._locked).map(i => {
    const o = {}; INC_LOG_FIELDS.forEach(f => { if (i[f] !== undefined && i[f] !== null && i[f] !== '') o[f] = i[f]; }); return o;
  });
}
let incLogJson = null, incLogChain = Promise.resolve();
function mirrorIncidentLog(token, list) {
  const log = incidentLogFrom(list); const json = JSON.stringify(log);
  if (json === incLogJson) return incLogChain;
  incLogChain = incLogChain.then(async () => {
    try { await googleTracked(async () => googleWrite(token, 'incidentLog', await encryptEnvelope(log), { skipConflictCheck: true })); incLogJson = json; }
    catch (e) { console.warn('incident log (Google) not updated:', e.message); }
  });
  return incLogChain;
}
function lockedIncidents(log) {
  return (Array.isArray(log) ? log : []).map(i => ({ ...i, title: '🔒 Details are on the 3D Drive', issueContent: '', _locked: true }));
}

export async function driveWrite(token, key, data, opts = {}) {
  const plainData = data;
  if (key === 'incidents' && Array.isArray(data) && data.some(i => i && i._locked)) throw new Error('Incident details are locked on this PC (3D Drive folder not connected) — nothing was saved.');
  if (key === 'timekeeping' && usesTdx(key)) { await tkWrite(data); noteOwnWrite(key); return {}; }   // tamper-resistant path
  if (ENCRYPTED_KEYS.has(key)) data = await encryptEnvelope(data);   // throws while locked — never writes plain text
  if (!usesTdx(key)) {
    if (!GOOGLE_FOR_DATA && !GOOGLE_ONLY_KEYS.has(key)) throw new Error('The 3D Drive folder is not connected — nothing was saved. Reconnect the folder and try again.');
    const r = await googleTracked(() => googleWrite(token, key, data, opts)); noteOwnWrite(key);
    if (key === 'timekeeping' && TK_ON_GOOGLE) tkMirrorAndCheck(token, plainData, true).catch(e => console.warn('timekeeping mirror:', e.message));
    return r;
  }
  const body = JSON.stringify(data, null, 2);
  if (FOLDER_ONLY_KEYS.has(key) || !GOOGLE_FOR_DATA) {            // no Google copy at all
    try { await tdxWrite(key, body, 'application/json'); }
    catch (e) { throw new Error(`Could not save to the 3D Drive folder (${e.message}). Check the folder connection.`); }
    noteOwnWrite(key);
    if (key === 'incidents') mirrorIncidentLog(token, plainData);
    return {};
  }
  // FOLDER IS THE MAIN STORE. The save counts as done when the folder write succeeds.
  // The Google copy is a background backup: it runs in parallel, is never allowed to
  // fail the save, and skips conflict checks (everyone's backup writes the same file;
  // last writer simply wins — the backup is not used for merging in folder mode).
  const backup = googleTracked(() => googleWrite(token, key, data, { ...opts, skipConflictCheck: true })).catch(e => { console.warn('Backup write failed:', e.message); return null; });
  let primaryErr = null;
  try { await tdxWrite(key, body, 'application/json'); } catch (e) { primaryErr = e; }
  const gRes = await backup;
  noteOwnWrite(key);
  if (primaryErr) {
    // Folder failed. (Whether the hidden backup took it is only logged to the console.)
    console.warn('Primary save failed; backup', gRes ? 'saved' : 'also failed'); throw new Error(`Could not save to the 3D Drive folder (${primaryErr.message}). Check the folder connection.`);
  }
  return gRes || {};
}

// Google last-changed times for all files — ONE small request, cached for a few
// seconds, and it never touches fileMeta (the conflict baseline).
const SKEW_MS = 2000;   // ignore sub-2s differences (clock skew between machines)
let gMetaCache = { at: 0, times: null };
async function googleFreshness(token) {
  if (gMetaCache.times && Date.now() - gMetaCache.at < 3000) return gMetaCache.times;
  try {
    const raw = await googleListMeta(token);
    const times = {}; Object.keys(raw).forEach(k => { times[k] = Date.parse(raw[k]) || 0; });
    gMetaCache = { at: Date.now(), times }; return times;
  } catch (_) { return {}; }                           // can't reach Google → trust the folder
}
const googleIsNewer = (times, key) => !!times[key] && times[key] > tdxTime(key) + SKEW_MS;

const tdxTime = (key) => Number(tdxMeta[key]?.modifiedTime) || Date.parse(tdxMeta[key]?.modifiedTime) || 0;
const googleTime = (key) => Date.parse(fileMeta[key]?.modifiedTime || '') || 0;

// Reads Google AND the synced folder and returns whichever copy is NEWER.
// The folder can lag behind (the sync client may not have delivered someone's
// latest save yet); reading only the folder would let a stale copy be merged
// and written back over newer data. If one side is behind it is brought up to date.
export async function driveRead(token, key) {
  const d = await decodeIfEnc(key, await driveReadRaw(token, key));
  if (key === 'timekeeping' && TK_ON_GOOGLE) tkMirrorAndCheck(token, d, false).catch(e => console.warn('timekeeping mirror:', e.message));
  return d;
}
async function driveReadRaw(token, key) {
  if (key === 'timekeeping' && TK_ON_GOOGLE) await tkMigrateToGoogleOnce(token);   // one-off: bring folder-era check-ins across
  if (key === 'timekeeping' && usesTdx(key)) return tkRead();                 // tamper-resistant path
  if (!usesTdx(key)) return (GOOGLE_FOR_DATA || GOOGLE_ONLY_KEYS.has(key)) ? googleRead(token, key) : null;
  if (!GOOGLE_FOR_DATA) return tdxReadRaw(key, false);                 // folder only
  if (STORAGE_MODE !== 'newest') {
    // Main store first; Google is only consulted if the folder has no usable copy —
    // or (lite mode) if Google's copy is clearly newer than the folder's.
    try {
      const l = await tdxReadRaw(key, false);
      if (l !== null && l !== undefined) {
        if (STORAGE_MODE === 'lite' && !FOLDER_ONLY_KEYS.has(key) && googleIsNewer(await googleFreshness(token), key)) {
          const g = await googleRead(token, key);
          if (g !== null) { tdxWrite(key, JSON.stringify(g, null, 2), 'application/json').catch(() => {}); return g; }
        }
        return l;
      }
    } catch (e) { status.threeDX.lastError = e.message; emitStatus(); }
    const g = await googleRead(token, key);
    if (g !== null) tdxWrite(key, JSON.stringify(g, null, 2), 'application/json').catch(() => {});   // seed the folder
    return g;
  }
  // 'newest' mode — compare both, take the newer, bring the older one up to date.
  if (FOLDER_ONLY_KEYS.has(key)) { try { const l = await tdxReadRaw(key, false); if (l != null) return l; } catch (_) {} }
  const g = await googleRead(token, key);
  try {
    const l = await tdxReadRaw(key, false);
    if (l !== null && l !== undefined) {
      if (g === null || tdxTime(key) >= googleTime(key)) return l;
      tdxWrite(key, JSON.stringify(g, null, 2), 'application/json').catch(() => {});
      return g;
    }
  } catch (e) { status.threeDX.lastError = e.message; emitStatus(); }
  if (g !== null && !tdxIds[key]) tdxWrite(key, JSON.stringify(g, null, 2), 'application/json').catch(() => {});
  return g;
}

export async function driveWriteBinary(token, key, arrayBuffer, opts = {}) {
  if (!GOOGLE_FOR_DATA) {
    if (!usesTdx(key)) throw new Error('The 3D Drive folder is not connected — nothing was saved.');
    await tdxWrite(key, arrayBuffer, opts.mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); noteOwnWrite(key); return {};
  }
  if (!usesTdx(key)) { const r = await googleTracked(() => googleWriteBinary(token, key, arrayBuffer, opts)); noteOwnWrite(key); return r; }
  const mime = opts.mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const backup = googleTracked(() => googleWriteBinary(token, key, arrayBuffer, { ...opts, skipConflictCheck: true })).catch(e => { console.warn('Backup write failed:', e.message); return null; });
  let primaryErr = null;
  try { await tdxWrite(key, arrayBuffer, mime); } catch (e) { primaryErr = e; }
  const gRes = await backup;
  noteOwnWrite(key);
  if (primaryErr) console.warn('Primary save failed; backup', gRes ? 'saved' : 'also failed'); throw new Error(`Could not save to the 3D Drive folder (${primaryErr.message}). Check the folder connection.`);
  return gRes || {};
}

export async function driveReadBinary(token, key) {
  if (!GOOGLE_FOR_DATA) return usesTdx(key) ? tdxReadRaw(key, true) : null;
  if (!usesTdx(key)) return googleReadBinary(token, key);
  if (STORAGE_MODE === 'folder') {
    try { const b = await tdxReadRaw(key, true); if (b) return b; }
    catch (e) { status.threeDX.lastError = e.message; emitStatus(); }
    const g = await googleReadBinary(token, key);
    if (g) tdxWrite(key, g, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').catch(() => {});
    return g;
  }
  const g = await googleReadBinary(token, key);
  try {
    const b = await tdxReadRaw(key, true);
    if (b && (!g || tdxTime(key) >= googleTime(key))) return b;
    if (g && (!b || tdxTime(key) < googleTime(key))) tdxWrite(key, g, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').catch(() => {});
  } catch (e) { status.threeDX.lastError = e.message; emitStatus(); }
  return g;
}

// Fetch only the named keys from Google (used for logins + any file the folder lacks).
async function googleFetchKeys(token, keys) {
  if (!folderId) folderId = await getOrCreateFolder(token);
  await bulkLoadFileIds(token, folderId);
  const out = {};
  await Promise.all(keys.map(async key => {
    try {
      const id = fileIds[key]; if (!id) return;
      const res = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`, { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) out[key] = await res.json();
    } catch (_) {}
  }));
  return out;
}

export async function loadAllFromDrive(token, defaults) {
  const r = await loadAllRaw(token, defaults);
  if (TK_ON_GOOGLE) { /* timekeeping comes from Google and is decoded below */ }
  else if (tdxEnabled()) { try { r.timekeeping = await tkRead(); } catch (e) { console.warn('timekeeping load failed:', e.message); } }
  else if (isEnvelope(r.timekeeping)) r.timekeeping = defaults.timekeeping ?? {};
  for (const k of ENCRYPTED_KEYS) {
    try {
      const wasPlain = r[k] != null && !isEnvelope(r[k]) && typeof r[k] === 'object';
      const v = await decodeIfEnc(k, r[k]); r[k] = (v == null || isEnvelope(v)) ? (defaults[k] ?? null) : v;
      if (wasPlain && tdxEnabled()) driveWrite(token, k, r[k], { skipConflictCheck: true }).catch(() => {});   // one-off: encrypt the old plain-text file
    }
    catch (_) { r[k] = defaults[k] ?? null; }
  }
  if (tdxEnabled() && Array.isArray(r.incidents)) {
    mirrorIncidentLog(token, r.incidents);                                   // keep the Google index in step (also seeds it the first time)
  } else if (!tdxEnabled() && Array.isArray(r.incidentLog) && r.incidentLog.length) {
    r.incidents = lockedIncidents(r.incidentLog);                            // no folder: index only, details locked
  }
  return r;
}
async function loadAllRaw(token, defaults) {
  if (GOOGLE_FOR_DATA && (!tdxEnabled() || STORAGE_MODE === 'newest')) return loadCompare(token, defaults);

  // ── Folder is the main store ──
  const keys = Object.keys(FILES).filter(k => !LAZY_KEYS.has(k));
  const result = {};
  keys.forEach(k => { result[k] = defaults[k] ?? null; });
  let haveList = true;
  try { if (!tdxEnabled()) throw new Error('3D Drive folder not connected'); await tdxList(); } catch (e) { haveList = false; status.threeDX.lastError = e.message; emitStatus(); }

  const fromFolder = {};
  if (haveList) {
    await Promise.all(keys.filter(k => !GOOGLE_ONLY_KEYS.has(k) && k !== 'oncallPlanning').map(async key => {
      try { if (tdxIds[key]) { const d = await tdxReadRaw(key, false); if (d !== null && d !== undefined) fromFolder[key] = d; } }
      catch (e) { status.threeDX.lastError = `${FILES[key]}: ${e.message}`; emitStatus(); }
    }));
  }
  // lite mode: drop folder copies that Google has a clearly NEWER version of.
  if (GOOGLE_FOR_DATA && STORAGE_MODE === 'lite' && haveList) {
    const times = await googleFreshness(token);
    Object.keys(fromFolder).forEach(k => { if (!FOLDER_ONLY_KEYS.has(k) && googleIsNewer(times, k)) delete fromFolder[k]; });
  }
  // Google only for: logins, and anything the folder doesn't have a usable (current) copy of.
  const need = keys.filter(k => k !== 'oncallPlanning' && (GOOGLE_ONLY_KEYS.has(k) || (GOOGLE_FOR_DATA && !(k in fromFolder))));
  const fromGoogle = await googleFetchKeys(token, need);
  keys.forEach(k => {
    if (k in fromFolder) result[k] = fromFolder[k];
    else if (k in fromGoogle) {
      result[k] = fromGoogle[k];
      if (!GOOGLE_ONLY_KEYS.has(k) && haveList) tdxWrite(k, JSON.stringify(fromGoogle[k], null, 2), 'application/json').catch(() => {});   // seed folder
    }
  });
  return result;
}

// Original compare-both load: used when no folder is connected, or in 'newest' mode.
async function loadCompare(token, defaults) {
  const google = await googleLoadAll(token, defaults);
  if (!tdxEnabled()) return google;
  try { await tdxList(); }
  catch (e) { status.threeDX.lastError = e.message; emitStatus(); return google; }
  const result = { ...google };
  await Promise.all(Object.keys(FILES).filter(k => !GOOGLE_ONLY_KEYS.has(k) && k !== 'oncallPlanning').map(async key => {
    try {
      const l = tdxIds[key] ? await tdxReadRaw(key, false) : null;
      const gHas = !!fileIds[key];
      if (l !== null && l !== undefined && (!gHas || tdxTime(key) >= googleTime(key))) { result[key] = l; return; }
      if (gHas) await tdxWrite(key, JSON.stringify(google[key], null, 2), 'application/json').catch(() => {});
    } catch (e) { status.threeDX.lastError = `${FILES[key]}: ${e.message}`; emitStatus(); }
  }));
  return result;
}

// ── One-off / repeatable copy: Google → 3DEXPERIENCE ────────────────────────
// Safe to run more than once. Call from a manager-only button:
//   await migrateGoogleToThreeDX(token, (done, total, key) => setMsg(`${done}/${total} ${key}`));
export async function migrateGoogleToThreeDX(token, onProgress) {
  if (!tdxEnabled()) throw new Error('3DEXPERIENCE is not configured / signed in yet.');
  if (!folderId) folderId = await getOrCreateFolder(token);
  await bulkLoadFileIds(token, folderId);
  await tdxList().catch(() => {});
  const keys = Object.keys(FILES).filter(k => !GOOGLE_ONLY_KEYS.has(k));
  const report = { copied: [], skipped: [], failed: [] };
  let done = 0;
  for (const key of keys) {
    try {
      if (key === 'oncallPlanning') {
        const buf = await googleReadBinary(token, key);
        if (!buf) report.skipped.push(key);
        else { await tdxWrite(key, buf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); report.copied.push(key); }
      } else {
        let d = await googleRead(token, key);
        if (d === null) report.skipped.push(key);
        else {
          if (ENCRYPTED_KEYS.has(key) && !isEnvelope(d)) d = await encryptEnvelope(d);   // never copy plain text across
          await tdxWrite(key, JSON.stringify(d, null, 2), 'application/json'); report.copied.push(key);
        }
      }
    } catch (e) { report.failed.push({ key, error: e.message }); }
    onProgress?.(++done, keys.length, key);
  }
  return report;
}

// ── Live updates ─────────────────────────────────────────────────────────────
// Polls the file list (ONE request) every `intervalMs`; when a file's
// modifiedTime moves on and it wasn't our own save, re-reads it and calls
// onChange(key, newData). Returns an unsubscribe function.
//   useEffect(() => subscribeToChanges(token, {
//     keys: ['rota','holidays','toil','timekeeping'],
//     onChange: (key, data) => setters[key](data),
//   }), [token]);
export function subscribeToChanges(token, { keys, onChange, intervalMs } = {}) {
  let stopped = false, busy = false;
  const gLive = k => TK_ON_GOOGLE && k === 'timekeeping';                  // lives on Google, polled even with a folder connected
  const watch = (keys || Object.keys(FILES)).filter(k => !GOOGLE_ONLY_KEYS.has(k) || !tdxEnabled() || gLive(k));
  const seen = {};
  const tick = async () => {
    if (stopped || busy || document.hidden) return;
    busy = true;
    try {
      const useT = tdxEnabled();
      let times;
      if (useT) { await tdxList(); times = {}; Object.keys(tdxMeta).forEach(k => { times[k] = tdxMeta[k].modifiedTime; }); }
      else if (GOOGLE_FOR_DATA) times = await googleListMeta(token);
      else if (!(TK_ON_GOOGLE && token)) { busy = false; return; }
      else times = {};
      const gtimes = (GOOGLE_FOR_DATA && !useT) ? times : (TK_ON_GOOGLE && token ? await googleListMeta(token).catch(() => ({})) : {});
      for (const key of watch) {
        let mt = (useT && !GOOGLE_ONLY_KEYS.has(key)) ? times[key] : (useT ? undefined : times[key]);
        if (gLive(key) && TK_ID.isManager && !gMirroredOnce) { gMirroredOnce = true; driveRead(token, key).catch(() => {}); }   // first look: mirror to the folder
        if (gLive(key)) mt = gtimes[key];
        else if (key === 'timekeeping' && useT && LOCAL.dir) mt = await tkFingerprint().catch(() => mt);
        if (!mt) continue;
        if (seen[key] === undefined) { seen[key] = mt; continue; }       // first look = baseline
        if (mt === seen[key]) continue;
        seen[key] = mt;
        if (ownWrites[key]?.has(mt)) continue;                            // that was our own save
        if (status.threeDX.pending > 0) continue;                         // a save is still in flight
        const d = await driveRead(token, key);
        if (d !== null) onChange?.(key, d);
      }
    } catch (e) { console.warn('live-update poll failed:', e.message); }
    busy = false;
  };
  // Re-schedules itself so the speed adapts if a folder is connected later:
  // folder checks are local and cheap (5s); Google polling is a network call (15s).
  let timer = null;
  const loop = async () => { await tick(); if (!stopped) timer = setTimeout(loop, intervalMs || (TK_ON_GOOGLE ? 6000 : (LOCAL.dir ? 5000 : 15000))); };
  const vis = () => { if (!document.hidden) tick(); };
  document.addEventListener('visibilitychange', vis);
  loop();
  return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', vis); };
}


// ═══ Sync speed test ════════════════════════════════════════════════════════
// 1) measureSaveTimes(): how long one save takes to the synced folder and to Google.
// 2) Round trip across the 3D Drive sync, using two computers:
//      Computer B: setEchoResponder(true)   → replies to any ping it sees in the folder
//      Computer A: sendSyncPing(...)        → writes a ping, waits for B's reply
//    "Round trip" = A→3D Drive→B→3D Drive→A, timed on A's clock only (no clock-skew
//    error). One-way delivery ≈ round trip ÷ 2.
const PING = '_sync_ping.json', PONG = '_sync_pong.json';
async function fsWriteName(name, body) {
  const fh = await LOCAL.dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable(); await w.write(body); await w.close();
}
async function fsReadName(name) {
  try { const f = await (await LOCAL.dir.getFileHandle(name)).getFile(); if (!f.size) return null; return JSON.parse(await f.text()); }
  catch (_) { return null; }
}
const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export async function measureSaveTimes(token, runs = 3) {
  const out = { folderMs: [], googleMs: [], note: '' };
  const payload = { probe: true, pad: 'x'.repeat(20000) };   // ~20 KB, similar to a real data file
  if (LOCAL.dir) for (let i = 0; i < runs; i++) { const t = nowMs(); await fsWriteName('_sync_savetest.json', JSON.stringify(payload)); out.folderMs.push(Math.round(nowMs() - t)); }
  else out.note += 'No folder connected. ';
  FILES.__synctest = '_synctest.json';
  try { for (let i = 0; i < runs; i++) { const t = nowMs(); await googleWrite(token, '__synctest', payload, { skipConflictCheck: true }); out.googleMs.push(Math.round(nowMs() - t)); } }
  catch (e) { out.note += 'Google write failed: ' + e.message; }
  delete FILES.__synctest; delete fileIds.__synctest; delete fileMeta.__synctest;
  const avg = a => a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null;
  out.folderAvg = avg(out.folderMs); out.googleAvg = avg(out.googleMs);
  return out;
}

let echoTimer = null, lastEchoed = null;
export function setEchoResponder(on, who = 'responder') {
  clearInterval(echoTimer); echoTimer = null;
  if (!on || !LOCAL.dir) return false;
  echoTimer = setInterval(async () => {
    const p = await fsReadName(PING);
    if (p && p.id && p.id !== lastEchoed) {
      lastEchoed = p.id;
      await fsWriteName(PONG, JSON.stringify({ id: p.id, from: who, repliedAt: Date.now() })).catch(() => {});
    }
  }, 1000);
  return true;
}
export const echoResponderOn = () => !!echoTimer;

export async function sendSyncPing(onTick, timeoutMs = 180000) {
  if (!LOCAL.dir) throw new Error('Connect the synced folder first.');
  const id = String(Math.random()).slice(2, 10);
  const t0 = nowMs();
  await fsWriteName(PING, JSON.stringify({ id, sentAt: Date.now() }));
  while (nowMs() - t0 < timeoutMs) {
    await sleep(1000);
    onTick?.(Math.round((nowMs() - t0) / 1000));
    const r = await fsReadName(PONG);
    if (r && r.id === id) { const rt = Math.round(nowMs() - t0); return { ok: true, roundTripSec: +(rt / 1000).toFixed(1), approxOneWaySec: +(rt / 2000).toFixed(1), repliedBy: r.from }; }
  }
  return { ok: false, timeoutSec: Math.round(timeoutMs / 1000) };
}


// ═══ File lifecycle test ════════════════════════════════════════════════════
// Creates a throw-away test file, then writes → reads back → edits → reads back →
// deletes → confirms it is gone, timing every step and reporting the exact error
// if one fails. Runs against the synced folder AND Google Drive. Never touches
// real data files (the test file is named _lifecycle_test_<random>.json).
export async function runFileLifecycleTest(token, onStep, opts = {}) {
  const results = [];
  const rec = async (target, step, fn) => {
    const t = nowMs(); let ok = true, detail = '';
    try { const r = await fn(); if (r === false) { ok = false; detail = 'check failed'; } else if (typeof r === 'string') detail = r; }
    catch (e) { ok = false; detail = `${e?.name || 'Error'}: ${e?.message || e}`; }
    const row = { target, step, ms: Math.round(nowMs() - t), ok, detail };
    results.push(row); onStep?.(row, results);
    return ok;
  };
  const id = Math.random().toString(36).slice(2, 8);
  const name = `_lifecycle_test_${id}.json`;
  const v1 = JSON.stringify({ stage: 'created', id, pad: 'x'.repeat(20000) });
  const v2 = JSON.stringify({ stage: 'edited',  id, pad: 'y'.repeat(20000) });

  // ── Synced folder ──
  if (LOCAL.dir) {
    const dir = LOCAL.dir; let fh;
    let go = await rec('Folder', 'Create file', async () => { fh = await dir.getFileHandle(name, { create: true }); });
    if (go) go = await rec('Folder', 'Write', async () => { const w = await fh.createWritable(); await w.write(v1); await w.close(); });
    if (go) go = await rec('Folder', 'Read back', async () => (await (await fh.getFile()).text()) === v1);
    if (go) go = await rec('Folder', 'Edit (overwrite)', async () => { const w = await fh.createWritable(); await w.write(v2); await w.close(); });
    if (go) go = await rec('Folder', 'Read back edit', async () => (await (await fh.getFile()).text()) === v2);
    // always try to clean up, even if an earlier step failed
    await rec('Folder', 'Delete', async () => { await dir.removeEntry(name); });
    await rec('Folder', 'Confirm deleted', async () => { try { await dir.getFileHandle(name); return false; } catch (e) { return e.name === 'NotFoundError'; } });
  } else {
    results.push({ target: 'Folder', step: 'Skipped', ms: 0, ok: false, detail: 'No folder connected' }); onStep?.(results[results.length - 1], results);
  }

  if (opts.folderOnly) return results;
  // ── Google Drive ──
  const H = { Authorization: `Bearer ${token}` };
  let gid = null;
  const upload = async (method, fileId, body) => {
    if (!folderId) folderId = await getOrCreateFolder(token);
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(fileId ? { name } : { name, parents: [folderId] })], { type: 'application/json' }));
    form.append('file', new Blob([body], { type: 'application/json' }));
    const url = fileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart&fields=id`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id';
    const res = await fetch(url, { method, headers: H, body: form });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j?.error?.message || res.statusText);
    return j.id;
  };
  const dl = async () => { const res = await fetch(`https://www.googleapis.com/drive/v3/files/${gid}?alt=media&_t=${Date.now()}`, { headers: H }); if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.text(); };
  let g = await rec('Google', 'Create + write', async () => { gid = await upload('POST', null, v1); return !!gid; });
  if (g) g = await rec('Google', 'Read back', async () => (await dl()) === v1);
  if (g) g = await rec('Google', 'Edit (overwrite)', async () => { await upload('PATCH', gid, v2); });
  if (g) g = await rec('Google', 'Read back edit', async () => (await dl()) === v2);
  if (gid) {
    await rec('Google', 'Delete', async () => { const res = await fetch(`https://www.googleapis.com/drive/v3/files/${gid}`, { method: 'DELETE', headers: H }); if (!res.ok && res.status !== 204) throw new Error(`HTTP ${res.status}`); });
    await rec('Google', 'Confirm deleted', async () => { const res = await fetch(`https://www.googleapis.com/drive/v3/files/${gid}?fields=id,trashed`, { headers: H }); if (res.status === 404) return true; const j = await res.json().catch(() => ({})); return !!j.trashed; });
  }
  return results;
}

// ── Diagnostic: run once from the browser console after signing in ──────────
//   import('./hooks/useGoogleDrive').then(m => m.testThreeDXConnection())
export async function testThreeDXConnection() {
  const out = { configured: tdxEnabled(), list: null, write: null, read: null, hint: '' };
  if (!out.configured) { out.hint = 'Not connected — choose the synced folder (or set a 3DX token) first.'; return out; }
  try {
    const files = await tdxList(); out.list = `OK (${Object.keys(files).length} files)`;
    const probe = { ok: true, at: new Date().toISOString() };
    FILES.__probe = '_connection_test.json';
    await tdxWriteRaw('__probe', JSON.stringify(probe), 'application/json'); out.write = 'OK';
    out.read = (await tdxReadRaw('__probe', false))?.ok ? 'OK' : 'FAILED';
    delete FILES.__probe;
  } catch (e) {
    delete FILES.__probe;
    out.error = e.message;
    out.hint = /Failed to fetch|NetworkError|CORS/i.test(e.message)
      ? 'Browser blocked the call (CORS). The 3DEXPERIENCE tenant admin must allow https://dsmeetul-cpu.github.io, or a small proxy is needed.'
      : /401|403/.test(e.message) ? 'Signed in, but token/permissions rejected — check the token type and folder permissions.'
      : /404/.test(e.message) ? 'Endpoint address is wrong — update THREEDX.endpoints.' : '';
  }
  console.table(out); return out;
}

// ── iCal export ──────────────────────────────────────────────────────────────

export function generateICalFeed(shifts, userName) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CloudOps Rota//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:CloudOps On-Call — ${userName}`,
    'X-WR-TIMEZONE:Europe/London',
  ];
  for (const [date, shift] of Object.entries(shifts)) {
    if (shift === 'off') continue;
    const label = shift === 'daily' ? 'Daily On-Call (9am–6pm)'
      : shift === 'evening' ? 'Weekday Evening On-Call (7pm–7am)'
      : 'Weekend On-Call (7pm–7am)';
    const d = date.replace(/-/g, '');
    const uid = `${d}-${shift}-${userName.replace(/\s/g, '')}@cloudops-rota`;
    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTART;VALUE=DATE:${d}`,
      `DTEND;VALUE=DATE:${d}`,
      `SUMMARY:${label}`,
      `DESCRIPTION:CloudOps Rota — ${userName}`,
      'END:VEVENT'
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

export function downloadIcal(icalContent, filename = 'cloudops-rota.ics') {
  const blob = new Blob([icalContent], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}


// ═══ Rota restore points & versions — one small file each, in <synced folder>/Rota_Files ═══
// Everything lives in a sub-folder of the 3D Drive folder the app is connected to
// (e.g. CRO_ROTA/Rota_Files). Newest ROTA_KEEP files are kept; older ones are deleted.
export const ROTA_DIR = 'Rota_Files';
export const ROTA_KEEP = 30;
async function rotaDir(create) {
  if (!LOCAL.dir) throw new Error('The 3D Drive folder is not connected.');
  try { return await LOCAL.dir.getDirectoryHandle(ROTA_DIR, { create }); }
  catch (e) { if (!create && e.name === 'NotFoundError') return null; throw e; }
}
const ROTA_NAME = /^rota_(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(\d{3})_(restore|version)_([A-Za-z0-9]*)\.json$/;
export async function listRotaFiles() {
  if (!LOCAL.dir) return [];
  const d = await rotaDir(false); if (!d) return [];
  const out = [];
  for await (const [name, h] of d.entries()) {
    if (h.kind !== 'file') continue;
    const m = name.match(ROTA_NAME); if (!m) continue;
    const f = await h.getFile(); if (!f.size) continue;        // sync client still writing it
    out.push({ name, size: f.size, kind: m[8], by: m[9], at: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${m[7]}Z` });
  }
  return out.sort((a, b) => b.name.localeCompare(a.name));      // newest first
}
export async function readRotaFile(name) {
  const d = await rotaDir(false); if (!d) throw new Error('Rota_Files folder not found.');
  const f = await (await d.getFileHandle(name)).getFile();
  return JSON.parse(await f.text());
}
export async function deleteRotaFile(name) {
  const d = await rotaDir(false); if (!d) return;
  await d.removeEntry(name);
}
// kind: 'restore' | 'version'. Skips (returns {skipped:true}) when the rota is identical to the
// newest saved file, unless force is set. Prunes to ROTA_KEEP afterwards.
export async function saveRotaFile({ kind, by, label, rota, force }) {
  const d = await rotaDir(true);
  const json = JSON.stringify(rota || {});
  if (json.length < 20) return { skipped: true, reason: 'empty' };      // never store an empty rota
  const existing = await listRotaFiles();
  if (!force && existing.length) {
    try { const newest = await readRotaFile(existing[0].name); if (JSON.stringify(newest.rota) === json) return { skipped: true, reason: 'unchanged' }; } catch (_) {}
  }
  const t = new Date(), p = (n, w = 2) => String(n).padStart(w, '0');
  const stamp = `${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}-${p(t.getUTCHours())}${p(t.getUTCMinutes())}${p(t.getUTCSeconds())}${p(t.getUTCMilliseconds(), 3)}`;
  const name = `rota_${stamp}_${kind === 'restore' ? 'restore' : 'version'}_${String(by || '').replace(/[^A-Za-z0-9]/g, '')}.json`;
  const fh = await d.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(JSON.stringify({ format: 1, kind, label: label || '', by: by || '', at: t.toISOString(), rota }, null, 1));
  await w.close();
  let pruned = 0;
  const all = await listRotaFiles();
  for (const old of all.slice(ROTA_KEEP)) { try { await deleteRotaFile(old.name); pruned++; } catch (_) {} }
  return { name, pruned };
}


// ═══ Tamper-resistant Time Keeping ═══════════════════════════════════════════
// Engineers can only ADD check-in "events" to their own inbox folder; they never write the
// master file. Only the manager's app writes the master (Timekeeping_Secure/timekeeping.json):
// it "seals" the events into it, applying strict rules (an engineer can create an entry, add a
// check-out, or add/resubmit a late reason — nothing else; approvals and edits are manager-only).
//
//   CRO_ROTA/Timekeeping_Secure/            manager: edit   · engineers: VIEW only
//   CRO_ROTA/Timekeeping_Inbox/<USER ID>/   that engineer: edit · everyone else: view / none
//
// Folder permissions give identity (whose inbox a file is in); the rules give integrity.
const TK_SECURE = 'Timekeeping_Secure', TK_INBOX = 'Timekeeping_Inbox';
const TK_MASTER = 'timekeeping.json', TK_SEAL = 'timekeeping_seal.json';
const TK_KEEP_MS = 14 * 24 * 3600 * 1000;      // sealed event files are deleted after 14 days
const TK_DELAY_MS = 15 * 60 * 1000;            // flag check-ins that reach the manager >15 min after their claimed time
let TK_ID = { userId: null, isManager: false };
export function setTimekeepingIdentity(userId, isManager) { TK_ID = { userId: userId || null, isManager: !!isManager }; }

const tkCache = new Map();                     // path|mtime|size -> decoded object
async function tkSub(parent, name, create) {
  try { return await parent.getDirectoryHandle(name, { create }); }
  catch (e) { if (!create && (e.name === 'NotFoundError' || e.name === 'NotAllowedError')) return null; throw e; }
}
async function tkReadFile(dir, name, label) {
  let f;
  try { f = await (await dir.getFileHandle(name)).getFile(); } catch (e) { if (e.name === 'NotFoundError') return null; throw e; }
  if (!f.size) return null;                                          // sync client still writing it
  const ck = `${label}/${name}|${f.lastModified}|${f.size}`;
  if (tkCache.has(ck)) return tkCache.get(ck);
  let obj; try { obj = JSON.parse(await f.text()); } catch (_) { return null; }
  if (isEnvelope(obj)) obj = await decryptEnvelope(obj);
  if (tkCache.size > 800) tkCache.clear();
  tkCache.set(ck, obj); return obj;
}
async function tkWriteFile(dir, name, obj) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable(); await w.write(JSON.stringify(await encryptEnvelope(obj))); await w.close();
}
let tkChain = Promise.resolve();
const tkSerial = fn => { const run = tkChain.then(fn, fn); tkChain = run.catch(() => {}); return run; };
const tkStable = o => JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v)) ? Object.keys(v).sort().reduce((a, x) => { a[x] = v[x]; return a; }, {}) : v);

const asArray = (uid, v) => Array.isArray(v) ? v
  : (v && typeof v === 'object') ? Object.entries(v).map(([date, e]) => ({ id: e.id || `ck-${uid}-${date}`, date, ...e })) : [];

// What an engineer's event may change on an entry that already exists.
function tkApply(m, e) {
  const FORCE = { confirmedByManager: false, confirmedAt: null, managerConfirmedNotification: false };
  if (!m) {
    const x = { ...e, ...FORCE };
    if ('lateReasonApproved' in x) x.lateReasonApproved = null;
    if ('lateReasonRejectedNote' in x) x.lateReasonRejectedNote = '';
    return x;
  }
  const r = { ...m };
  if (e.checkOut && !m.checkOut) { r.checkOut = e.checkOut; if (e.checkOutDevice) r.checkOutDevice = e.checkOutDevice; }
  if (m.lateReasonApproved !== true && typeof e.lateReason === 'string' && e.lateReason !== m.lateReason) {
    r.lateReason = e.lateReason; r.lateNotifiedManager = !!e.lateNotifiedManager;
    if (m.lateReasonApproved === false) { r.lateReasonApproved = null; r.lateReasonRejectedNote = ''; }
  }
  if (!m.confirmedByManager && typeof e.notes === 'string' && e.notes !== m.notes) r.notes = e.notes;
  return r;
}

// ── Google-led mode: mirror to the 3D Drive folder + tamper watch ────────────────────
// Manager's app only. Every time it reads or writes the Google file it (1) compares it with the
// last accepted copy and raises alerts for suspicious changes, then (2) saves the copy to
// Timekeeping_Secure/timekeeping.json (encrypted) and a daily backup.
let gLast = null, gMirrorJson = '', gMirroredOnce = false, gToken = null, gMgrName = '';
const G_FIELDS_LOCKED = ['date', 'checkIn', 'status'];
function tkDiffG(prev, next) {
  const out = [];
  const uids = new Set([...Object.keys(prev || {}), ...Object.keys(next || {})]);
  uids.forEach(uid => {
    const a = new Map(((prev && prev[uid]) || []).map(e => [e.id, e]));
    const b = new Map(((next && next[uid]) || []).map(e => [e.id, e]));
    a.forEach((old, id) => {
      const cur = b.get(id);
      const label = `${old.date || '?'} ${old.checkIn || ''}`.trim();
      if (!cur) { out.push({ uid, entryId: id, kind: 'removed', detail: `Entry ${label} was deleted` }); return; }
      G_FIELDS_LOCKED.forEach(f => { if ((old[f] ?? null) !== (cur[f] ?? null)) out.push({ uid, entryId: id, kind: 'edited', detail: `${label}: ${f} changed from "${old[f] ?? ''}" to "${cur[f] ?? ''}"` }); });
      if (old.checkOut && (old.checkOut !== cur.checkOut)) out.push({ uid, entryId: id, kind: 'edited', detail: `${label}: check-out changed from "${old.checkOut}" to "${cur.checkOut ?? ''}"` });
      if (!old.confirmedByManager && cur.confirmedByManager) out.push({ uid, entryId: id, kind: 'approval', detail: `${label}: marked as confirmed by the manager` });
      if (!old.lateReasonApproved && cur.lateReasonApproved) out.push({ uid, entryId: id, kind: 'approval', detail: `${label}: late reason marked as approved` });
    });
    b.forEach((cur, id) => {
      if (a.has(id)) return;
      if (cur.confirmedByManager || cur.lateReasonApproved) out.push({ uid, entryId: id, kind: 'approval', detail: `New entry ${cur.date || '?'} ${cur.checkIn || ''} arrived already approved` });
    });
  });
  return out;
}
async function tkLastModifier(token) {
  try {
    const id = fileIds.timekeeping || await getFileId(token, FILES.timekeeping, folderId);
    if (!id) return '';
    const r = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?fields=lastModifyingUser(displayName)`, { headers: { Authorization: `Bearer ${token}` } }).then(x => x.json());
    return (r && r.lastModifyingUser && r.lastModifyingUser.displayName) || '';
  } catch (_) { return ''; }
}
async function tkMirrorAndCheck(token, data, mine) {
  if (!TK_ON_GOOGLE || !TK_ID.isManager || !LOCAL.dir || !data || typeof data !== 'object' || isEnvelope(data)) return;
  gToken = token || gToken;
  return tkSerial(async () => {
    const secure = await tkSub(LOCAL.dir, TK_SECURE, true);
    if (gLast === null) gLast = (await tkReadFile(secure, TK_MASTER, 'secure').catch(() => null)) || null;
    if (mine) { if (!gMgrName) gMgrName = await tkLastModifier(token); }
    else if (gLast) {
      const hits = tkDiffG(gLast, data);
      if (hits.length) {
        const who = await tkLastModifier(token);
        if (!(who && gMgrName && who === gMgrName)) {          // the manager's own edits from another screen are fine
          const now = new Date().toISOString();
          const seal = (await tkReadFile(secure, TK_SEAL, 'secure').catch(() => null)) || { files: {}, flags: [] };
          seal.flags = [...(seal.flags || []), ...hits.map((h, i) => ({ id: `g|${Date.now()}|${i}|${h.entryId}`, uid: h.uid, entryId: h.entryId, kind: h.kind, detail: `${h.detail}${who ? ` — Google file last edited by ${who}` : ''}`, at: now }))].slice(-200);
          await tkWriteFile(secure, TK_SEAL, seal);
        }
      }
    }
    gLast = data;
    const json = tkStable(data);
    if (json !== gMirrorJson) {
      await tkWriteFile(secure, TK_MASTER, data);                 // the 3D Drive copy
      gMirrorJson = json;
      tkBackup(secure, data, false);
    }
  });
}
// Manager: put a Google-era backup back as the live Google file (and the mirror).
async function tkRestoreGoogle(name) {
  if (!gToken) throw new Error('Open the Time Keeping page first so the app is connected to Google, then try again.');
  return tkSerial(async () => {
    const secure = await tkSub(LOCAL.dir, TK_SECURE, true);
    const dir = await tkSub(secure, 'Backups', false); if (!dir) throw new Error('No backups folder.');
    const obj = await tkReadFile(dir, name, 'backup'); if (!obj || typeof obj !== 'object') throw new Error('That backup could not be read.');
    if (gLast) await tkBackup(secure, gLast, false);
    await googleWrite(gToken, 'timekeeping', await encryptEnvelope(obj), { skipConflictCheck: true });   // live poll refreshes every screen
    gLast = obj; gMirrorJson = '';
    return { users: Object.keys(obj).length };
  });
}

// ── One-off: bring check-ins recorded during the folder era across to Google ──────────
// Runs once, in the manager's browser, the first time Time Keeping is read after the switch.
// Merges the folder's sealed master (plus any unsealed inbox events) into the Google file by
// entry id; where both have an entry the folder copy wins (it holds the later approvals).
let tkMigrating = null;
function tkMigrateToGoogleOnce(token) {
  const FLAG = 'cro_tk_to_google_v1';
  try { if (localStorage.getItem(FLAG)) return Promise.resolve(); } catch (_) { return Promise.resolve(); }
  if (!TK_ID.isManager || !LOCAL.dir || !token) return Promise.resolve();
  if (tkMigrating) return tkMigrating;
  tkMigrating = (async () => {
    try {
      const secure = await tkSub(LOCAL.dir, TK_SECURE, false);
      let folderData = null;
      if (secure) folderData = await tkRead();
      if (folderData && Object.keys(folderData).length) {
        const g = await decodeIfEnc('timekeeping', await googleRead(token, 'timekeeping').catch(() => null));
        const merged = {};
        const uids = new Set([...Object.keys(g && typeof g === 'object' && !isEnvelope(g) ? g : {}), ...Object.keys(folderData)]);
        uids.forEach(u => {
          const byId = new Map();
          ((g && g[u]) || []).forEach(e => byId.set(e.id, e));
          (folderData[u] || []).forEach(e => byId.set(e.id, e));      // folder copy wins
          merged[u] = [...byId.values()];
        });
        // not marked as 'our own write' on purpose: the live-update poll then refreshes every open screen with the merged data
        await googleWrite(token, 'timekeeping', await encryptEnvelope(merged), { skipConflictCheck: true });
      }
      try { localStorage.setItem(FLAG, new Date().toISOString()); } catch (_) {}
    } catch (e) { console.warn('timekeeping migration to Google failed (will retry next load):', e.message); }
    finally { tkMigrating = null; }
  })();
  return tkMigrating;
}

// ── Tamper alarm + daily backups ────────────────────────────────────────────
// Every time the manager's app writes the master it records a SHA-256 fingerprint in the seal file.
// Readers compare; if the master no longer matches for 2+ minutes (to allow for sync lag), an alarm
// is raised. Known-good copies (only ever made from data the manager's app produced) are kept as
// daily backups in Timekeeping_Secure/Backups (newest TK_BACKUPS kept).
const TK_BACKUPS = 30, TK_MISMATCH_MS = 120000;
let tkIntegrity = { ok: true, detail: '' }, tkMismatchSince = 0, tkLastBackupAt = 0;
export const getTkIntegrity = () => ({ ...tkIntegrity });
async function tkSha(obj) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(tkStable(obj)));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}
async function tkCheckIntegrity(masterFromSecure, seal, secureExists) {
  if (!secureExists || !seal || !seal.masterHash) { tkMismatchSince = 0; tkIntegrity = { ok: true, detail: '' }; return; }
  let bad = '';
  if (masterFromSecure == null) bad = 'The Time Keeping master file is missing or unreadable.';
  else { const h = await tkSha(masterFromSecure); if (h !== seal.masterHash && h !== seal.prevHash) bad = 'The Time Keeping master file was changed outside the app.'; }
  if (!bad) { tkMismatchSince = 0; tkIntegrity = { ok: true, detail: '' }; return; }
  if (!tkMismatchSince) tkMismatchSince = Date.now();
  if (Date.now() - tkMismatchSince > TK_MISMATCH_MS) tkIntegrity = { ok: false, detail: bad };
}
async function tkBackup(secure, obj, force) {
  try {
    const dir = await tkSub(secure, 'Backups', true);
    const name = `tk_${new Date().toISOString().slice(0, 10).replace(/-/g, '')}.json`;
    let exists = true; try { await dir.getFileHandle(name); } catch (_) { exists = false; }
    if (exists && !force && Date.now() - tkLastBackupAt < 600000) return;
    await tkWriteFile(dir, name, obj); tkLastBackupAt = Date.now();
    const names = []; for await (const [n, h] of dir.entries()) { if (h.kind === 'file' && /^tk_\d{8}\.json$/.test(n)) names.push(n); }
    names.sort().reverse();
    for (const old of names.slice(TK_BACKUPS)) { try { await dir.removeEntry(old); } catch (_) {} }
  } catch (e) { console.warn('timekeeping backup failed:', e.message); }
}
export async function listTkBackups() {
  if (!LOCAL.dir) return [];
  const secure = await tkSub(LOCAL.dir, TK_SECURE, false); const dir = secure && await tkSub(secure, 'Backups', false);
  if (!dir) return [];
  const out = []; for await (const [n, h] of dir.entries()) { if (h.kind === 'file' && /^tk_\d{8}\.json$/.test(n)) out.push(n); }
  return out.sort().reverse().map(n => ({ name: n, date: `${n.slice(3, 7)}-${n.slice(7, 9)}-${n.slice(9, 11)}` }));
}
// Manager: put a backup back as the master. Event files from the last 14 days are re-applied on top.
export async function restoreTkBackup(name) {
  if (!LOCAL.dir || !TK_ID.isManager) throw new Error('Only the manager can restore a backup.');
  if (!/^tk_\d{8}\.json$/.test(name)) throw new Error('Bad backup name.');
  if (TK_ON_GOOGLE) return tkRestoreGoogle(name);
  return tkSerial(async () => {
    const secure = await tkSub(LOCAL.dir, TK_SECURE, true);
    const dir = await tkSub(secure, 'Backups', false); if (!dir) throw new Error('No backups folder.');
    const obj = await tkReadFile(dir, name, 'backup'); if (!obj || typeof obj !== 'object') throw new Error('That backup could not be read.');
    await tkBackup(secure, await tkReadFile(secure, TK_MASTER, 'secure').catch(() => null) || {}, false);
    await tkWriteFile(secure, TK_MASTER, obj);
    const seal = (await tkReadFile(secure, TK_SEAL, 'secure').catch(() => null)) || { files: {}, flags: [] };
    seal.prevHash = seal.masterHash || null; seal.masterHash = await tkSha(obj); seal.files = {};
    await tkWriteFile(secure, TK_SEAL, seal);
    tkMismatchSince = 0; tkIntegrity = { ok: true, detail: '' }; tkCache.clear(); tkLastViewIds = new Set(); tkLastViewEvents = new Set();
    return { users: Object.keys(obj).length };
  });
}

async function tkLoad() {
  if (!LOCAL.dir) throw new Error('3D Drive folder not connected');
  const secure = await tkSub(LOCAL.dir, TK_SECURE, false);
  let master = null, legacy = false, masterReadable = true;
  if (secure) { try { master = await tkReadFile(secure, TK_MASTER, 'secure'); } catch (_) { masterReadable = false; } }
  if (master == null && masterReadable) {
    try { const old = await tkReadFile(LOCAL.dir, TK_MASTER, 'root'); if (old) { master = old; legacy = true; } } catch (_) {}
  }
  let seal = null;
  if (secure) { try { seal = await tkReadFile(secure, TK_SEAL, 'secure'); } catch (_) {} }
  seal = seal && typeof seal === 'object' ? seal : {};
  seal.files = seal.files || {}; seal.flags = Array.isArray(seal.flags) ? seal.flags : [];
  try { await tkCheckIntegrity(legacy ? null : master, seal, !!secure && !legacy); } catch (_) {}
  const events = [];
  const inbox = await tkSub(LOCAL.dir, TK_INBOX, false);
  if (inbox) {
    for await (const [uid, h] of inbox.entries()) {
      if (h.kind !== 'directory') continue;
      try {
        for await (const [name, fh] of h.entries()) {
          if (fh.kind !== 'file' || !name.endsWith('.json')) continue;
          const key = `${uid}/${name}`;
          if (seal.files[key]) continue;                              // already sealed
          let ev = null; try { ev = await tkReadFile(h, name, 'inbox/' + uid); } catch (_) {}
          if (ev && ev.entry && ev.entry.id) events.push({ key, uid, name, at: ev.at || '', entry: ev.entry });
        }
      } catch (_) { /* a folder this person has no access to */ }
    }
  }
  events.sort((a, b) => (a.at || '').localeCompare(b.at || '') || a.key.localeCompare(b.key));
  return { master: master && typeof master === 'object' ? master : {}, legacy, masterReadable, seal, events, secure };
}
function tkBuildView(snap, flags) {
  const view = {}; Object.keys(snap.master).forEach(uid => { view[uid] = asArray(uid, snap.master[uid]).map(e => ({ ...e })); });
  const nowIso = new Date().toISOString();
  snap.events.forEach(ev => {
    const arr = (view[ev.uid] = view[ev.uid] || []);
    const i = arr.findIndex(x => x.id === ev.entry.id);
    const next = tkApply(i >= 0 ? arr[i] : null, ev.entry);
    if (i >= 0) {
      const changedLocked = ['checkIn', 'date', 'status'].filter(f => ev.entry[f] !== undefined && tkStable(ev.entry[f]) !== tkStable(arr[i][f]));
      if (changedLocked.length && flags) flags.push({ id: `${ev.key}|edit`, uid: ev.uid, entryId: ev.entry.id, kind: 'ignored-edit', detail: `Tried to change ${changedLocked.join(', ')} on an existing entry — ignored`, at: nowIso });
      arr[i] = next;
    } else {
      arr.push(next);
      const claimed = Date.parse(ev.at || ''); 
      if (flags && claimed && tkLastQuietAt && tkLastQuietAt - claimed > TK_DELAY_MS) flags.push({ id: `${ev.key}|delay`, uid: ev.uid, entryId: ev.entry.id, kind: 'delayed', detail: `Check-in claims ${ev.at}, but it was not in the folder when your app last checked ${Math.round((tkLastQuietAt - claimed) / 60000)} min after that time (offline, slow sync, or a wrong PC clock)`, at: nowIso });
    }
  });
  Object.keys(view).forEach(uid => view[uid].sort((a, b) => (b.date || '').localeCompare(a.date || '')));
  return view;
}

let tkLastSealAt = 0, tkLastViewIds = new Set(), tkLastViewEvents = new Set();
const idsOf = view => { const s = new Set(); Object.values(view).forEach(a => (a || []).forEach(e => e && s.add(e.id))); return s; };

// Everyone: master + any unsealed events. Manager: also seals them into the master (throttled).
async function tkRead() {
  return tkSerial(async () => {
    const snap = await tkLoad();
    const flags = [];
    const view = tkBuildView(snap, flags);
    if (TK_ID.isManager && LOCAL.dir) {
      const need = snap.events.length > 0 || snap.legacy || !snap.secure
        || Object.values(snap.seal.files).some(t => Date.parse(t) < Date.now() - TK_KEEP_MS);
      if (need && Date.now() - tkLastSealAt > 8000) {
        tkLastSealAt = Date.now();
        try { await tkSeal(snap, view, flags); } catch (e) { console.warn('timekeeping seal failed:', e.message); }
      }
    }
    tkLastViewIds = idsOf(view); tkLastViewEvents = new Set(snap.events.map(e => e.key));
    return view;
  });
}
async function tkSeal(snap, view, flags) {
  const secure = await tkSub(LOCAL.dir, TK_SECURE, true);
  if (snap.legacy || !snap.secure) {                                   // one-off move out of the shared root folder
    await tkWriteFile(secure, 'timekeeping_legacy_backup.json', snap.master);
  }
  await tkWriteFile(secure, TK_MASTER, view);
  snap.seal.prevHash = snap.seal.masterHash || null; snap.seal.masterHash = await tkSha(view);
  tkBackup(secure, view, false);
  const now = new Date().toISOString();
  snap.events.forEach(ev => { snap.seal.files[ev.key] = now; });
  const have = new Set(snap.seal.flags.map(f => f.id));
  flags.forEach(f => { if (!have.has(f.id)) snap.seal.flags.push(f); });
  snap.seal.flags = snap.seal.flags.slice(-300);
  // delete old sealed event files
  const inbox = await tkSub(LOCAL.dir, TK_INBOX, false);
  for (const [key, t] of Object.entries(snap.seal.files)) {
    if (Date.parse(t) >= Date.now() - TK_KEEP_MS) continue;
    const [uid, name] = key.split('/');
    try { const d = inbox && await tkSub(inbox, uid, false); if (d) await d.removeEntry(name); } catch (_) {}
    delete snap.seal.files[key];
  }
  await tkWriteFile(secure, TK_SEAL, snap.seal);
  if (snap.legacy) {                                                    // remove the engineer-writable copy once the secure one reads back
    try {
      const back = await tkReadFile(secure, TK_MASTER, 'secure');
      if (back && tkStable(back) === tkStable(view)) await LOCAL.dir.removeEntry(TK_MASTER);
    } catch (_) {}
  }
}

async function tkWrite(data) {
  if (!LOCAL.dir) throw new Error('The 3D Drive folder is not connected — nothing was saved.');
  return tkSerial(async () => {
    if (TK_ID.isManager) {
      const snap = await tkLoad();
      const secure = await tkSub(LOCAL.dir, TK_SECURE, true);
      const out = {};
      const uids = new Set([...Object.keys(data || {}), ...Object.keys(snap.master)]);
      uids.forEach(uid => {
        const mine = asArray(uid, (data || {})[uid]);
        const inData = new Set(mine.map(e => e.id));
        // keep master entries the manager's screen has never seen (they arrived after its last read)
        const unseen = asArray(uid, snap.master[uid]).filter(e => !inData.has(e.id) && !tkLastViewIds.has(e.id));
        out[uid] = [...mine, ...unseen].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      });
      await tkWriteFile(secure, TK_MASTER, out);
      snap.seal.prevHash = snap.seal.masterHash || null; snap.seal.masterHash = await tkSha(out);
      tkBackup(secure, out, false);
      // everything the manager could see is now part of the master: mark those events sealed
      const now = new Date().toISOString();
      snap.events.forEach(ev => { if (tkLastViewEvents.has(ev.key)) snap.seal.files[ev.key] = now; });
      await tkWriteFile(secure, TK_SEAL, snap.seal);
      return;
    }
    const uid = TK_ID.userId;
    if (!uid) throw new Error('Not signed in.');
    const own = asArray(uid, (data || {})[uid]);
    if (!own.length) return;
    const snap = await tkLoad();
    const view = tkBuildView(snap, null);
    const cur = new Map((view[uid] || []).map(e => [e.id, e]));
    const inbox = await tkSub(LOCAL.dir, TK_INBOX, false);
    const mine = inbox && await tkSub(inbox, uid, false);
    for (const e of own) {
      if (!e || !e.id) continue;
      const have = cur.get(e.id);
      const result = tkApply(have || null, e);
      if (have && tkStable(result) === tkStable(have)) continue;          // nothing the rules would accept
      const sig = tkStable(e);
      if (tkSent.has(sig)) continue;
      if (!mine) throw new Error('Your check-in folder does not exist yet — ask the manager to open the app once so it is created.');
      const name = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}.json`;
      await tkWriteFile(mine, name, { v: 1, at: new Date().toISOString(), entry: e });
      tkSent.add(sig);
    }
  });
}
const tkSent = new Set();

async function tkFingerprint() {
  const parts = [];
  const secure = await tkSub(LOCAL.dir, TK_SECURE, false);
  if (secure) { try { parts.push((await (await secure.getFileHandle(TK_MASTER)).getFile()).lastModified); } catch (_) {} }
  const inbox = await tkSub(LOCAL.dir, TK_INBOX, false);
  let n = 0, last = '';
  if (inbox) for await (const [, h] of inbox.entries()) {
    if (h.kind !== 'directory') continue;
    try { for await (const [name] of h.entries()) { n++; if (name > last) last = name; } } catch (_) {}
  }
  parts.push(n, last);
  const fp = parts.join('|');
  // Remember when the manager's app last LOOKED at the folder and saw nothing new, so a check-in
  // is only called "late" if it was already claimed >15 min before a look that did not find it.
  if (tkLastFp && fp !== tkLastFp) tkLastQuietAt = tkLookAt;
  tkLastFp = fp; tkLookAt = Date.now();
  return fp;
}
let tkLastFp = '', tkLookAt = 0, tkLastQuietAt = 0;

// Manager: create the folders (engineers can't create them under view-only parents).
export async function ensureTimekeepingFolders(userIds) {
  if (TK_ON_GOOGLE || !LOCAL.dir || !TK_ID.isManager) return;
  await tkSub(LOCAL.dir, TK_SECURE, true);
  const inbox = await tkSub(LOCAL.dir, TK_INBOX, true);
  for (const id of userIds || []) { if (/^[A-Za-z0-9_-]+$/.test(id || '')) await tkSub(inbox, id, true); }
}
export async function getTkFlags() {
  if (!LOCAL.dir || !TK_ID.isManager) return [];
  const secure = await tkSub(LOCAL.dir, TK_SECURE, false); if (!secure) return [];
  const seal = await tkReadFile(secure, TK_SEAL, 'secure'); return (seal && seal.flags) || [];
}
export async function clearTkFlags() {
  if (!LOCAL.dir || !TK_ID.isManager) return;
  const secure = await tkSub(LOCAL.dir, TK_SECURE, false); if (!secure) return;
  const seal = (await tkReadFile(secure, TK_SEAL, 'secure')) || { files: {}, flags: [] };
  seal.flags = []; await tkWriteFile(secure, TK_SEAL, seal);
}
