// lib/followups.js (+ the inbox hooks, AI label → stage, email, migration 025) in-process against a throwaway DB.
// The WhatsApp transport and the mail transport are stubs: nothing is sent anywhere.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pingo-fu-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.WA_AUTH_DIR = path.join(tmp, 'wa');
process.env.GMAPS_JOBS_FILE = path.join(tmp, 'jobs.json');
const DAY = 24 * 3600 * 1000;

let db, F, I, G, AI, E, pid, st;
const sent = [];
let waId = 0;

function addLead(id, phone, over = {}) {
  db.prepare(`INSERT INTO leads (id, name, phone, phone_valid, stage_id, created_at, project_id) VALUES (?, ?, ?, 1, ?, ?, ?)`)
    .run(id, over.name || id, phone, over.stage_id || st.cold, Date.now(), pid);
  const cols = Object.keys(over).filter(k => !['name', 'stage_id'].includes(k));
  if (cols.length) db.prepare(`UPDATE leads SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map(c => over[c]), id);
  return id;
}
const leadOf = (id) => db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
const incoming = (phone, text) => ({
  type: 'message', projectId: pid, phone, lid: null, upsert: 'notify', senderPhone: '966599999999',
  msg: { key: { id: `IN${++waId}`, fromMe: false, remoteJid: `${phone}@s.whatsapp.net` }, message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000) },
});

before(async () => {
  const { getDB } = await import('../db.js');
  F = await import('../lib/followups.js');
  I = await import('../lib/waInbox.js');
  G = await import('../lib/waGuard.js');
  AI = await import('../lib/aiFeatures.js');
  E = await import('../lib/email.js');
  db = getDB();
  pid = db.prepare('SELECT id FROM projects ORDER BY created_at LIMIT 1').get().id;
  const stages = db.prepare('SELECT id, name FROM stages WHERE project_id = ? ORDER BY sort_order').all(pid);
  const by = (re) => stages.find(s => re.test(s.name))?.id;
  st = { cold: stages[0].id, contacted: by(/^contacted$/i), interested: by(/^interested$/i), lost: by(/^lost$/i), won: by(/^customer$/i) };
  assert.ok(st.contacted && st.interested && st.lost, `default stages: ${stages.map(s => s.name).join(', ')}`);
  G.saveLimits(pid, { windowStartHour: 0, windowEndHour: 24, blockFridayMorning: false, fridayOffKsa: false, warmup: false });
  I._setTransport({ ready: () => true, exists: async () => true, send: async (p, jid, text) => { sent.push({ jid, text }); return { key: { id: `OUT${++waId}` } }; } });
  F.initFollowups();
  I.initWaInbox();
});
after(() => { setTimeout(() => process.exit(0), 50); });

test('default stages are found by name and the rules give the next date', () => {
  const s = F.getFollowupSettings(pid);
  assert.deepEqual([s.stages.contacted, s.stages.interested, s.stages.lost], [st.contacted, st.interested, st.lost]);
  assert.deepEqual(s.rules, { intervals: [3, 7, 14], max: 3 });
  const now = Date.UTC(2026, 10, 19);
  assert.equal(F.nextFollowupAt(0, s.rules, now), now + 3 * DAY, 'first follow-up 3 days after the first message');
  assert.equal(F.nextFollowupAt(1, s.rules, now), now + 7 * DAY);
  assert.equal(F.nextFollowupAt(2, s.rules, now), now + 14 * DAY);
  assert.equal(F.nextFollowupAt(3, s.rules, now), null, 'after the last one: stop');
  assert.equal(F.nextFollowupAt(5, { intervals: [2], max: 9 }, now), now + 2 * DAY, 'the last interval repeats');
  assert.deepEqual(F.normalizeRules({ intervals: [0, 'x', 400, 5], max: 99 }), { intervals: [5], max: 20 });
});

test('a message we send moves the contact to Contacted and sets last_outbound_at; never backwards', () => {
  const a = addLead('lead_fu_a', '201000007001');
  const b = addLead('lead_fu_b', '201000007002', { stage_id: st.interested });
  const t = Date.now() - 5000;
  I.recordOutbound({ projectId: pid, phone: '201000007001', leadId: a, waMsgId: 'B1', text: 'Hi, do you print menus?', source: 'broadcast', now: t });
  I.recordOutbound({ projectId: pid, phone: '201000007002', leadId: b, waMsgId: 'B2', text: 'Hi again', source: 'broadcast', now: t });
  assert.equal(leadOf(a).stage_id, st.contacted, 'broadcasts now move the stage');
  assert.equal(leadOf(a).last_outbound_at, t);
  assert.equal(leadOf(a).next_followup_at, t + 3 * DAY, 'the first follow-up is planned');
  assert.equal(leadOf(b).stage_id, st.interested, 'not pulled back from Interested');
  assert.ok(db.prepare("SELECT 1 FROM stage_history WHERE lead_id = ? AND stage_id = ?").get(a, st.contacted));
});

test('a reply sets last_inbound_at and puts the contact in the queue; an opt-out goes to Lost + do not contact', () => {
  const a = 'lead_fu_a';
  I._onEvent(incoming('201000007001', 'Yes, how much?'));
  const l = leadOf(a);
  assert.ok(l.last_inbound_at > l.last_outbound_at);
  const q = F.queue(pid);
  const row = q.items.find(i => i.id === a);
  assert.equal(row.reason, 'replied');
  assert.equal(row.last_in.text, 'Yes, how much?');
  assert.equal(row.last_out.text, 'Hi, do you print menus?');

  const c = addLead('lead_fu_c', '201000007003');
  I.recordOutbound({ projectId: pid, phone: '201000007003', leadId: c, waMsgId: 'B3', text: 'Hello', source: 'broadcast', now: Date.now() - 5000 });
  I._onEvent(incoming('201000007003', 'stop messaging me'));
  assert.equal(leadOf(c).do_not_contact, 1);
  assert.equal(leadOf(c).stage_id, st.lost);
  assert.ok(!F.queue(pid).items.some(i => i.id === c), 'opted-out contacts leave the queue');
});

test('the queue: due, overdue and replied, hottest first; dead, opted-out, Lost and future ones left out', () => {
  const now = Date.now();
  addLead('lead_q_cold', '201000007101', { temperature: 'cold', next_followup_at: now - 5 * DAY });
  addLead('lead_q_hot', '201000007102', { temperature: 'hot', next_followup_at: now });
  addLead('lead_q_warm', '201000007103', { temperature: 'warm', next_followup_at: now - DAY });
  addLead('lead_q_future', '201000007104', { temperature: 'hot', next_followup_at: now + 3 * DAY });
  addLead('lead_q_dnc', '201000007105', { temperature: 'hot', next_followup_at: now, do_not_contact: 1 });
  addLead('lead_q_dead', '201000007106', { next_followup_at: now, status: 'dead' });
  addLead('lead_q_lost', '201000007107', { next_followup_at: now, stage_id: st.lost });
  const ids = F.queue(pid).items.map(i => i.id).filter(id => id.startsWith('lead_q_'));
  assert.deepEqual(ids, ['lead_q_hot', 'lead_q_warm', 'lead_q_cold']);
  const items = F.queue(pid).items;
  assert.equal(items.find(i => i.id === 'lead_q_cold').reason, 'overdue');
  assert.equal(items.find(i => i.id === 'lead_q_hot').reason, 'due');
  const c = F.queueCounts(pid);
  assert.equal(c.total, c.due + c.overdue + c.replied);
  assert.ok(c.replied >= 1 && c.overdue >= 2);
});

test('marking a follow-up sent counts it, logs it, plans the next one and clears the draft', () => {
  const id = addLead('lead_fu_mark', '201000007201', { followup_message: 'Any news on the menu?', followups_sent: 0, next_followup_at: Date.now() });
  const t = Date.now();
  let l = F.recordFollowup(pid, id, { channel: 'manual', now: t });
  assert.equal(l.followups_sent, 1);
  assert.equal(l.next_followup_at, t + 7 * DAY);
  assert.equal(l.followup_message, '');
  assert.equal(l.stage_id, st.contacted);
  const log = db.prepare('SELECT * FROM followup_log WHERE lead_id = ?').all(id);
  assert.equal(log.length, 1);
  assert.equal(log[0].text, 'Any news on the menu?');
  F.recordFollowup(pid, id, { now: t });
  l = F.recordFollowup(pid, id, { now: t });
  assert.equal(l.followups_sent, 3);
  assert.equal(l.next_followup_at, null, 'rules say stop after 3');
  assert.ok(F.snooze(pid, id, { days: 2, now: t }) === t + 2 * DAY);
  F.markLost(pid, id, { reason: 'no answer' });
  assert.equal(leadOf(id).stage_id, st.lost);
  assert.equal(leadOf(id).next_followup_at, null);
});

test('sending a follow-up goes through the anti-ban gate: refused while paused, sent and recorded otherwise', async () => {
  const id = addLead('lead_fu_send', '201000007301', { followup_message: 'Did the video help?' });
  // Earlier touch so this isn't a first message
  I.recordOutbound({ projectId: pid, phone: '201000007301', leadId: id, waMsgId: 'OLD1', text: 'Hi, quick question?', source: 'broadcast', now: Date.now() - 4 * DAY });
  G.recordSent({ projectId: pid, phone: '201000007301', leadId: id, waMsgId: 'OLD1', text: 'Hi, quick question?', newChat: true, now: Date.now() - 4 * DAY });
  const chat = I.openChatFor(pid, '201000007301', id);
  G.pauseOutreach(pid, 'test pause', { ms: 3600 * 1000 });
  await assert.rejects(() => I.sendInChat({ projectId: pid, chatId: chat.id, text: 'Did the video help?', source: 'followup' }), (e) => e instanceof I.InboxError && e.code === 'limit');
  G.resumeOutreach(pid);
  const msg = await I.sendInChat({ projectId: pid, chatId: chat.id, text: 'Did the video help?', source: 'followup' });
  assert.equal(msg.source, 'followup');
  assert.equal(sent.at(-1).text, 'Did the video help?');
  const l = F.recordFollowup(pid, id, { channel: 'whatsapp', text: 'Did the video help?' });
  assert.equal(l.followups_sent, 1);
  assert.ok(l.last_outbound_at >= msg.at);
});

test('the AI reply label suggests Interested or Lost; opt-out acts at once', () => {
  const id = addLead('lead_fu_ai', '201000007401', { stage_id: st.contacted });
  AI.applyReplyActions(pid, leadOf(id), { label: 'interested', summary: 'Wants a demo', next_step: 'Send demo', follow_up_days: null });
  assert.equal(leadOf(id).stage_suggestion, st.interested);
  assert.equal(leadOf(id).stage_id, st.contacted, 'only a suggestion');
  F.applySuggestion(pid, id, true);
  assert.equal(leadOf(id).stage_id, st.interested);
  assert.equal(leadOf(id).stage_suggestion, null);

  AI.applyReplyActions(pid, leadOf(id), { label: 'not_interested', summary: 'No thanks', next_step: '', follow_up_days: null });
  assert.equal(leadOf(id).stage_suggestion, st.lost);
  F.applySuggestion(pid, id, false);
  assert.equal(leadOf(id).stage_id, st.interested, 'dismissed');

  AI.applyReplyActions(pid, leadOf(id), { label: 'opt_out', summary: 'Stop', next_step: '', follow_up_days: null });
  assert.equal(leadOf(id).stage_id, st.lost);
  assert.equal(leadOf(id).do_not_contact, 1);
});

test('templates: variables filled in, the right one picked by segment and step', () => {
  const now = Date.now();
  const ins = db.prepare('INSERT INTO followup_templates (id, project_id, segment, name, body, step, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  ins.run('ftpl_any', pid, '', 'Generic', 'Hi {{first_name}}, any news?', null, now, now);
  ins.run('ftpl_ksa1', pid, 'agency_ksa', 'KSA 1', 'هلا {{first_name}}، {{offer}}؟ {{last_asset}} {{unknown}}', 1, now, now);
  ins.run('ftpl_ksa', pid, 'agency_ksa', 'KSA any', 'Later {{followup_number}}', null, now, now);
  const lead = { id: 'x', name: 'Sara Shop', segment: 'agency_ksa', followups_sent: 0, offer_quoted: '100 SAR' };
  assert.equal(F.pickTemplate(pid, lead).id, 'ftpl_ksa1');
  assert.equal(F.pickTemplate(pid, { ...lead, followups_sent: 1 }).id, 'ftpl_ksa');
  assert.equal(F.pickTemplate(pid, { ...lead, segment: '' }).id, 'ftpl_any');
  assert.equal(F.pickTemplate(pid, { ...lead, segment: 'print' }).id, 'ftpl_any', "another segment's template is never used");
  assert.equal(F.renderTemplate('هلا {{first_name}}، {{offer}}؟ {{last_asset}} {{unknown}}', lead, { lastAsset: 'Video' }), 'هلا Sara، 100 SAR؟ Video {{unknown}}');
});

test('assets sent are logged on the contact and its timeline', () => {
  const id = addLead('lead_fu_asset', '201000007501');
  db.prepare("INSERT INTO assets (id, project_id, kind, name, url, created_at) VALUES ('ast_t', ?, 'video', 'Portal video', 'https://example.com/v', ?)").run(pid, Date.now());
  assert.ok(F.logAssetSent(pid, id, { assetId: 'ast_t' }).item);
  assert.equal(F.logAssetSent(pid, id, { name: '' }).error, 'Say what was sent');
  assert.equal(F.logAssetSent(pid, id, { assetId: 'ast_missing' }).error, 'Asset not found');
  const list = F.assetsSent(pid, id);
  assert.equal(list[0].kind, 'video');
  assert.ok(db.prepare("SELECT 1 FROM activities WHERE entity_id = ? AND body LIKE 'Sent video: Portal video%'").get(id));
});

test('meetings get one reminder task an hour before, moved when the meeting moves', () => {
  const id = addLead('lead_fu_meet', '201000007601');
  const at = Date.now() + 2 * DAY;
  F.syncMeetingTask(pid, 'contact', id, { meetingAt: at, title: 'Sara', link: 'https://meet.example.com/x' });
  F.syncMeetingTask(pid, 'contact', id, { meetingAt: at + DAY, title: 'Sara' });
  const tasks = db.prepare("SELECT * FROM tasks WHERE entity_id = ? AND source = 'meeting' AND done_at IS NULL").all(id);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].due_at, at + DAY - 3600 * 1000);
  db.prepare('UPDATE leads SET meeting_at = ? WHERE id = ?').run(at, id);
  assert.ok(F.upcomingMeetings(pid).some(m => m.id === id));
});

test('email: refused until SMTP is set up, then sent through the transport', async () => {
  await assert.rejects(() => E.sendEmail(pid, { to: 'a@b.co', subject: 's', text: 't' }), /Set up email first/);
  const out = [];
  E._setTransportFactory(() => ({ sendMail: async (m) => { out.push(m); return { messageId: '<m1@x>' }; }, verify: async () => true }));
  E.saveEmailConfig(pid, { host: 'smtp.example.com', port: 587, user: 'me', pass: 'secret', from: 'Me <me@example.com>' });
  assert.equal(E.publicEmailConfig(pid).has_password, true);
  assert.ok(!JSON.stringify(E.publicEmailConfig(pid)).includes('secret'));
  await assert.rejects(() => E.sendEmail(pid, { to: 'not-an-email', subject: 's', text: 't' }), /no valid email/);
  const r = await E.sendEmail(pid, { to: 'sara@shop.example', subject: 'Price list', text: 'Attached as promised.' });
  assert.equal(r.message_id, '<m1@x>');
  assert.equal(out[0].from, 'Me <me@example.com>');
  assert.throws(() => E.saveEmailConfig(pid, { from: 'nope' }), /From:/);
});

test('migration 025 moves the old custom fields into the new ones and removes them', async () => {
  const m = await import('../migrations/025-followups.js');
  const now = Date.now();
  const ins = db.prepare('INSERT INTO custom_fields (id, project_id, entity, key, label, type, options, required, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)');
  for (const [k, type] of [['followup_draft', 'textarea'], ['next_step', 'text'], ['next_followup_date', 'date'], ['offer', 'text'], ['sent_assets', 'text'], ['followups_sent', 'number'], ['lead_temp', 'select'], ['budget', 'number']]) {
    ins.run(`cf_${k}`, pid, 'contact', k, k, type, '[]', now);
  }
  const custom = { followup_draft: 'Hi again', next_step: 'Call', next_followup_date: 1795046400000, offer: '100 SAR/month', sent_assets: 'video (11-13)', followups_sent: 2, lead_temp: 'Partner (sends work later)', budget: 5 };
  addLead('lead_m025', '201000007701', { custom: JSON.stringify(custom) });
  m.up(db);
  const l = leadOf('lead_m025');
  assert.equal(l.followup_message, 'Hi again');
  assert.equal(l.next_step, 'Call');
  assert.equal(l.next_followup_at, 1795046400000);
  assert.equal(l.offer_quoted, '100 SAR/month');
  assert.equal(l.followups_sent, 2);
  assert.equal(l.temperature, 'partner');
  assert.deepEqual(JSON.parse(l.custom), { budget: 5 }, 'other custom values stay');
  assert.equal(F.assetsSent(pid, 'lead_m025')[0].name, 'video (11-13)');
  assert.deepEqual(db.prepare("SELECT key FROM custom_fields WHERE project_id = ? AND entity = 'contact'").all(pid).map(r => r.key), ['budget']);
  assert.deepEqual(JSON.parse(db.prepare('SELECT custom FROM migration_025_backup WHERE lead_id = ?').get('lead_m025').custom), custom);
  m.up(db); // running again changes nothing
  assert.equal(leadOf('lead_m025').followups_sent, 2);
  assert.equal(F.assetsSent(pid, 'lead_m025').length, 1);
  assert.equal(m.toTemperature('Hot'), 'hot');
  assert.equal(m.toTemperature('lukewarm'), null);
});

test('an automatic greeting is not a reply: the follow-up stays due', async () => {
  const { isAutoReply } = await import('../lib/waRules.js');
  assert.equal(isAutoReply('Thank you for contacting Zoom Digital. We will get back to you shortly.'), true);
  assert.equal(isAutoReply('شكرًا لتواصلكم مع مكتب الحمدان، سيتم الرد عليكم في أقرب وقت'), true);
  assert.equal(isAutoReply('can i see websites you made'), false);
  assert.equal(isAutoReply('شكرا لك لكن احنا عندنا قسم للتسويق'), false);
  const id = addLead('lead_fu_auto', '201000007801');
  I.recordOutbound({ projectId: pid, phone: '201000007801', leadId: id, waMsgId: 'AU1', text: 'Hi, quick question?', source: 'broadcast', now: Date.now() - 5000 });
  I._onEvent(incoming('201000007801', 'Thank you for contacting Koraspond. Our team will reply soon.'));
  assert.equal(leadOf(id).last_inbound_at, null);
  assert.ok(!F.queue(pid).items.some(i => i.id === id && i.reason === 'replied'));
});
