// WhatsApp anti-ban guard: applies lib/waRules.js to real data (migrations 013, 015). A workspace has one active number
// (wa_number); wa_numbers remembers each number ever linked, so relinking restores its warm-up, health and limits.
// routes/jobs.js asks gate() / contactCheck() before every send and calls recordSent() after; initWaGuard() wires
// connection, delivery-ack and incoming-message events from whatsapp.js into the health score and reply tracking.
import crypto from 'crypto';
import { getDB } from '../db.js';
import { onWaEvent } from '../whatsapp.js';
import {
  normalizeLimits, currentHealthScore, healthLevel, healthMultiplier, dailyNewChatLimit, warmupNewChatLimit,
  HEALTH_POINTS, HEALTH_DECAY_PER_HOUR, HARD_STOP_SCORE, HARD_STOP_MS, REDUCED_AFTER_STOP_MS, inSendingWindow, nextWindowStart,
  phoneTimezone, contactCadence, isOptOutReply, normalizeText, daysSince, isRestricted, isComplaintReply,
  RESTRICTION_MS, REWARM_MS, AUTO_PAUSE_MS, REPLY_WINDOW_MS, RESTRICTED_REPLIES_PER_HOUR, REWARM_LIMIT,
} from './waRules.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const digits = (p) => String(p || '').replace(/\D/g, '');
export const textHash = (t) => crypto.createHash('sha1').update(normalizeText(t)).digest('hex');

