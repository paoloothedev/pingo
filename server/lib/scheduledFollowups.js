// Scheduled follow-ups (migration 032): a follow-up set to go out on its own at a chosen time.
// - One open schedule per contact (status 'scheduled'). The text is fixed when it is scheduled.
// - Every minute the due ones go out one at a time through the inbox (sendInChat, source 'followup'), so every
//   anti-ban rule applies exactly like the Send button: reply rate limit, contact cadence (max unanswered touches,
//   follow-up days), number limits, the recipient's sending hours, auto-pause / restriction, opt-out.
// - A rule that says "not now" (hours, hourly limit, too early, offline…) moves it later and it is tried again;
//   a rule that says "never" (opted out, ignored too often, not on WhatsApp) skips it with the reason.
// - It is skipped when the contact wrote to us or was messaged after it was scheduled (the plan is out of date).
import crypto from 'crypto';
import { getDB, logAudit } from '../db.js';
import { addActivity } from './activities.js';
import { recordFollowup, getFollowupSettings } from './followups.js';
import { InboxError, sendInChat, openChatFor } from './waInbox.js';
import { getLimits, contactHistory, contactWroteRecently, digits } from './waGuard.js';
import { phoneTimezone, inSendingWindow, nextWindowStart } from './waRules.js';
import { normalizePhone, isValidPhone } from '../routes/leads.js';

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const nid = (p) => `${p}_${crypto.randomBytes(8).toString('hex')}`;
export const MAX_RETRY_DAYS = 7;          // still blocked a week after its time: give up
const SENDING_STALE_MS = 15 * MIN;        // 'sending' longer than this = the process died mid-send
const NEVER = new Set(['dnc', 'ignored', 'not_on_whatsapp']);
export const OPEN = ['scheduled', 'sending'];

const workspaceTz = (projectId) => getDB().prepare("SELECT value FROM settings WHERE project_id = ? AND key = 'timezone'").get(projectId)?.value || 'UTC';

function contactPhone(projectId, lead) {
  const cc = getDB().prepare("SELECT value FROM settings WHERE project_id = ? AND key = 'country_code'").get(projectId)?.value;
  const p = digits(normalizePhone(lead.phone, cc));
  return isValidPhone(p) ? p : null;
}

export function contactTimezone(projectId, lead) {
  return phoneTimezone(contactPhone(projectId, lead) || lead.phone, workspaceTz(projectId));
}

const shape = (r) => r && ({ ...r });

export function getOpen(projectId, leadId) {
  return shape(getDB().prepare("SELECT * FROM scheduled_followups WHERE project_id = ? AND lead_id = ? AND status IN ('scheduled','sending')").get(projectId, leadId));
}

export function listScheduled(projectId, { status = null, limit = 500 } = {}) {
  const db = getDB();
  const where = ['s.project_id = ?'];
  const args = [projectId];
  if (status === 'open') where.push("s.status IN ('scheduled','sending')");
  else if (status) { where.push('s.status = ?'); args.push(status); }
  return db.prepare(`SELECT s.*, l.name AS lead_name, l.phone AS lead_phone FROM scheduled_followups s
    JOIN leads l ON l.id = s.lead_id AND l.project_id = s.project_id
    WHERE ${where.join(' AND ')} ORDER BY CASE WHEN s.status IN ('scheduled','sending') THEN 0 ELSE 1 END, s.send_at LIMIT ?`)
    .all(...args, Math.min(Math.max(limit, 1), 1000))
    .map(r => ({ ...r, timezone: phoneTimezone(r.lead_phone, workspaceTz(projectId)) }));
}

// Why this contact can't be scheduled at all (null = fine)
function blocker(projectId, lead) {
  if (!lead) return 'Contact not found';
  if (lead.do_not_contact) return 'Do not contact (opted out)';
  if (lead.status !== 'active') return 'On the dead list';
  const { stages } = getFollowupSettings(projectId);
  if (stages.lost && lead.stage_id === stages.lost) return 'Lost';
  if (!contactPhone(projectId, lead)) return 'No valid phone number';
  return null;
}

