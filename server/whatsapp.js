import { makeWASocket, useMultiFileAuthState, DisconnectReason, makeCacheableSignalKeyStore, fetchLatestWaWebVersion, downloadMediaMessage, generateMessageIDV2 } from '@whiskeysockets/baileys';
import qrcode from 'qrcode';
import pino from 'pino';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { isRestrictionNotice } from './lib/waRules.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUTH_ROOT = process.env.WA_AUTH_DIR || path.join(__dirname, 'baileys_auth');
// Received photos, voice notes and files (see lib/waInbox.js), next to the sessions so they share the same volume
export const MEDIA_ROOT = process.env.WA_MEDIA_DIR || path.join(path.dirname(AUTH_ROOT), 'wa_media');

// projectId -> client state
const clients = new Map();
let statusListeners = [];
let messageListeners = [];
let eventListeners = [];

function ensureDir(p) {
  try { fs.mkdirSync(p, { recursive: true }); } catch {}
}

function getClientState(projectId) {
  if (!clients.has(projectId)) {
    const authDir = path.join(AUTH_ROOT, projectId);
    ensureDir(authDir);
    clients.set(projectId, {
      projectId,
      sock: null,
      sockReady: false,
      qrData: null,
      status: 'disconnected',
      restrictionReason: null,
      intentionalDisconnect: false,
      reconnectTimer: null,
      failures: 0,
      lastError: null,
      phone: null,
      authDir,
      outgoingSources: new Map(),
    });
  }
  return clients.get(projectId);
}

function notifyStatus(projectId) {
  const s = clients.get(projectId);
  if (!s) return;
  for (const fn of statusListeners) fn(projectId, s.status, s.qrData);
}

export function onStatusChange(fn) {
  statusListeners.push(fn);
  return () => { statusListeners = statusListeners.filter(f => f !== fn); };
}

export function getStatus(projectId) {
  const s = clients.get(projectId);
  if (!s) return { status: 'disconnected', qr: null, ready: false, restricted: false, restrictionReason: null };
  return {
    status: s.status,
    qr: s.qrData,
    ready: s.sockReady,
    restricted: s.status === 'restricted',
    restrictionReason: s.restrictionReason,
    lastError: s.lastError,
    phone: s.phone,
  };
}

// WhatsApp rejects (405 "Connection Failure") clients that announce an outdated WA Web version, and the version
// bundled with Baileys goes stale — so ask for the current one (cached 6 h, bundled default if the fetch fails).
let waVersion = null, waVersionAt = 0;
async function currentWaVersion() {
  if (waVersion && Date.now() - waVersionAt < 6 * 3600 * 1000) return waVersion;
  try {
    const { version } = await fetchLatestWaWebVersion();
    if (Array.isArray(version)) { waVersion = version; waVersionAt = Date.now(); }
  } catch {}
  return waVersion;
}

const MAX_UNLINKED_FAILURES = 3;

// ── Connection diagnostics ──────────────────────────────────────
// Baileys turns a server <stream:error> into "Stream Errored (<first child tag>)". "(ack)" means WhatsApp rejected an
// <ack> we sent, so on a stream error we print the error node, the last stanzas received and the last acks sent.
// Phone/LID digits are masked; no message content or keys are kept.
const RING = 12;
const maskJid = (v) => typeof v === 'string' ? v.replace(/\d{4,}/g, d => '…' + d.slice(-3)) : v;
function nodeSummary(node) {
  if (!node || typeof node !== 'object') return String(node);
  const attrs = Object.fromEntries(Object.entries(node.attrs || {}).map(([k, v]) => [k, maskJid(v)]));
  const kids = Array.isArray(node.content) ? node.content.map(c => c?.tag).filter(Boolean) : [];
  return `<${node.tag} ${JSON.stringify(attrs)}${kids.length ? ` children=${kids.join(',')}` : ''}>`;
}
function baileysLogger(diag) {
  const stream = {
    write(line) {
      let o;
      try { o = JSON.parse(line); } catch { return; }
      if (o.msg === 'sent ack') {
        diag.acks.push(`${new Date(o.time).toISOString()} ack for ${nodeSummary(o.recv)} → ${JSON.stringify(Object.fromEntries(Object.entries(o.sent || {}).map(([k, v]) => [k, maskJid(v)])))}`);
        if (diag.acks.length > RING) diag.acks.shift();
      }
    },
  };
  return pino({ level: 'debug' }, stream);
}
function dumpDiagnostics(projectId, diag, error) {
  console.log(`[wa:${projectId}] stream error node: ${nodeSummary(error?.data)}`);
  for (const r of diag.recv) console.log(`[wa:${projectId}]   recv ${r}`);
  for (const a of diag.acks.slice(-6)) console.log(`[wa:${projectId}]   sent ${a}`);
}

