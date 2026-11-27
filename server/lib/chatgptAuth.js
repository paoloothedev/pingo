// Sign in with ChatGPT for locally hosted, open-source installations.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DB_PATH } from '../db.js';
import { canAccessProject } from '../middleware/project.js';

const ISSUER = 'https://auth.openai.com';
const RESOURCE = 'https://api.openai.com/v1';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const CALLBACK = '/api/chatgpt/callback';
const DIR = path.join(path.dirname(DB_PATH), '.chatgpt');
const ATTEMPT_MS = 10 * 60_000;
const attempts = new Map();
const locks = new Map();
const random = () => crypto.randomBytes(32).toString('base64url');
const sessionHash = value => crypto.createHash('sha256').update(value).digest('hex');
const workspaceFile = id => path.join(DIR, `${sessionHash(id)}.json`);

export class ChatGptError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

function read(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

function write(file, value) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${random()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function hostId() {
  const file = path.join(DIR, 'host.json');
  const existing = read(file);
  if (existing?.id) return existing.id;
  const id = `urn:uuid:${crypto.randomUUID()}`;
  write(file, { id });
  return id;
}

async function serialized(projectId, task) {
  const next = (locks.get(projectId) || Promise.resolve()).catch(() => {}).then(task);
  locks.set(projectId, next);
  try { return await next; }
  finally { if (locks.get(projectId) === next) locks.delete(projectId); }
}

function callbackUrl(req) {
  const host = req.get('host') || '';
  if (!/^127\.0\.0\.1:\d{1,5}$/.test(host) || req.protocol !== 'http') return null;
  return `http://${host}${CALLBACK}`;
}

export function chatGptConnection(projectId) {
  const c = read(workspaceFile(projectId));
  return { connected: !!c?.tokens?.refresh, email: c?.email || null };
}

export function beginChatGpt(req) {
  const redirectUri = callbackUrl(req);
  if (!redirectUri) throw new ChatGptError('Open this Pingo installation at its http://127.0.0.1 address to connect ChatGPT.', 400);
  const session = req.cookies?.lead_session;
  if (!session) throw new ChatGptError('Sign in to Pingo in this browser to continue.', 401);
  const projectId = req.project.id;
  const file = workspaceFile(projectId);
  const saved = read(file);
  const state = random(), nonce = random(), verifier = random();
  const now = Date.now();
  for (const [key, attempt] of attempts) {
    if (attempt.expires < now || attempt.projectId === projectId) attempts.delete(key);
  }
  attempts.set(state, {
    nonce, verifier, redirectUri, projectId, userId: req.user.id, session: sessionHash(session), expires: now + ATTEMPT_MS,
    clientId: saved?.clientId, subject: saved?.subject,
  });
  const url = new URL('/api/accounts/authorize', ISSUER);
  url.search = new URLSearchParams({
    client_id: saved?.clientId || 'dynamic_agent_client',
    ...(saved?.clientId ? { ...(saved.email ? { login_hint: saved.email } : {}) } : { agent_name_hint: 'Pingo' }),
    ext_agent_host_id: hostId(), redirect_uri: redirectUri, response_type: 'code',
    scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
    resource: RESOURCE, state, nonce, code_challenge_method: 'S256',
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
  });
  return url.toString();
}

async function openaiFetch(url, options = {}, timeout = 15_000) {
  try { return await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeout) }); }
  catch { throw new ChatGptError('Could not reach OpenAI. Try again.'); }
}

async function exchange(values) {
  const r = await openaiFetch(`${ISSUER}/api/accounts/oauth/token`, { method: 'POST', body: new URLSearchParams({ ...values, resource: RESOURCE }) });
  if (!r.ok) throw new ChatGptError(r.status >= 500 ? 'OpenAI could not complete authorization.' : 'Your ChatGPT connection needs authorization. Sign in again.', r.status >= 500 ? 502 : 409);
  return r.json();
}

