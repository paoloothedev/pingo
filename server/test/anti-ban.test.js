// Restriction mode, automatic pauses and the first-message pacing (lib/waGuard.js), in-process against a throwaway DB.
// No WhatsApp socket: nothing is sent.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pingo-antiban-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.WA_AUTH_DIR = path.join(tmp, 'wa');
process.env.GMAPS_JOBS_FILE = path.join(tmp, 'jobs.json');
const DAY = 24 * 3600 * 1000, HOUR = 3600 * 1000, MIN = 60000;

let db, G, R, pid;
let n = 0;
const phone = () => `9665${String(10000000 + ++n)}`;
const send = (over = {}) => G.recordSent({ projectId: pid, phone: phone(), text: `Hi ${n}, open on weekends?`, newChat: true, ...over });
const reset = () => {
  db.prepare('DELETE FROM wa_sends WHERE project_id = ?').run(pid);
  db.prepare('UPDATE wa_number SET paused_until = NULL, pause_reason = NULL, restricted_until = NULL, rewarm_until = NULL, health_score = 0, reply_check_at = NULL, delivery_check_at = NULL WHERE project_id = ?').run(pid);
};

before(async () => {
  const { getDB } = await import('../db.js');
  G = await import('../lib/waGuard.js');
  R = await import('../lib/waRules.js');
  db = getDB();
  pid = db.prepare('SELECT id FROM projects ORDER BY created_at LIMIT 1').get().id;
  G.saveLimits(pid, { windowStartHour: 0, windowEndHour: 24, blockFridayMorning: false, fridayOffKsa: false, warmup: false });
  G.getNumber(pid);
});
after(() => { db?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('first messages: at most 3 an hour and at least 4 minutes apart', () => {
  reset();
  const now = Date.now();
  assert.equal(G.gate(pid, { phone: phone(), newChat: true, now }).ok, true);
  send({ now: now - 2 * MIN });
  let g = G.gate(pid, { phone: phone(), newChat: true, now });
  assert.equal(g.ok, false);
  assert.match(g.reason, /4 min between first messages/);
  assert.ok(g.waitMs > 0 && g.waitMs <= 2 * MIN + 1000);
  assert.equal(G.gate(pid, { phone: phone(), newChat: false, now }).ok, true, 'follow-ups are not held by the first-message gap');
  db.prepare('UPDATE wa_sends SET sent_at = ? WHERE project_id = ?').run(now - 50 * MIN, pid);
  send({ now: now - 30 * MIN }); send({ now: now - 10 * MIN });
  g = G.gate(pid, { phone: phone(), newChat: true, now });
  assert.equal(g.ok, false);
  assert.match(g.reason, /New chats per hour \(3\)/);
});

test('WhatsApp logging the number out puts it in restriction mode: no outreach for 24 h, then a week at 5 a day', () => {
  reset();
  G._onEvent({ projectId: pid, type: 'open', phone: '201000000001' });
  G._onEvent({ projectId: pid, type: 'close', intentional: false, linked: true, loggedOut: true, statusCode: 401, reason: 'Connection Failure' });
  const h = G.healthStatus(pid);
  assert.equal(h.level, 'restricted');
  assert.ok(h.restricted_until > Date.now() + 23 * HOUR);
  assert.match(h.restricted_reason, /logged out/);
  for (const newChat of [true, false]) {
    const g = G.gate(pid, { phone: phone(), newChat });
    assert.equal(g.ok, false);
    assert.equal(g.code, 'restricted', 'follow-ups are blocked too');
  }
  G.clearRestriction(pid);
  assert.equal(G.gate(pid, { phone: phone(), newChat: false }).ok, true);
  const num = G.getNumber(pid);
  assert.ok(num.rewarm_until > Date.now() + 6 * DAY);
  assert.equal(R.warmupNewChatLimit(num, G.getLimits(pid)), R.REWARM_LIMIT, 'at most 5 a day for the week (the health score may lower it further)');
  assert.ok(R.dailyNewChatLimit(num, G.getLimits(pid)) <= R.REWARM_LIMIT);
});

test('a 403, a restriction close and a notice from WhatsApp all restrict the number', () => {
  for (const e of [
    { type: 'close', intentional: false, linked: true, statusCode: 403, reason: 'forbidden' },
    { type: 'close', intentional: false, linked: true, restricted: true, reason: 'restricted' },
    { type: 'restriction_notice', text: 'Your account is restricted' },
  ]) {
    reset();
    G._onEvent({ projectId: pid, ...e });
    assert.ok(G.getNumber(pid).restricted_until > Date.now(), JSON.stringify(e));
  }
  reset();
  G._onEvent({ projectId: pid, type: 'close', intentional: false, linked: true, statusCode: 428, reason: 'Connection Terminated' });
  assert.equal(G.getNumber(pid).restricted_until, null, 'an ordinary drop is not a restriction');
});

test('small batches and recent first messages do not trigger delivery penalties', () => {
  reset();
  const now = Date.now();
  for (let i = 0; i < 5; i++) send({ now: now - 3 * HOUR });
  for (let i = 0; i < 20; i++) send({ now: now - HOUR });
  G.checkRates(pid, now);
  const health = G.healthStatus(pid, now);
  assert.equal(health.new_chat_delivery_sample, 5);
  assert.equal(health.score, 0);
  assert.equal(health.paused_until, null);
});

test('low delivery of first messages pauses outreach for 48 h, with the reason', () => {
  reset();
  const now = Date.now();
  for (let i = 0; i < 30; i++) send({ now: now - 2 * HOUR - i * MIN, waMsgId: `D${i}` });
  db.prepare("UPDATE wa_sends SET delivered_at = sent_at + 1000 WHERE project_id = ? AND CAST(substr(wa_msg_id, 2) AS INTEGER) < 20").run(pid);
  G.checkRates(pid, now);
  const h = G.healthStatus(pid, now);
  assert.ok(h.paused_until > now + 47 * HOUR);
  assert.match(h.pause_reason, /67% of the last 30 first messages were delivered/);
  assert.match(G.gate(pid, { phone: phone(), newChat: true, now }).reason, /Outreach paused/);
  G.resumeOutreach(pid);
  assert.equal(G.gate(pid, { phone: phone(), newChat: false }).ok, true);
  G.checkRates(pid, now + 3 * DAY);
  assert.equal(G.healthStatus(pid, now + 3 * DAY).paused_until, null);
});

test('low replies are reported without penalizing health or pausing outreach', () => {
  reset();
  const now = Date.now();
  for (let i = 0; i < 40; i++) send({ now: now - 2 * DAY - i * MIN, waMsgId: `R${i}` });
  db.prepare('UPDATE wa_sends SET delivered_at = sent_at WHERE project_id = ?').run(pid);
  db.prepare("UPDATE wa_sends SET replied_at = sent_at + 1000 WHERE project_id = ? AND wa_msg_id IN ('R1', 'R2')").run(pid);
  G.checkRates(pid, now);
  const health = G.healthStatus(pid, now);
  assert.equal(health.reply_rate, 0.05);
  assert.equal(health.score, 0);
  assert.equal(health.paused_until, null);
});

test('a complaint reply pauses outreach and blocks that contact', () => {
  reset();
  const p = phone();
  const stage = db.prepare('SELECT id FROM stages WHERE project_id = ? LIMIT 1').get(pid).id;
  db.prepare("INSERT INTO leads (id, name, phone, phone_valid, stage_id, created_at, project_id) VALUES ('lead_angry', 'Angry', ?, 1, ?, ?, ?)").run(p, stage, Date.now(), pid);
  G.recordSent({ projectId: pid, phone: p, leadId: 'lead_angry', text: 'Hi, open on Fridays?', newChat: true });
  G._onIncoming(pid, p, 'who gave you my number? this is spam');
  assert.ok(G.getNumber(pid).paused_until > Date.now() + 47 * HOUR);
  assert.equal(db.prepare("SELECT do_not_contact FROM leads WHERE id = 'lead_angry'").get().do_not_contact, 1);
  assert.ok(db.prepare("SELECT 1 FROM wa_events WHERE project_id = ? AND type = 'complaint'").get(pid));
});

test('safe defaults reach existing workspaces: saved limits above them are pulled back (migration 024)', async () => {
  const { up } = await import('../migrations/024-safer-whatsapp.js');
  db.prepare("INSERT OR REPLACE INTO settings (project_id, key, value) VALUES (?, 'wa_limits', ?)").run(pid, JSON.stringify({ maxNewChatsPerDay: 40, windowStartHour: 8, windowEndHour: 22, minDelaySec: 60 }));
  up(db);
  const l = G.getLimits(pid);
  assert.deepEqual([l.maxNewChatsPerDay, l.maxNewChatsPerHour, l.windowStartHour, l.windowEndHour, l.minDelaySec], [15, 3, 10, 19, 60]);
  assert.ok(db.prepare("SELECT 1 FROM wa_events WHERE project_id = ? AND type = 'limits_tightened'").get(pid));
});
