import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client } from './helpers.js';

let srv, W, lead;
const DAY = 24 * 3600 * 1000;

before(async () => {
  srv = await startServer();
  const root = client(srv.base);
  await root.login();
  W = root.as((await root.post('/projects', { name: 'Tasks' })).body.id);
  lead = (await W.post('/contacts', { name: 'Follow me', phone: '201000004001' })).body.id;
});
after(async () => { await srv?.stop(); });

test('notes build a timeline next to stage changes', async () => {
  assert.equal((await W.post('/activities', { entity_type: 'contact', entity_id: lead, body: '  ' })).status, 400);
  const call = (await W.post('/activities', { entity_type: 'contact', entity_id: lead, type: 'call', body: 'Asked for prices by email' })).body;
  assert.equal(call.type, 'call');
  const tl = (await W.get(`/activities?entity_type=contact&entity_id=${lead}`)).body;
  assert.equal(tl[0].body, 'Asked for prices by email');
  assert.ok(tl.some(e => /^Stage set to/.test(e.body)), 'stage history is part of the timeline');
  assert.equal((await W.del(`/activities/${call.id}`)).status, 200);
});

test('tasks: due buckets, done, counts, and they go away with their contact', async () => {
  const overdue = (await W.post('/tasks', { title: 'Overdue', due_at: Date.now() - DAY, entity_type: 'contact', entity_id: lead, priority: 'high' })).body;
  const later = (await W.post('/tasks', { title: 'Later', due_at: Date.now() + 20 * DAY })).body;
  assert.equal(overdue.entity_name, 'Follow me');
  assert.equal((await W.post('/tasks', { title: 'Bad', priority: 'urgent' })).status, 400);
  assert.deepEqual((await W.get('/tasks?when=overdue')).body.map(t => t.id), [overdue.id]);
  assert.deepEqual((await W.get('/tasks?when=later')).body.map(t => t.id), [later.id]);
  assert.equal((await W.get('/tasks/counts')).body.overdue, 1);
  const done = (await W.put(`/tasks/${overdue.id}`, { done: true })).body;
  assert.equal(done.done, true);
  assert.equal((await W.get('/tasks/counts')).body.overdue, 0);
  assert.ok((await W.get(`/activities?entity_type=contact&entity_id=${lead}`)).body.some(e => e.body === 'Task done: Overdue'));
  assert.deepEqual((await W.get('/tasks?status=done')).body.map(t => t.id), [overdue.id]);
  await W.del(`/contacts/${lead}`);
  assert.deepEqual((await W.get('/tasks?status=all')).body.map(t => t.id), [later.id]);
});
