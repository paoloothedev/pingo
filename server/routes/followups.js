// Follow-ups: today's queue, sending / marking / snoozing / losing, follow-up templates, assets sent to a contact,
// email to a contact, upcoming meetings, and the rules (intervals, stage sync). All scoped to req.project.
import { Router } from 'express';
import crypto from 'crypto';
import { wrap } from '../lib/async.js';
import { requirePermission } from './auth.js';
import { getDB, logAudit } from '../db.js';
import { addActivity } from '../lib/activities.js';
import {
  queue, queueCounts, recordFollowup, snooze, markLost, applySuggestion, getFollowupSettings, saveFollowupSettings,
  listTemplates, validTemplate, renderTemplate, pickTemplate, lastAssetName, logAssetSent, assetsSent, upcomingMeetings, auditFollowup, moveForward,
} from '../lib/followups.js';
import { InboxError, sendInChat, openChatFor } from '../lib/waInbox.js';
import { digits } from '../lib/waGuard.js';
import { writeFollowup } from '../lib/aiFeatures.js';
import { AiError } from '../lib/ai.js';
import { sendEmail, EmailError, publicEmailConfig } from '../lib/email.js';
import { normalizePhone, isValidPhone } from './leads.js';
import { ownedIds } from '../lib/scope.js';
import { listScheduled, scheduleFollowup, cancelScheduled, autoSchedule, getOpen, contactTimezone } from '../lib/scheduledFollowups.js';

const router = Router();
const nid = (p) => `${p}_${crypto.randomBytes(8).toString('hex')}`;

function lead(req, res) {
  const l = getDB().prepare('SELECT * FROM leads WHERE id = ? AND project_id = ?').get(req.params.id, req.project.id);
  if (!l) res.status(404).json({ error: 'Contact not found' });
  return l;
}

// ── Queue ───────────────────────────────────────────────────────

router.get('/', requirePermission('leads.view'), (req, res) => {
  res.json(queue(req.project.id, { limit: parseInt(req.query.limit) || 200 }));
});

router.get('/counts', requirePermission('leads.view'), (req, res) => {
  res.json(queueCounts(req.project.id));
});

router.get('/settings', requirePermission('leads.view'), (req, res) => {
  res.json({ ...getFollowupSettings(req.project.id), email: publicEmailConfig(req.project.id) });
});

router.put('/settings', requirePermission('settings.edit'), (req, res) => {
  const out = saveFollowupSettings(req.project.id, req.body || {});
  logAudit('followup_settings', 'settings', null, 'follow-up rules', req.body || {}, req.project.id);
  res.json(out);
});

router.get('/meetings', requirePermission('leads.view'), (req, res) => {
  res.json(upcomingMeetings(req.project.id, { days: Math.min(Math.max(parseInt(req.query.days) || 30, 1), 365) }));
});

// ── Templates ───────────────────────────────────────────────────

router.get('/templates', requirePermission('leads.view'), (req, res) => {
  res.json(listTemplates(req.project.id));
});

