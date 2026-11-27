// Follow-ups over HTTP: contact fields, queue actions, templates, assets (link + upload), meetings, settings, email
// settings, reports. WhatsApp is not connected in tests, so the send endpoint can only fail; nothing is sent.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client } from './helpers.js';

let srv, api, stages, leadId;
const DAY = 24 * 3600 * 1000;

before(async () => {
  srv = await startServer();
  const root = client(srv.base);
  await root.login();
  const p = (await root.post('/projects', { name: 'Follow-ups' })).body;
  api = root.as(p.id);
  stages = (await api.get('/stages')).body;
  leadId = (await api.post('/contacts', { name: 'Sara Print Shop', phone: '966500001234', stage_id: stages[0].id, email: 'sara@shop.example' })).body.id;
});
after(async () => { await srv?.stop(); });

test('follow-up fields are saved on the contact and validated', async () => {
  const due = Date.now() - 1000;
  const r = await api.put(`/contacts/${leadId}`, {
    followup_message: 'هلا، وصلك الفيديو؟', next_followup_at: new Date(due).toISOString(), followups_sent: 1, temperature: 'Hot',
    next_step: 'Send the price list', offer_quoted: '100 SAR / month', segment: 'print_shop', meeting_link: 'https://meet.example.com/abc',
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const c = (await api.get(`/contacts/${leadId}`)).body;
  assert.equal(c.followup_message, 'هلا، وصلك الفيديو؟');
  assert.equal(c.next_followup_at, due);
  assert.equal(c.temperature, 'hot');
  assert.equal(c.segment, 'print_shop');
  assert.deepEqual(c.assets_sent, []);
  assert.deepEqual(c.followup_rules, { intervals: [3, 7, 14], max: 3 });
  assert.equal((await api.put(`/contacts/${leadId}`, { temperature: 'boiling' })).status, 400);
  assert.equal((await api.put(`/contacts/${leadId}`, { next_followup_at: 'someday' })).status, 400);
  assert.equal((await api.put(`/contacts/${leadId}`, { followups_sent: -1 })).status, 400);
  assert.equal((await api.put(`/contacts/${leadId}`, { meeting_link: 'javascript:alert(1)' })).status, 400);
});

test('the queue lists due contacts with counts; mark sent, snooze and lost work', async () => {
  let q = (await api.get('/followups')).body;
  const row = q.items.find(i => i.id === leadId);
  assert.ok(row, JSON.stringify(q));
  assert.equal(row.reason, 'due');
  assert.equal(row.temperature, 'hot');
  assert.equal(q.counts.total, 1);
  assert.equal((await api.get('/followups/counts')).body.total, 1);

  const sent = (await api.post(`/followups/${leadId}/mark-sent`)).body;
  assert.equal(sent.followups_sent, 2);
  assert.equal(sent.followup_message, '');
  assert.ok(Math.abs(sent.next_followup_at - (Date.now() + 14 * DAY)) < 60000, 'second follow-up done → third in 14 days');
  q = (await api.get('/followups')).body;
  assert.ok(!q.items.some(i => i.id === leadId), 'not due any more');
  const timeline = (await api.get(`/activities?entity_type=contact&entity_id=${leadId}`)).body;
  assert.ok(JSON.stringify(timeline).includes('Follow-up 2 sent by hand'));

  const s = (await api.post(`/followups/${leadId}/snooze`, { days: 2 })).body;
  assert.ok(Math.abs(s.next_followup_at - (Date.now() + 2 * DAY)) < 60000);
  const lost = (await api.post(`/followups/${leadId}/lost`, { reason: 'went with someone else' })).body;
  assert.equal(stages.find(x => x.id === lost.stage_id)?.name, 'Lost');
  assert.equal(lost.next_followup_at, null);
  await api.put(`/contacts/${leadId}`, { stage_id: stages[0].id });
});

test('sending needs a connected WhatsApp and a draft; nothing is sent here', async () => {
  assert.equal((await api.post(`/followups/${leadId}/send`, { text: '' })).status, 400);
  const r = await api.post(`/followups/${leadId}/send`, { text: 'Any news?' });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.ok(['offline', 'limit'].includes(r.body.code), JSON.stringify(r.body));
  assert.equal((await api.get(`/contacts/${leadId}`)).body.followups_sent, 2, 'a failed send is not counted');
});

test('scheduled follow-ups over HTTP: schedule, list, reschedule, auto-schedule dry run, cancel', async () => {
  const id = (await api.post('/contacts', { name: 'Scheduled Co', phone: '966500004321', stage_id: stages[0].id, followup_message: 'Shall I send the demo?' })).body.id;
  assert.equal((await api.post(`/followups/${id}/schedule`, {})).status, 400, 'needs a time');
  assert.equal((await api.post(`/followups/${id}/schedule`, { send_at: '2001-01-01T10:00:00Z' })).status, 400, 'past');
  const when = Date.now() + 2 * DAY;
  const r = await api.post(`/followups/${id}/schedule`, { send_at: new Date(when).toISOString() });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, 'scheduled');
  assert.equal(r.body.text, 'Shall I send the demo?');
  const one = (await api.get(`/followups/${id}/schedule`)).body;
  assert.equal(one.item.id, r.body.id);
  assert.equal(one.timezone, 'Asia/Riyadh');
  const re = (await api.post(`/followups/${id}/schedule`, { send_at: when + DAY, text: 'Edited' })).body;
  assert.equal(re.id, r.body.id);
  const list = (await api.get('/followups/scheduled?status=open')).body;
  assert.equal(list.filter(x => x.lead_id === id).length, 1);
  assert.equal(list.find(x => x.lead_id === id).lead_name, 'Scheduled Co');
  const dry = (await api.post('/followups/scheduled/auto', { lead_ids: [id, 'not-mine'], dry_run: true, per_day: 5 })).body;
  assert.equal(dry.scheduled.length, 1);
  assert.equal((await api.post('/followups/scheduled/auto', { lead_ids: [] })).status, 400);
  assert.equal((await api.del(`/followups/${id}/schedule`)).body.status, 'cancelled');
  assert.equal((await api.del(`/followups/${id}/schedule`)).status, 404);
  const tl = (await api.get(`/activities?entity_type=contact&entity_id=${id}`)).body;
  assert.ok(JSON.stringify(tl).includes('Follow-up scheduled for'));
  await api.del(`/contacts/${id}`);
});

test('templates: CRUD, fill-in for a contact, validation', async () => {
  assert.equal((await api.post('/followups/templates', { name: '', body: 'x' })).status, 400);
  assert.equal((await api.post('/followups/templates', { name: 'x', body: 'y', step: 0 })).status, 400);
  const t = (await api.post('/followups/templates', { name: 'Print shop 3', segment: 'print_shop', step: 3, body: 'Hi {{first_name}}, still {{offer}}?' })).body;
  assert.ok(t.id);
  const filled = (await api.post(`/followups/${leadId}/template`)).body;
  assert.equal(filled.text, 'Hi Sara, still 100 SAR / month?');
  assert.equal(filled.template_id, t.id);
  assert.equal((await api.put(`/followups/templates/${t.id}`, { body: 'Hello {{name}}' })).body.body, 'Hello {{name}}');
  assert.equal((await api.put(`/contacts/${leadId}`, { followup_template_id: t.id })).status, 200);
  assert.equal((await api.del(`/followups/templates/${t.id}`)).status, 200);
  assert.equal((await api.get(`/contacts/${leadId}`)).body.followup_template_id, null);
  assert.equal((await api.post(`/followups/${leadId}/template`)).status, 404);
});

test('AI draft needs the workspace AI to be set up', async () => {
  const r = await api.post(`/followups/${leadId}/ai-draft`, {});
  assert.ok([400, 409, 502].includes(r.status), JSON.stringify(r.body));
  assert.ok(r.body.error);
});

test('assets: a link, an upload, attaching to a contact, download, delete', async () => {
  assert.equal((await api.post('/assets', { name: 'Demo', url: 'not a link' })).status, 400);
  const link = (await api.post('/assets', { name: 'Live demo', url: 'https://demo.example.com', kind: 'link' })).body;
  assert.equal(link.kind, 'link');

  const form = new FormData();
  form.append('name', 'Price list');
  form.append('file', new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }), 'prices.pdf');
  const cookie = await (async () => { const r = await fetch(`${srv.base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin' }) }); return r.headers.get('set-cookie').split(';')[0]; })();
  const up = await fetch(`${srv.base}/assets`, { method: 'POST', headers: { Cookie: cookie, 'X-Project-Id': api.projectId }, body: form });
  const pdf = await up.json();
  assert.equal(up.status, 201, JSON.stringify(pdf));
  assert.equal(pdf.kind, 'pdf');
  assert.equal(pdf.has_file, true);
  const file = await fetch(`${srv.base}/assets/${pdf.id}/file`, { headers: { Cookie: cookie, 'X-Project-Id': api.projectId } });
  assert.equal(file.status, 200);
  assert.equal(await file.text(), '%PDF-1.4 test');
  assert.match(file.headers.get('content-security-policy'), /sandbox/);

  assert.equal((await api.post(`/followups/${leadId}/assets`, { asset_id: pdf.id })).status, 201);
  assert.equal((await api.post(`/followups/${leadId}/assets`, { name: 'Portfolio on WhatsApp', kind: 'image', note: 'three screenshots' })).status, 201);
  assert.equal((await api.post(`/followups/${leadId}/assets`, {})).status, 400);
  const list = (await api.get(`/followups/${leadId}/assets`)).body;
  assert.equal(list.length, 2);
  assert.equal((await api.get('/assets')).body.find(a => a.id === pdf.id).times_sent, 1);

  assert.equal((await api.del(`/assets/${pdf.id}`)).status, 200);
  assert.equal((await api.get(`/followups/${leadId}/assets`)).body.length, 2, 'the history stays when the file is deleted');
  assert.equal((await api.del(`/followups/${leadId}/assets/${list[0].id}`)).status, 200);
});

test('meetings on contacts and deals: list and reminder tasks', async () => {
  const at = Date.now() + 3 * DAY;
  await api.put(`/contacts/${leadId}`, { meeting_at: at });
  const deal = (await api.post('/deals', { title: 'Menu printing', contact_id: leadId, meeting_at: new Date(at + DAY).toISOString(), meeting_link: 'https://meet.example.com/d' })).body;
  assert.equal(deal.meeting_link, 'https://meet.example.com/d');
  const m = (await api.get('/followups/meetings')).body;
  assert.deepEqual(m.map(x => x.type), ['contact', 'deal']);
  const tasks = (await api.get('/tasks')).body;
  assert.equal(tasks.filter(t => t.source === 'meeting').length, 2, JSON.stringify(tasks));
  await api.put(`/contacts/${leadId}`, { meeting_at: null });
  assert.equal((await api.get('/tasks')).body.filter(t => t.source === 'meeting').length, 1);
  assert.equal((await api.put(`/deals/${deal.id}`, { meeting_at: 'soon' })).status, 400);
});

test('rules and stage roles are saved; generic settings never expose SMTP', async () => {
  const s = (await api.put('/followups/settings', { rules: { intervals: [2, 5], max: 4 }, stages: { interested: stages[1].id } })).body;
  assert.deepEqual(s.rules, { intervals: [2, 5], max: 4 });
  assert.equal(s.stages.interested, stages[1].id);
  assert.equal((await api.get('/followups/settings')).body.email.enabled, false);
  assert.equal((await api.put('/settings', { key: 'smtp_pass', value: 'x' })).status, 400);
  const e = await api.put('/email/settings', { host: 'smtp.example.com', port: 587, user: 'me', pass: 'secret', from: 'me@example.com' });
  assert.equal(e.status, 200);
  assert.equal(e.body.has_password, true);
  assert.ok(!JSON.stringify((await api.get('/settings')).body).includes('secret'));
  assert.ok(!JSON.stringify((await api.get('/email/settings')).body).includes('secret'));
  assert.equal((await api.put('/email/settings', { port: 99999 })).status, 400);
  assert.equal((await api.post(`/followups/${leadId}/email`, { subject: '', text: 'x' })).status, 400);
  await api.put('/followups/settings', { rules: { intervals: [3, 7, 14], max: 3 }, stages: { interested: null } });
});

test('reports: funnel by segment / country / opening, template reply rate, time to first reply', async () => {
  const f = (await api.get('/reports/funnel?by=country')).body;
  assert.deepEqual(f.steps, ['sent', 'delivered', 'replied', 'interested', 'meeting', 'won']);
  assert.equal(f.by, 'country');
  const sa = f.rows.find(r => r.key === 'Saudi Arabia');
  assert.ok(sa && sa.sent === 1, JSON.stringify(f));
  assert.equal((await api.get('/reports/funnel?by=segment')).body.rows[0].key, 'print_shop');
  assert.equal((await api.get('/reports/funnel?by=opening')).status, 200);
  const t = (await api.get('/reports/templates')).body;
  assert.equal(t.rows.reduce((n, r) => n + r.sent, 0), 1);
  const rt = (await api.get('/reports/reply-time')).body;
  assert.equal(rt.replies, 0);
  assert.equal(rt.buckets.length, 5);
});