// Schedule (or reschedule) one contact's follow-up. text defaults to the saved draft.
export function scheduleFollowup(projectId, leadId, { sendAt, text, accountId = null, now = Date.now() } = {}) {
  const db = getDB();
  const lead = db.prepare('SELECT * FROM leads WHERE id = ? AND project_id = ?').get(leadId, projectId);
  const why = blocker(projectId, lead);
  if (why) return { error: why, status: why === 'Contact not found' ? 404 : 409 };
  const body = String(text ?? lead.followup_message ?? '').trim();
  if (!body) return { error: 'Write the follow-up first', status: 400 };
  if (body.length > 4000) return { error: 'Too long: at most 4000 characters', status: 400 };
  const at = Number(sendAt);
  if (!Number.isFinite(at) || at <= 0) return { error: 'Pick a date and time', status: 400 };
  if (at < now - 5 * MIN) return { error: 'That time is in the past', status: 400 };
  if (at > now + 180 * DAY) return { error: 'At most 180 days ahead', status: 400 };
  const open = getOpen(projectId, leadId);
  if (open?.status === 'sending') return { error: 'It is being sent right now', status: 409 };
  let id;
  db.transaction(() => {
    if (open) {
      id = open.id;
      db.prepare("UPDATE scheduled_followups SET text = ?, send_at = ?, reason = NULL, attempts = 0, updated_at = ?, created_at = ? WHERE id = ? AND project_id = ?")
        .run(body, Math.round(at), now, now, id, projectId);
    } else {
      id = nid('sfu');
      db.prepare(`INSERT INTO scheduled_followups (id, project_id, lead_id, text, send_at, status, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'scheduled', ?, ?, ?)`).run(id, projectId, leadId, body, Math.round(at), accountId, now, now);
    }
    // The draft stays in sync with what will go out
    db.prepare('UPDATE leads SET followup_message = ?, updated_at = ? WHERE id = ? AND project_id = ?').run(body, now, leadId, projectId);
  })();
  logAudit(open ? 'followup_reschedule' : 'followup_schedule', 'lead', leadId, lead.name, { send_at: new Date(at).toISOString() }, projectId);
  return { item: shape(db.prepare('SELECT * FROM scheduled_followups WHERE id = ?').get(id)) };
}

export function cancelScheduled(projectId, id, { reason = 'cancelled', now = Date.now() } = {}) {
  const db = getDB();
  const row = db.prepare('SELECT * FROM scheduled_followups WHERE id = ? AND project_id = ?').get(id, projectId);
  if (!row) return { error: 'Not found', status: 404 };
  if (row.status !== 'scheduled') return { error: row.status === 'sending' ? 'It is being sent right now' : `Already ${row.status}`, status: 409 };
  db.prepare("UPDATE scheduled_followups SET status = 'cancelled', reason = ?, updated_at = ? WHERE id = ? AND project_id = ?").run(String(reason).slice(0, 300), now, id, projectId);
  const name = db.prepare('SELECT name FROM leads WHERE id = ?').get(row.lead_id)?.name || row.lead_id;
  logAudit('followup_unschedule', 'lead', row.lead_id, name, { id }, projectId);
  return { item: shape(db.prepare('SELECT * FROM scheduled_followups WHERE id = ?').get(id)) };
}

// Earliest moment the contact cadence lets another unanswered touch go out (null = it never will: too many ignored)
export function earliestAllowed(projectId, phone, now = Date.now()) {
  const limits = getLimits(projectId);
  const h = contactHistory(projectId, phone, now);
  if (contactWroteRecently(projectId, { phone, now })) return now;
  if (h.unanswered >= limits.maxUnansweredTouches) return null;
  if (h.unanswered >= 1) {
    const need = limits.followUpDays[h.unanswered - 1];
    if (need === undefined) return null;
    return Math.max(now, h.firstUnansweredAt + need * DAY + 30 * MIN);
  }
  return now;
}

