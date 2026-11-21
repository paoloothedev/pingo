// The app's Pingo client against a real throwaway Pingo server (server/test/helpers.js).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer, client } from '../../server/test/helpers.js';

const require = createRequire(import.meta.url);
const { Pingo } = require('../pingo-api.js');
let srv, ld, ws, lead;

before(async () => {
  srv = await startServer();
  const root = client(srv.base);
  await root.login();
  ws = (await root.post('/projects', { name: 'Desk' })).body.id;
  lead = (await root.as(ws).post('/contacts', { name: 'Sara Shop', phone: '966500001111' })).body.id;
  await root.as(ws).put(`/contacts/${lead}`, { meeting_link: 'https://meet.google.com/xyz-abcd-efg' });
  const token = (await root.post('/tokens', { name: 'Meeting Notes' })).body.token;
  ld = new Pingo(srv.base.replace(/\/api$/, '') + '/', token);
});
after(async () => { await srv?.stop(); });

test('address and token are checked before anything is sent', () => {
  assert.throws(() => new Pingo('ftp://x', 'ldk_a'), /https/);
  assert.throws(() => new Pingo('https://x.example', 'nope'), /ldk_/);
  assert.equal(new Pingo('https://x.example/api/', 'ldk_abc').base, 'https://x.example');
});

test('workspaces, contact search, link match, a whole meeting', async () => {
  assert.ok((await ld.workspaces()).some(w => w.id === ws));
  assert.equal((await ld.contacts(ws, 'Sara'))[0].id, lead);
  assert.equal((await ld.match(ws, 'https://meet.google.com/xyz-abcd-efg?pli=1')).lead_id, lead);
  const m = await ld.startMeeting(ws, { title: 'Demo', url: 'https://meet.google.com/xyz-abcd-efg' });
  assert.equal(m.lead_id, lead);
  assert.equal((await ld.addSegments(ws, m.id, [{ at: Date.now(), speaker: 'Them', text: 'كام السعر؟', source: 'whisper' }])).added, 1);
  const end = await ld.endMeeting(ws, m.id);
  assert.equal(end.status, 'ended');
  await assert.rejects(() => new Pingo(ld.base, 'ldk_wrong').workspaces(), /refused the token/);
});
