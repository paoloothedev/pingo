// Personal access tokens, the per-contact message field and the MCP endpoint (server/mcp.js).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, client } from './helpers.js';

let srv, root, pid, token, origin;

async function mcp(t, { inUrl = true } = {}) {
  const url = new URL(inUrl ? `${origin}/mcp/${t}` : `${origin}/mcp`);
  const transport = new StreamableHTTPClientTransport(url, inUrl ? {} : { requestInit: { headers: { Authorization: `Bearer ${t}` } } });
  const c = new Client({ name: 'test', version: '1.0.0' });
  await c.connect(transport);
  return c;
}

async function call(c, name, args = {}) {
  const r = await c.callTool({ name, arguments: args });
  const text = r.content[0].text;
  let data = text;
  try { data = JSON.parse(text); } catch {}
  return { error: !!r.isError, data };
}

before(async () => {
  srv = await startServer();
  origin = srv.base.replace(/\/api$/, '');
  root = client(srv.base);
  await root.login();
  pid = (await root.post('/projects', { name: 'MCP ws' })).body.id;
  const r = await root.post('/tokens', { name: 'test' });
  assert.equal(r.status, 201);
  token = r.body.token;
  assert.match(token, /^ldk_[0-9a-f]{64}$/);
});
after(async () => { await srv?.stop(); });

test('message field is saved, filtered and returned', async () => {
  const W = root.as(pid);
  const lead = (await W.post('/contacts', { name: 'Msg target', phone: '201000000050' })).body;
  assert.equal(lead.message, '');
  const put = await W.put(`/contacts/${lead.id}`, { message: 'Hello Msg target' });
  assert.equal(put.body.message, 'Hello Msg target');
  const withMsg = (await W.get('/contacts?hasMessage=yes')).body.map(c => c.id);
  const without = (await W.get('/contacts?hasMessage=no')).body.map(c => c.id);
  assert.ok(withMsg.includes(lead.id));
  assert.ok(!without.includes(lead.id));
});

