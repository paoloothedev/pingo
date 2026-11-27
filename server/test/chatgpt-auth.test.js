import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('ChatGPT connection verifies identity, refreshes allowance tokens and completes a response stream', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pingo-chatgpt-'));
  process.env.DB_PATH = path.join(tmp, 'test.db');
  const { getDB, createProject } = await import('../db.js');
  const { beginChatGpt, finishChatGpt, chatGptConnection, chatGptModels, chatGptResponse, disconnectChatGpt } = await import('../lib/chatgptAuth.js');
  const db = getDB();
  const { id } = createProject('ChatGPT OAuth');
  const req = { protocol: 'http', get: () => '127.0.0.1:3210', project: { id },
    cookies: { lead_session: 'test-session' }, user: { role: 'admin', id: 'test-user' } };
  const auth = new URL(beginChatGpt(req));
  const state = auth.searchParams.get('state');
  const clientId = 'oaiapp_test';
  const issuer = 'https://auth.openai.com';
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'RS256', kid: 'unit-key' })}.${encode({
    iss: issuer, sub: 'user-test', aud: clientId, nonce: auth.searchParams.get('nonce'),
    email: 'unit@example.test', exp: Math.floor(Date.now() / 1000) + 300,
  })}`;
  const jwt = `${unsigned}.${crypto.sign('sha256', Buffer.from(unsigned), privateKey).toString('base64url')}`;
  const realFetch = globalThis.fetch;
  let refreshes = 0;
  const scope = 'openid profile chatgpt.tokens.use.direct resource.invoke';

  globalThis.fetch = async (url, options) => {
    switch (String(url)) {
      case `${issuer}/.well-known/openid-configuration`:
        return Response.json({ issuer, jwks_uri: `${issuer}/keys`, revocation_endpoint: `${issuer}/revoke` });
      case `${issuer}/keys`:
        return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'unit-key' }] });
      case `${issuer}/api/accounts/oauth/token`: {
        const form = options.body;
        assert.equal(form.get('client_id'), clientId);
        assert.equal(form.get('resource'), 'https://api.openai.com/v1');
        if (form.get('grant_type') === 'refresh_token') {
          refreshes++;
          assert.equal(form.get('refresh_token'), 'refresh-initial');
          return Response.json({ token_type: 'Bearer', access_token: 'access-renewed', refresh_token: 'refresh-renewed', expires_in: 3600 });
        }
        const challenge = crypto.createHash('sha256').update(form.get('code_verifier')).digest('base64url');
        assert.equal(challenge, auth.searchParams.get('code_challenge'));
        assert.equal(form.get('redirect_uri'), auth.searchParams.get('redirect_uri'));
        return Response.json({ token_type: 'Bearer', access_token: 'access-initial', refresh_token: 'refresh-initial', id_token: jwt, scope, expires_in: 30 });
      }
      case 'https://api.openai.com/v1/models':
        assert.equal(options.headers.Authorization, 'Bearer access-renewed');
        return Response.json({ models: [{ visibility: 'list', slug: 'mock-model', display_name: 'Mock Model' }] });
      case 'https://api.openai.com/v1/responses': {
        assert.equal(options.headers.Authorization, 'Bearer access-renewed');
        const { store, stream, model, input } = JSON.parse(options.body);
        assert.deepEqual({ store, stream, model, input }, { store: false, stream: true, model: 'mock-model', input: [{ role: 'user', content: 'Hi' }] });
        const output = 'data: {"type":"response.output_text.delta","delta":"Hello"}\r\n\r\ndata: {"type":"response.completed"}\r\n\r\n';
        return new Response(output, { headers: { 'Content-Type': 'text/event-stream' } });
      }
      case `${issuer}/revoke`:
        assert.equal(options.body.get('token'), 'refresh-renewed');
        return new Response(null, { status: 200 });
      default:
        assert.fail(`Unexpected request to ${url}`);
    }
  };

  try {
    req.query = { state, client_id: clientId, code: 'authorization-code' };
    assert.deepEqual(await finishChatGpt(req), { projectId: id, status: 'connected' });
    assert.equal(await finishChatGpt(req), null);
    assert.deepEqual(chatGptConnection(id), { connected: true, email: 'unit@example.test' });
    assert.equal(chatGptConnection('different-workspace').connected, false);
    const file = path.join(tmp, '.chatgpt', crypto.createHash('sha256').update(id).digest('hex') + '.json');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(await chatGptModels(id), [{ id: 'mock-model', label: 'Mock Model' }]);
    assert.equal(await chatGptResponse(id, { model: 'mock-model', instructions: 'Be friendly', input: [{ role: 'user', content: 'Hi' }] }), 'Hello');
    assert.equal(refreshes, 1);
    assert.equal(await disconnectChatGpt(id), true);
    assert.equal(chatGptConnection(id).connected, false);
    assert.equal(JSON.parse(fs.readFileSync(file)).tokens, undefined);
    assert.equal(new URL(beginChatGpt(req)).searchParams.get('client_id'), clientId);
  } finally {
    globalThis.fetch = realFetch;
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