async function verifyIdentity(token, { clientId, nonce }) {
  const [encodedHeader, encodedClaims, signature, extra] = String(token || '').split('.');
  if (!signature || extra !== undefined) throw new ChatGptError('OpenAI did not return a valid account identity.');
  const parse = value => JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  const header = parse(encodedHeader);
  const claims = parse(encodedClaims);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (header.alg !== 'RS256' || !header.kid || claims.iss !== ISSUER || !aud.includes(clientId) ||
      (claims.azp && claims.azp !== clientId) || (aud.length > 1 && claims.azp !== clientId) ||
      typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now() || claims.nonce !== nonce || !claims.sub) {
    throw new ChatGptError('OpenAI returned an unexpected account identity.');
  }
  const metadata = await discovery();
  const jwksUrl = new URL(metadata.jwks_uri);
  if (jwksUrl.origin !== ISSUER) throw new ChatGptError('OpenAI returned an invalid signing key URL.');
  const keys = await openaiFetch(jwksUrl);
  if (!keys.ok) throw new ChatGptError('Could not verify your OpenAI identity. Try again.');
  const jwk = (await keys.json()).keys?.find(key => key.kid === header.kid && key.kty === 'RSA');
  if (!jwk || !crypto.verify('sha256', Buffer.from(`${encodedHeader}.${encodedClaims}`),
    crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(signature, 'base64url'))) {
    throw new ChatGptError('Could not verify your OpenAI identity.');
  }
  return claims;
}

async function discovery() {
  const r = await openaiFetch(`${ISSUER}/.well-known/openid-configuration`);
  if (!r.ok) throw new ChatGptError('Could not read OpenAI authorization settings.');
  const metadata = await r.json();
  if (metadata.issuer !== ISSUER) throw new ChatGptError('OpenAI returned an unexpected issuer.');
  return metadata;
}

function credentials(result, previous) {
  const scope = result.scope ?? previous?.scope;
  const refresh = result.refresh_token || previous?.refresh;
  if (!scope?.split(/\s+/).includes(PLAN_SCOPE)) throw new ChatGptError('ChatGPT plan permission was not granted.', 409);
  if (result.token_type?.toLowerCase() !== 'bearer' || !result.access_token || !refresh || !(result.expires_in > 0)) {
    throw new ChatGptError('OpenAI did not return a renewable ChatGPT connection.');
  }
  return { scope, refresh, access: result.access_token, expires: Date.now() + result.expires_in * 1000 };
}

export async function finishChatGpt(req) {
  const state = req.query.state;
  const attempt = attempts.get(state);
  const session = req.cookies?.lead_session;
  if (!attempt || attempt.expires < Date.now() || !session || attempt.session !== sessionHash(session) ||
      attempt.userId !== req.user.id || attempt.redirectUri !== callbackUrl(req) || !canAccessProject(req.user, attempt.projectId)) return null;
  attempts.delete(state);
  const { projectId } = attempt;
  if (req.query.error) return { projectId, status: 'cancelled' };
  const clientId = req.query.client_id || attempt.clientId;
  const code = req.query.code;
  if (typeof clientId !== 'string' || !/^oaiapp_[\w-]+$/.test(clientId) ||
      (attempt.clientId && attempt.clientId !== clientId) || typeof code !== 'string' || !code) return { projectId, status: 'failed' };

  return serialized(projectId, async () => {
    try {
      const result = await exchange({ grant_type: 'authorization_code', client_id: clientId,
        code, code_verifier: attempt.verifier, redirect_uri: attempt.redirectUri });
      const identity = await verifyIdentity(result.id_token, { clientId, nonce: attempt.nonce });
      if (attempt.subject && attempt.subject !== identity.sub) return { projectId, status: 'failed' };
      if (!canAccessProject(req.user, projectId)) return null;
      write(workspaceFile(projectId), {
        clientId, subject: identity.sub, email: identity.email || null,
        idToken: result.id_token, tokens: credentials(result),
      });
      return { projectId, status: 'connected' };
    } catch (err) {
      return { projectId, status: err.status === 409 ? 'permission' : 'failed' };
    }
  });
}

