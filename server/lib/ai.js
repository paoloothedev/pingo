// Built-in AI, optional and off until a workspace adds its own API key (Settings → AI). Two kinds of provider:
//   anthropic — the Anthropic Messages API through the official SDK
//   openai    — any OpenAI-compatible /chat/completions endpoint (OpenAI, OpenRouter, Groq, a local Ollama or LM Studio…)
//   opencode  — the free models of the opencode CLI installed on this server (no API key; text goes to opencode's free
//               models, which may be used for training). Run in an empty folder with shell, edit and web tools denied.
// Callers ask for JSON that matches a zod schema (aiJson) or for plain text (aiText). Nothing here sends WhatsApp
// messages: the features in lib/aiFeatures.js only label, draft and create tasks.
import Anthropic from '@anthropic-ai/sdk';
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { getDB } from '../db.js';

export const PROVIDERS = {
  anthropic: { label: 'Anthropic', defaultModel: 'claude-opus-5-5', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] },
  openai: { label: 'OpenAI-compatible', defaultModel: '', defaultBaseUrl: 'https://api.openai.com/v1', models: [] },
  opencode: { label: 'Free models (opencode on this server, no key)', defaultModel: 'opencode/deepseek-v4.1-flash-free',
    models: ['opencode/deepseek-v4.1-flash-free', 'opencode/big-pickle', 'opencode/hy4-flash-free', 'opencode/nemotron-3.5-super-vl-free'] },
};

export const OPENCODE_BIN = process.env.OPENCODE_BIN || '/usr/local/bin/opencode';
const opencodeInstalled = () => { try { fs.accessSync(OPENCODE_BIN, fs.constants.X_OK); return true; } catch { return false; } };

export const FEATURES = {
  classify_replies: 'Read every WhatsApp reply and label it (interested, question, not now, not interested, wrong number, opt-out)',
  reply_actions: 'Act on those labels: follow-up tasks, do-not-contact on opt-outs and wrong numbers, "qualified" for interested leads',
  suggest_replies: 'Suggest a reply in the Inbox (you edit and send it yourself)',
  write_messages: 'Write a personal first message for each contact',
  fit_score: 'Score how well each business fits what you sell (adds to the lead score)',
  daily_brief: 'A short daily brief on the dashboard',
};
const DEFAULT_FEATURES = Object.fromEntries(Object.keys(FEATURES).map(k => [k, true]));

export class AiError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

const get = (projectId, key) => getDB().prepare('SELECT value FROM settings WHERE project_id = ? AND key = ?').get(projectId, key)?.value ?? null;
const set = (projectId, key, value) => {
  if (value === null || value === undefined) getDB().prepare('DELETE FROM settings WHERE project_id = ? AND key = ?').run(projectId, key);
  else getDB().prepare(`INSERT INTO settings (project_id, key, value) VALUES (?, ?, ?)
    ON CONFLICT(project_id, key) DO UPDATE SET value = excluded.value`).run(projectId, key, String(value));
};

// Settings keys owned by the AI (and hidden from / protected in the generic /api/settings).
export const AI_KEYS = ['ai_provider', 'ai_api_key', 'ai_model', 'ai_base_url', 'ai_features', 'ai_business', 'ai_stage_map', 'ai_brief_cache'];

export function getAiConfig(projectId) {
  const provider = PROVIDERS[get(projectId, 'ai_provider')] ? get(projectId, 'ai_provider') : 'anthropic';
  let features = {};
  try { features = JSON.parse(get(projectId, 'ai_features') || '{}'); } catch {}
  let stageMap = {};
  try { stageMap = JSON.parse(get(projectId, 'ai_stage_map') || '{}'); } catch {}
  const apiKey = get(projectId, 'ai_api_key') || '';
  const baseUrl = get(projectId, 'ai_base_url') || '';
  return {
    provider, apiKey, baseUrl,
    model: get(projectId, 'ai_model') || PROVIDERS[provider].defaultModel,
    features: { ...DEFAULT_FEATURES, ...features },
    business: get(projectId, 'ai_business') || '',
    stageMap,
    // A local OpenAI-compatible server may need no key, only a base URL
    enabled: provider === 'opencode' ? opencodeInstalled() : !!(apiKey || (provider === 'openai' && baseUrl)),
  };
}

// What the settings screen may see: never the key itself.
export function publicAiConfig(projectId) {
  const c = getAiConfig(projectId);
  return {
    provider: c.provider, model: c.model, base_url: c.baseUrl, features: c.features, business: c.business, stage_map: c.stageMap,
    enabled: c.enabled, has_key: !!c.apiKey, key_hint: c.apiKey ? `…${c.apiKey.slice(-4)}` : null,
    providers: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, { label: v.label, models: v.models, default_model: v.defaultModel, default_base_url: v.defaultBaseUrl || '' }])),
    feature_list: FEATURES,
  };
}