// Close codes (Baileys DisconnectReason): 401 logged out, 403 forbidden, 405 connection failure, 408 timed out / lost,
// 428 connection closed, 440 replaced by another session, 500 bad session / stream error, 503 unavailable, 515 restart
// required. Everything except 401 and 440 is transient: reconnect with backoff, keep the session files.
function reconnectDelay(statusCode, failures) {
  if (statusCode === DisconnectReason.restartRequired) return 1000; // normal after pairing / server-requested restart
  if (failures <= 1) return 2000;
  return Math.min(5000 * 2 ** (failures - 2), 5 * 60 * 1000); // 2 s, 5 s, 10 s, 20 s … up to 5 min
}

// Low-level events for lib/waGuard.js: open, close {intentional, linked, loggedOut, conflict, restricted, statusCode, reason}, logout,
// ack {id, status} for our own messages, incoming {phone, text} (1:1 chats only), message {msg, phone, lid, upsert,
// senderPhone} for every 1:1 message both ways, including ones sent from the phone.
export function onWaEvent(fn) {
  eventListeners.push(fn);
  return () => { eventListeners = eventListeners.filter(f => f !== fn); };
}

function emit(projectId, event) {
  for (const fn of eventListeners) {
    try { fn({ projectId, ...event }); } catch {}
  }
}

// Phone digits of the other side of a 1:1 chat (Baileys 7 may address chats by LID; the PN is in the alt fields).
function chatPhone(key) {
  for (const jid of [key?.remoteJid, key?.remoteJidAlt, key?.senderPn]) {
    if (typeof jid === 'string' && jid.endsWith('@s.whatsapp.net')) return jid.split('@')[0].split(':')[0];
  }
  return null;
}

