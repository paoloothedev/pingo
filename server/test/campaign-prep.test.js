import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { startServer, client } from './helpers.js';

let srv, A, B, db, stepCampaignRun;
before(async () => {
  process.env.WORKER = 'off';
  process.env.ALLOW_DEFAULT_PASSWORD = '1';
  srv = await startServer();
  process.env.DB_PATH = srv.dbPath;
  process.env.GMAPS_JOBS_FILE = path.join(path.dirname(srv.dbPath), 'fixture-worker-jobs.json');
  const root = client(srv.base);
  await root.login();
  A = root.as((await root.post('/projects', { name: 'Audit A' })).body.id);
  B = root.as((await root.post('/projects', { name: 'Audit B' })).body.id);
  db = (await import('../db.js')).getDB();
  ({ stepCampaignRun } = await import('../lib/campaignPrep.js'));
});
after(async () => { db?.close(); await srv?.stop(); });

test('campaign preparation finds, deduplicates, audits, drafts and waits for review', async () => {
  const plan = { name: 'Cairo dentists', business_type: 'dentists', area: 'Cairo', lead_limit: 2 };
  assert.equal((await A.post('/campaign-prep', { plan: { ...plan, lead_limit: 21 } })).status, 400);
  const created = await A.post('/campaign-prep', { plan });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const { id, campaign_id: campaignId } = created.body;
  assert.equal((await A.post('/campaign-prep', { plan })).status, 409);
  assert.deepEqual((await B.get('/campaign-prep')).body, []);
  assert.equal((await B.get(`/campaign-prep/${id}`)).status, 404);
  assert.equal((await A.get(`/campaigns/${campaignId}`)).body.leads.length, 0);

  const job = { id: 'fixture-map', projectId: A.projectId, status: 'completed', results: [
    { title: 'Nile Dental', phone: '+201000000001', category: 'Dentist', website: 'https://example.com/nile', review_rating: 4.9, review_count: 60 },
    { title: 'Nile Dental duplicate', phone: '+201000000001', website: 'https://example.com/nile' },
    { title: 'Cairo Dental', phone: '+201000000002', category: 'Dentist', review_rating: 4.7, review_count: 25 },
    { title: 'Closed clinic', phone: '+201000000003', status: 'Permanently closed' },
  ] };
  const called = [];
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const deps = {
    createMapJob: (name, queries, options, projectId) => {
      assert.deepEqual(queries, ['dentists in Cairo']);
      assert.equal(projectId, A.projectId);
      assert.equal(options.autoImport, false);
      return job;
    },
    getMapJob: () => job,
    audit: async url => {
      called.push(url);
      if (!url) return { status: 'missing', url: '', pages: [], findings: [], screenshot: null };
      return { status: 'checked', url, pages: [{ url, title: 'Nile Dental' }],
        findings: [{ title: 'Booking', evidence: 'The homepage did not show a booking link.', url }], screenshot: jpeg.toString('base64') };
    },
    draft: async (_projectId, prompt) => {
      assert.match(prompt.prompt, /<website>/);
      return { message: 'Hi, would it help to make your bookings easier to find?' };
    },
    notify: async (projectId, accountId, notifiedCampaign) => {
      assert.equal(projectId, A.projectId);
      assert.ok(accountId);
      assert.equal(notifiedCampaign, campaignId);
      called.push('notified');
    },
  };
  for (let step = 0; step < 8 && await stepCampaignRun(A.projectId, id, deps); step++);
  assert.deepEqual(called, ['https://example.com/nile', '', 'notified']);
  const ready = (await A.get(`/campaign-prep/${id}`)).body;
  assert.equal(ready.status, 'ready');
  assert.equal(ready.reviewed, 2);
  assert.equal(ready.total, 2);
  assert.equal(ready.leads[0].decision, 'pending');
  assert.ok(ready.leads[0].has_screenshot);
  const screenshot = `/campaign-prep/${id}/leads/${ready.leads[0].id}/screenshot`;
  assert.equal((await B.get(screenshot)).status, 404);
  assert.equal((await A.get(screenshot)).status, 200);
  const contact = await A.get(`/contacts/${ready.leads[0].lead_id}`);
  assert.equal(contact.body.message, '');
  const notes = await A.get(`/activities?entity_type=contact&entity_id=${ready.leads[0].lead_id}`);
  assert.ok(notes.body.some(note => note.body.includes('did not show a booking link')));
  const review = lead => `/campaign-prep/${id}/leads/${lead.id}`;
  assert.equal((await B.req('PATCH', review(ready.leads[0]), { decision: 'approved' })).status, 404);
  assert.equal((await A.req('PATCH', review(ready.leads[0]), { decision: 'approved', draft: 'Go to https://example.test' })).status, 400);
  const approved = await A.req('PATCH', review(ready.leads[0]), { decision: 'approved' });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.approved, 1);
  const skipped = await A.req('PATCH', review(ready.leads[1]), { decision: 'skipped' });
  assert.equal(skipped.body.skipped, 1);
  assert.equal((await A.get(`/campaigns/${campaignId}`)).body.leads.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM broadcast_jobs WHERE project_id = ?').get(A.projectId).n, 0);
  assert.equal(await stepCampaignRun(A.projectId, id, deps), false);

  const backup = (await A.get('/export')).body;
  assert.equal(backup.campaign_runs.length, 1);
  assert.equal((await B.post('/import/backup', backup)).status, 200);
  const restored = (await B.get('/campaign-prep')).body[0];
  assert.notEqual(restored.id, id);
  assert.notEqual(restored.campaign_id, campaignId);
  assert.equal(restored.approved, 1);
});
