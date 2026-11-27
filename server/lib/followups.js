// Follow-ups (migration 025): the second message and everything after it.
// - Each contact has a follow-up draft (followup_message), when to follow up next (next_followup_at), how many went out
//   (followups_sent) and when we / they last wrote (last_outbound_at / last_inbound_at, kept up to date from WhatsApp).
// - The queue: contacts due or overdue today, plus contacts who wrote last and haven't been answered, hottest first.
// - Stage sync: writing to a contact moves them to "Contacted"; an opt-out moves them to "Lost" and sets do-not-contact;
//   the AI reply label suggests "Interested" or "Lost" (the user applies it).
// Sending a follow-up goes through the inbox (lib/waInbox.js sendInChat), so every anti-ban rule applies.
import crypto from 'crypto';
import { getDB, logAudit } from '../db.js';
import { addActivity, createTask } from './activities.js';
import { onMessageRecorded } from './waInbox.js';
import { isOptOutReply, isComplaintReply, isAutoReply } from './waRules.js';

const DAY = 24 * 3600 * 1000;
const nid = (p) => `${p}_${crypto.randomBytes(8).toString('hex')}`;

export const TEMPERATURES = ['hot', 'warm', 'cold', 'partner'];
export const TEMP_ORDER = { hot: 0, warm: 1, partner: 2, cold: 3 };
export const ASSET_KINDS = ['pdf', 'video', 'link', 'image', 'other'];
export const DEFAULT_RULES = { intervals: [3, 7, 14], max: 3 };

// ── Settings ────────────────────────────────────────────────────

const getSetting = (projectId, key) => getDB().prepare('SELECT value FROM settings WHERE project_id = ? AND key = ?').get(projectId, key)?.value ?? null;
const putSetting = (projectId, key, value) => getDB().prepare(`INSERT INTO settings (project_id, key, value) VALUES (?, ?, ?)
  ON CONFLICT(project_id, key) DO UPDATE SET value = excluded.value`).run(projectId, key, value);

export function normalizeRules(input = {}) {
  const intervals = (Array.isArray(input.intervals) ? input.intervals : DEFAULT_RULES.intervals)
    .map(Number).filter(n => Number.isFinite(n) && n >= 1 && n <= 180).map(n => Math.round(n)).slice(0, 10);
  const max = Number.isFinite(Number(input.max)) ? Math.min(Math.max(Math.round(Number(input.max)), 1), 20) : DEFAULT_RULES.max;
  return { intervals: intervals.length ? intervals : DEFAULT_RULES.intervals, max };
}

// Which stage means what. Unset = found by name (Contacted / Interested / Lost / Customer or Won), so it works out of the box.
const STAGE_NAMES = { contacted: /^contacted$/i, interested: /^interested$/i, lost: /^lost$/i, won: /^(customer|won|client)s?$/i };

export function getFollowupSettings(projectId) {
  let rules = {}, stages = {};
  try { rules = JSON.parse(getSetting(projectId, 'followup_rules') || '{}'); } catch {}
  try { stages = JSON.parse(getSetting(projectId, 'followup_stage_map') || '{}'); } catch {}
  const all = getDB().prepare('SELECT id, name, sort_order FROM stages WHERE project_id = ? ORDER BY sort_order').all(projectId);
  const stageMap = {};
  for (const [role, re] of Object.entries(STAGE_NAMES)) {
    const chosen = stages[role];
    if (chosen === '') stageMap[role] = null; // switched off
    else stageMap[role] = (chosen && all.find(s => s.id === chosen)?.id) || all.find(s => re.test(s.name.trim()))?.id || null;
  }
  return { rules: normalizeRules(rules), stages: stageMap, sync: getSetting(projectId, 'followup_stage_sync') !== '0' };
}

