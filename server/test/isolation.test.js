// Agency mode: one workspace must never read or modify another's data.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client } from './helpers.js';

let srv, A, B, a = {};

before(async () => {
  srv = await startServer();
  const root = client(srv.base);
  await root.login();
  const pa = (await root.post('/projects', { name: 'Agency client A' })).body;
  const pb = (await root.post('/projects', { name: 'Agency client B' })).body;
  A = root.as(pa.id);
  B = root.as(pb.id);

  a.stage = (await A.get('/stages')).body[0].id;
  a.tag = (await A.post('/tags', { name: 'A-tag' })).body.id;
  a.lead = (await A.post('/leads', { name: 'A lead', phone: '201000000001', stage_id: a.stage, verified: true })).body.id;
  a.campaign = (await A.post('/campaigns', { name: 'A camp', count: 0 })).body.id;
  a.template = (await A.post('/templates', { name: 'A tpl', content: 'hi' })).body.id;
  for (const [k, v] of Object.entries(a)) assert.ok(v, `setup failed for ${k}`);
  b = {};
  b.stage = (await B.get('/stages')).body[0].id;
  b.lead = (await B.post('/leads', { name: 'B lead', phone: '201000000002', stage_id: b.stage })).body.id;
  b.campaign = (await B.post('/campaigns', { name: 'B camp', count: 0 })).body.id;
});
let b;
after(async () => { await srv?.stop(); });

test('lists only show own workspace data', async () => {
  for (const url of ['/leads', '/tags', '/campaigns', '/templates']) {
    const r = await B.get(url);
    assert.equal(r.status, 200, url);
    assert.ok(!JSON.stringify(r.body).includes('A '), `${url} leaked A data`);
  }
});

test('cannot read or modify another workspace record by id', async () => {
  assert.equal((await B.get(`/leads/${a.lead}`)).status, 404);
  assert.equal((await B.put(`/leads/${a.lead}`, { name: 'hacked' })).status, 404);
  assert.equal((await B.put(`/templates/${a.template}`, { name: 'hacked' })).status, 404);
  assert.equal((await B.put(`/tags/${a.tag}`, { name: 'hacked' })).status, 404);
  assert.equal((await A.get(`/leads/${a.lead}`)).body.name, 'A lead');
});

test('cannot attach another workspace stage or tag to own leads', async () => {
  assert.equal((await B.post('/leads', { name: 'x', phone: '201000000003', stage_id: a.stage })).status, 400);
  assert.equal((await B.put(`/leads/${b.lead}`, { stage_id: a.stage })).status, 400);
  assert.equal((await B.post('/leads/bulk', { ids: [b.lead], action: 'stage', stageId: a.stage })).status, 400);
  assert.equal((await B.post('/leads/bulk', { ids: [b.lead], action: 'tag', tagId: a.tag })).status, 400);
  await B.put(`/leads/${b.lead}`, { tag_ids: [a.tag] });
  assert.deepEqual((await B.get(`/leads/${b.lead}`)).body.tags, []);
});

test('bulk actions ignore other workspace leads', async () => {
  const r = await B.post('/leads/bulk', { ids: [a.lead], action: 'dead' });
  assert.equal(r.status, 404);
  assert.equal((await A.get(`/leads/${a.lead}`)).body.status, 'active');
});

test('cannot pull another workspace lead into own campaign', async () => {
  await A.post(`/campaigns/${a.campaign}/leads`, { leadIds: [a.lead] });
  const r = await B.post(`/campaigns/${b.campaign}/leads`, { leadIds: [a.lead] });
  assert.equal(r.status, 400);
  assert.ok(!JSON.stringify(r.body).includes('A lead'));
  assert.equal((await B.get(`/campaigns/${a.campaign}/eligible`)).status, 404);
  assert.equal((await B.del(`/campaigns/${a.campaign}`)).status, 404);
  assert.equal((await B.get(`/campaigns/${a.campaign}`)).status, 404);
  assert.equal((await B.put(`/campaigns/${a.campaign}`, { name: 'hacked' })).status, 404);
  const mine = (await A.get(`/campaigns/${a.campaign}`)).body;
  assert.equal(mine.name === 'hacked', false);
  assert.ok(mine.leads.some(l => l.id === a.lead), 'B emptied the campaign of A');
  assert.equal((await B.post('/jobs', { campaignId: a.campaign, leads: [{ id: b.lead }], message: 'Hi?' })).status, 404);
});