test('tokens: listed without the secret, bearer auth works on /api, revoked token is rejected', async () => {
  const list = (await root.get('/tokens')).body;
  assert.ok(list.length >= 1);
  assert.ok(!JSON.stringify(list).includes(token));
  const r = await fetch(`${srv.base}/projects`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(r.status, 200);
  const bad = await fetch(`${srv.base}/projects`, { headers: { Authorization: 'Bearer ldk_nope' } });
  assert.equal(bad.status, 401);

  const tmp = (await root.post('/tokens', { name: 'tmp' })).body;
  assert.equal((await root.del(`/tokens/${tmp.id}`)).status, 200);
  assert.equal((await fetch(`${srv.base}/projects`, { headers: { Authorization: `Bearer ${tmp.token}` } })).status, 401);
});

test('mcp rejects missing or bad tokens', async () => {
  const r = await fetch(`${origin}/mcp/ldk_bad`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 401);
  assert.equal((await fetch(`${origin}/mcp`, { method: 'POST', body: '{}' })).status, 401);
});

test('mcp: list tools, read workspaces, create contacts and save messages', async () => {
  const c = await mcp(token);
  const names = (await c.listTools()).tools.map(t => t.name);
  for (const n of ['list_workspaces', 'workspace_overview', 'list_contacts', 'save_messages', 'start_maps_scrape', 'import_maps_job', 'api_request']) {
    assert.ok(names.includes(n), n);
  }
  const wss = (await call(c, 'list_workspaces')).data;
  assert.ok(wss.some(w => w.id === pid));

  const overview = (await call(c, 'workspace_overview', { workspace_id: pid })).data;
  assert.ok(Array.isArray(overview.stages) && overview.stages.length);

  const created = await call(c, 'create_contact', { workspace_id: pid, name: 'Cafe Nile', phone: '201000000051', notes: 'Loves espresso', message: 'first' });
  assert.equal(created.error, false, JSON.stringify(created.data));
  const id = created.data.id;
  assert.equal(created.data.message, 'first');

  const saved = (await call(c, 'save_messages', { workspace_id: pid, messages: [{ contact_id: id, message: 'Hi Cafe Nile, …' }, { contact_id: 'nope', message: 'x' }] })).data;
  assert.equal(saved.saved, 1);
  assert.equal(saved.failed.length, 1);

  const list = (await call(c, 'list_contacts', { workspace_id: pid, has_message: 'yes', search: 'Nile' })).data;
  assert.equal(list.total, 1);
  assert.equal(list.items[0].message, 'Hi Cafe Nile, …');
  assert.ok(list.items[0].stage);

  const viaApi = (await call(c, 'api_request', { method: 'GET', path: `/contacts/${id}`, workspace_id: pid })).data;
  assert.equal(viaApi.notes, 'Loves espresso');
  assert.equal((await call(c, 'api_request', { method: 'POST', path: '/tokens', body: {} })).error, true);
  assert.equal((await call(c, 'api_request', { method: 'GET', path: '/../mcp' })).error, true);

  const jobs = await call(c, 'list_maps_jobs', { workspace_id: pid });
  assert.equal(jobs.error, false);
  await c.close();
});

test('mcp works with a bearer header too', async () => {
  const c = await mcp(token, { inUrl: false });
  assert.ok((await call(c, 'list_workspaces')).data.length);
  await c.close();
});

test('mcp: preview, schedule, reschedule and cancel a WhatsApp broadcast; tune limits', async () => {
  const c = await mcp(token);
  const W = root.as(pid);
  const ids = [];
  for (const [i, name] of ['Bakery Sun', 'Salon Rose'].entries()) {
    const r = await W.post('/contacts', { name, phone: `20100000007${i}` });
    ids.push(r.body.id);
    await W.put(`/contacts/${r.body.id}`, { message: `Hi ${name}, do you take orders on WhatsApp?` });
  }
  const names = (await c.listTools()).tools.map(t => t.name);
  for (const n of ['preview_broadcast', 'send_broadcast', 'list_broadcasts', 'manage_broadcast', 'whatsapp_limits']) assert.ok(names.includes(n), n);

  const preview = await call(c, 'preview_broadcast', { workspace_id: pid, contact_ids: ids, message: '{{message}}' });
  assert.equal(preview.error, false, JSON.stringify(preview.data));
  assert.deepEqual(preview.data.problems, []);
  assert.equal(preview.data.new_chats, 2);
  assert.ok(preview.data.estimate);
  const bad = (await call(c, 'preview_broadcast', { workspace_id: pid, contact_ids: ids, message: 'Visit https://x.com now.' })).data;
  assert.ok(bad.problems.some(p => p.code === 'link'));

  // Never sends without an explicit confirmation flag
  assert.equal((await call(c, 'send_broadcast', { workspace_id: pid, contact_ids: ids, message: '{{message}}' })).error, true);
  assert.equal((await call(c, 'send_broadcast', { workspace_id: pid, contact_ids: ids, message: '{{message}}', send_at: 'tomorrow-ish', user_confirmed: true })).error, true);

  const when = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
  const job = await call(c, 'send_broadcast', { workspace_id: pid, contact_ids: ids, message: '{{message}}', send_at: when, user_confirmed: true });
  assert.equal(job.error, false, JSON.stringify(job.data));
  assert.equal(job.data.status, 'scheduled');
  assert.equal(job.data.scheduled_at, when);

  const listed = (await call(c, 'list_broadcasts', { workspace_id: pid, status: 'scheduled' })).data;
  assert.ok(listed.some(j => j.id === job.data.id));
  const later = new Date(Date.now() + 40 * 24 * 3600 * 1000).toISOString();
  const moved = (await call(c, 'manage_broadcast', { workspace_id: pid, job_id: job.data.id, action: 'reschedule', send_at: later })).data;
  assert.equal(moved.scheduled_at, later);
  const details = (await call(c, 'manage_broadcast', { workspace_id: pid, job_id: job.data.id, action: 'details' })).data;
  assert.equal(details.contacts.length, 2);
  assert.ok(details.contacts.every(x => x.status === 'pending'));
  assert.equal((await call(c, 'manage_broadcast', { workspace_id: pid, job_id: job.data.id, action: 'stop' })).error, false);
  assert.equal((await W.get(`/jobs/${job.data.id}`)).body.status, 'stopped');

  const lim = (await call(c, 'whatsapp_limits', { workspace_id: pid, limits: { maxNewChatsPerDay: 25 }, number_age_days: 60 })).data;
  assert.equal(lim.limits.maxNewChatsPerDay, 25);
  assert.equal(lim.limits.windowStartHour, lim.defaults.windowStartHour, 'other limits are kept');
  assert.equal(lim.health.warmup.day, 60);
  assert.equal((await call(c, 'whatsapp_limits', { workspace_id: pid, limits: { maxNewChatsPerDay: 999 } })).data.limits.maxNewChatsPerDay, 50);

  // Contacts of another workspace can't be used
  const other = (await root.post('/projects', { name: 'MCP other' })).body.id;
  assert.equal((await call(c, 'preview_broadcast', { workspace_id: other, contact_ids: ids, message: 'Hi?' })).error, true);
  await c.close();
});

test('mcp teaches the tool and guards tags', async () => {
  const c = await mcp(token);
  assert.match((await call(c, 'get_guide')).data, /score \(0–100\)/);
  assert.ok(!/verified/i.test((await call(c, 'get_guide')).data), 'the old manual flag is gone from the guide');
  assert.match(c.getInstructions(), /REAL WhatsApp messages/);
  // No silent tag creation
  assert.equal((await call(c, 'manage_tags', { workspace_id: pid, action: 'create', name: 'Random' })).error, true);
  assert.equal((await call(c, 'api_request', { method: 'POST', path: '/tags', workspace_id: pid, body: { name: 'Random' } })).error, true);
  assert.ok(!(await root.as(pid).get('/tags')).body.some(t => t.name === 'Random'));
  const made = await call(c, 'manage_tags', { workspace_id: pid, action: 'create', name: 'Asked for', user_confirmed: true });
  assert.equal(made.data.name, 'Asked for');
  assert.ok(Array.isArray((await call(c, 'manage_tags', { workspace_id: pid, action: 'cleanup_preview' })).data.unused_tags));

  // Empty campaign, then contacts
  const camp = (await call(c, 'create_campaign', { workspace_id: pid, name: 'Later' })).data;
  assert.equal(camp.contacts, 0);
  const lead = (await root.as(pid).post('/contacts', { name: 'For later', phone: '201000000821' })).body.id;
  assert.equal((await call(c, 'add_to_campaign', { workspace_id: pid, campaign_id: camp.id, contact_ids: [lead] })).data.added, 1);
  assert.equal((await call(c, 'list_contacts', { workspace_id: pid, ready: 'yes', search: 'For later' })).data.total, 1);
  assert.ok('categories' in (await call(c, 'workspace_overview', { workspace_id: pid })).data);
  await c.close();
});

test('mcp: a token only reaches its own workspaces and permissions', async () => {
  const other = (await root.post('/projects', { name: 'Not theirs' })).body.id;
  await root.post('/accounts', { username: 'mcpviewer', password: 'pw123456', permissions: ['leads.view'], projectIds: [pid] });
  const u = client(srv.base);
  await u.login('mcpviewer', 'pw123456');
  const c = await mcp((await u.post('/tokens', { name: 't' })).body.token);
  assert.deepEqual((await call(c, 'list_workspaces')).data.map(w => w.id), [pid]);
  assert.equal((await call(c, 'list_contacts', { workspace_id: pid })).error, false);
  assert.equal((await call(c, 'list_contacts', { workspace_id: other })).error, true);
  assert.equal((await call(c, 'whatsapp_status', { workspace_id: other })).error, true);
  assert.match((await call(c, 'whatsapp_status', { workspace_id: pid })).data, /403/, 'no WhatsApp permission');
  assert.equal((await call(c, 'send_broadcast', { workspace_id: pid, contact_ids: ['x'], message: 'Hi?', user_confirmed: true })).error, true);
  await c.close();
});

test('mcp: tasks, notes, deals, sequences and the daily brief', async () => {
  const c = await mcp(token, { inUrl: false });
  const lead = (await root.as(pid).post('/contacts', { name: 'Timeline Cafe', phone: '201000000822' })).body.id;
  const task = (await call(c, 'create_task', { workspace_id: pid, title: 'Call back', due: '2030-01-02T10:00:00+03:00', contact_id: lead })).data;
  assert.equal(task.about, 'contact: Timeline Cafe');
  assert.ok((await call(c, 'list_tasks', { workspace_id: pid, contact_id: lead })).data.some(t => t.id === task.id));
  assert.equal((await call(c, 'update_task', { workspace_id: pid, task_id: task.id, done: true })).data.done, true);
  await call(c, 'add_note', { workspace_id: pid, contact_id: lead, type: 'call', text: 'Owner wants a quote next week' });
  const tl = (await call(c, 'get_timeline', { workspace_id: pid, contact_id: lead })).data;
  assert.ok(tl.some(e => e.type === 'call' && /quote/.test(e.text)));
  const deal = (await call(c, 'save_deal', { workspace_id: pid, title: 'Website', value: 500, contact_id: lead })).data;
  assert.equal((await call(c, 'save_deal', { workspace_id: pid, deal_id: deal.id, value: 650 })).data.value, 650);
  const seq = (await call(c, 'create_sequence', { workspace_id: pid, name: 'Nudges', steps: [{ message: 'Hi, open late on Fridays?', delay_days: 0 }] })).data;
  assert.ok((await call(c, 'list_sequences', { workspace_id: pid })).data.some(s => s.id === seq.id));
  assert.equal((await call(c, 'enroll_in_sequence', { workspace_id: pid, sequence_id: seq.id, contact_ids: [lead] })).error, true, 'needs user_confirmed');
  assert.equal(typeof (await call(c, 'daily_brief', { workspace_id: pid })).data.replies, 'number');
  const top = (await call(c, 'list_contacts', { workspace_id: pid, sort_by: 'score', limit: 5 })).data.items[0];
  assert.equal(typeof top.score, 'number');
  assert.ok(Array.isArray(top.score_reasons));
  await c.close();
});

test('mcp: a read-only token can look but not change or send', async () => {
  const ro = (await root.post('/tokens', { name: 'Read only', scope: 'read' })).body;
  assert.equal(ro.scope, 'read');
  const c = await mcp(ro.token, { inUrl: false });
  const names = (await c.listTools()).tools.map(t => t.name);
  assert.ok(names.includes('list_contacts') && names.includes('preview_broadcast'));
  assert.ok(!names.includes('send_broadcast') && !names.includes('update_contact') && !names.includes('enroll_in_sequence'));
  assert.equal((await call(c, 'api_request', { method: 'POST', path: '/tasks', workspace_id: pid, body: { title: 'x' } })).error, true);
  const direct = await fetch(`${srv.base}/contacts`, { method: 'POST', headers: { Authorization: `Bearer ${ro.token}`, 'X-Project-Id': pid, 'Content-Type': 'application/json' }, body: '{"name":"x"}' });
  assert.equal(direct.status, 403);
  await c.close();
});

test('mcp: follow-up queue, drafts, assets and reports', async () => {
  const W = root.as(pid);
  const lead = (await W.post('/contacts', { name: 'Follow me', phone: '966500000077' })).body;
  const c = await mcp(token);
  const names = (await c.listTools()).tools.map(t => t.name);
  for (const n of ['list_followups', 'get_followup', 'set_followup', 'save_followups', 'mark_followup_sent', 'send_followup', 'list_assets', 'log_asset', 'outreach_report']) assert.ok(names.includes(n), n);

  const set = await call(c, 'set_followup', { workspace_id: pid, contact_id: lead.id, followup_message: 'Did the demo help?', next_followup_at: new Date(Date.now() - 60000).toISOString(), temperature: 'warm', segment: 'print_shop' });
  assert.equal(set.error, false, JSON.stringify(set.data));
  assert.equal(set.data.followup_message, 'Did the demo help?');
  assert.equal(set.data.temperature, 'warm');
  const q = await call(c, 'list_followups', { workspace_id: pid });
  const row = q.data.items.find(i => i.id === lead.id);
  assert.equal(row.followup_message, 'Did the demo help?');
  assert.equal(row.reason, 'due');

  const asset = (await W.post('/assets', { name: 'Demo video', url: 'https://video.example.com/1', kind: 'video' })).body;
  assert.equal((await call(c, 'list_assets', { workspace_id: pid })).data[0].name, 'Demo video');
  assert.equal((await call(c, 'log_asset', { workspace_id: pid, contact_id: lead.id, asset_id: asset.id })).error, false);
  const got = await call(c, 'get_followup', { workspace_id: pid, contact_id: lead.id });
  assert.equal(got.data.assets_sent[0].name, 'Demo video');
  assert.equal(got.data.segment, 'print_shop');

  const bulk = await call(c, 'save_followups', { workspace_id: pid, followups: [{ contact_id: lead.id, followup_message: 'v2' }, { contact_id: 'lead_nope', followup_message: 'x' }] });
  assert.equal(bulk.data.saved, 1);
  assert.equal(bulk.data.failed.length, 1);
  const marked = await call(c, 'mark_followup_sent', { workspace_id: pid, contact_id: lead.id });
  assert.equal(marked.data.followups_sent, 1);
  assert.equal(marked.data.followup_message, '');
  assert.equal((await call(c, 'send_followup', { workspace_id: pid, contact_id: lead.id, text: 'x' })).error, true, 'user_confirmed is required');
  const rep = await call(c, 'outreach_report', { workspace_id: pid, by: 'country' });
  assert.ok(rep.data.funnel.rows.some(r => r.key === 'Saudi Arabia'));
  await c.close();

  const ro = (await root.post('/tokens', { name: 'RO follow-ups', scope: 'read' })).body;
  const r = await mcp(ro.token);
  const roNames = (await r.listTools()).tools.map(t => t.name);
  assert.ok(roNames.includes('list_followups') && roNames.includes('get_followup'));
  assert.ok(!roNames.includes('set_followup') && !roNames.includes('send_followup') && !roNames.includes('log_asset'));
  await r.close();
});

test('mcp: meetings from start to notes on the contact', async () => {
  const W = root.as(pid);
  const lead = (await W.post('/contacts', { name: 'Meeting target', phone: '966500000088' })).body;
  const c = await mcp(token);
  const m = await call(c, 'create_meeting', { workspace_id: pid, contact_id: lead.id, title: 'Call' });
  assert.equal(m.error, false, JSON.stringify(m.data));
  assert.equal(m.data.contact_id, lead.id);
  const add = await call(c, 'add_meeting_segments', { workspace_id: pid, meeting_id: m.data.id, segments: [{ speaker: 'them', text: 'We want the portal next month, 100 SAR is fine', ts: Date.now() }] });
  assert.equal(add.data.added, 1);
  const got = await call(c, 'get_meeting', { workspace_id: pid, meeting_id: m.data.id });
  assert.match(got.data.transcript, /100 SAR/);
  assert.equal((await call(c, 'summarize_meeting', { workspace_id: pid, meeting_id: m.data.id })).error, true, 'no AI set up in tests');
  const saved = await call(c, 'save_meeting_notes', { workspace_id: pid, meeting_id: m.data.id, summary: 'They want the portal next month.', key_points: [], decisions: ['Start next month'],
    prices_or_offers: ['100 SAR'], action_items: [{ task: 'Send the contract', owner: 'us', due_in_days: 1 }], next_step: 'Send the contract', followup_message: 'Thanks! Contract coming tomorrow.', temperature: 'hot' });
  assert.equal(saved.data.applied_to_contact, true);
  assert.equal((await call(c, 'list_meetings', { workspace_id: pid, contact_id: lead.id })).data[0].has_notes, true);
  assert.equal((await W.get(`/contacts/${lead.id}`)).body.next_step, 'Send the contract');
  await c.close();
});