export function saveFollowupSettings(projectId, input = {}) {
  if (input.rules !== undefined) putSetting(projectId, 'followup_rules', JSON.stringify(normalizeRules(input.rules)));
  if (input.stages !== undefined) {
    const owned = new Set(getDB().prepare('SELECT id FROM stages WHERE project_id = ?').all(projectId).map(s => s.id));
    const out = {};
    for (const role of Object.keys(STAGE_NAMES)) {
      const v = input.stages?.[role];
      if (v === null || v === '') out[role] = '';
      else if (typeof v === 'string' && owned.has(v)) out[role] = v;
    }
    putSetting(projectId, 'followup_stage_map', JSON.stringify(out));
  }
  if (input.sync !== undefined) putSetting(projectId, 'followup_stage_sync', input.sync ? '1' : '0');
  return getFollowupSettings(projectId);
}

// When the next follow-up is due after the `count`-th one went out (null = no more: the rules say stop)
export function nextFollowupAt(count, rules, now = Date.now()) {
  if (count >= rules.max) return null;
  const days = rules.intervals[Math.min(Math.max(count, 0), rules.intervals.length - 1)];
  return now + days * DAY;
}

// ── Stages ──────────────────────────────────────────────────────

function setStage(projectId, lead, stageId, why, now = Date.now()) {
  if (!stageId || stageId === lead.stage_id) return false;
  const db = getDB();
  db.prepare('UPDATE leads SET stage_id = ?, stage_suggestion = NULL, updated_at = ? WHERE id = ? AND project_id = ?').run(stageId, now, lead.id, projectId);
  db.prepare('INSERT INTO stage_history (lead_id, stage_id, at) VALUES (?, ?, ?)').run(lead.id, stageId, now);
  const name = db.prepare('SELECT name FROM stages WHERE id = ?').get(stageId)?.name || 'stage';
  addActivity(projectId, { entityType: 'contact', entityId: lead.id, type: 'system', body: `Stage → ${name} (${why})`, at: now });
  return true;
}

// Only forward: a contact already Interested isn't pulled back to Contacted; Lost and won contacts stay where they are.
export function moveForward(projectId, lead, role, why, now = Date.now()) {
  const s = getFollowupSettings(projectId);
  if (!s.sync) return false;
  const target = s.stages[role];
  if (!target || !lead) return false;
  if (lead.stage_id === s.stages.lost || lead.stage_id === s.stages.won) return false;
  const order = (id) => getDB().prepare('SELECT sort_order FROM stages WHERE id = ? AND project_id = ?').get(id, projectId)?.sort_order;
  const cur = order(lead.stage_id), dest = order(target);
  if (cur !== undefined && dest !== undefined && cur >= dest) return false;
  return setStage(projectId, lead, target, why, now);
}

export function markLost(projectId, leadId, { reason = '', dnc = false, accountId = null, now = Date.now() } = {}) {
  const db = getDB();
  const lead = db.prepare('SELECT * FROM leads WHERE id = ? AND project_id = ?').get(leadId, projectId);
  if (!lead) return null;
  const lost = getFollowupSettings(projectId).stages.lost;
  db.prepare(`UPDATE leads SET next_followup_at = NULL, stage_suggestion = NULL, do_not_contact = CASE WHEN ? THEN 1 ELSE do_not_contact END, updated_at = ?
    WHERE id = ? AND project_id = ?`).run(dnc ? 1 : 0, now, leadId, projectId);
  if (lost) setStage(projectId, lead, lost, reason || 'marked lost', now);
  else addActivity(projectId, { entityType: 'contact', entityId: leadId, type: 'system', body: `Marked lost${reason ? `: ${reason}` : ''}`, accountId, at: now });
  return db.prepare('SELECT * FROM leads WHERE id = ?').get(leadId);
}

// The AI's reply label → a suggested stage the user can apply with one click (opt-outs act at once).
export function applyLabelToStage(projectId, lead, label, now = Date.now()) {
  if (!lead) return null;
  const s = getFollowupSettings(projectId);
  if (label === 'opt_out') { markLost(projectId, lead.id, { reason: 'opted out', dnc: true, now }); return 'lost'; }
  const role = label === 'interested' ? 'interested' : (label === 'not_interested' || label === 'wrong_number') ? 'lost' : null;
  const stageId = role && s.stages[role];
  if (!stageId || stageId === lead.stage_id) return null;
  getDB().prepare('UPDATE leads SET stage_suggestion = ? WHERE id = ? AND project_id = ?').run(stageId, lead.id, projectId);
  return role;
}