router.post('/templates', requirePermission('leads.edit'), (req, res) => {
  const v = validTemplate(req.body);
  if (v.error) return res.status(400).json({ error: v.error });
  const id = nid('ftpl');
  const now = Date.now();
  getDB().prepare('INSERT INTO followup_templates (id, project_id, segment, name, body, step, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, req.project.id, v.value.segment, v.value.name, v.value.body, v.value.step, now, now);
  logAudit('create', 'followup_template', id, v.value.name, { segment: v.value.segment }, req.project.id);
  res.status(201).json(getDB().prepare('SELECT * FROM followup_templates WHERE id = ?').get(id));
});

router.put('/templates/:tid', requirePermission('leads.edit'), (req, res) => {
  const db = getDB();
  const t = db.prepare('SELECT * FROM followup_templates WHERE id = ? AND project_id = ?').get(req.params.tid, req.project.id);
  if (!t) return res.status(404).json({ error: 'Template not found' });
  const v = validTemplate({ ...t, ...req.body });
  if (v.error) return res.status(400).json({ error: v.error });
  db.prepare('UPDATE followup_templates SET segment = ?, name = ?, body = ?, step = ?, updated_at = ? WHERE id = ? AND project_id = ?')
    .run(v.value.segment, v.value.name, v.value.body, v.value.step, Date.now(), t.id, req.project.id);
  res.json(db.prepare('SELECT * FROM followup_templates WHERE id = ?').get(t.id));
});

router.delete('/templates/:tid', requirePermission('leads.edit'), (req, res) => {
  const db = getDB();
  const r = db.prepare('DELETE FROM followup_templates WHERE id = ? AND project_id = ?').run(req.params.tid, req.project.id);
  if (!r.changes) return res.status(404).json({ error: 'Template not found' });
  db.prepare('UPDATE leads SET followup_template_id = NULL WHERE project_id = ? AND followup_template_id = ?').run(req.project.id, req.params.tid);
  res.json({ ok: true });
});

// ── Scheduled follow-ups ────────────────────────────────────────
// They go out on their own at the chosen time, through the same anti-ban rules as the Send button.

const parseTime = (v) => (v === undefined || v === null || v === '' ? NaN : typeof v === 'number' ? v : (Date.parse(v) || Number(v)));

router.get('/scheduled', requirePermission('leads.view'), (req, res) => {
  const status = ['open', 'scheduled', 'sent', 'skipped', 'cancelled', 'failed'].includes(req.query.status) ? req.query.status : null;
  res.json(listScheduled(req.project.id, { status, limit: parseInt(req.query.limit) || 500 }));
});

// Spread many follow-ups over the coming days. lead_ids, or all: true = everyone in today's queue with a draft.
router.post('/scheduled/auto', requirePermission('campaigns.send'), (req, res) => {
  const pid = req.project.id;
  const b = req.body || {};
  let ids = Array.isArray(b.lead_ids) ? ownedIds('leads', pid, b.lead_ids.map(String)) : [];
  if (b.all) ids = queue(pid, { limit: 500 }).items.filter(i => String(i.followup_message || '').trim()).map(i => i.id);
  if (!ids.length) return res.status(400).json({ error: 'Pick the contacts to schedule' });
  const start = parseTime(b.start);
  const out = autoSchedule(pid, ids, {
    perDay: b.per_day, gapMin: b.gap_min, gapMax: b.gap_max, start: Number.isFinite(start) ? start : Date.now(),
    accountId: req.user.id, dryRun: !!b.dry_run,
  });
  if (!b.dry_run) logAudit('followup_auto_schedule', 'settings', null, 'scheduled follow-ups', { scheduled: out.scheduled.length, skipped: out.skipped.length }, pid);
  res.json(out);
});

router.delete('/scheduled/:sid', requirePermission('campaigns.send'), (req, res) => {
  const r = cancelScheduled(req.project.id, req.params.sid);
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.json(r.item);
});

router.get('/:id/schedule', requirePermission('leads.view'), (req, res) => {
  const l = lead(req, res);
  if (!l) return;
  res.json({ item: getOpen(req.project.id, l.id) || null, timezone: contactTimezone(req.project.id, l) });
});

router.post('/:id/schedule', requirePermission('campaigns.send'), (req, res) => {
  const l = lead(req, res);
  if (!l) return;
  const r = scheduleFollowup(req.project.id, l.id, { sendAt: parseTime(req.body?.send_at), text: req.body?.text, accountId: req.user.id });
  if (r.error) return res.status(r.status).json({ error: r.error });
  addActivity(req.project.id, { entityType: 'contact', entityId: l.id, type: 'system', accountId: req.user.id, body: `Follow-up scheduled for ${new Date(r.item.send_at).toISOString().slice(0, 16).replace('T', ' ')} UTC` });
  res.status(201).json(r.item);
});

router.delete('/:id/schedule', requirePermission('campaigns.send'), (req, res) => {
  const l = lead(req, res);
  if (!l) return;
  const open = getOpen(req.project.id, l.id);
  if (!open) return res.status(404).json({ error: 'Nothing scheduled' });
  const r = cancelScheduled(req.project.id, open.id);
  if (r.error) return res.status(r.status).json({ error: r.error });
  res.json(r.item);
});

// ── One contact ─────────────────────────────────────────────────

// The template filled in for this contact (no AI). Doesn't save anything.
router.post('/:id/template', requirePermission('leads.view'), (req, res) => {
  const l = lead(req, res);
  if (!l) return;
  const db = getDB();
  const t = req.body?.template_id
    ? db.prepare('SELECT * FROM followup_templates WHERE id = ? AND project_id = ?').get(req.body.template_id, req.project.id)
    : pickTemplate(req.project.id, l);
  if (!t) return res.status(404).json({ error: req.body?.template_id ? 'Template not found' : 'No template fits this contact (add one for their segment)' });
  res.json({ text: renderTemplate(t.body, l, { lastAsset: lastAssetName(req.project.id, l.id) }), template_id: t.id });
});

// AI draft from the chat history (+ template). Returns the text; the client saves it if the user keeps it.
router.post('/:id/ai-draft', requirePermission('leads.edit'), wrap(async (req, res) => {
  const l = lead(req, res);
  if (!l) return;
  if (req.body?.template_id && !getDB().prepare('SELECT 1 FROM followup_templates WHERE id = ? AND project_id = ?').get(req.body.template_id, req.project.id)) {
    return res.status(404).json({ error: 'Template not found' });
  }
  try {
    res.json(await writeFollowup(req.project.id, l.id, { instructions: req.body?.instructions || '', templateId: req.body?.template_id || null }));
  } catch (err) {
    if (err instanceof AiError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
}));

// Sends the follow-up over WhatsApp now. Goes through the inbox rules: a reply when they wrote last (reply rate limit),
// otherwise the contact cadence + number limits + sending hours, exactly like a broadcast. Fails with the reason.
router.post('/:id/send', requirePermission('campaigns.send'), wrap(async (req, res) => {
  const l = lead(req, res);
  if (!l) return;
  const pid = req.project.id;
  const text = String(req.body?.text ?? l.followup_message ?? '').trim();
  if (!text) return res.status(400).json({ error: 'Write the follow-up first' });
  if (l.do_not_contact) return res.status(409).json({ error: 'This contact opted out (do not contact).', code: 'dnc' });
  const cc = getDB().prepare("SELECT value FROM settings WHERE project_id = ? AND key = 'country_code'").get(pid)?.value;
  const phone = digits(normalizePhone(l.phone, cc));
  if (!isValidPhone(phone)) return res.status(400).json({ error: 'This contact has no valid phone number' });
  try {
    const chat = openChatFor(pid, phone, l.id);
    const msg = await sendInChat({ projectId: pid, chatId: chat.id, text, accountId: req.user.id, source: 'followup' });
    const templateId = req.body?.template_id !== undefined ? (req.body.template_id || null) : undefined;
    const updated = recordFollowup(pid, l.id, { channel: 'whatsapp', text, templateId, accountId: req.user.id });
    auditFollowup(pid, l.id, 'send', { number: updated.followups_sent });
    res.json({ message: msg, contact: updated });
  } catch (err) {
    if (err instanceof InboxError) return res.status(err.status).json({ error: err.message, code: err.code });
    throw err;
  }
}));

// Sent outside Pingo (from the phone, another app): count it and plan the next one.
router.post('/:id/mark-sent', requirePermission('leads.edit'), (req, res) => {
  const l = lead(req, res);
  if (!l) return;
  const channel = ['manual', 'email', 'whatsapp'].includes(req.body?.channel) ? req.body.channel : 'manual';
  const updated = recordFollowup(req.project.id, l.id, { channel, text: req.body?.text ?? null, accountId: req.user.id });
  auditFollowup(req.project.id, l.id, 'mark_sent', { number: updated.followups_sent });
  res.json(updated);
});

router.post('/:id/snooze', requirePermission('leads.edit'), (req, res) => {
  const l = lead(req, res);
  if (!l) return;
  const until = req.body?.until !== undefined ? Date.parse(req.body.until) || Number(req.body.until) : null;
  const t = snooze(req.project.id, l.id, { days: req.body?.days, until: Number.isFinite(until) && until > 0 ? until : null });
  addActivity(req.project.id, { entityType: 'contact', entityId: l.id, type: 'system', accountId: req.user.id, body: `Follow-up snoozed to ${new Date(t).toISOString().slice(0, 10)}` });
  res.json({ next_followup_at: t });
});

router.post('/:id/lost', requirePermission('leads.edit'), (req, res) => {
  const l = lead(req, res);
  if (!l) return;
  const updated = markLost(req.project.id, l.id, { reason: String(req.body?.reason || '').slice(0, 200), accountId: req.user.id });
  auditFollowup(req.project.id, l.id, 'lost', { reason: req.body?.reason || '' });
  res.json(updated);
});

// Apply or dismiss the AI's stage suggestion
router.post('/:id/suggestion', requirePermission('leads.edit'), (req, res) => {
  const l = lead(req, res);
  if (!l) return;
  res.json(applySuggestion(req.project.id, l.id, !!req.body?.accept));
});

router.get('/:id/assets', requirePermission('leads.view'), (req, res) => {
  const l = lead(req, res);
  if (l) res.json(assetsSent(req.project.id, l.id));
});

// Log that an asset (from the library, or described by hand) went to this contact. Sending itself stays manual.
router.post('/:id/assets', requirePermission('leads.edit'), (req, res) => {
  const l = lead(req, res);
  if (!l) return;
  const b = req.body || {};
  const at = b.sent_at ? Date.parse(b.sent_at) || Number(b.sent_at) : Date.now();
  const r = logAssetSent(req.project.id, l.id, { assetId: b.asset_id || null, kind: b.kind, name: b.name, url: b.url, note: b.note, accountId: req.user.id, at: Number.isFinite(at) ? at : Date.now() });
  if (r.error) return res.status(r.error === 'Asset not found' ? 404 : 400).json({ error: r.error });
  res.status(201).json(r.item);
});

router.delete('/:id/assets/:sid', requirePermission('leads.edit'), (req, res) => {
  const l = lead(req, res);
  if (!l) return;
  const r = getDB().prepare('DELETE FROM asset_sends WHERE id = ? AND project_id = ? AND lead_id = ?').run(req.params.sid, req.project.id, l.id);
  if (!r.changes) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
});

// Email from the contact page (SMTP in Settings → Email). `followup: true` also counts it as a follow-up.
router.post('/:id/email', requirePermission('campaigns.send'), wrap(async (req, res) => {
  const l = lead(req, res);
  if (!l) return;
  const pid = req.project.id;
  if (l.do_not_contact) return res.status(409).json({ error: 'This contact opted out (do not contact).', code: 'dnc' });
  try {
    const sent = await sendEmail(pid, { to: req.body?.to || l.email, subject: req.body?.subject, text: req.body?.text });
    const now = Date.now();
    if (req.body?.followup) {
      recordFollowup(pid, l.id, { channel: 'email', text: `${sent.subject}\n\n${req.body.text}`, accountId: req.user.id, now, keepDraft: !req.body?.clear_draft });
    } else {
      getDB().prepare('UPDATE leads SET last_outbound_at = MAX(COALESCE(last_outbound_at, 0), ?) WHERE id = ? AND project_id = ?').run(now, l.id, pid);
      addActivity(pid, { entityType: 'contact', entityId: l.id, type: 'email', accountId: req.user.id, at: now, body: `Email to ${sent.to}: ${sent.subject}\n\n${String(req.body.text).slice(0, 5000)}`, meta: { message_id: sent.message_id } });
      moveForward(pid, l, 'contacted', 'email sent', now);
    }
    logAudit('email', 'lead', l.id, l.name, { to: sent.to, subject: sent.subject }, pid);
    res.json({ ok: true, ...sent });
  } catch (err) {
    if (err instanceof EmailError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
}));

export default router;