// Spread follow-ups over the coming days: at most perDay a day, gapMin–gapMax minutes apart, inside each recipient's
// sending hours and not before the contact cadence allows. Contacts that can't be scheduled come back in `skipped`.
export function autoSchedule(projectId, leadIds, { perDay = 10, gapMin = 25, gapMax = 45, start = Date.now(), accountId = null, now = Date.now(), dryRun = false, rand = Math.random } = {}) {
  const db = getDB();
  const limits = getLimits(projectId);
  perDay = Math.min(Math.max(Math.round(Number(perDay) || 10), 1), 40);
  gapMin = Math.min(Math.max(Number(gapMin) || 25, 10), 240);
  gapMax = Math.max(gapMin, Math.min(Number(gapMax) || 45, 480));
  const items = [];
  const skipped = [];
  for (const id of leadIds) {
    const lead = db.prepare('SELECT * FROM leads WHERE id = ? AND project_id = ?').get(id, projectId);
    const why = blocker(projectId, lead);
    if (why) { skipped.push({ id, name: lead?.name || id, reason: why }); continue; }
    if (!String(lead.followup_message || '').trim()) { skipped.push({ id, name: lead.name, reason: 'No draft' }); continue; }
    const open = getOpen(projectId, id);
    if (open?.status === 'sending') { skipped.push({ id, name: lead.name, reason: 'Being sent right now' }); continue; }
    const phone = contactPhone(projectId, lead);
    const earliest = earliestAllowed(projectId, phone, now);
    if (earliest === null) { skipped.push({ id, name: lead.name, reason: `Ignored ${limits.maxUnansweredTouches} messages: the anti-ban rules won't send another` }); continue; }
    items.push({ lead, tz: phoneTimezone(phone, workspaceTz(projectId)), earliest: Math.max(earliest, start, now + 2 * MIN) });
  }
  items.sort((a, b) => a.earliest - b.earliest);
  // Day buckets are counted in UTC days; good enough for a per-day cap
  const perDayCount = new Map();
  const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
  const taken = [];
  const gap = () => (gapMin + rand() * (gapMax - gapMin)) * MIN;
  const planned = [];
  for (const it of items) {
    let t = it.earliest;
    for (let guard = 0; guard < 500; guard++) {
      if (!inSendingWindow(t, it.tz, limits)) { t = nextWindowStart(t, it.tz, limits) + Math.round(rand() * 20) * MIN; continue; }
      // Keep the last hour of the window free so a retry still fits the same day
      const late = !inSendingWindow(t + 60 * MIN, it.tz, limits);
      if (late) { t = nextWindowStart(t + 2 * 60 * MIN, it.tz, limits) + Math.round(rand() * 20) * MIN; continue; }
      if ((perDayCount.get(dayKey(t)) || 0) >= perDay) { t = new Date(`${dayKey(t)}T00:00:00Z`).getTime() + DAY; continue; }
      const clash = taken.find(x => Math.abs(x - t) < gapMin * MIN);
      if (clash !== undefined) { t = clash + gap(); continue; }
      break;
    }
    taken.push(t);
    perDayCount.set(dayKey(t), (perDayCount.get(dayKey(t)) || 0) + 1);
    planned.push({ id: it.lead.id, name: it.lead.name, send_at: Math.round(t), timezone: it.tz });
  }
  if (!dryRun) {
    for (const p of planned) {
      const r = scheduleFollowup(projectId, p.id, { sendAt: p.send_at, accountId, now });
      if (r.error) { skipped.push({ id: p.id, name: p.name, reason: r.error }); p.error = r.error; }
    }
  }
  const ok = planned.filter(p => !p.error);
  const days = {};
  for (const p of ok) days[dayKey(p.send_at)] = (days[dayKey(p.send_at)] || 0) + 1;
  return { scheduled: ok, skipped, days };
}

// ── Sending ─────────────────────────────────────────────────────

function finish(row, status, reason, now) {
  getDB().prepare('UPDATE scheduled_followups SET status = ?, reason = ?, updated_at = ?, sent_at = CASE WHEN ? = \'sent\' THEN ? ELSE sent_at END WHERE id = ?')
    .run(status, reason ? String(reason).slice(0, 500) : null, now, status, now, row.id);
  if (status === 'skipped' || status === 'failed') {
    addActivity(row.project_id, { entityType: 'contact', entityId: row.lead_id, type: 'system', at: now, body: `Scheduled follow-up ${status}: ${reason}` });
  }
}