export function applySuggestion(projectId, leadId, accept, now = Date.now()) {
  const db = getDB();
  const lead = db.prepare('SELECT * FROM leads WHERE id = ? AND project_id = ?').get(leadId, projectId);
  if (!lead) return null;
  if (accept && lead.stage_suggestion && db.prepare('SELECT 1 FROM stages WHERE id = ? AND project_id = ?').get(lead.stage_suggestion, projectId)) {
    const lost = getFollowupSettings(projectId).stages.lost;
    if (lead.stage_suggestion === lost) db.prepare('UPDATE leads SET next_followup_at = NULL WHERE id = ?').run(leadId);
    setStage(projectId, lead, lead.stage_suggestion, 'AI suggestion accepted', now);
  }
  db.prepare('UPDATE leads SET stage_suggestion = NULL WHERE id = ? AND project_id = ?').run(leadId, projectId);
  return db.prepare('SELECT * FROM leads WHERE id = ?').get(leadId);
}

// ── Message times (called for every recorded WhatsApp message) ──

export function onMessage({ projectId, leadId, direction, at, upsert, text, source }) {
  if (!leadId) return;
  const db = getDB();
  // A business's automatic greeting isn't an answer: the follow-up stays due
  if (direction === 'in' && isAutoReply(text)) return;
  const col = direction === 'in' ? 'last_inbound_at' : 'last_outbound_at';
  db.prepare(`UPDATE leads SET ${col} = MAX(COALESCE(${col}, 0), ?) WHERE id = ? AND project_id = ?`).run(at, leadId, projectId);
  if (upsert === 'history') return; // old messages only fill in the dates
  const lead = db.prepare('SELECT * FROM leads WHERE id = ? AND project_id = ?').get(leadId, projectId);
  if (!lead) return;
  if (direction === 'out') {
    moveForward(projectId, lead, 'contacted', 'message sent', at);
    // First outreach: plan the first follow-up, unless they already answered or one is planned
    if (!lead.next_followup_at && !lead.followups_sent && !lead.last_inbound_at && source !== 'followup') {
      const next = nextFollowupAt(0, getFollowupSettings(projectId).rules, at);
      if (next) db.prepare('UPDATE leads SET next_followup_at = ? WHERE id = ? AND project_id = ? AND next_followup_at IS NULL').run(next, leadId, projectId);
    }
  }
  else if (isOptOutReply(text) || isComplaintReply(text)) markLost(projectId, leadId, { reason: 'asked us to stop', dnc: true, now: at });
}

export function initFollowups() {
  onMessageRecorded(onMessage);
}

// ── Sending / marking sent ──────────────────────────────────────