export function saveAiConfig(projectId, input = {}) {
  if (input.provider !== undefined) {
    if (!PROVIDERS[input.provider]) throw new AiError('Unknown provider', 400);
    set(projectId, 'ai_provider', input.provider);
  }
  if (input.api_key !== undefined && String(input.api_key).trim()) set(projectId, 'ai_api_key', String(input.api_key).trim());
  if (input.clear_key) set(projectId, 'ai_api_key', null);
  if (input.model !== undefined) set(projectId, 'ai_model', String(input.model).trim().slice(0, 120) || null);
  if (input.base_url !== undefined) {
    const u = String(input.base_url || '').trim();
    if (u && !/^https?:\/\/[^\s]+$/i.test(u)) throw new AiError('Base URL must start with http:// or https://', 400);
    set(projectId, 'ai_base_url', u.replace(/\/+$/, '') || null);
  }
  if (input.features !== undefined) {
    const f = {};
    for (const k of Object.keys(FEATURES)) if (input.features && k in input.features) f[k] = !!input.features[k];
    set(projectId, 'ai_features', JSON.stringify(f));
  }
  if (input.business !== undefined) set(projectId, 'ai_business', String(input.business || '').slice(0, 4000) || null);
  if (input.stage_map !== undefined) set(projectId, 'ai_stage_map', JSON.stringify(input.stage_map || {}));
  return publicAiConfig(projectId);
}

export function featureOn(projectId, feature) {
  const c = getAiConfig(projectId);
  return c.enabled && c.features[feature] !== false;
}

// ── Providers ───────────────────────────────────────────────────

// Current-generation Claude models take an effort level and server-side refusal fallbacks; older or unknown ones don't.
const takesEffort = (model) => /^claude-(opus|sonnet|haiku|fable|mythos)-5/.test(model);
const takesFallbacks = (model) => /^claude-(opus-5|fable-5|mythos-5|sonnet-5-5)/.test(model);

function anthropicClient(c) {
  return new Anthropic({ apiKey: c.apiKey, ...(c.baseUrl ? { baseURL: c.baseUrl } : {}), maxRetries: 2, timeout: 90_000 });
}

function explainAnthropicError(err) {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return new AiError('The AI provider rejected the API key. Check it under Settings → AI.', 400);
  if (err instanceof Anthropic.NotFoundError) return new AiError('The AI provider does not know this model. Pick another one under Settings → AI.', 400);
  if (err instanceof Anthropic.RateLimitError) return new AiError('The AI provider is rate limiting this key. Try again in a minute.', 429);
  if (err instanceof Anthropic.BadRequestError) return new AiError(`The AI provider refused the request: ${err.message}`, 400);
  if (err instanceof Anthropic.APIConnectionError) return new AiError('Could not reach the AI provider.', 502);
  if (err instanceof Anthropic.APIError) return new AiError(`AI provider error (${err.status}): ${err.message}`, 502);
  return err instanceof AiError ? err : new AiError(err?.message || 'AI request failed');
}

async function anthropicCall(c, { system, prompt, schema, maxTokens, effort }) {
  const client = anthropicClient(c);
  const body = {
    model: c.model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: prompt }],
    ...(takesFallbacks(c.model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
    ...(takesEffort(c.model) || schema ? { output_config: { ...(takesEffort(c.model) ? { effort } : {}), ...(schema ? { format: zodOutputFormat(schema) } : {}) } } : {}),
  };
  let res;
  try {
    res = schema ? await client.beta.messages.parse(body) : await client.beta.messages.create(body);
  } catch (err) { throw explainAnthropicError(err); }
  if (res.stop_reason === 'refusal') throw new AiError('The AI declined this request.', 422);
  if (schema) {
    if (!res.parsed_output) throw new AiError('The AI answer could not be read. Try again.');
    return res.parsed_output;
  }
  const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
  if (!text) throw new AiError('The AI returned an empty answer.');
  return text;
}

// First JSON object in a reply (some OpenAI-compatible servers wrap it in prose or ``` fences).
function extractJson(text) {
  const t = String(text || '').trim();
  try { return JSON.parse(t); } catch {}
  const start = t.indexOf('{'), end = t.lastIndexOf('}');
  if (start >= 0 && end > start) { try { return JSON.parse(t.slice(start, end + 1)); } catch {} }
  return null;
}

async function openaiCall(c, { system, prompt, schema, maxTokens }) {
  const base = (c.baseUrl || PROVIDERS.openai.defaultBaseUrl).replace(/\/+$/, '');
  if (!c.model) throw new AiError('Set a model name for the OpenAI-compatible provider under Settings → AI.', 400);
  const sys = schema ? `${system}\n\nAnswer with one JSON object only, no other text. JSON schema:\n${JSON.stringify(zodOutputFormat(schema).schema)}` : system;
  let r;
  try {
    r = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {}) },
      body: JSON.stringify({
        model: c.model, max_tokens: maxTokens,
        messages: [{ role: 'system', content: sys }, { role: 'user', content: prompt }],
        ...(schema ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: AbortSignal.timeout(90_000),
    });
  } catch (err) { throw new AiError(`Could not reach the AI provider: ${err.message}`); }
  const data = await r.json().catch(() => null);
  if (r.status === 401 || r.status === 403) throw new AiError('The AI provider rejected the API key. Check it under Settings → AI.', 400);
  if (r.status === 429) throw new AiError('The AI provider is rate limiting this key. Try again in a minute.', 429);
  if (!r.ok) throw new AiError(`AI provider error (${r.status}): ${data?.error?.message || r.statusText}`, r.status === 400 || r.status === 404 ? 400 : 502);
  const text = data?.choices?.[0]?.message?.content || '';
  if (!schema) {
    if (!text.trim()) throw new AiError('The AI returned an empty answer.');
    return text.trim();
  }
  const parsed = schema.safeParse(extractJson(text));
  if (!parsed.success) throw new AiError('The AI answer could not be read. Try again, or pick a stronger model.');
  return parsed.data;
}