function later(row, reason, now, retryMs = 15 * MIN) {
  if (now - row.send_at > MAX_RETRY_DAYS * DAY) return finish(row, 'skipped', `Still blocked ${MAX_RETRY_DAYS} days after its time: ${reason}`, now);
  getDB().prepare("UPDATE scheduled_followups SET status = 'scheduled', reason = ?, attempts = attempts + 1, send_at = ?, updated_at = ? WHERE id = ?")
    .run(`Waiting: ${String(reason).slice(0, 400)}`, now + retryMs, now, row.id);
}

// Send one due scheduled follow-up. Returns what happened (for tests and logs).
export async function sendOne(row, { now = Date.now() } = {}) {
  const db = getDB();
  const lead = db.prepare('SELECT * FROM leads WHERE id = ? AND project_id = ?').get(row.lead_id, row.project_id);
  const why = blocker(row.project_id, lead);
  if (why) { finish(row, 'skipped', why, now); return 'skipped'; }
  // The plan is out of date when they wrote to us or someone messaged them after it was scheduled
  if ((lead.last_inbound_at || 0) > row.created_at) { finish(row, 'skipped', 'They wrote after it was scheduled: answer them yourself', now); return 'skipped'; }
  if ((lead.last_outbound_at || 0) > row.created_at) { finish(row, 'skipped', 'They were messaged after it was scheduled', now); return 'skipped'; }
  const claimed = db.prepare("UPDATE scheduled_followups SET status = 'sending', updated_at = ? WHERE id = ? AND status = 'scheduled'").run(now, row.id).changes;
  if (!claimed) return 'busy';
  try {
    const chat = openChatFor(row.project_id, contactPhone(row.project_id, lead), lead.id);
    await sendInChat({ projectId: row.project_id, chatId: chat.id, text: row.text, accountId: row.created_by, source: 'followup' });
  } catch (err) {
    const t = Date.now();
    if (err instanceof InboxError) {
      if (NEVER.has(err.code)) { finish(row, 'skipped', err.message, t); return 'skipped'; }
      if (err.code === 'send_failed') { finish(row, 'failed', err.message, t); return 'failed'; }
      later(row, err.message, t, err.code === 'too_early' || err.code === 'contact_today' ? 3 * 60 * MIN : 15 * MIN);
      return 'later';
    }
    finish(row, 'failed', err.message, t);
    return 'failed';
  }
  const t = Date.now();
  finish(row, 'sent', null, t);
  recordFollowup(row.project_id, lead.id, { channel: 'whatsapp', text: row.text, accountId: row.created_by, now: t });
  logAudit('followup_send_scheduled', 'lead', lead.id, lead.name, { id: row.id }, row.project_id);
  return 'sent';
}

// One due follow-up per project per tick: the number-level limits pace the rest.
export async function runDue(now = Date.now()) {
  const db = getDB();
  db.prepare("UPDATE scheduled_followups SET status = 'failed', reason = 'Interrupted while sending (server restarted): check the chat before sending again', updated_at = ? WHERE status = 'sending' AND updated_at < ?")
    .run(now, now - SENDING_STALE_MS);
  const due = db.prepare(`SELECT * FROM scheduled_followups s WHERE s.status = 'scheduled' AND s.send_at <= ?
    AND s.id = (SELECT id FROM scheduled_followups x WHERE x.project_id = s.project_id AND x.status = 'scheduled' AND x.send_at <= ? ORDER BY x.send_at LIMIT 1)`).all(now, now);
  const out = [];
  for (const row of due) out.push(await sendOne(row, { now }));
  return out;
}

let timer = null;
let busy = false;
export function startScheduledFollowups() {
  if (timer) return;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { await runDue(); } catch (err) { console.error('[scheduled-followups]', err.message); } finally { busy = false; }
  };
  timer = setInterval(tick, 60 * 1000);
  timer.unref?.();
  setTimeout(tick, 45_000).unref?.();
}

export function stopScheduledFollowups() {
  if (timer) clearInterval(timer);
  timer = null;
}