// One follow-up went out (from here, a broadcast, by email, or by hand): count it, log it, set the next date, clear the draft.
export function recordFollowup(projectId, leadId, { channel = 'manual', text = null, templateId = undefined, accountId = null, now = Date.now(), keepDraft = false } = {}) {
  const db = getDB();
  const lead = db.prepare('SELECT * FROM leads WHERE id = ? AND project_id = ?').get(leadId, projectId);
  if (!lead) return null;
  const { rules } = getFollowupSettings(projectId);
  const count = (lead.followups_sent || 0) + 1;
  const body = text ?? lead.followup_message ?? '';
  const tpl = templateId === undefined ? lead.followup_template_id : templateId;
  const next = nextFollowupAt(count, rules, now);
  db.transaction(() => {
    db.prepare(`UPDATE leads SET followups_sent = ?, next_followup_at = ?, followup_message = CASE WHEN ? THEN followup_message ELSE '' END,
      followup_template_id = CASE WHEN ? THEN followup_template_id ELSE NULL END,
      last_outbound_at = MAX(COALESCE(last_outbound_at, 0), ?), updated_at = ? WHERE id = ? AND project_id = ?`)
      .run(count, next, keepDraft ? 1 : 0, keepDraft ? 1 : 0, now, now, leadId, projectId);
    db.prepare('INSERT INTO followup_log (id, project_id, lead_id, channel, template_id, number, text, account_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(nid('ful'), projectId, leadId, channel, tpl || null, count, String(body).slice(0, 10000), accountId, now);
  })();
  const how = { whatsapp: 'over WhatsApp', broadcast: 'in a broadcast', email: 'by email', manual: 'by hand' }[channel] || channel;
  addActivity(projectId, { entityType: 'contact', entityId: leadId, type: channel === 'email' ? 'email' : 'system', accountId, at: now,
    body: `Follow-up ${count} sent ${how}${next ? ` · next on ${new Date(next).toISOString().slice(0, 10)}` : ' · no more follow-ups planned'}${body ? `\n${body}` : ''}`,
    meta: { followup: count, channel, template_id: tpl || null } });
  moveForward(projectId, lead, 'contacted', 'follow-up sent', now);
  return db.prepare('SELECT * FROM leads WHERE id = ?').get(leadId);
}

export function snooze(projectId, leadId, { days = null, until = null, now = Date.now() } = {}) {
  const t = Number.isFinite(until) ? until : now + Math.min(Math.max(Number(days) || 1, 1), 365) * DAY;
  const r = getDB().prepare('UPDATE leads SET next_followup_at = ?, updated_at = ? WHERE id = ? AND project_id = ?').run(t, now, leadId, projectId);
  return r.changes ? t : null;
}

// ── Queue ───────────────────────────────────────────────────────

export const startOfDay = (now = Date.now()) => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); };
export const endOfDay = (now = Date.now()) => startOfDay(now) + DAY - 1;

// WHERE for "needs attention": due/overdue today, or they wrote last. Leaves out the dead list, opt-outs, Lost and won.
// "They wrote last" counts for REPLY_WAIT_DAYS; an older unanswered message falls back to the follow-up date.
export const REPLY_WAIT_DAYS = 30;
const WAITING = `(l.last_inbound_at IS NOT NULL AND l.last_inbound_at > COALESCE(l.last_outbound_at, 0) AND l.last_inbound_at > @since)`;

function queueWhere(projectId, now) {
  const { stages } = getFollowupSettings(projectId);
  const skip = [stages.lost, stages.won].filter(Boolean);
  const since = now - REPLY_WAIT_DAYS * DAY;
  return {
    sql: `l.project_id = ? AND l.status = 'active' AND l.do_not_contact = 0
      ${skip.length ? `AND l.stage_id NOT IN (${skip.map(() => '?').join(',')})` : ''}
      AND ((l.next_followup_at IS NOT NULL AND l.next_followup_at <= ?) OR ${WAITING.replace('@since', '?')})`,
    args: [projectId, ...skip, endOfDay(now), since],
    waiting: WAITING.replace('@since', String(Math.round(since))),
    since,
  };
}

export function queueCounts(projectId, now = Date.now()) {
  const w = queueWhere(projectId, now);
  const r = getDB().prepare(`SELECT COUNT(*) AS total, SUM(${w.waiting}) AS replied, SUM(l.next_followup_at < ? AND NOT ${w.waiting}) AS overdue
    FROM leads l WHERE ${w.sql}`).get(startOfDay(now), ...w.args);
  const total = r.total || 0, replied = r.replied || 0, overdue = r.overdue || 0;
  return { total, replied, overdue, due: total - replied - overdue };
}

function lastMessages(projectId, leadIds) {
  const out = new Map();
  if (!leadIds.length) return out;
  const db = getDB();
  const q = db.prepare(`SELECT m.direction, m.type, m.text, m.at FROM wa_inbox_messages m JOIN wa_inbox_chats c ON c.id = m.chat_id AND c.project_id = m.project_id
    WHERE m.project_id = ? AND c.hidden = 0 AND c.lead_id = ? AND m.direction = ? AND m.deleted_at IS NULL ORDER BY m.at DESC LIMIT 1`);
  for (const id of leadIds) {
    const shape = (m) => m ? { text: m.text || `[${m.type}]`, at: m.at } : null;
    out.set(id, { in: shape(q.get(projectId, id, 'in')), out: shape(q.get(projectId, id, 'out')) });
  }
  return out;
}

