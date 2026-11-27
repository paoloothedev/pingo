import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startServer, client } from './helpers.js';

let server, db, reportClient, other, root;
const DAY = 24 * 3600 * 1000;

before(async () => {
  server = await startServer();
  root = client(server.base);
  await root.login();
  const a = (await root.post('/projects', { name: 'Weekly report fixture' })).body;
  const b = (await root.post('/projects', { name: 'Isolated report fixture' })).body;
  reportClient = root.as(a.id);
  other = root.as(b.id);
  db = new Database(server.dbPath);
});

after(async () => { db?.close(); await server?.stop(); });

test('weekly report only uses recent workspace broadcasts and attributes outcomes once', async () => {
  const pid = reportClient.projectId;
  const otherId = other.projectId;
  const now = Date.now();
  const campaign = db.prepare('INSERT INTO campaigns (id, name, project_id, created_at) VALUES (?, ?, ?, ?)');
  campaign.run('weekly-old', 'Previous campaign', pid, now);
  campaign.run('weekly-current', 'Weekly Cairo', pid, now);
  campaign.run('weekly-other', 'Other workspace campaign', otherId, now);
  const job = db.prepare("INSERT INTO broadcast_jobs (id, campaign_id, project_id, message, status, created_at) VALUES (?, ?, ?, '', 'completed', ?)");
  job.run('weekly-job-old', 'weekly-old', pid, now);
  job.run('weekly-job-current', 'weekly-current', pid, now);
  job.run('weekly-job-other', 'weekly-other', otherId, now);
  const stages = db.prepare('SELECT id FROM stages WHERE project_id = ? ORDER BY sort_order LIMIT 1');
  const aStage = stages.get(pid).id;
  const bStage = stages.get(otherId).id;
  const lead = db.prepare('INSERT INTO leads (id, name, project_id, phone, category, created_at, last_inbound_at, stage_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const touch = db.prepare('INSERT INTO job_leads (job_id, lead_id, status, sent_at) VALUES (?, ?, ?, ?)');
  const send = db.prepare("INSERT INTO wa_sends (project_id, phone, lead_id, job_id, job_lead_id, text, sent_at, delivered_at, replied_at) VALUES (?, '201000000000', ?, ?, ?, ?, ?, ?, ?)");
  const inbound = now - 2000;
  const sent = now - DAY;
  for (const [id, reply, received] of [['weekly-lead-a', inbound, sent], ['weekly-lead-b', null, sent], ['weekly-lead-c', sent - DAY, null]]) {
    lead.run(id, id, pid, '201000000001', 'Dental clinic', now, reply, aStage);
    const idRow = touch.run('weekly-job-current', id, 'sent', sent).lastInsertRowid;
    send.run(pid, id, 'weekly-job-current', idRow, 'Hello from our team in Cairo', sent, received, reply);
  }
  touch.run('weekly-job-old', 'weekly-lead-a', 'sent', sent - DAY);
  touch.run('weekly-job-old', 'weekly-lead-b', 'pending', sent + 1000);
  lead.run('weekly-lead-stale', 'Stale', pid, '201000000003', 'Store', now, null, aStage);
  touch.run('weekly-job-old', 'weekly-lead-stale', 'sent', now - 8 * DAY);
  lead.run('weekly-lead-other', 'Other Contact', otherId, '966500000009', 'Retail', now, null, bStage);
  touch.run('weekly-job-other', 'weekly-lead-other', 'sent', sent);
  touch.run('weekly-job-current', 'weekly-lead-other', 'sent', sent);
  db.prepare("INSERT INTO meetings (id, project_id, lead_id, started_at, created_at, updated_at) VALUES ('weekly-meeting', ?, 'weekly-lead-a', ?, ?, ?)")
    .run(pid, inbound, now, now);
  db.prepare("INSERT INTO activities (id, project_id, entity_type, entity_id, type, created_at) VALUES ('weekly-activity', ?, 'contact', 'weekly-lead-a', 'meeting', ?)")
    .run(pid, inbound);
  const pipeline = db.prepare('SELECT id FROM pipelines WHERE project_id = ? LIMIT 1').get(pid).id;
  const stage = db.prepare('SELECT id FROM pipeline_stages WHERE pipeline_id = ? LIMIT 1').get(pipeline).id;
  db.prepare("INSERT INTO deals (id, project_id, pipeline_id, stage_id, title, contact_id, status, won_at, created_at, updated_at, stage_changed_at) VALUES ('weekly-win', ?, ?, ?, 'Fixture win', 'weekly-lead-a', 'won', ?, ?, ?, ?)")
    .run(pid, pipeline, stage, inbound, now, now, now);

  const response = await reportClient.get('/reports/campaign-weekly');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.end - response.body.start, 7 * DAY);
  assert.deepEqual(response.body.total, { sent: 3, delivered: 2, replied: 1, meeting: 1, won: 1 });
  assert.deepEqual(response.body.breakdowns.campaign.map(g => g.label), ['Weekly Cairo']);
  assert.deepEqual(response.body.breakdowns.country.map(g => g.label), ['Egypt']);
  assert.deepEqual(response.body.breakdowns.opening.map(g => g.label), ['Hello from our team']);
  assert.equal(response.body.suggestion.category, 'Dental clinic');
  assert.equal(response.body.suggestion.country, 'Egypt');
  assert.equal(response.body.suggestion.sent, 3);

  const b = await other.get('/reports/campaign-weekly');
  assert.equal(b.status, 200);
  assert.equal(b.body.total.sent, 1);
  assert.equal(b.body.total.won, 0);
  assert.deepEqual(b.body.breakdowns.campaign.map(g => g.label), ['Other workspace campaign']);
  assert.equal(b.body.suggestion, null);
});
