// Recorded meetings over HTTP (what the Meeting Notes extension calls), notes applied to the contact, workspace isolation.
// The AI isn't set up in tests, so notes come in through PUT /notes (as an AI assistant over MCP would send them).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client } from './helpers.js';

let srv, A, B, lead, other;

before(async () => {
  srv = await startServer();
  const root = client(srv.base);
  await root.login();
  A = root.as((await root.post('/projects', { name: 'Meet A' })).body.id);
  B = root.as((await root.post('/projects', { name: 'Meet B' })).body.id);
  lead = (await A.post('/contacts', { name: 'Hulool Print', phone: '966500009999' })).body.id;
  other = (await B.post('/contacts', { name: 'Other ws', phone: '966500009998' })).body.id;
  await A.put(`/contacts/${lead}`, { meeting_link: 'https://meet.google.com/abc-defg-hij' });
});
after(async () => { await srv?.stop(); });

const NOTES = {
  summary: 'ناقشنا بوابة الطلبات، وهم مهتمين يبدأوا الشهر الجاي.',
  key_points: ['عندهم 3 فروع', 'الطلبات حاليًا على الواتساب'],
  decisions: ['ديمو يوم الأحد'],
  prices_or_offers: ['100 ريال في الشهر'],
  action_items: [{ task: 'Send the demo link', owner: 'us', due_in_days: 2 }, { task: 'Send their menu', owner: 'them', due_in_days: null }],
  next_step: 'ديمو يوم الأحد الساعة 4',
  followup_message: 'شكرًا على وقتكم اليوم، أرسل لكم رابط الديمو قبل الأحد.',
  temperature: 'hot',
};

test('a meeting started from its link is matched to the contact; segments and transcript', async () => {
  assert.equal((await A.get('/meetings/match?url=' + encodeURIComponent('https://meet.google.com/abc-defg-hij?authuser=0'))).body.match.lead_id, lead);
  const m = (await A.post('/meetings', { title: 'Demo call', url: 'https://meet.google.com/abc-defg-hij/', platform: 'meet' })).body;
  assert.equal(m.lead_id, lead);
  assert.equal(m.contact_name, 'Hulool Print');
  assert.equal(m.status, 'recording');
  const t0 = m.started_at;
  const r = await A.post(`/meetings/${m.id}/segments`, { segments: [
    { at: t0 + 1000, speaker: 'Me', text: 'أهلاً، خليني أوريكم البوابة' },
    { at: t0 + 65000, speaker: 'Them', text: '  تمام،   كام السعر؟ ' },
    { at: 'bad', text: 'skipped' }, { at: t0, text: '' },
  ] });
  assert.equal(r.body.added, 2);
  const got = (await A.get(`/meetings/${m.id}`)).body;
  assert.equal(got.segments.length, 2);
  assert.equal(got.segments[1].text, 'تمام، كام السعر؟');
  const tr = await fetch(`${srv.base}/meetings/${m.id}/transcript`, { headers: { Cookie: await cookie(), 'X-Project-Id': A.projectId } });
  const text = await tr.text();
  assert.match(text, /\[00:01\] Me: أهلاً/);
  assert.match(text, /\[01:05\] Them: تمام/);

  const end = (await A.post(`/meetings/${m.id}/end`)).body;
  assert.equal(end.status, 'ended');
  assert.equal(end.notes_queued, false, 'no AI set up: nothing queued');
  assert.equal((await A.post(`/meetings/${m.id}/summarize`)).status, 409);
});

