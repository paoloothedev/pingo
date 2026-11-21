// Follow-up sequences, in-process against a throwaway DB. WhatsApp is not connected, so nothing can be sent.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pingo-seq-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.WA_AUTH_DIR = path.join(tmp, 'wa');
process.env.GMAPS_JOBS_FILE = path.join(tmp, 'jobs.json');
const DAY = 24 * 3600 * 1000;

let db, S, G, pid, leads;
before(async () => {
  const { getDB } = await import('../db.js');
  S = await import('../lib/sequences.js');
  G = await import('../lib/waGuard.js');
  db = getDB();
  pid = db.prepare('SELECT id FROM projects ORDER BY created_at LIMIT 1').get().id;
  const stage = db.prepare('SELECT id FROM stages WHERE project_id = ? LIMIT 1').get(pid).id;
  G.saveLimits(pid, { windowStartHour: 0, windowEndHour: 24, blockFridayMorning: false, warmup: false });
  leads = ['201000005001', '201000005002', '201000005003'].map((phone, i) => {
    const id = `lead_seq${i}`;
    db.prepare('INSERT INTO leads (id, name, phone, phone_valid, stage_id, created_at, project_id, do_not_contact) VALUES (?, ?, ?, 1, ?, ?, ?, ?)')
      .run(id, `Shop ${i}`, phone, stage, Date.now(), pid, i === 2 ? 1 : 0);
    return id;
  });
  db.prepare(`INSERT INTO sequences (id, project_id, name, steps, active, created_at, updated_at) VALUES ('seq_t', ?, 'Follow up', ?, 1, ?, ?)`)
    .run(pid, JSON.stringify([{ message: 'Hi {{name}}, do you take orders on WhatsApp?', delay_days: 0 }, { message: 'Just checking in, any questions?', delay_days: 3 }]), Date.now(), Date.now());
});
after(() => { setTimeout(() => process.exit(0), 50); });

test('steps are validated', () => {
  assert.match(S.parseSteps([]).error, /at least one/);
  assert.match(S.parseSteps([{ message: 'a' }, { message: 'b', delay_days: 0 }]).error, /at least 1 day/);
  assert.equal(S.parseSteps([{ message: 'a' }, { message: 'b', delay_days: 2 }]).steps.length, 2);
});

test('enrol skips opted-out contacts and people already in a sequence', () => {
  const r = S.enroll(pid, 'seq_t', leads);
  assert.equal(r.enrolled, 2);
  assert.equal(r.skipped[0].reason, 'Do not contact');
  assert.equal(S.enroll(pid, 'seq_t', [leads[0]]).skipped[0].reason, 'Already in a sequence');
});

test('a due step becomes a normal broadcast tagged with the sequence, then waits for the next step', () => {
  assert.equal(S.runDueSteps(Date.now() + 1000), 1);
  const job = db.prepare("SELECT * FROM broadcast_jobs WHERE sequence_id = 'seq_t'").get();
  assert.equal(job.name, 'Follow up · step 1');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM job_leads WHERE job_id = ?').get(job.id).n, 2);
  const e = db.prepare("SELECT * FROM sequence_enrollments WHERE lead_id = ?").get(leads[0]);
  assert.equal(e.step_index, 1);
  assert.ok(e.next_at > Date.now() + 2.9 * DAY);
  assert.equal(S.runDueSteps(Date.now() + 1000), 0, 'nothing due until the wait is over');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wa_sends').get().n, 0, 'nothing was sent');
});

test('a reply stops the sequence and drops its queued messages', () => {
  const r = S.onReply(pid, leads[0]);
  assert.equal(r.stopped, 1);
  assert.equal(r.dropped, 1);
  assert.equal(db.prepare('SELECT status FROM sequence_enrollments WHERE lead_id = ?').get(leads[0]).status, 'replied');
  assert.equal(db.prepare("SELECT status FROM job_leads WHERE lead_id = ?").get(leads[0]).status, 'skipped');
});

test('the last step completes the enrolment', () => {
  assert.equal(S.runDueSteps(Date.now() + 4 * DAY), 1);
  const e = db.prepare('SELECT * FROM sequence_enrollments WHERE lead_id = ?').get(leads[1]);
  assert.equal(e.status, 'completed');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM broadcast_jobs WHERE sequence_id = 'seq_t'").get().n, 2);
});