function startOfToday(now = Date.now()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// ── Settings ────────────────────────────────────────────────────

export function getLimits(projectId) {
  const row = getDB().prepare("SELECT value FROM settings WHERE project_id = ? AND key = 'wa_limits'").get(projectId);
  let stored = {};
  try { stored = JSON.parse(row?.value || '{}'); } catch {}
  return normalizeLimits(stored);
}

export function saveLimits(projectId, input) {
  const limits = normalizeLimits({ ...getLimits(projectId), ...input });
  getDB().prepare(`INSERT INTO settings (project_id, key, value) VALUES (?, 'wa_limits', ?)
    ON CONFLICT(project_id, key) DO UPDATE SET value = excluded.value`).run(projectId, JSON.stringify(limits));
  return limits;
}

function workspaceTimezone(projectId) {
  return getDB().prepare("SELECT value FROM settings WHERE project_id = ? AND key = 'timezone'").get(projectId)?.value || 'UTC';
}

// ── Number state & health ───────────────────────────────────────

export function getNumber(projectId) {
  const db = getDB();
  let n = db.prepare('SELECT * FROM wa_number WHERE project_id = ?').get(projectId);
  if (!n) {
    db.prepare('INSERT OR IGNORE INTO wa_number (project_id, health_at) VALUES (?, ?)').run(projectId, Date.now());
    n = db.prepare('SELECT * FROM wa_number WHERE project_id = ?').get(projectId);
  }
  return n;
}

export function addHealthEvent(projectId, type, detail = null, points = HEALTH_POINTS[type] || 0, now = Date.now()) {
  const db = getDB();
  const n = getNumber(projectId);
  const before = currentHealthScore(n, now);
  const score = Math.min(100, before + points);
  let { paused_until, reduced_until, alert } = n;
  if (score >= HARD_STOP_SCORE && !(paused_until > now)) {
    paused_until = now + HARD_STOP_MS;
    reduced_until = paused_until + REDUCED_AFTER_STOP_MS;
    alert = `Health score ${Math.round(score)} — sending stopped for 48 h, then resumes at half volume.`;
    db.prepare('INSERT INTO wa_events (project_id, type, points, detail, at, sender_phone) VALUES (?, ?, 0, ?, ?, ?)').run(projectId, 'hard_stop', alert, now, n.phone);
  } else if (score >= 60 && before < 60) {
    alert = `Health score ${Math.round(score)} — volume cut to 20 %. Check replies and delivery before sending more.`;
  }
  db.prepare('UPDATE wa_number SET health_score = ?, health_at = ?, paused_until = ?, reduced_until = ?, alert = ? WHERE project_id = ?')
    .run(score, now, paused_until, reduced_until, alert, projectId);
  db.prepare('INSERT INTO wa_events (project_id, type, points, detail, at, sender_phone) VALUES (?, ?, ?, ?, ?, ?)').run(projectId, type, points, detail, now, n.phone);
  return score;
}

const NUMBER_STATE = ['warmup_started_at', 'last_active_at', 'health_score', 'health_at', 'paused_until', 'reduced_until', 'alert', 'reply_check_at', 'delivery_check_at',
  'restricted_until', 'restricted_reason', 'rewarm_until', 'pause_reason'];

function saveNumberProfile(projectId, now) {
  const n = getNumber(projectId);
  if (!n.phone) return;
  getDB().prepare(`INSERT INTO wa_numbers (project_id, phone, ${NUMBER_STATE.join(', ')}, limits, first_linked_at, last_linked_at)
    VALUES (?, ?, ${NUMBER_STATE.map(() => '?').join(', ')}, ?, ?, ?)
    ON CONFLICT(project_id, phone) DO UPDATE SET ${NUMBER_STATE.map(c => `${c} = excluded.${c}`).join(', ')}, limits = excluded.limits`)
    .run(projectId, n.phone, ...NUMBER_STATE.map(c => n[c]), JSON.stringify(getLimits(projectId)), now, now);
}

// Called when WhatsApp opens: same number → nothing changes; a number seen before → its state comes back; a new one
// starts its warm-up. The first number after migration 015 adopts the workspace's existing state and history.
export function linkNumber(projectId, phone, now = Date.now()) {
  const db = getDB();
  const p = digits(phone);
  const n = getNumber(projectId);
  if (!p) {
    if (!n.warmup_started_at) setWarmupStart(projectId, now);
    return;
  }
  db.transaction(() => {
    if (!n.phone) {
      db.prepare('UPDATE wa_number SET phone = ?, warmup_started_at = COALESCE(warmup_started_at, ?) WHERE project_id = ?').run(p, now, projectId);
      db.prepare('UPDATE wa_sends SET sender_phone = ? WHERE project_id = ? AND sender_phone IS NULL').run(p, projectId);
      db.prepare('UPDATE wa_events SET sender_phone = ? WHERE project_id = ? AND sender_phone IS NULL').run(p, projectId);
    } else if (n.phone === p) {
      db.prepare('UPDATE wa_number SET warmup_started_at = COALESCE(warmup_started_at, ?) WHERE project_id = ?').run(now, projectId);
    } else {
      saveNumberProfile(projectId, now);
      const known = db.prepare('SELECT * FROM wa_numbers WHERE project_id = ? AND phone = ?').get(projectId, p);
      const state = known || { warmup_started_at: now, health_score: 0, health_at: now };
      db.prepare(`UPDATE wa_number SET phone = ?, ${NUMBER_STATE.map(c => `${c} = ?`).join(', ')} WHERE project_id = ?`)
        .run(p, ...NUMBER_STATE.map(c => state[c] ?? (c === 'health_score' ? 0 : null)), projectId);
      if (known?.limits) saveLimits(projectId, JSON.parse(known.limits));
      db.prepare('INSERT INTO wa_events (project_id, type, points, detail, at, sender_phone) VALUES (?, ?, 0, ?, ?, ?)')
        .run(projectId, 'number_linked', known ? `+${p} linked again: warm-up, health and limits restored` : `New number +${p}: warm-up starts now`, now, p);
    }
    saveNumberProfile(projectId, now);
    db.prepare('UPDATE wa_numbers SET last_linked_at = ? WHERE project_id = ? AND phone = ?').run(now, projectId, p);
  })();
}

// Every number linked in this workspace, with what it has sent.
export function listNumbers(projectId, now = Date.now()) {
  const db = getDB();
  const current = getNumber(projectId);
  const limits = getLimits(projectId);
  const stats = db.prepare(`SELECT COUNT(DISTINCT COALESCE(job_lead_id, id)) AS sent, COUNT(DISTINCT CASE WHEN new_chat = 1 THEN phone END) AS new_chats,
    COUNT(DISTINCT CASE WHEN delivered_at IS NOT NULL THEN COALESCE(job_lead_id, id) END) AS delivered,
    COUNT(DISTINCT CASE WHEN replied_at IS NOT NULL THEN phone END) AS replied, MAX(sent_at) AS last_sent_at
    FROM wa_sends WHERE project_id = ? AND sender_phone = ? AND legacy = 0`);
  return db.prepare('SELECT * FROM wa_numbers WHERE project_id = ? ORDER BY last_linked_at DESC').all(projectId).map(row => {
    const isCurrent = row.phone === current.phone;
    const n = isCurrent ? current : row;
    return {
      phone: row.phone, is_current: isCurrent,
      first_linked_at: row.first_linked_at, last_linked_at: row.last_linked_at, last_active_at: n.last_active_at,
      warmup_day: n.warmup_started_at ? daysSince(n.warmup_started_at, now) : null,
      health: Math.round(currentHealthScore(n, now)),
      paused_until: n.paused_until > now ? n.paused_until : null,
      new_chats_per_day: isCurrent ? limits.maxNewChatsPerDay : normalizeLimits(JSON.parse(row.limits || '{}')).maxNewChatsPerDay,
      ...stats.get(projectId, row.phone),
    };
  });
}

// Workspaces to reconnect after a restart: connected last time, and not disconnected by the user since. Saved sessions
// that were left disconnected stay that way, so old queued broadcasts don't start sending by surprise.
export function setAutoConnect(projectId, on) {
  getNumber(projectId);
  getDB().prepare('UPDATE wa_number SET auto_connect = ? WHERE project_id = ?').run(on ? 1 : 0, projectId);
}

export function autoConnectProjects() {
  return getDB().prepare('SELECT project_id FROM wa_number WHERE auto_connect = 1').all().map(r => r.project_id);
}

export function setWarmupStart(projectId, ts) {
  getNumber(projectId);
  getDB().prepare('UPDATE wa_number SET warmup_started_at = ? WHERE project_id = ?').run(ts, projectId);
}

export function dismissAlert(projectId) {
  getDB().prepare('UPDATE wa_number SET alert = NULL WHERE project_id = ?').run(projectId);
}

function markActive(projectId, now = Date.now()) {
  getNumber(projectId);
  getDB().prepare('UPDATE wa_number SET last_active_at = ? WHERE project_id = ?').run(now, projectId);
}

// ── Message log ─────────────────────────────────────────────────

export function isNewChat(projectId, phone) {
  return !getDB().prepare('SELECT 1 FROM wa_sends WHERE project_id = ? AND phone = ? LIMIT 1').get(projectId, digits(phone));
}

export function recordSent({ projectId, phone, leadId, jobId, jobLeadId, waMsgId, text, newChat, now = Date.now() }) {
  getDB().prepare(`INSERT INTO wa_sends (project_id, phone, lead_id, job_id, job_lead_id, wa_msg_id, text_hash, text, new_chat, sent_at, sender_phone)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(projectId, digits(phone), leadId || null, jobId || null, jobLeadId || null,
    waMsgId || null, textHash(text), text, newChat ? 1 : 0, now, getNumber(projectId).phone);
  markActive(projectId, now);
}

export function sameTextCount(projectId, text, now = Date.now()) {
  return getDB().prepare('SELECT COUNT(*) AS n FROM wa_sends WHERE project_id = ? AND text_hash = ? AND sent_at > ?')
    .get(projectId, textHash(text), now - 7 * DAY).n;
}

// Touch = one broadcast delivery to a contact (job_lead_id), however many message parts it had.
export function contactHistory(projectId, phone, now = Date.now()) {
  const db = getDB();
  const p = digits(phone);
  const lastReply = db.prepare('SELECT MAX(replied_at) AS t FROM wa_sends WHERE project_id = ? AND phone = ?').get(projectId, p).t || 0;
  const touchesToday = db.prepare(`SELECT COUNT(DISTINCT COALESCE(job_lead_id, id)) AS n FROM wa_sends
    WHERE project_id = ? AND phone = ? AND legacy = 0 AND sent_at >= ?`).get(projectId, p, startOfToday(now)).n;
  const un = db.prepare(`SELECT COUNT(DISTINCT COALESCE(job_lead_id, id)) AS n, MIN(sent_at) AS first FROM wa_sends
    WHERE project_id = ? AND phone = ? AND legacy = 0 AND sent_at > ? AND replied_at IS NULL`).get(projectId, p, lastReply);
  return { touchesToday, unanswered: un.n, firstUnansweredAt: un.first, lastReplyAt: lastReply || null };
}

function senderFilter(projectId) {
  const phone = getNumber(projectId).phone;
  return phone ? { sql: ' AND sender_phone = ?', args: [phone] } : { sql: '', args: [] };
}

export function counts(projectId, now = Date.now()) {
  const db = getDB();
  // Limits belong to the number: what another number sent today doesn't use up this one's allowance
  const { sql: mine, args } = senderFilter(projectId);
  const q = (sql, ...a) => db.prepare(sql).get(projectId, ...args, ...a);
  return {
    lastMinute: q(`SELECT COUNT(*) AS n FROM wa_sends WHERE project_id = ?${mine} AND legacy = 0 AND sent_at > ?`, now - MIN).n,
    lastHour: q(`SELECT COUNT(*) AS n FROM wa_sends WHERE project_id = ?${mine} AND legacy = 0 AND sent_at > ?`, now - HOUR).n,
    oldestInHour: q(`SELECT MIN(sent_at) AS t FROM wa_sends WHERE project_id = ?${mine} AND legacy = 0 AND sent_at > ?`, now - HOUR).t,
    oldestInMinute: q(`SELECT MIN(sent_at) AS t FROM wa_sends WHERE project_id = ?${mine} AND legacy = 0 AND sent_at > ?`, now - MIN).t,
    sentToday: q(`SELECT COUNT(*) AS n FROM wa_sends WHERE project_id = ?${mine} AND legacy = 0 AND sent_at >= ?`, startOfToday(now)).n,
    newChatsToday: q(`SELECT COUNT(DISTINCT phone) AS n FROM wa_sends WHERE project_id = ?${mine} AND legacy = 0 AND new_chat = 1
      AND sent_at >= ?`, startOfToday(now)).n,
    newChatsLastHour: q(`SELECT COUNT(DISTINCT phone) AS n FROM wa_sends WHERE project_id = ?${mine} AND legacy = 0 AND new_chat = 1 AND sent_at > ?`, now - HOUR).n,
    oldestNewChatInHour: q(`SELECT MIN(sent_at) AS t FROM wa_sends WHERE project_id = ?${mine} AND legacy = 0 AND new_chat = 1 AND sent_at > ?`, now - HOUR).t,
    lastNewChatAt: q(`SELECT MAX(sent_at) AS t FROM wa_sends WHERE project_id = ?${mine} AND legacy = 0 AND new_chat = 1`).t,
  };
}

// Reply rate covers up to 50 new chats after 24 h. First-message delivery uses a two-hour grace
// period for delayed receipts. Keep the dashboard sample separate from the fresh sample used for pauses.
function firstMessageDelivery(projectId, now, since = 0) {
  const { sql: mine, args } = senderFilter(projectId);
  const rows = getDB().prepare(`SELECT delivered_at FROM wa_sends WHERE project_id = ?${mine} AND legacy = 0 AND new_chat = 1
    AND sent_at > ? AND sent_at <= ? ORDER BY sent_at DESC LIMIT 30`).all(projectId, ...args, since, now - 2 * HOUR);
  return { sample: rows.length, rate: rows.length ? rows.filter(row => row.delivered_at).length / rows.length : null };
}

export function rates(projectId, now = Date.now()) {
  const db = getDB();
  const { sql: mine, args } = senderFilter(projectId);
  const chats = db.prepare(`SELECT phone, MAX(replied_at IS NOT NULL) AS replied FROM wa_sends
    WHERE project_id = ?${mine} AND legacy = 0 AND new_chat = 1 AND sent_at < ? GROUP BY phone ORDER BY MAX(sent_at) DESC LIMIT 50`)
    .all(projectId, ...args, now - DAY);
  const firsts = firstMessageDelivery(projectId, now);
  const msgs = db.prepare(`SELECT delivered_at FROM wa_sends WHERE project_id = ?${mine} AND legacy = 0 AND sent_at < ?
    ORDER BY sent_at DESC LIMIT 100`).all(projectId, ...args, now - 15 * MIN);
  const rate = (rows, key) => rows.length ? rows.filter(r => r[key]).length / rows.length : null;
  return {
    replySample: chats.length, replyRate: rate(chats, 'replied'),
    newChatDeliverySample: firsts.sample, newChatDeliveryRate: firsts.rate,
    deliverySample: msgs.length, deliveryRate: rate(msgs, 'delivered_at'),
  };
}

// Stops all outreach (first messages, follow-ups, broadcasts, sequences) for `ms`; replies to people who wrote in the
// last 24 h still work. Never shortens an existing pause.
export function pauseOutreach(projectId, reason, { ms = AUTO_PAUSE_MS, now = Date.now(), type = 'auto_pause' } = {}) {
  const n = getNumber(projectId);
  const until = Math.max(n.paused_until || 0, now + ms);
  getDB().prepare('UPDATE wa_number SET paused_until = ?, pause_reason = ?, alert = ? WHERE project_id = ?')
    .run(until, reason, `Outreach paused until ${new Date(until).toISOString().slice(0, 16).replace('T', ' ')} UTC: ${reason}`, projectId);
  getDB().prepare('INSERT INTO wa_events (project_id, type, points, detail, at, sender_phone) VALUES (?, ?, 0, ?, ?, ?)').run(projectId, type, reason, now, n.phone);
  return until;
}

// WhatsApp restricted or logged out the number: block all outreach for 24 h (or until the user clears it), then a week of
// at most REWARM_LIMIT new chats a day.
export function restrictNumber(projectId, reason, now = Date.now()) {
  const n = getNumber(projectId);
  const until = Math.max(n.restricted_until || 0, now + RESTRICTION_MS);
  getDB().prepare('UPDATE wa_number SET restricted_until = ?, restricted_reason = ?, rewarm_until = ?, alert = ? WHERE project_id = ?')
    .run(until, String(reason || 'Restricted by WhatsApp').slice(0, 300), until + REWARM_MS,
      `WhatsApp restricted this number (${reason}). All outreach is blocked for 24 h; you can still reply to people who wrote in the last 24 h.`, projectId);
  addHealthEvent(projectId, 'restricted', reason, undefined, now);
  return until;
}

// The user says the restriction is over (it is lifted on WhatsApp's side). The reduced week still applies.
export function clearRestriction(projectId, now = Date.now()) {
  const n = getNumber(projectId);
  getDB().prepare('UPDATE wa_number SET restricted_until = NULL, rewarm_until = MAX(COALESCE(rewarm_until, 0), ?), alert = NULL WHERE project_id = ?')
    .run(now + REWARM_MS, projectId);
  getDB().prepare("INSERT INTO wa_events (project_id, type, points, detail, at, sender_phone) VALUES (?, 'restriction_cleared', 0, ?, ?, ?)")
    .run(projectId, `Cleared by the user; at most ${REWARM_LIMIT} new chats a day for 7 days`, now, n.phone);
}

export function resumeOutreach(projectId, now = Date.now()) {
  const n = getNumber(projectId);
  getDB().prepare('UPDATE wa_number SET paused_until = NULL, pause_reason = NULL, alert = NULL WHERE project_id = ?').run(projectId);
  getDB().prepare("INSERT INTO wa_events (project_id, type, points, detail, at, sender_phone) VALUES (?, 'pause_cleared', 0, 'Resumed by the user', ?, ?)").run(projectId, now, n.phone);
}

// Pause for sustained low delivery at most once a day. Each pause needs a fresh sample.
export function checkRates(projectId, now = Date.now()) {
  const n = getNumber(projectId);
  if (n.delivery_check_at > now - DAY) return;
  const { sample, rate } = firstMessageDelivery(projectId, now, n.delivery_check_at ?? 0);
  if (sample < 20 || rate >= 0.75) return;

  const why = `${Math.round(rate * 100)}% of the last ${sample} first messages were delivered (under 75 %)`;
  addHealthEvent(projectId, 'low_delivery_rate', why, undefined, now);
  pauseOutreach(projectId, why, { now });
  getDB().prepare('UPDATE wa_number SET delivery_check_at = ? WHERE project_id = ?').run(now, projectId);
}

// ── Gates ───────────────────────────────────────────────────────

// Number-level gate for the next message: { ok: true } or { ok: false, waitMs, reason }.
export function gate(projectId, { phone, newChat, now = Date.now() }) {
  const limits = getLimits(projectId);
  const n = getNumber(projectId);
  if (clockLooksWrong(now)) return { ok: false, waitMs: MIN, code: 'clock', reason: 'The server clock is not set yet (it just restarted): waiting for it before sending' };
  if (isRestricted(n, now)) return { ok: false, waitMs: n.restricted_until - now, code: 'restricted', reason: `Number restricted by WhatsApp: ${n.restricted_reason || 'restricted'}` };
  if (n.paused_until > now) return { ok: false, waitMs: n.paused_until - now, code: 'paused', reason: `Outreach paused: ${n.pause_reason || 'health hard stop (48 h)'}` };

  const tz = phoneTimezone(phone, workspaceTimezone(projectId));
  if (!inSendingWindow(now, tz, limits)) {
    return { ok: false, waitMs: nextWindowStart(now, tz, limits) - now, reason: `Outside sending hours for the recipient (${tz})` };
  }
  const c = counts(projectId, now);
  if (c.lastMinute >= limits.maxMessagesPerMinute) {
    return { ok: false, waitMs: Math.max(5000, c.oldestInMinute + MIN - now + 1000), reason: `Per-minute limit (${limits.maxMessagesPerMinute})` };
  }
  if (c.lastHour >= limits.maxMessagesPerHour) {
    return { ok: false, waitMs: Math.max(30000, c.oldestInHour + HOUR - now + 1000), reason: `Hourly limit (${limits.maxMessagesPerHour})` };
  }
  if (newChat) {
    if (c.newChatsLastHour >= limits.maxNewChatsPerHour) {
      return { ok: false, waitMs: Math.max(60000, c.oldestNewChatInHour + HOUR - now + 1000), reason: `New chats per hour (${limits.maxNewChatsPerHour})` };
    }
    if (c.lastNewChatAt && now - c.lastNewChatAt < limits.newChatGapMinSec * 1000) {
      return { ok: false, waitMs: c.lastNewChatAt + limits.newChatGapMinSec * 1000 - now + 1000, reason: `At least ${Math.round(limits.newChatGapMinSec / 60)} min between first messages` };
    }
    const cap = dailyNewChatLimit(n, limits, now);
    if (c.newChatsToday >= cap) {
      const tomorrow = startOfToday(now) + DAY + 5 * MIN;
      const reason = cap === 0
        ? (limits.warmup && daysSince(n.warmup_started_at, now) < 1 ? 'Warm-up: no new chats in the first 24 h after connecting' : 'New chats paused by health score')
        : n.rewarm_until > now && cap <= REWARM_LIMIT ? `After a restriction: at most ${cap} new chats a day until ${new Date(n.rewarm_until).toISOString().slice(0, 10)} (${c.newChatsToday}/${cap})`
        : `Daily new-chat limit reached (${c.newChatsToday}/${cap})`;
      return { ok: false, waitMs: tomorrow - now, reason };
    }
  }
  return { ok: true, limits, tz };
}

// A person reading and typing an answer: 20–90 s before a reply goes out while the number is restricted or paused.
let REPLY_DELAY_MS = [20000, 90000];

// Whether this person wrote to us within `windowMs` (any of their chats, or a reply recorded on a send).
export function contactWroteRecently(projectId, { phone, leadId, now = Date.now(), windowMs = REPLY_WINDOW_MS }) {
  const db = getDB();
  const p = digits(phone);
  const since = now - windowMs;
  if (p && db.prepare('SELECT 1 FROM wa_sends WHERE project_id = ? AND phone = ? AND replied_at > ? LIMIT 1').get(projectId, p, since)) return true;
  return !!db.prepare(`SELECT 1 FROM wa_inbox_messages m JOIN wa_inbox_chats c ON c.id = m.chat_id AND c.project_id = m.project_id
    WHERE m.project_id = ? AND m.direction = 'in' AND m.at > ? AND (c.phone = ? OR (? IS NOT NULL AND c.lead_id = ?)) LIMIT 1`)
    .get(projectId, since, p || '-', leadId || null, leadId || null);
}

// Answering someone who wrote to us: sending hours and new-chat limits don't apply. While the number is restricted or
// paused, only people who wrote in the last 24 h can be answered, at most RESTRICTED_REPLIES_PER_HOUR an hour, after a
// human-like pause (delayMs). It still counts towards the number's totals (recordSent).
export function replyGate(projectId, { phone, leadId, now = Date.now() } = {}) {
  const limits = getLimits(projectId);
  const n = getNumber(projectId);
  const c = counts(projectId, now);
  if (c.lastMinute >= limits.maxMessagesPerMinute) return { ok: false, reason: `Too fast: limit is ${limits.maxMessagesPerMinute} messages a minute. Try again in a moment.` };
  const careful = isRestricted(n, now) || n.paused_until > now;
  if (!careful) return { ok: true, delayMs: 0 };
  const state = isRestricted(n, now) ? 'restricted by WhatsApp' : 'paused';
  if (!contactWroteRecently(projectId, { phone, leadId, now })) {
    return { ok: false, reason: `This number is ${state}: you can only answer people who wrote to you in the last 24 h.` };
  }
  if (c.lastHour >= RESTRICTED_REPLIES_PER_HOUR) return { ok: false, reason: `This number is ${state}: at most ${RESTRICTED_REPLIES_PER_HOUR} replies an hour. Try again later.` };
  return { ok: true, delayMs: Math.round(REPLY_DELAY_MS[0] + Math.random() * (REPLY_DELAY_MS[1] - REPLY_DELAY_MS[0])) };
}

// Contact-level rules: { ok: true, newChat } or { ok: false, reason } (the contact is skipped, not retried).
export function contactCheck(projectId, { leadId, phone, now = Date.now() }) {
  const db = getDB();
  const limits = getLimits(projectId);
  if (leadId) {
    const lead = db.prepare('SELECT do_not_contact FROM leads WHERE id = ? AND project_id = ?').get(leadId, projectId);
    if (lead?.do_not_contact) return { ok: false, code: 'dnc', reason: 'Do not contact (opted out)' };
  }
  const h = contactHistory(projectId, phone, now);
  // They wrote to us recently: answering is a conversation, not another cold touch
  if (contactWroteRecently(projectId, { phone, leadId, now })) return { ok: true, newChat: false, conversation: true };
  const cad = contactCadence(h, limits, now);
  if (!cad.ok) return cad;
  return { ok: true, newChat: isNewChat(projectId, phone) };
}

// ── Dashboard ───────────────────────────────────────────────────

export function healthStatus(projectId, now = Date.now()) {
  const limits = getLimits(projectId);
  const n = getNumber(projectId);
  const score = currentHealthScore(n, now);
  const lvl = healthLevel(score);
  const c = counts(projectId, now);
  const r = rates(projectId, now);
  const { sql: mine, args } = senderFilter(projectId);
  const events = getDB().prepare(`SELECT type, points, detail, at FROM wa_events WHERE project_id = ?${mine} ORDER BY at DESC LIMIT 20`).all(projectId, ...args);
  return {
    phone: n.phone || null,
    score: Math.round(score),
    level: isRestricted(n, now) ? 'restricted' : n.paused_until > now ? 'stopped' : lvl.level,
    multiplier: healthMultiplier(n, now),
    estimated_normal_at: score >= 30 || n.reduced_until > now
      ? Math.max(n.reduced_until || 0, now + Math.ceil(Math.max(0, score - 30) / HEALTH_DECAY_PER_HOUR * HOUR) + MIN)
      : null,
    paused_until: n.paused_until > now ? n.paused_until : null,
    pause_reason: n.paused_until > now ? n.pause_reason || 'Health hard stop' : null,
    restricted_until: isRestricted(n, now) ? n.restricted_until : null,
    restricted_reason: isRestricted(n, now) ? n.restricted_reason : null,
    rewarm_until: n.rewarm_until > now ? n.rewarm_until : null,
    reduced_until: n.reduced_until > now ? n.reduced_until : null,
    alert: n.alert || null,
    warmup: {
      enabled: limits.warmup,
      started_at: n.warmup_started_at,
      day: n.warmup_started_at ? daysSince(n.warmup_started_at, now) : null,
      base_limit: warmupNewChatLimit(n, limits, now),
    },
    last_active_at: n.last_active_at,
    today: { sent: c.sentToday, new_chats: c.newChatsToday, new_chat_limit: dailyNewChatLimit(n, limits, now) },
    last_hour: c.lastHour,
    hour_limit: limits.maxMessagesPerHour,
    new_chats_last_hour: c.newChatsLastHour, new_chat_hour_limit: limits.maxNewChatsPerHour,
    new_chat_delivery_rate: r.newChatDeliveryRate, new_chat_delivery_sample: r.newChatDeliverySample,
    reply_rate: r.replyRate, reply_sample: r.replySample,
    delivery_rate: r.deliveryRate, delivery_sample: r.deliverySample,
    window: { open_now_workspace_tz: inSendingWindow(now, workspaceTimezone(projectId), limits), start: limits.windowStartHour, end: limits.windowEndHour },
    events,
  };
}

// ── WhatsApp events ─────────────────────────────────────────────

function onIncoming(projectId, phone, text, now = Date.now()) {
  const db = getDB();
  const p = digits(phone);
  if (!p) return;
  markActive(projectId, now);
  db.prepare('UPDATE wa_sends SET replied_at = ? WHERE project_id = ? AND phone = ? AND replied_at IS NULL').run(now, projectId, p);
  const privateChat = db.prepare('SELECT 1 FROM wa_inbox_chats WHERE project_id = ? AND phone = ? AND hidden = 1').get(projectId, p);
  const complaint = isComplaintReply(text);
  if (complaint) pauseOutreach(projectId, privateChat ? 'A hidden WhatsApp chat reported a complaint' : `+${p} complained: "${String(text).slice(0, 60)}"`, { now, type: 'complaint' });
  if (!complaint && !isOptOutReply(text)) return;
  const ids = new Set(db.prepare('SELECT DISTINCT lead_id FROM wa_sends WHERE project_id = ? AND phone = ? AND lead_id IS NOT NULL').all(projectId, p).map(r => r.lead_id));
  if (!ids.size) return;
  const upd = db.prepare('UPDATE leads SET do_not_contact = 1, updated_at = ? WHERE id = ? AND project_id = ?');
  for (const id of ids) upd.run(now, id, projectId);
  db.prepare('INSERT INTO wa_events (project_id, type, points, detail, at) VALUES (?, ?, 0, ?, ?)')
    .run(projectId, 'opt_out', privateChat ? 'A hidden WhatsApp chat opted out' : `${p} replied "${String(text).slice(0, 40)}" → do not contact`, now);
}

// ── Disconnects ─────────────────────────────────────────────────
// WhatsApp Web sockets drop routinely (server stream resets, 515 restart required, 428, network blips) and reconnect
// on their own within seconds; that says nothing about the number's standing. Only real failures add health points:
// a logout, a session conflict (440), a reconnect that doesn't succeed within RECONNECT_GRACE_MS (counted once per
// outage, not once per retry), or a connection that keeps flapping (UNSTABLE_RECONNECTS recovered drops in an hour).
let RECONNECT_GRACE_MS = 2 * MIN;
const UNSTABLE_RECONNECTS = 6;
const pending = new Map(); // projectId -> { since, reason, timer }

function clearPending(projectId) {
  const p = pending.get(projectId);
  if (p?.timer) clearTimeout(p.timer);
  pending.delete(projectId);
}

function countDisconnect(projectId, detail, now = Date.now()) {
  addHealthEvent(projectId, 'disconnect', detail, undefined, now);
  const recent = getDB().prepare("SELECT COUNT(*) AS n FROM wa_events WHERE project_id = ? AND type = 'disconnect' AND at > ? AND at <= ?")
    .get(projectId, now - HOUR, now).n;
  if (recent >= 3) getDB().prepare('UPDATE wa_number SET alert = ? WHERE project_id = ?').run(`${recent} disconnects in the last hour.`, projectId);
}

// Failures on this machine's side (no network, DNS down, clock not set after a reboot) say nothing about the number:
// they are logged once per outage with 0 points instead of adding health points every retry.
const LOCAL_FAILURE = /EAI_AGAIN|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|certificate is not yet valid|certificate has expired|getaddrinfo/i;
export const isLocalFailure = (reason) => LOCAL_FAILURE.test(String(reason || ''));
// A device without a battery-backed clock boots at 1970/1980 until NTP syncs. Nothing is recorded with such a time:
// "in the last hour" would then cover every event ever saved.
const CLOCK_FLOOR = Date.UTC(2025, 0, 1);
export const clockLooksWrong = (now = Date.now()) => now < CLOCK_FLOOR;

function onUnexpectedClose(e) {
  if (clockLooksWrong()) return;
  if (e.loggedOut || e.statusCode === 403) {
    // WhatsApp ending the session itself is how restrictions and bans show up: stop all outreach
    clearPending(e.projectId);
    if (e.loggedOut) setAutoConnect(e.projectId, false);
    restrictNumber(e.projectId, e.loggedOut ? `logged out by WhatsApp (${e.reason || 'status 401'})` : `refused by WhatsApp (403: ${e.reason || 'forbidden'})`);
    return countDisconnect(e.projectId, `${e.loggedOut ? 'Logged out' : 'Forbidden'}: ${e.reason || e.statusCode}`);
  }
  if (e.conflict) {
    clearPending(e.projectId);
    return countDisconnect(e.projectId, `Session replaced by another client (440 conflict): ${e.reason || ''}`.trim());
  }
  const p = pending.get(e.projectId);
  if (p) { // still the same outage: retries don't add points, but a WhatsApp-side reason replaces a local one
    if (p.local && !isLocalFailure(e.reason)) { p.local = false; p.reason = e.reason || p.reason; }
    return;
  }
  const since = Date.now();
  const entry = { since, reason: e.reason || 'Disconnected', local: isLocalFailure(e.reason), counted: false, timer: null };
  entry.timer = setTimeout(() => {
    entry.timer = null;
    entry.counted = true; // the outage stays pending (and is not counted again) until the socket opens
    try {
      if (clockLooksWrong()) return;
      const detail = `${entry.reason} — not reconnected within ${Math.round(RECONNECT_GRACE_MS / 1000)} s`;
      if (entry.local) addHealthEvent(e.projectId, 'offline', `${detail} (this server is offline; not counted)`, 0);
      else countDisconnect(e.projectId, detail);
    } catch (err) { console.error('[wa-guard]', err.message); }
  }, RECONNECT_GRACE_MS);
  entry.timer.unref?.();
  pending.set(e.projectId, entry);
}

function onReconnected(projectId, now = Date.now()) {
  const p = pending.get(projectId);
  if (!p) return;
  clearPending(projectId);
  if (clockLooksWrong(now)) return;
  // A long outage was already logged when the grace period ran out; a local one isn't a drop of the number
  if (p.counted || p.local) return;
  const db = getDB();
  const n = getNumber(projectId);
  db.prepare('INSERT INTO wa_events (project_id, type, points, detail, at, sender_phone) VALUES (?, ?, 0, ?, ?, ?)')
    .run(projectId, 'reconnected', `${p.reason} — reconnected after ${Math.max(1, Math.round((now - p.since) / 1000))} s (not counted)`, now, n.phone);
  const recovered = db.prepare("SELECT COUNT(*) AS n FROM wa_events WHERE project_id = ? AND type = 'reconnected' AND at > ?").get(projectId, now - HOUR).n;
  const flagged = db.prepare("SELECT 1 FROM wa_events WHERE project_id = ? AND type = 'disconnect' AND detail LIKE 'Connection unstable%' AND at > ?").get(projectId, now - HOUR);
  if (recovered >= UNSTABLE_RECONNECTS && !flagged) countDisconnect(projectId, `Connection unstable: ${recovered} drops in the last hour`, now);
}

let initialised = false;
export function initWaGuard() {
  if (initialised) return;
  initialised = true;
  onWaEvent(onEvent);
}

function onEvent(e) {
    try {
      const db = getDB();
      if (e.type === 'open') {
        linkNumber(e.projectId, e.phone);
        setAutoConnect(e.projectId, true);
        onReconnected(e.projectId);
      } else if (e.type === 'logout') {
        clearPending(e.projectId);
        setAutoConnect(e.projectId, false);
      } else if (e.type === 'close' && e.intentional) {
        clearPending(e.projectId); // the user disconnected or the server is shutting down
      } else if (e.type === 'close' && e.linked === false) {
        // Connection attempts before a number is linked don't count against its health
      } else if (e.type === 'close' && e.restricted) {
        restrictNumber(e.projectId, e.reason || 'restricted');
      } else if (e.type === 'restriction_notice') {
        restrictNumber(e.projectId, `notice from WhatsApp: ${String(e.text || '').slice(0, 120)}`);
      } else if (e.type === 'close' && !e.intentional) {
        onUnexpectedClose(e);
      } else if (e.type === 'ack' && e.id) {
        if (e.status >= 3) db.prepare('UPDATE wa_sends SET delivered_at = COALESCE(delivered_at, ?) WHERE wa_msg_id = ? AND project_id = ?').run(Date.now(), e.id, e.projectId);
        else if (e.status === 0) {
          const { sql: mine, args } = senderFilter(e.projectId);
          const firstMessage = db.prepare(`SELECT 1 FROM wa_sends WHERE project_id = ?${mine}
            AND wa_msg_id = ? AND legacy = 0 AND new_chat = 1 LIMIT 1`).get(e.projectId, ...args, e.id);
          if (firstMessage) addHealthEvent(e.projectId, 'send_failed', 'First message rejected (error ack)');
        }
      } else if (e.type === 'incoming') {
        onIncoming(e.projectId, e.phone, e.text);
      }
    } catch (err) {
      console.error('[wa-guard]', err.message);
    }
}

// For tests: run the incoming-message / connection-event paths without a socket.
export const _onIncoming = onIncoming;
export const _onEvent = onEvent;
export const _setReconnectGraceMs = (ms) => { RECONNECT_GRACE_MS = ms; };
export const _setReplyDelayMs = (range) => { REPLY_DELAY_MS = range; };