// Who a 1:1 chat is with: phone and/or LID. null for groups, status updates and channels (not recorded).
async function chatAddress(s, key) {
  const jid = key?.remoteJid;
  if (typeof jid !== 'string' || !(jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'))) return null;
  let phone = chatPhone(key);
  const lid = jid.endsWith('@lid') ? jid.split('@')[0].split(':')[0] : null;
  if (!phone && lid) {
    try {
      const pn = await s.sock?.signalRepository?.lidMapping?.getPNForLID(jid);
      if (pn) phone = pn.split('@')[0].split(':')[0];
    } catch {}
  }
  return { phone, lid };
}

export function onMessage(fn) {
  messageListeners.push(fn);
  return () => { messageListeners = messageListeners.filter(f => f !== fn); };
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function parseSpintax(text) {
  return text.replace(/\{([^{}]*)\}/g, (match, group) => {
    const options = group.split('|');
    return options[Math.floor(Math.random() * options.length)];
  });
}

// Migrate legacy flat baileys_auth/ layout into baileys_auth/<projectId>/
export function migrateLegacyAuth(defaultProjectId) {
  if (!defaultProjectId) return;
  try {
    const legacyCreds = path.join(AUTH_ROOT, 'creds.json');
    if (!fs.existsSync(legacyCreds)) return;
    const dest = path.join(AUTH_ROOT, defaultProjectId);
    ensureDir(dest);
    const entries = fs.readdirSync(AUTH_ROOT);
    for (const name of entries) {
      const src = path.join(AUTH_ROOT, name);
      if (src === dest) continue;
      const stat = fs.statSync(src);
      if (stat.isFile()) {
        fs.renameSync(src, path.join(dest, name));
      }
    }
    console.log(`[wa] Migrated legacy auth into ${defaultProjectId}/`);
  } catch (err) {
    console.error('[wa] Legacy auth migration failed:', err.message);
  }
}

export function hasSession(projectId) {
  return fs.existsSync(path.join(AUTH_ROOT, projectId, 'creds.json'));
}

export async function initClient(projectId) {
  const s = getClientState(projectId);
  s.intentionalDisconnect = false;
  // One socket per number: a pending automatic reconnect must not open a second one later
  if (s.reconnectTimer) { clearTimeout(s.reconnectTimer); s.reconnectTimer = null; }
  if (s.sock) {
    const old = s.sock;
    s.sock = null; // detach first so its close event is ignored (no reconnect, no health event)
    try { old.end(null); } catch {}
  }
  s.sockReady = false;
  s.qrData = null;
  s.lastError = null;
  s.status = 'connecting';
  notifyStatus(projectId);

  // A Connect press or a timer can land while this awaited: only the newest call may open a socket
  const attempt = s.attempt = (s.attempt || 0) + 1;
  const { state, saveCreds } = await useMultiFileAuthState(s.authDir);
  const version = await currentWaVersion();
  if (attempt !== s.attempt) return;
  if (s.intentionalDisconnect) { s.status = 'disconnected'; notifyStatus(projectId); return; }

  const diag = { recv: [], acks: [] };
  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, undefined),
    },
    browser: ['Ubuntu', 'Chrome', '20.0.04'],
    printQRInTerminal: false,
    generateHighQualityLinkPreview: false,
    syncFullHistory: false,
    markOnlineOnConnect: false,
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: undefined,
    retryRequestDelayMs: 250,
    maxRetries: 4,
    logger: baileysLogger(diag),
  });
  s.sock = sock;

  // WhatsApp now delivers some contacts' statuses as a top-level <status> stanza. Baileys 7.0.0-rc13/rc14 has no handler
  // for it, so it is never acked and ~50 min later the server ends the session with "Stream Errored (ack)"
  // (<ack class="status" type="media">), then resends it after the reconnect: a drop every 50 min. A plain ack is what
  // WhatsApp Web sends (Baileys issue #2858, PR #2883). Remove once the installed Baileys handles CB:status itself.
  sock.ws.on('CB:status', (node) => {
    Promise.resolve()
      .then(() => sock.sendMessageAck(node))
      .then(() => console.log(`[wa:${projectId}] acked <status> stanza (${node.attrs?.type || 'no type'})`))
      .catch(err => console.error(`[wa:${projectId}] could not ack <status> stanza:`, err.message));
  });

  sock.ws.on('frame', (node) => {
    diag.recv.push(`${new Date().toISOString()} ${nodeSummary(node)}`);
    if (diag.recv.length > RING) diag.recv.shift();
  });

  sock.ev.on('connection.update', async (update) => {
    // Events from a socket that was already replaced must not touch the current one's state or schedule reconnects
    if (s.sock !== sock) return;
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      try {
        s.qrData = await qrcode.toDataURL(qr);
      } catch {
        s.qrData = 'data:image/png;base64,';
      }
      s.status = 'qr_ready';
      s.restrictionReason = null;
      notifyStatus(projectId);
      console.log(`[wa:${projectId}] QR code received — scan with your phone`);
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const errorMsg = lastDisconnect?.error?.message || '';
      console.log(`[wa:${projectId}] Connection closed. Status: ${statusCode}. Error: ${errorMsg}`);
      if (errorMsg.startsWith('Stream Errored')) dumpDiagnostics(projectId, diag, lastDisconnect?.error);

      s.sockReady = false;
      // Not linked yet (no QR scanned): failures here say nothing about the number's health
      const linked = !!state.creds?.me;

      if (linked && errorMsg.includes('restricted')) {
        s.status = 'restricted';
        s.restrictionReason = 'Your account on linked devices is restricted. This usually lasts 24-72 hours for new or flagged Business accounts. Wait for the restriction to lift, or use a regular WhatsApp account.';
        notifyStatus(projectId);
        emit(projectId, { type: 'close', intentional: s.intentionalDisconnect, restricted: true, reason: errorMsg || `status ${statusCode}` });
        console.log(`[wa:${projectId}] Account restricted — pausing all activity`);
        return;
      }

      s.status = 'disconnected';
      s.restrictionReason = null;
      const loggedOut = statusCode === DisconnectReason.loggedOut;
      const conflict = statusCode === DisconnectReason.connectionReplaced;
      if (loggedOut && !s.intentionalDisconnect) {
        s.lastError = 'WhatsApp logged this device out (removed from the phone, or WhatsApp restricted it). Check the phone, then press Connect and scan the QR again.';
        s.phone = null;
      }
      if (conflict && !s.intentionalDisconnect) {
        // Two clients on one session kick each other off forever: stop instead of fighting for it
        s.lastError = 'Another program opened this WhatsApp session (conflict). Make sure Pingo runs only once for this number, then press Connect.';
      }
      notifyStatus(projectId);
      emit(projectId, { type: 'close', intentional: s.intentionalDisconnect, linked, loggedOut, conflict, statusCode, reason: errorMsg || `status ${statusCode}` });

      if (statusCode === DisconnectReason.connectionFailure) waVersion = null; // 405: maybe an outdated WA Web version

      if (!loggedOut && !conflict && !s.intentionalDisconnect) {
        if (statusCode !== DisconnectReason.restartRequired) s.failures++;
        if (!linked && s.failures >= MAX_UNLINKED_FAILURES) {
          // Never got as far as a QR code: stop instead of retrying forever; the user can press Connect again.
          s.lastError = `Could not reach WhatsApp (${errorMsg || `status ${statusCode}`}). Press Connect to try again.`;
          s.failures = 0;
          waVersion = null;
          notifyStatus(projectId);
          console.log(`[wa:${projectId}] Gave up after ${MAX_UNLINKED_FAILURES} failed attempts without a session`);
          return;
        }
        const delay = reconnectDelay(statusCode, s.failures);
        if (s.reconnectTimer) clearTimeout(s.reconnectTimer);
        s.reconnectTimer = setTimeout(() => { s.reconnectTimer = null; initClient(projectId).catch(err => console.error(`[wa:${projectId}] reconnect failed:`, err.message)); }, delay);
      } else if (loggedOut) {
        console.log(`[wa:${projectId}] Logged out — clearing auth state`);
        try { fs.rmSync(s.authDir, { recursive: true, force: true }); } catch {}
        ensureDir(s.authDir);
        s.status = 'disconnected';
        notifyStatus(projectId);
      }
    }

    if (connection === 'open') {
      s.failures = 0;
      s.lastError = null;
      s.sockReady = true;
      s.qrData = null;
      s.restrictionReason = null;
      s.status = 'connected';
      s.phone = String(s.sock?.user?.id || state.creds?.me?.id || '').split(/[:@]/)[0] || null;
      notifyStatus(projectId);
      emit(projectId, { type: 'open', phone: s.phone });
      console.log(`[wa:${projectId}] Connected to WhatsApp`);
    }
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('messaging-history.set', async ({ messages }) => {
    // What WhatsApp hands over when a number is first linked: recent messages, recorded but not counted as unread
    for (const msg of messages || []) {
      const address = await chatAddress(s, msg.key);
      if (address) emit(projectId, { type: 'message', msg, upsert: 'history', senderPhone: s.phone, ...address });
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    for (const msg of messages) {
      const address = await chatAddress(s, msg.key);
      const source = msg.key?.fromMe ? s.outgoingSources.get(msg.key.id) : undefined;
      if (address) emit(projectId, { type: 'message', msg, upsert: type, senderPhone: s.phone, source, ...address });
      if (type !== 'notify' || msg.key.fromMe) continue;
      const body = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '';
      const from = msg.key.remoteJid;

      // Only WhatsApp's own system messages can signal a restriction — never a contact's reply
      if (isRestrictionNotice(from, body)) {
        console.log(`[wa:${projectId}] RESTRICTION notice from ${from}: ${body}`);
        s.status = 'restricted';
        s.restrictionReason = body;
        notifyStatus(projectId);
        emit(projectId, { type: 'restriction_notice', text: body });
      }

      for (const fn of messageListeners) fn({ projectId, from, body, msg });
      const phone = chatPhone(msg.key);
      if (phone) emit(projectId, { type: 'incoming', phone, text: body });
    }
  });

  sock.ev.on('chats.update', async chats => {
    for (const chat of chats) {
      if (chat.unreadCount !== 0 || typeof chat.id !== 'string' || s.sock !== sock) continue;
      const address = await chatAddress(s, { remoteJid: chat.id });
      if (address) emit(projectId, { type: 'chat_read', ...address });
    }
  });

  sock.ev.on('messages.update', (messages) => {
    for (const msg of messages) {
      if (msg.update.status) {
        const ack = msg.update.status;
        const id = msg.key?.id || 'unknown';
        console.log(`[wa:${projectId}] message_ack: ${msg.key?.remoteJid || 'unknown'} msgId: ${id} ack: ${ack}`);
        if (msg.key?.fromMe) emit(projectId, { type: 'ack', id: msg.key.id, status: ack });
      }
    }
  });

  console.log(`[wa:${projectId}] Initializing Baileys client...`);
}

function sendTracked(s, address, text, source) {
  const messageId = generateMessageIDV2(s.sock.user?.id);
  s.outgoingSources.set(messageId, source);
  setTimeout(() => s.outgoingSources.delete(messageId), 60_000).unref();
  return s.sock.sendMessage(address, { text }, { messageId });
}

export async function sendMessage(projectId, phone, text) {
  const s = getClientState(projectId);
  if (!s.sock || !s.sockReady) throw new Error('WhatsApp not connected');
  if (s.status === 'restricted') throw new Error('Account restricted: ' + (s.restrictionReason || 'Linked device restricted by WhatsApp'));
  const cleaned = phone.replace(/\D/g, '');
  const jid = cleaned + '@s.whatsapp.net';

  try { await s.sock.sendPresenceUpdate('available'); } catch {}
  await sleep(1000 + Math.random() * 2000);

  try { await s.sock.sendPresenceUpdate('composing', jid); } catch {}
  const typingDuration = Math.max(3000, text.length * 25);
  await sleep(typingDuration);

  const varied = parseSpintax(text);
  await sendTracked(s, jid, varied, 'broadcast');

  try { await s.sock.sendPresenceUpdate('paused', jid); } catch {}
  await sleep(2000 + Math.random() * 2000);

  try { await s.sock.sendPresenceUpdate('unavailable'); } catch {}
}

// `typingMsPerChar`: composing time per character (anti-ban limits); `spin: false` when the caller already expanded
// spintax (routes/jobs.js does, so the identical-text check sees the final text).
export async function sendHumanMessage(projectId, phone, text, { typingMsPerChar = 25, spin = true } = {}) {
  const s = getClientState(projectId);
  if (!s.sock || !s.sockReady) throw new Error('WhatsApp not connected');
  if (s.status === 'restricted') throw new Error('Account restricted: ' + (s.restrictionReason || 'Linked device restricted by WhatsApp'));
  const cleaned = phone.replace(/\D/g, '');
  const jid = cleaned + '@s.whatsapp.net';

  await sleep(2000 + Math.random() * 3000);

  try { await s.sock.sendPresenceUpdate('available'); } catch {}
  await sleep(1000 + Math.random() * 2000);

  try { await s.sock.sendPresenceUpdate('composing', jid); } catch {}
  const typingDuration = Math.min(25000, Math.max(2000, text.length * typingMsPerChar));
  await sleep(typingDuration);

  const varied = spin ? parseSpintax(text) : text;
  const sentMsg = await sendTracked(s, jid, varied, 'broadcast');
  const msgId = sentMsg?.key?.id || 'unknown';
  console.log(`[wa:${projectId}] Sent to ${jid}, msgId: ${msgId}`);

  try { await s.sock.sendPresenceUpdate('paused', jid); } catch {}
  await sleep(2000 + Math.random() * 3000);

  try { await s.sock.sendPresenceUpdate('unavailable'); } catch {}
  await sleep(1000 + Math.random() * 1500);

  return sentMsg;
}

// A person typing in the inbox: they already took their time, so only a short typing indicator. `address` is a full jid.
export async function sendChatText(projectId, address, text, { source = 'inbox', shouldSend } = {}) {
  const s = getClientState(projectId);
  if (!s.sock || !s.sockReady) throw new Error('WhatsApp not connected');
  if (s.status === 'restricted') throw new Error('Account restricted: ' + (s.restrictionReason || 'Linked device restricted by WhatsApp'));
  try { await s.sock.sendPresenceUpdate('composing', address); } catch {}
  await sleep(Math.min(4000, 800 + text.length * 15));
  try {
    if (shouldSend && !shouldSend()) return null;
    return await sendTracked(s, address, text, source);
  } finally {
    s.sock?.sendPresenceUpdate('paused', address).catch(() => {});
  }
}

export async function downloadMedia(projectId, msg) {
  const s = getClientState(projectId);
  return downloadMediaMessage(msg, 'buffer', {}, { logger: pino({ level: 'silent' }), reuploadRequest: s.sock?.updateMediaMessage });
}

export async function isOnWhatsApp(projectId, phone) {
  const s = getClientState(projectId);
  if (!s.sock || !s.sockReady) throw new Error('WhatsApp not connected');
  const [res] = await s.sock.onWhatsApp(phone.replace(/\D/g, '') + '@s.whatsapp.net');
  return !!res?.exists;
}

export async function checkPhones(projectId, phones) {
  const s = getClientState(projectId);
  if (!s.sock || !s.sockReady) throw new Error('WhatsApp not connected');
  const results = [];
  for (const phone of phones) {
    const cleaned = phone.replace(/\D/g, '');
    if (!cleaned || cleaned.length < 7) {
      results.push({ phone: cleaned, exists: false, error: 'Invalid number' });
      continue;
    }
    try {
      const [exists] = await s.sock.onWhatsApp(cleaned + '@s.whatsapp.net');
      results.push({ phone: cleaned, exists: exists || false, error: null });
    } catch (err) {
      results.push({ phone: cleaned, exists: false, error: err.message });
    }
  }
  return results;
}

export async function destroyClient(projectId) {
  const s = clients.get(projectId);
  if (!s) return;
  s.intentionalDisconnect = true;
  if (s.reconnectTimer) { clearTimeout(s.reconnectTimer); s.reconnectTimer = null; }
  if (s.sock) {
    try { s.sock.end(null); } catch {}
    s.sock = null;
    s.sockReady = false;
    s.status = 'disconnected';
    notifyStatus(projectId);
  }
}

export async function logoutClient(projectId) {
  const s = getClientState(projectId);
  s.intentionalDisconnect = true;
  if (s.reconnectTimer) { clearTimeout(s.reconnectTimer); s.reconnectTimer = null; }
  if (s.sock) {
    try { s.sock.logout(); } catch {}
    try { s.sock.end(null); } catch {}
    s.sock = null;
    s.sockReady = false;
  }
  s.qrData = null;
  s.phone = null;
  s.status = 'disconnected';
  notifyStatus(projectId);
  emit(projectId, { type: 'logout' });
  try { fs.rmSync(s.authDir, { recursive: true, force: true }); } catch {}
  ensureDir(s.authDir);
}

export async function destroyAllClients() {
  for (const projectId of Array.from(clients.keys())) {
    try { await destroyClient(projectId); } catch {}
  }
}

// Called when a project is deleted: close its socket and remove its session files.
export async function removeProjectAuth(projectId) {
  await destroyClient(projectId);
  clients.delete(projectId);
  try { fs.rmSync(path.join(AUTH_ROOT, projectId), { recursive: true, force: true }); } catch {}
}

export function formatPhoneForWA(phone) {
  return phone.replace(/\D/g, '');
}