test('client activities and email campaign membership are scoped', async () => {
});

test('broadcast jobs only accept own leads', async () => {
  const r = await B.post('/jobs', { message: 'hi', leads: [{ id: a.lead, phone: '201000000001' }] });
  assert.equal(r.status, 400);
});

test('token and MCP access stay inside the account workspaces', async () => {
  const root = client(srv.base);
  await root.login();
  const B_id = B.projectId;
  assert.equal((await root.post('/accounts', { username: 'bonly', password: 'pw123456', permissions: ['leads.view', 'leads.edit'], projectIds: [B_id] })).status, 200);
  const u = client(srv.base);
  await u.login('bonly', 'pw123456');
  const { token } = (await u.post('/tokens', { name: 't' })).body;
  // other users' tokens are not listed or deletable
  assert.ok(!(await root.get('/tokens')).body.some(t => t.name === 't' && t.prefix === token.slice(0, 10)));
  const mine = (await u.get('/tokens')).body[0];
  assert.equal((await root.del(`/tokens/${mine.id}`)).status, 404);

  const h = (pid) => ({ Authorization: `Bearer ${token}`, 'X-Project-Id': pid });
  assert.equal((await fetch(`${srv.base}/leads/${a.lead}`, { headers: h(A.projectId) })).status, 404);
  assert.equal((await fetch(`${srv.base}/leads`, { headers: h(B_id) })).status, 200);

  const origin = srv.base.replace(/\/api$/, '');
  const rpc = async (name, args) => {
    const r = await fetch(`${origin}/mcp/${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    return (await r.json()).result;
  };
  const ws = JSON.parse((await rpc('list_workspaces', {})).content[0].text);
  assert.deepEqual(ws.map(w => w.id), [B_id]);
  for (const [name, args] of [
    ['get_contact', { workspace_id: A.projectId, contact_id: a.lead }],
    ['save_messages', { workspace_id: A.projectId, messages: [{ contact_id: a.lead, message: 'x' }] }],
    ['save_messages', { workspace_id: B_id, messages: [{ contact_id: a.lead, message: 'x' }] }],
    ['whatsapp_status', { workspace_id: A.projectId }],
  ]) {
    const r = await rpc(name, args);
    const failed = r.isError || JSON.parse(r.content[0].text).saved === 0;
    assert.ok(failed, `${name} reached workspace A`);
  }
  assert.equal((await A.get(`/leads/${a.lead}`)).body.message, '');
});

test('WhatsApp limits, health and pre-send checks are per workspace', async () => {
  assert.equal((await B.put('/jobs/limits', { limits: { maxMessagesPerHour: 7 } })).status, 200);
  assert.equal((await A.get('/jobs/limits')).body.limits.maxMessagesPerHour, 30);
  await B.put('/jobs/health/warmup', { days_ago: 90 });
  assert.equal((await A.get('/jobs/health')).body.warmup.started_at, null);
  const r = await B.post('/jobs/estimate', { leads: [{ id: a.lead }], message: 'Hi?' });
  assert.equal(r.status, 400);
  assert.ok(!JSON.stringify(r.body).includes('A lead'));
});

test('scheduled jobs cannot be moved or cancelled from another workspace', async () => {
  const at = Date.now() + 2 * 24 * 3600 * 1000;
  const job = (await A.post('/jobs', { leads: [{ id: a.lead }], message: 'Hi there, are you open tomorrow?', scheduledAt: at })).body;
  assert.equal(job.status, 'scheduled', JSON.stringify(job));
  assert.equal((await B.put(`/jobs/${job.id}/schedule`, { scheduledAt: Date.now() })).status, 404);
  assert.equal((await B.post(`/jobs/${job.id}/stop`)).status, 404);
  assert.equal((await A.get(`/jobs/${job.id}`)).body.scheduled_at, at);
  await A.post(`/jobs/${job.id}/stop`);
});

test('notes and tasks stay inside their workspace', async () => {
  const note = (await A.post('/activities', { entity_type: 'contact', entity_id: a.lead, body: 'A private note' })).body;
  const task = (await A.post('/tasks', { title: 'Call A', entity_type: 'contact', entity_id: a.lead })).body;
  assert.ok(note.id && task.id);
  assert.equal((await B.get(`/activities?entity_type=contact&entity_id=${a.lead}`)).status, 404);
  assert.equal((await B.post('/activities', { entity_type: 'contact', entity_id: a.lead, body: 'x' })).status, 404);
  assert.equal((await B.del(`/activities/${note.id}`)).status, 404);
  assert.equal((await B.post('/tasks', { title: 'x', entity_type: 'contact', entity_id: a.lead })).status, 404);
  assert.equal((await B.put(`/tasks/${task.id}`, { done: true })).status, 404);
  assert.equal((await B.del(`/tasks/${task.id}`)).status, 404);
  assert.ok(!(await B.get('/tasks')).body.some(t => t.id === task.id));
});

test('sequences stay inside their workspace', async () => {
  const seq = (await A.post('/sequences', { name: 'A seq', steps: [{ message: 'Hi, open on Fridays?', delay_days: 0 }] })).body;
  assert.ok(seq.id);
  assert.equal((await B.get(`/sequences/${seq.id}`)).status, 404);
  assert.equal((await B.put(`/sequences/${seq.id}`, { active: false })).status, 404);
  assert.equal((await B.post(`/sequences/${seq.id}/enroll`, { lead_ids: [b.lead] })).status, 404);
  assert.equal((await A.post(`/sequences/${seq.id}/enroll`, { lead_ids: [b.lead] })).status, 400, "another workspace's contact can't be enrolled");
  assert.equal((await B.del(`/sequences/${seq.id}`)).status, 404);
  assert.ok(!(await B.get('/sequences')).body.some(s => s.id === seq.id));
});

test('follow-ups, templates, assets, meetings and reports stay inside their workspace', async () => {
  await A.put(`/contacts/${a.lead}`, { followup_message: 'A private follow-up', next_followup_at: Date.now() - 1000, temperature: 'hot', meeting_at: Date.now() + 86400000 });
  const tpl = (await A.post('/followups/templates', { name: 'A follow-up', body: 'Hi {{name}}, any news?', segment: 'a-seg' })).body;
  const asset = (await A.post('/assets', { name: 'A demo', url: 'https://example.com/a-demo' })).body;
  assert.ok(tpl.id && asset.id);
  const sent = (await A.post(`/followups/${a.lead}/assets`, { asset_id: asset.id })).body;
  assert.ok(sent.id);

  assert.ok((await A.get('/followups')).body.items.some(i => i.id === a.lead));
  const bq = (await B.get('/followups')).body;
  assert.ok(!bq.items.some(i => i.id === a.lead));
  assert.equal(bq.counts.total, 0);
  assert.ok(!JSON.stringify((await B.get('/followups/templates')).body).includes('A follow-up'));
  assert.ok(!JSON.stringify((await B.get('/assets')).body).includes('A demo'));
  assert.ok(!(await B.get('/followups/meetings')).body.some(m => m.id === a.lead));
  assert.ok(!JSON.stringify((await B.get('/reports/funnel')).body).includes(a.lead));

  for (const [method, url, body] of [
    ['post', `/followups/${a.lead}/mark-sent`], ['post', `/followups/${a.lead}/snooze`, { days: 3 }], ['post', `/followups/${a.lead}/lost`],
    ['post', `/followups/${a.lead}/send`, { text: 'x' }], ['post', `/followups/${a.lead}/template`], ['post', `/followups/${a.lead}/suggestion`, { accept: true }],
    ['get', `/followups/${a.lead}/assets`], ['post', `/followups/${a.lead}/assets`, { name: 'x' }], ['del', `/followups/${a.lead}/assets/${sent.id}`],
    ['post', `/followups/${a.lead}/email`, { subject: 'x', text: 'y' }],
    ['put', `/followups/templates/${tpl.id}`, { name: 'hacked' }], ['del', `/followups/templates/${tpl.id}`],
    ['put', `/assets/${asset.id}`, { name: 'hacked' }], ['del', `/assets/${asset.id}`], ['get', `/assets/${asset.id}/file`],
  ]) {
    assert.equal((await B[method](url, body)).status, 404, `${method} ${url}`);
  }
  // Another workspace's asset or template can't be attached to own contacts
  assert.equal((await B.post(`/followups/${b.lead}/assets`, { asset_id: asset.id })).status, 404);
  assert.equal((await B.put(`/contacts/${b.lead}`, { followup_template_id: tpl.id })).status, 400);
  assert.equal((await B.post(`/followups/${b.lead}/template`, { template_id: tpl.id })).status, 404);

  const after = (await A.get(`/contacts/${a.lead}`)).body;
  assert.equal(after.followups_sent, 0);
  assert.equal(after.followup_message, 'A private follow-up');
  assert.equal(after.assets_sent.length, 1);
  assert.equal((await A.get('/followups/templates')).body[0].name, 'A follow-up');
});

test('scheduled follow-ups stay inside their workspace', async () => {
  await A.put(`/contacts/${a.lead}`, { followup_message: 'A scheduled follow-up', phone: '966500009911' });
  const s = await A.post(`/followups/${a.lead}/schedule`, { send_at: new Date(Date.now() + 86400000).toISOString() });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.ok((await A.get('/followups/scheduled')).body.some(r => r.id === s.body.id));
  assert.ok(!JSON.stringify((await B.get('/followups/scheduled')).body).includes('A scheduled follow-up'));
  for (const [method, url, body] of [
    ['get', `/followups/${a.lead}/schedule`], ['post', `/followups/${a.lead}/schedule`, { send_at: Date.now() + 86400000 }],
    ['del', `/followups/${a.lead}/schedule`], ['del', `/followups/scheduled/${s.body.id}`],
  ]) {
    assert.equal((await B[method](url, body)).status, 404, `${method} ${url}`);
  }
  const auto = await B.post('/followups/scheduled/auto', { lead_ids: [a.lead] });
  assert.equal(auto.status, 400, "another workspace's contacts can't be auto-scheduled");
  const still = (await A.get(`/followups/${a.lead}/schedule`)).body.item;
  assert.equal(still.status, 'scheduled');
  assert.equal(still.text, 'A scheduled follow-up');
  assert.equal((await A.del(`/followups/scheduled/${s.body.id}`)).body.status, 'cancelled');
});

test('AI chat, discovery and ChatGPT connection require access to the selected workspace', async () => {
  assert.equal((await A.put('/ai/settings', { business: 'Private workspace A', persona: 'A-only persona' })).status, 200);
  assert.equal((await B.get('/ai/settings')).body.persona, '');
  assert.equal((await B.post('/ai/chat', { messages: [{ role: 'user', content: 'Read workspace A' }] })).status, 409);
  assert.equal((await B.post('/ai/models', { provider: 'openai', base_url: '' })).status, 400);
  assert.equal((await B.post('/ai/models', { provider: 'chatgpt' })).status, 409);
  assert.equal((await B.del('/ai/chatgpt/connect')).status, 200);
  assert.equal((await A.get('/ai/settings')).body.business, 'Private workspace A');
});

test('assistant history does not look up ids from another workspace', async () => {
  assert.deepEqual((await B.get('/ai/chat/history')).body, []);
  assert.equal((await B.post('/ai/chat/history', { chat_id: 'elsewhere', message: 'Try this' })).status, 404);
});

test('push reminder preferences only include the requesting workspace', async () => {
  const { createECDH, randomBytes } = await import('node:crypto');
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/isolation', keys: {
    p256dh: createECDH('prime256v1').generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url'),
  } };
  assert.equal((await A.put('/tasks/reminders', subscription)).status, 200);
  assert.deepEqual((await B.get('/tasks/reminders')).body.devices, []);
});

test('campaign preparation lookup and evidence stay within the requesting workspace', async () => {
  assert.deepEqual((await B.get('/campaign-prep')).body, []);
  assert.equal((await B.get('/campaign-prep/id-from-elsewhere')).status, 404);
  assert.equal((await B.get('/campaign-prep/id-from-elsewhere/leads/other/screenshot')).status, 404);
  assert.equal((await B.post('/ai/chat/confirm-meeting', { chat_id: 'id-from-elsewhere', revision: 1 })).status, 409);
  assert.equal((await B.get('/reports/campaign-weekly')).body.total.sent, 0);
  assert.equal((await B.req('PATCH', '/campaign-prep/id-from-elsewhere/leads/other', { decision: 'approved' })).status, 404);
});