// ── opencode (free models through the local CLI) ────────────────

// An empty folder whose config denies shell, edits and the web; reads outside it are refused (no one to approve them).
function opencodeDir() {
  const dir = process.env.OPENCODE_AI_DIR || path.join(os.tmpdir(), 'pingo-ai-opencode');
  fs.mkdirSync(dir, { recursive: true });
  const cfg = path.join(dir, 'opencode.json');
  const want = JSON.stringify({ $schema: 'https://opencode.ai/config.json', permission: { edit: 'deny', bash: 'deny', webfetch: 'deny' } });
  if (!fs.existsSync(cfg) || fs.readFileSync(cfg, 'utf8') !== want) fs.writeFileSync(cfg, want);
  for (const f of fs.readdirSync(dir)) if (f !== 'opencode.json') fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  return dir;
}

let opencodeChain = Promise.resolve();
function opencodeRun(model, text, timeoutMs = 150_000) {
  return new Promise((resolve, reject) => {
    const dir = opencodeDir();
    const child = spawn(OPENCODE_BIN, ['run', '--format', 'json', '-m', model, text], {
      cwd: dir, env: { ...process.env, PWD: dir }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let buf = '', err = '';
    const texts = [];
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new AiError('The free model took too long. Try again.', 504)); }, timeoutMs);
    child.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        try { const e = JSON.parse(line); if (e.type === 'text' && e.part?.text) texts.push(e.part.text); if (e.type === 'error') err = e.error?.data?.message || e.error?.message || 'error'; } catch {}
      }
    });
    child.stderr.on('data', d => { err += String(d).slice(0, 500); });
    child.on('error', e => { clearTimeout(timer); reject(new AiError(`Could not start opencode: ${e.message}`, 502)); });
    child.on('close', () => { clearTimeout(timer); const t = texts.join('\n').trim(); t ? resolve(t) : reject(new AiError(`The free model returned nothing${err ? `: ${err.slice(0, 200)}` : ''}`, 502)); });
  });
}

async function opencodeCall(c, { system, prompt, schema }) {
  const rules = 'You have no tools: never try to read, write or run anything. Answer in text only.';
  const want = schema ? `\n\nAnswer with ONE JSON object only, no other text, no code fences. JSON schema:\n${JSON.stringify(zodOutputFormat(schema).schema)}` : '\n\nAnswer with the text only.';
  const text = `${rules}\n\n${system}${want}\n\n---\n\n${prompt}`;
  const models = [c.model, ...PROVIDERS.opencode.models.filter(m => m !== c.model)];
  // One at a time: the CLI is heavy and the free tier rate-limits
  const run = opencodeChain.then(async () => {
    let last;
    for (const m of models.slice(0, 3)) {
      try {
        const out = await opencodeRun(m, text);
        if (!schema) return out.replace(/^```\w*\n?|```$/g, '').trim();
        const parsed = schema.safeParse(extractJson(out));
        if (parsed.success) return parsed.data;
        last = new AiError('The AI answer could not be read. Try again.');
      } catch (e) { last = e; }
    }
    throw last;
  });
  opencodeChain = run.catch(() => {});
  return run;
}

async function call(projectId, opts) {
  const c = getAiConfig(projectId);
  if (!c.enabled) throw new AiError(c.provider === 'opencode' ? 'opencode is not installed on this server.' : 'AI is not set up for this workspace. Add an API key under Settings → AI.', 409);
  const o = { maxTokens: 4000, effort: 'low', ...opts };
  if (c.provider === 'opencode') return opencodeCall(c, o);
  return c.provider === 'openai' ? openaiCall(c, o) : anthropicCall(c, o);
}

export const aiJson = (projectId, { system, prompt, schema, maxTokens, effort }) => call(projectId, { system, prompt, schema, maxTokens, effort });
export const aiText = (projectId, { system, prompt, maxTokens, effort }) => call(projectId, { system, prompt, maxTokens, effort });

// Wraps text that came from outside (WhatsApp messages, scraped business data) so the model treats it as data.
export function untrusted(label, text) {
  return `<${label}>\n${String(text ?? '').replace(new RegExp(`</?${label}>`, 'gi'), '')}\n</${label}>`;
}
