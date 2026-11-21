import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client } from './helpers.js';

let srv, root;
before(async () => {
  srv = await startServer({ enforcePasswordChange: true });
  root = client(srv.base);
  await root.login();
});
after(async () => { await srv?.stop(); });

test('the default admin password locks everything until it is changed', async () => {
  const me = (await root.get('/auth/me')).body;
  assert.equal(me.must_change_password, true);
  const blocked = await root.get('/projects');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'password_change_required');
  assert.equal((await root.post('/tokens', { name: 'x' })).status, 403, 'no API token can be made to get around it');
  assert.equal((await root.post(`/accounts/${me.id}/change-password`, { password: 'admin' })).status, 400);
  assert.equal((await root.post(`/accounts/${me.id}/change-password`, { password: 'a-much-better-one' })).status, 200);
  assert.equal((await root.get('/auth/me')).body.must_change_password, false);
  assert.equal((await root.get('/projects')).status, 200);
});