export function queue(projectId, { now = Date.now(), limit = 200 } = {}) {
  const db = getDB();
  const w = queueWhere(projectId, now);
  const rows = db.prepare(`SELECT l.id, l.name, l.phone, l.email, l.category, l.stage_id, l.followup_message, l.next_followup_at, l.followups_sent,
      l.last_outbound_at, l.last_inbound_at, l.next_step, l.temperature, l.offer_quoted, l.segment, l.followup_template_id, l.stage_suggestion,
      l.meeting_at, l.message, s.name AS stage_name,
      (SELECT c.id FROM wa_inbox_chats c WHERE c.project_id = l.project_id AND c.lead_id = l.id AND c.hidden = 0
        ORDER BY c.last_message_at DESC LIMIT 1) AS chat_id
    FROM leads l LEFT JOIN stages s ON s.id = l.stage_id WHERE ${w.sql} LIMIT ?`).all(...w.args, Math.min(limit, 500));
  const sod = startOfDay(now);
  const reason = (r) => (r.last_inbound_at && r.last_inbound_at > (r.last_outbound_at || 0) && r.last_inbound_at > w.since) ? 'replied' : r.next_followup_at < sod ? 'overdue' : 'due';
  const rank = { replied: 0, overdue: 1, due: 2 };
  const items = rows.map(r => ({ ...r, reason: reason(r) }));
  items.sort((a, b) => ((TEMP_ORDER[a.temperature] ?? 4) - (TEMP_ORDER[b.temperature] ?? 4))
    || (rank[a.reason] - rank[b.reason])
    || ((a.reason === 'replied' ? a.last_inbound_at : a.next_followup_at) - (b.reason === 'replied' ? b.last_inbound_at : b.next_followup_at)));
  const last = lastMessages(projectId, items.map(i => i.id));
  const assets = db.prepare('SELECT name, kind, sent_at FROM asset_sends WHERE project_id = ? AND lead_id = ? ORDER BY sent_at DESC LIMIT 5');
  const sched = db.prepare("SELECT id, send_at, status, reason FROM scheduled_followups WHERE project_id = ? AND lead_id = ? AND status IN ('scheduled','sending')");
  return { items: items.map(i => ({ ...i, last_in: last.get(i.id)?.in || null, last_out: last.get(i.id)?.out || null, assets_sent: assets.all(projectId, i.id), scheduled: sched.get(projectId, i.id) || null })), counts: queueCounts(projectId, now) };
}

// ── Templates ───────────────────────────────────────────────────

export function listTemplates(projectId) {
  return getDB().prepare('SELECT * FROM followup_templates WHERE project_id = ? ORDER BY segment, step IS NULL, step, name').all(projectId);
}

export function validTemplate(body) {
  const name = String(body?.name || '').trim().slice(0, 120);
  const text = String(body?.body || '').trim();
  if (!name) return { error: 'Give the template a name' };
  if (!text) return { error: 'The template is empty' };
  if (text.length > 4000) return { error: 'Too long: at most 4000 characters' };
  const step = body?.step === null || body?.step === '' || body?.step === undefined ? null : Math.round(Number(body.step));
  if (step !== null && (!Number.isFinite(step) || step < 1 || step > 20)) return { error: 'Step must be 1–20 (or empty for any)' };
  return { value: { name, body: text, segment: String(body?.segment || '').trim().slice(0, 60), step } };
}

const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';

export function renderTemplate(text, lead, extra = {}) {
  const v = {
    name: lead.name || '', first_name: firstName(lead.name), category: lead.category || '', offer: lead.offer_quoted || '',
    next_step: lead.next_step || '', last_asset: extra.lastAsset || '', followup_number: String((lead.followups_sent || 0) + 1),
  };
  return String(text || '').replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (m, k) => (k.toLowerCase() in v ? v[k.toLowerCase()] : m));
}

