import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startServer, client } from './helpers.js';
import { explainScore, RULES } from '../lib/leadQuality.js';

let srv, W, db, pid;
const ids = {};

before(async () => {
  srv = await startServer();
  const root = client(srv.base);
  await root.login();
  pid = (await root.post('/projects', { name: 'Quality' })).body.id;
  W = root.as(pid);
  for (const [key, body] of Object.entries({
    strong: { name: 'Strong', phone: '201000003001', link: 'https://strong.example', email: 'a@strong.example' },
    plain: { name: 'Plain', phone: '201000003002' },
    off: { name: 'Off WhatsApp', phone: '201000003003' },
    closed: { name: 'Closed', phone: '201000003004' },
    nophone: { name: 'No phone' },
  })) ids[key] = (await W.post('/contacts', body)).body.id;
  // The server process owns the DB; a second connection can set facts that only imports / lookups write
  db = new Database(srv.dbPath);
  db.prepare("UPDATE leads SET rating = 4.7, review_count = 230, wa_status = 'yes' WHERE id = ?").run(ids.strong);
  db.prepare("UPDATE leads SET wa_status = 'no' WHERE id = ?").run(ids.off);
  const tag = (await W.post('/tags', { name: 'MaybeClosed', color: '#8B4513' })).body.id;
  await W.put(`/contacts/${ids.closed}`, { tag_ids: [tag] });
});
after(async () => { db?.close(); await srv?.stop(); });

test('the score comes from facts, and the list explains it', async () => {
  const list = (await W.get('/contacts?sortBy=score&sortOrder=desc')).body;
  const by = Object.fromEntries(list.map(c => [c.id, c]));
  const strong = by[ids.strong];
  assert.equal(list[0].id, ids.strong, 'best first');
  assert.equal(strong.score, RULES.whatsapp + RULES.website + RULES.rating45 + RULES.reviews200 + RULES.email);
  assert.deepEqual(strong.score_reasons.map(r => r.label), ['On WhatsApp', 'Has a website', 'Rated 4.7/5', '230 reviews', 'Has an email']);
  assert.equal(by[ids.plain].score, RULES.whatsappUnknown);
  assert.equal(by[ids.off].score, 0);
  assert.equal(by[ids.off].score_reasons[0].label, 'Not on WhatsApp');
  for (const c of list) assert.equal(explainScore(c).score, c.score, `SQL and JS agree for ${c.name}`);
  assert.ok(!('verified' in strong));
});

test('ready to contact: valid, not off WhatsApp, never messaged, not opted out, not closed', async () => {
  const one = async (id) => (await W.get(`/contacts/${id}`)).body;
  assert.equal((await one(ids.strong)).ready, true);
  assert.equal((await one(ids.plain)).ready, true, 'an unchecked number can still be tried');
  assert.equal((await one(ids.off)).not_ready_reason, 'Not on WhatsApp');
  assert.equal((await one(ids.closed)).not_ready_reason, 'May be closed');
  await W.put(`/contacts/${ids.plain}`, { do_not_contact: true });
  assert.equal((await one(ids.plain)).not_ready_reason, 'Do not contact');
  await W.put(`/contacts/${ids.plain}`, { do_not_contact: false });
  db.prepare("INSERT INTO wa_sends (project_id, phone, lead_id, text_hash, sent_at, legacy) VALUES (?, '201000003002', ?, 'x', ?, 0)").run(pid, ids.plain, Date.now());
  const plain = await one(ids.plain);
  assert.equal(plain.ready, false);
  assert.equal(plain.not_ready_reason, 'Already messaged');
  const readyIds = (await W.get('/contacts?ready=yes')).body.map(c => c.id);
  assert.deepEqual(readyIds, [ids.strong]);
  assert.deepEqual((await W.get('/contacts?waStatus=no')).body.map(c => c.id), [ids.off]);
  assert.deepEqual((await W.get('/contacts?minScore=50')).body.map(c => c.id), [ids.strong]);
});

test('campaigns pick the best ready contacts and never ones known to be off WhatsApp', async () => {
  const camp = (await W.post('/campaigns', { name: 'Best', count: 10, readyOnly: false })).body;
  const got = camp.leads.map(l => l.id);
  assert.equal(got[0], ids.strong);
  assert.ok(!got.includes(ids.off));
  assert.ok(!got.includes(ids.closed));
  const ready = (await W.post('/campaigns', { name: 'Ready', count: 10 })).body;
  assert.deepEqual(ready.leads.map(l => l.id), [], 'every ready contact is already in a campaign');
});

test('dashboard counts ready contacts instead of verified ones', async () => {
  const s = (await W.get('/stats')).body;
  assert.equal(typeof s.ready, 'number');
  assert.equal(s.notOnWhatsApp, 1);
  assert.ok(!('verified' in s));
  assert.ok(s.metrics.some(m => m.key === 'ready'));
});

test('checking WhatsApp needs a connected number', async () => {
  const r = await W.post('/contacts/check-whatsapp', {});
  assert.equal(r.status, 409);
});

test('a broadcast never sends an empty {{message}}: contacts without a saved message are skipped', async () => {
  const r = (await W.post('/jobs/estimate', { message: '{{message}}', leads: [{ id: ids.strong }] })).body;
  assert.equal(r.eligible, 0);
  assert.match(r.skipped[0].reason, /empty/);
  await W.put(`/contacts/${ids.strong}`, { message: 'Hi Strong, do you take orders on WhatsApp?' });
  assert.equal((await W.post('/jobs/estimate', { message: '{{message}}', leads: [{ id: ids.strong }] })).body.eligible, 1);
});