export async function disconnectChatGpt(projectId) {
  for (const [key, attempt] of attempts) if (attempt.projectId === projectId) attempts.delete(key);
  return serialized(projectId, async () => {
    const file = workspaceFile(projectId);
    const c = read(file);
    if (!c?.tokens) return true;
    const { tokens, idToken, ...registration } = c;
    let revoked = false;
    try {
      const endpoint = new URL((await discovery()).revocation_endpoint);
      if (endpoint.origin === ISSUER) {
        const r = await openaiFetch(endpoint, { method: 'POST', body: new URLSearchParams({
          token: tokens.refresh, token_type_hint: 'refresh_token', client_id: c.clientId,
        }) });
        revoked = r.ok;
      }
    } catch {}
    write(file, registration);
    return revoked;
  });
}

export async function removeChatGptConnection(projectId) {
  try { await disconnectChatGpt(projectId); }
  finally { fs.rmSync(workspaceFile(projectId), { force: true }); }
}

async function accessToken(projectId) {
  return serialized(projectId, async () => {
    const file = workspaceFile(projectId);
    const c = read(file);
    if (!c?.tokens) throw new ChatGptError('Connect your ChatGPT account under Settings → AI.', 409);
    if (c.tokens.expires > Date.now() + 60_000) return c.tokens.access;
    const result = await exchange({ grant_type: 'refresh_token', client_id: c.clientId, refresh_token: c.tokens.refresh });
    c.tokens = credentials(result, c.tokens);
    write(file, c);
    return c.tokens.access;
  });
}

async function api(projectId, endpoint, payload) {
  const token = await accessToken(projectId);
  const headers = { Authorization: `Bearer ${token}` };
  if (payload) headers['Content-Type'] = 'application/json';
  const r = await openaiFetch(`${RESOURCE}/${endpoint}`, {
    headers, ...(payload ? { method: 'POST', body: JSON.stringify(payload) } : {}),
  }, payload ? 90_000 : 15_000);
  if (r.status === 401 || r.status === 403) throw new ChatGptError('ChatGPT rejected this connection. Check your plan permission or sign in again.', 409);
  if (r.status === 429) throw new ChatGptError('ChatGPT plan usage is temporarily limited. Check your ChatGPT usage settings.', 429);
  if (!r.ok) throw new ChatGptError('ChatGPT could not complete this request. Check the selected model.');
  return r;
}

export async function chatGptModels(projectId) {
  const r = await api(projectId, 'models');
  const data = await r.json();
  const items = Array.isArray(data.models) ? data.models : [];
  return items.filter(model => model?.visibility === 'list' && typeof model.slug === 'string')
    .map(model => ({ id: model.slug, label: model.display_name || model.slug }));
}

export async function chatGptResponse(projectId, { model, instructions, input }) {
  const r = await api(projectId, 'responses', { model, instructions, input, store: false, stream: true });
  if (!r.body) throw new ChatGptError('ChatGPT returned an empty stream.');
  const decoder = new TextDecoder();
  let buffer = '', output = '', completed = false;
  try {
    for await (const chunk of r.body) {
      buffer += decoder.decode(chunk, { stream: true });
      if (buffer.length > 2_000_000) throw new ChatGptError('ChatGPT returned an oversized event.');
      let delimiter;
      while ((delimiter = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, delimiter.index);
        buffer = buffer.slice(delimiter.index + delimiter[0].length);
        const json = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (!json || json === '[DONE]') continue;
        const event = JSON.parse(json);
        if (event.type === 'response.output_text.delta') output = (output + event.delta).slice(0, 12000);
        if (event.type === 'response.completed') completed = true;
        if (event.type === 'response.failed' || event.type === 'response.incomplete' || event.type === 'error') {
          const code = event.response?.error?.code || event.code || '';
          if (code.startsWith('subscription_sharing_usage_')) throw new ChatGptError('ChatGPT plan usage is unavailable or has reached its limit. Check your ChatGPT settings.', 429);
          throw new ChatGptError('ChatGPT ended the response before completing it.');
        }
      }
    }
  } catch (err) {
    if (err instanceof ChatGptError) throw err;
    throw new ChatGptError('The ChatGPT response was interrupted. Try again.');
  }
  if (!completed || !output.trim()) throw new ChatGptError('ChatGPT did not return a complete answer.');
  return output.trim();
}