// The template that fits a contact: same segment and the next step number first, then same segment, then the general ones
// (no segment). Another segment's template is never used.
export function pickTemplate(projectId, lead) {
  const all = listTemplates(projectId);
  const step = (lead.followups_sent || 0) + 1;
  const seg = String(lead.segment || '');
  return all.find(t => t.segment === seg && t.step === step) || all.find(t => t.segment === seg && t.step === null)
    || all.find(t => !t.segment && t.step === step) || all.find(t => !t.segment && t.step === null) || null;
}

export function lastAssetName(projectId, leadId) {
  return getDB().prepare('SELECT name FROM asset_sends WHERE project_id = ? AND lead_id = ? ORDER BY sent_at DESC LIMIT 1').get(projectId, leadId)?.name || '';
}

// ── Assets ──────────────────────────────────────────────────────

export function logAssetSent(projectId, leadId, { assetId = null, kind = 'other', name = '', url = '', note = '', accountId = null, at = Date.now() }) {
  const db = getDB();
  let a = null;
  if (assetId) {
    a = db.prepare('SELECT * FROM assets WHERE id = ? AND project_id = ?').get(assetId, projectId);
    if (!a) return { error: 'Asset not found' };
  }
  const label = String(a?.name || name || '').trim().slice(0, 300);
  if (!label) return { error: 'Say what was sent' };
  const k = ASSET_KINDS.includes(a?.kind || kind) ? (a?.kind || kind) : 'other';
  const id = nid('asnd');
  db.prepare('INSERT INTO asset_sends (id, project_id, lead_id, asset_id, kind, name, url, note, account_id, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, projectId, leadId, a?.id || null, k, label, String(a?.url || url || '').slice(0, 1000), String(note || '').slice(0, 500), accountId, at);
  addActivity(projectId, { entityType: 'contact', entityId: leadId, type: 'system', accountId, at, body: `Sent ${k === 'other' ? '' : `${k}: `}${label}`, meta: { asset_send: id } });
  return { item: db.prepare('SELECT * FROM asset_sends WHERE id = ?').get(id) };
}

export function assetsSent(projectId, leadId) {
  return getDB().prepare('SELECT * FROM asset_sends WHERE project_id = ? AND lead_id = ? ORDER BY sent_at DESC').all(projectId, leadId);
}

// ── Meetings ────────────────────────────────────────────────────

// Keeps one open reminder task per meeting, due an hour before it.
export function syncMeetingTask(projectId, entityType, entityId, { meetingAt, title, link = '' }) {
  const db = getDB();
  db.prepare("DELETE FROM tasks WHERE project_id = ? AND entity_type = ? AND entity_id = ? AND source = 'meeting' AND done_at IS NULL").run(projectId, entityType, entityId);
  if (!meetingAt) return null;
  return createTask(projectId, { title: `Meeting: ${title}`, notes: link || '', dueAt: meetingAt - 3600 * 1000, priority: 'high', entityType, entityId, source: 'meeting' });
}

export function upcomingMeetings(projectId, { now = Date.now(), days = 30 } = {}) {
  const db = getDB();
  const from = now - 2 * 3600 * 1000, to = now + days * DAY;
  const contacts = db.prepare(`SELECT 'contact' AS type, id, name AS title, name AS contact_name, id AS contact_id, meeting_at, meeting_link FROM leads
    WHERE project_id = ? AND meeting_at BETWEEN ? AND ?`).all(projectId, from, to);
  const deals = db.prepare(`SELECT 'deal' AS type, d.id, d.title, l.name AS contact_name, d.contact_id, d.meeting_at, d.meeting_link FROM deals d
    LEFT JOIN leads l ON l.id = d.contact_id AND l.project_id = d.project_id WHERE d.project_id = ? AND d.meeting_at BETWEEN ? AND ?`).all(projectId, from, to);
  return [...contacts, ...deals].sort((a, b) => a.meeting_at - b.meeting_at);
}

export function auditFollowup(projectId, leadId, action, details) {
  const name = getDB().prepare('SELECT name FROM leads WHERE id = ?').get(leadId)?.name || leadId;
  logAudit(`followup_${action}`, 'lead', leadId, name, details || {}, projectId);
}
