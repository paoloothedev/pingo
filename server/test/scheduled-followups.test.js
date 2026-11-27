// lib/scheduledFollowups.js in-process against a throwaway DB. The WhatsApp transport is a stub: nothing is sent anywhere.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pingo-sfu-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.WA_AUTH_DIR = path.join(tmp, 'wa');
process.env.GMAPS_JOBS_FILE = path.join(tmp, 'jobs.json');
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

let db, S, I, G, F, pid, st;
const sent = [];
let waId = 0;
let ready = true;

function addLead(id, phone, over = {}) {
  db.prepare(`INSERT INTO leads (id, name, phone, phone_valid, stage_id, created_at, project_id, followup_message) VALUES (?, ?, ?, 1, ?, ?, ?, ?)`)
    .run(id, over.name || id, phone, over.stage_id || st.contacted, Date.now(), pid, over.followup_message ?? `Any news, ${id}?`);
  const cols = Object.keys(over).filter(k => !['name', 'stage_id', 'followup_message'].includes(k));
  if (cols.length) db.prepare(`UPDATE leads SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map(c => over[c]), id);
  return id;
}
const row = (id) => db.prepare('SELECT * FROM scheduled_followups WHERE id = ?').get(id);
// One earlier unanswered touch (the first message), `daysAgo` days back
const firstTouch = (phone, daysAgo) => G.recordSent({ projectId: pid, phone, leadId: null, waMsgId: `F${++waId}`, text: 'first', newChat: true, now: Date.now() - daysAgo * DAY });

before(async () => {
  const { getDB } = await import('../db.js');
  S = await import('../lib/scheduledFollowups.js');
  I = await import('../lib/waInbox.js');
  G = await import('../lib/waGuard.js');
  F = await import('../lib/followups.js');
  db = getDB();
  pid = db.prepare('SELECT id FROM projects ORDER BY created_at LIMIT 1').get().id;
  const stages = db.prepare('SELECT id, name FROM stages WHERE project_id = ? ORDER BY sort_order').all(pid);
  st = { contacted: stages.find(s => /^contacted$/i.test(s.name)).id, lost: stages.find(s => /^lost$/i.test(s.name)).id };
  G.saveLimits(pid, { windowStartHour: 0, windowEndHour: 24, blockFridayMorning: false, fridayOffKsa: false, warmup: false, maxMessagesPerHour: 100, maxMessagesPerMinute: 10, maxUnansweredTouches: 2, followUpDays: [4, 10] });
  I._setTransport({ ready: () => ready, exists: async () => true, send: async (p, jid, text) => { sent.push({ jid, text }); return { key: { id: `OUT${++waId}` } }; } });
  F.initFollowups();
  I.initWaInbox();
});
after(() => { setTimeout(() => process.exit(0), 50); });

test('schedule: validation, one open schedule per contact, reschedule replaces it and syncs the draft', () => {
  const a = addLead('lead_s_a', '966500000101');
  assert.equal(S.scheduleFollowup(pid, a, { sendAt: NaN }).status, 400);
  assert.equal(S.scheduleFollowup(pid, a, { sendAt: Date.now() - DAY }).status, 400, 'past');
  assert.equal(S.scheduleFollowup(pid, a, { sendAt: Date.now() + 200 * DAY }).status, 400, 'too far');
  assert.equal(S.scheduleFollowup(pid, 'nope', { sendAt: Date.now() + DAY }).status, 404);
  const empty = addLead('lead_s_empty', '966500000102', { followup_message: '' });
  assert.equal(S.scheduleFollowup(pid, empty, { sendAt: Date.now() + DAY }).status, 400, 'no draft, no text');
  const dnc = addLead('lead_s_dnc', '966500000103', { do_not_contact: 1 });
  assert.equal(S.scheduleFollowup(pid, dnc, { sendAt: Date.now() + DAY }).status, 409);
  const lost = addLead('lead_s_lost', '966500000104', { stage_id: st.lost });
  assert.equal(S.scheduleFollowup(pid, lost, { sendAt: Date.now() + DAY }).error, 'Lost');

  const one = S.scheduleFollowup(pid, a, { sendAt: Date.now() + DAY }).item;
  assert.equal(one.status, 'scheduled');
  const two = S.scheduleFollowup(pid, a, { sendAt: Date.now() + 2 * DAY, text: 'New text' }).item;
  assert.equal(two.id, one.id, 'rescheduled, not doubled');
  assert.equal(two.text, 'New text');
  assert.equal(db.prepare('SELECT followup_message FROM leads WHERE id = ?').get(a).followup_message, 'New text');
  assert.equal(S.listScheduled(pid, { status: 'open' }).filter(r => r.lead_id === a).length, 1);
  assert.equal(S.cancelScheduled(pid, one.id).item.status, 'cancelled');
  assert.equal(S.cancelScheduled(pid, one.id).status, 409, 'already cancelled');
  assert.equal(S.cancelScheduled('other_project', one.id).status, 404, 'scoped to the project');
});

test('a due follow-up goes out through the inbox and is counted; not-due ones wait', async () => {
  const b = addLead('lead_s_b', '966500000201');
  firstTouch('966500000201', 5);
  const due = S.scheduleFollowup(pid, b, { sendAt: Date.now() }).item;
  const c = addLead('lead_s_c', '966500000202');
  const notYet = S.scheduleFollowup(pid, c, { sendAt: Date.now() + DAY }).item;
  sent.length = 0;
  await S.runDue();
  assert.equal(row(due.id).status, 'sent');
  assert.ok(row(due.id).sent_at);
  assert.equal(row(notYet.id).status, 'scheduled');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, 'Any news, lead_s_b?');
  const lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(b);
  assert.equal(lead.followups_sent, 1);
  assert.equal(lead.followup_message, '', 'draft cleared like a manual send');
  assert.ok(db.prepare("SELECT 1 FROM wa_inbox_messages WHERE source = 'followup' AND text = ?").get('Any news, lead_s_b?'));
});

test('the anti-ban cadence applies: too early waits, too many ignored is skipped', async () => {
  const early = addLead('lead_s_early', '966500000301');
  firstTouch('966500000301', 1); // follow-up allowed from day 4
  const e = S.scheduleFollowup(pid, early, { sendAt: Date.now() }).item;
  const ign = addLead('lead_s_ign', '966500000302');
  firstTouch('966500000302', 20); firstTouch('966500000302', 15);
  const i = S.scheduleFollowup(pid, ign, { sendAt: Date.now() }).item;
  sent.length = 0;
  await S.sendOne(row(e.id));
  await S.sendOne(row(i.id));
  assert.equal(sent.length, 0, 'nothing sent');
  assert.equal(row(e.id).status, 'scheduled', 'waits');
  assert.match(row(e.id).reason, /^Waiting: Follow-up allowed from day/);
  assert.ok(row(e.id).send_at > Date.now() + 60 * MIN, 'tried again later');
  assert.equal(row(i.id).status, 'skipped');
  assert.match(row(i.id).reason, /Ignored/);
});

test('offline waits and retries; it gives up after a week', async () => {
  const o = addLead('lead_s_off', '966500000401');
  firstTouch('966500000401', 6);
  const s = S.scheduleFollowup(pid, o, { sendAt: Date.now() }).item;
  ready = false;
  try {
    assert.equal(await S.sendOne(row(s.id)), 'later');
    assert.equal(row(s.id).status, 'scheduled');
    assert.match(row(s.id).reason, /not connected/);
    db.prepare('UPDATE scheduled_followups SET send_at = ? WHERE id = ?').run(Date.now() - 8 * DAY, s.id);
    await S.sendOne(row(s.id));
    assert.equal(row(s.id).status, 'skipped');
    assert.match(row(s.id).reason, /Still blocked 7 days/);
  } finally { ready = true; }
});

test('skipped when they wrote, were messaged, opted out or were lost after it was scheduled', async () => {
  const r = addLead('lead_s_r', '966500000501');
  const sr = S.scheduleFollowup(pid, r, { sendAt: Date.now() }).item;
  db.prepare('UPDATE leads SET last_inbound_at = ? WHERE id = ?').run(Date.now() + 1000, r);
  const m = addLead('lead_s_m', '966500000502');
  const sm = S.scheduleFollowup(pid, m, { sendAt: Date.now() }).item;
  db.prepare('UPDATE leads SET last_outbound_at = ? WHERE id = ?').run(Date.now() + 1000, m);
  const d = addLead('lead_s_d', '966500000503');
  const sd = S.scheduleFollowup(pid, d, { sendAt: Date.now() }).item;
  db.prepare('UPDATE leads SET do_not_contact = 1 WHERE id = ?').run(d);
  const l = addLead('lead_s_l', '966500000504');
  const sl = S.scheduleFollowup(pid, l, { sendAt: Date.now() }).item;
  F.markLost(pid, l, { reason: 'no' });
  sent.length = 0;
  for (const s of [sr, sm, sd, sl]) await S.sendOne(row(s.id));
  assert.equal(sent.length, 0);
  assert.match(row(sr.id).reason, /wrote after/);
  assert.match(row(sm.id).reason, /messaged after/);
  assert.match(row(sd.id).reason, /Do not contact/);
  assert.equal(row(sl.id).reason, 'Lost');
  for (const s of [sr, sm, sd, sl]) assert.equal(row(s.id).status, 'skipped');
});

test('a send interrupted by a restart is marked failed, not sent twice', async () => {
  const x = addLead('lead_s_x', '966500000601');
  const s = S.scheduleFollowup(pid, x, { sendAt: Date.now() }).item;
  db.prepare("UPDATE scheduled_followups SET status = 'sending', updated_at = ? WHERE id = ?").run(Date.now() - 20 * MIN, s.id);
  sent.length = 0;
  await S.runDue();
  assert.equal(row(s.id).status, 'failed');
  assert.match(row(s.id).reason, /Interrupted/);
  assert.equal(sent.length, 0);
});

test('auto-schedule spreads them inside sending hours, per-day cap and gaps, after the cadence allows', () => {
  G.saveLimits(pid, { windowStartHour: 10, windowEndHour: 19, blockFridayMorning: false, fridayOffKsa: false });
  const ids = [];
  for (let n = 0; n < 7; n++) { const id = addLead(`lead_auto_${n}`, `9665000007${String(n).padStart(2, '0')}`); firstTouch(`9665000007${String(n).padStart(2, '0')}`, 5); ids.push(id); }
  const young = addLead('lead_auto_young', '966500000790'); firstTouch('966500000790', 1); ids.push(young);
  const ign = addLead('lead_auto_ign', '966500000791'); firstTouch('966500000791', 20); firstTouch('966500000791', 15); ids.push(ign);
  const noDraft = addLead('lead_auto_nodraft', '966500000792', { followup_message: '' }); ids.push(noDraft);
  const d0 = new Date(); const start = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate() + ((8 - d0.getUTCDay()) % 7 || 7)); // next Monday
  const r = S.autoSchedule(pid, ids, { perDay: 3, gapMin: 30, gapMax: 40, start, now: Date.now(), rand: () => 0.5 });
  assert.equal(r.scheduled.length, 8, JSON.stringify(r.skipped));
  assert.deepEqual(r.skipped.map(s => s.id).sort(), [ign, noDraft].sort());
  for (const p of r.scheduled) {
    assert.ok(p.send_at >= start);
    assert.equal(p.timezone, 'Asia/Riyadh');
    const h = (new Date(p.send_at).getUTCHours() + 3) % 24;
    assert.ok(h >= 10 && h < 18, `inside the window minus the last hour: ${h}`);
  }
  assert.ok(Object.values(r.days).every(n => n <= 3), JSON.stringify(r.days));
  const times = r.scheduled.map(p => p.send_at).sort((a, b) => a - b);
  for (let k = 1; k < times.length; k++) assert.ok(times[k] - times[k - 1] >= 30 * MIN || new Date(times[k]).getUTCDate() !== new Date(times[k - 1]).getUTCDate());
  assert.equal(S.listScheduled(pid, { status: 'open' }).filter(x => ids.includes(x.lead_id)).length, 8, 'saved');
  const dry = S.autoSchedule(pid, [ids[0]], { dryRun: true, start, now: Date.now() });
  assert.equal(dry.scheduled.length, 1);
  G.saveLimits(pid, { windowStartHour: 0, windowEndHour: 24 });
});

test('deleting a contact deletes its schedules', () => {
  const z = addLead('lead_s_z', '966500000801');
  const s = S.scheduleFollowup(pid, z, { sendAt: Date.now() + DAY }).item;
  db.prepare('DELETE FROM leads WHERE id = ?').run(z);
  assert.equal(row(s.id), undefined);
});
