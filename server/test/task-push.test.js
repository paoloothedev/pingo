import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startServer, client } from './helpers.js';

let srv, A, B, db, sendDueTaskReminders;
const makeSubscription = endpoint => {
  const ecdh = crypto.createECDH('prime256v1');
  return { endpoint, keys: { p256dh: ecdh.generateKeys().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
};

before(async () => {
  srv = await startServer();
  const root = client(srv.base);
  await root.login();
  A = root.as((await root.post('/projects', { name: 'Reminder A' })).body.id);
  B = root.as((await root.post('/projects', { name: 'Reminder B' })).body.id);
  process.env.DB_PATH = srv.dbPath;
  process.env.ALLOW_DEFAULT_PASSWORD = '1';
  const { getDB } = await import('../db.js');
  db = getDB();
  ({ sendDueTaskReminders } = await import('../lib/taskPush.js'));
});
after(async () => { db?.close(); await srv?.stop(); });

test('reminder endpoints validate browser subscriptions and isolate devices by workspace', async () => {
  const device = makeSubscription('https://fcm.googleapis.com/fcm/send/fixture-status');
  const key = (await A.get('/tasks/reminders')).body.public_key;
  assert.equal(Buffer.from(key, 'base64url').length, 65);
  for (const endpoint of ['http://fcm.googleapis.com/path', 'https://192.168.0.1/path', 'https://fcm.googleapis.com.evil.test/path']) {
    assert.equal((await A.put('/tasks/reminders', { ...device, endpoint })).status, 400);
  }
  assert.equal((await A.put('/tasks/reminders', device)).status, 200);
  assert.equal((await A.get('/tasks/reminders')).body.devices.length, 1);
  assert.deepEqual((await B.get('/tasks/reminders')).body.devices, []);
  assert.equal((await B.req('DELETE', '/tasks/reminders', { endpoint: device.endpoint })).status, 200);
  assert.equal((await A.get('/tasks/reminders')).body.devices.length, 1);
  assert.equal((await A.req('DELETE', '/tasks/reminders', { endpoint: device.endpoint })).status, 200);
  assert.deepEqual((await A.get('/tasks/reminders')).body.devices, []);
});

test('due reminders are private, scoped and sent once per due time', async () => {
  const device = makeSubscription('https://fcm.googleapis.com/fcm/send/fixture-worker');
  await A.put('/tasks/reminders', device);
  const now = Date.now() + 120_000;
  const create = (api, data) => api.post('/tasks', { title: 'Private title', due_at: now - 1000, ...data });
  const task = (await create(A)).body;
  const finished = (await create(A)).body;
  await A.put(`/tasks/${finished.id}`, { done: true });
  await create(B);
  await create(A, { due_at: now + 120_000 });
  await create(A, { due_at: null });
  await create(A, { due_at: now - 25 * 3600_000 });
  const received = [];
  const send = async (subscription, body) => received.push({ subscription, body });
  await sendDueTaskReminders({ now, send });
  await sendDueTaskReminders({ now: now + 60_000, send });
  assert.equal(received.length, 1);
  assert.equal(received[0].subscription.endpoint, device.endpoint);
  assert.equal(received[0].body.url, `/p/${A.projectId}/tasks`);
  assert.ok(!JSON.stringify(received[0].body).includes('Private title'));
  await A.put(`/tasks/${task.id}`, { due_at: now + 5000 });
  await sendDueTaskReminders({ now: now + 6000, send: async () => { throw { statusCode: 410 }; } });
  assert.deepEqual((await A.get('/tasks/reminders')).body.devices, []);
});

test('service worker displays a private notice and opens the workspace tasks page', async () => {
  const vm = await import('node:vm');
  const fs = await import('node:fs');
  const handlers = new Map();
  const notices = [];
  const opened = [];
  const self = {
    addEventListener: (name, fn) => handlers.set(name, fn),
    registration: { showNotification: async (name, options) => notices.push({ name, options }) },
    location: { origin: 'https://pingo.example.test' },
    clients: { matchAll: async () => [], openWindow: async url => opened.push(url) },
  };
  vm.runInNewContext(fs.readFileSync(new URL('../../client/public/sw.js', import.meta.url), 'utf8'), { self, URL });
  let promise;
  const waitUntil = value => { promise = value; };
  handlers.get('push')({ data: { json: () => ({ url: '/p/workspace/tasks', tag: 'task-a' }) }, waitUntil });
  await promise;
  assert.match(notices[0].options.body, /task due/);
  handlers.get('notificationclick')({ notification: { close() {}, data: notices[0].options.data }, waitUntil });
  await promise;
  assert.deepEqual(opened, ['https://pingo.example.test/p/workspace/tasks']);
});