let cookieValue;
async function cookie() {
  if (cookieValue) return cookieValue;
  const r = await fetch(`${srv.base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin' }) });
  cookieValue = r.headers.get('set-cookie').split(';')[0];
  return cookieValue;
}

test('notes go on the contact once: timeline, tasks for our items, next step, follow-up draft, offer, temperature', async () => {
  const m = (await A.get('/meetings')).body[0];
  assert.equal((await A.put(`/meetings/${m.id}/notes`, { notes: { summary: 'x' } })).status, 400);
  const saved = (await A.put(`/meetings/${m.id}/notes`, { notes: NOTES, by: 'assistant' })).body;
  assert.equal(saved.status, 'summarized');
  assert.ok(saved.applied_at);
  const c = (await A.get(`/contacts/${lead}`)).body;
  assert.equal(c.next_step, NOTES.next_step);
  assert.equal(c.followup_message, NOTES.followup_message);
  assert.equal(c.offer_quoted, '100 ريال في الشهر');
  assert.equal(c.temperature, 'hot');
  const tl = (await A.get(`/activities?entity_type=contact&entity_id=${lead}`)).body;
  const items = Array.isArray(tl) ? tl : tl.items;
  assert.ok(items.some(a => a.type === 'meeting' && a.body.includes('ديمو يوم الأحد')), JSON.stringify(items).slice(0, 300));
  const tasks = (await A.get('/tasks')).body;
  assert.equal(tasks.filter(t => t.source === 'meeting').length, 1, 'only our own action items become tasks');
  assert.equal((await A.post(`/meetings/${m.id}/apply`)).status, 409, 'applied once');
});

test('a meeting without a contact gets its notes applied when one is picked', async () => {
  const m = (await A.post('/meetings', { title: 'Unknown', url: 'https://zoom.us/j/123' })).body;
  assert.equal(m.lead_id, null);
  await A.put(`/meetings/${m.id}/notes`, { notes: { ...NOTES, followup_message: 'second draft' } });
  assert.equal((await A.get(`/meetings/${m.id}`)).body.applied_at, null);
  const linked = (await A.put(`/meetings/${m.id}`, { lead_id: lead })).body;
  assert.ok(linked.applied_at);
  assert.equal((await A.get(`/contacts/${lead}`)).body.followup_message, NOTES.followup_message, 'an existing draft is never overwritten');
  assert.equal((await A.del(`/meetings/${m.id}`)).status, 200);
});

test('meetings stay inside their workspace', async () => {
  const m = (await A.get('/meetings')).body[0];
  for (const [method, url, body] of [['get', `/meetings/${m.id}`], ['get', `/meetings/${m.id}/transcript`], ['post', `/meetings/${m.id}/segments`, { segments: [{ at: 1, text: 'x' }] }],
    ['put', `/meetings/${m.id}`, { title: 'x' }], ['post', `/meetings/${m.id}/end`], ['post', `/meetings/${m.id}/summarize`], ['put', `/meetings/${m.id}/notes`, { notes: NOTES }],
    ['post', `/meetings/${m.id}/apply`], ['del', `/meetings/${m.id}`]]) {
    assert.equal((await B[method](url, body)).status, 404, `${method} ${url}`);
  }
  assert.deepEqual((await B.get('/meetings')).body, []);
  assert.equal((await B.get('/meetings/match?url=' + encodeURIComponent('https://meet.google.com/abc-defg-hij'))).body.match, null);
  assert.equal((await A.post('/meetings', { lead_id: other })).status, 404, "another workspace's contact can't be linked");
  assert.equal((await A.put(`/meetings/${m.id}`, { lead_id: other })).status, 404);
});

test('log an external meeting with a past date, notes and transcript', async () => {
  const started = Date.now() - 120 * 86400000;
  const input = { external: true, title: 'Outside Pingo', started_at: started, lead_id: lead,
    url: 'https://meet.example.test/123', notes: 'Agreed to a follow-up call', transcript: 'Discussed an external meeting' };
  const saved = await A.post('/meetings', input);
  assert.equal(saved.status, 201);
  assert.equal(saved.body.started_at, started);
  assert.equal(saved.body.platform, 'external');
  assert.equal(saved.body.status, 'summarized');
  const detail = await A.get(`/meetings/${saved.body.id}`);
  assert.equal(detail.body.notes.summary, input.notes);
  assert.equal(detail.body.segments[0].text, input.transcript);
  assert.equal((await A.post('/meetings', { ...input, lead_id: other })).status, 404);
  assert.equal((await B.get(`/meetings/${saved.body.id}`)).status, 404);
});

test('voice files can be uploaded and played only inside their workspace', async () => {
  const m = (await A.post('/meetings', { external: true, title: 'Voice meeting', started_at: Date.now() - 1000 })).body;
  const login = await fetch(srv.base + '/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin' }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const url = srv.base + `/meetings/${m.id}/audio`;
  const wav = Buffer.alloc(44);
  wav.write('RIFF', 0); wav.write('WAVE', 8);
  const upload = (projectId, bytes) => {
    const data = new FormData();
    data.append('file', new Blob([bytes]), 'meeting.wav');
    return fetch(url, { method: 'POST', headers: { Cookie: cookie, 'X-Project-Id': projectId }, body: data });
  };
  assert.equal((await upload(B.projectId, wav)).status, 404);
  assert.equal((await upload(A.projectId, '<script>alert(1)</script>')).status, 400);
  assert.equal((await upload(A.projectId, wav)).status, 200);
  const details = (await A.get(`/meetings/${m.id}`)).body;
  assert.equal(details.audio_name, 'meeting.wav');
  assert.equal(details.audio_key, undefined);
  const audio = await fetch(url + `?project=${A.projectId}`, { headers: { Cookie: cookie, Range: 'bytes=0-3' } });
  assert.equal(audio.status, 206);
  assert.match(audio.headers.get('content-type'), /audio\/wav/);
  assert.equal(await audio.text(), 'RIFF');
  assert.equal((await B.get(`/meetings/${m.id}/audio`)).status, 404);
});
