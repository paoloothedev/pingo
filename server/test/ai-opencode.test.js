// The free "opencode" AI provider, in-process, with a fake opencode binary (nothing leaves the machine).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pingo-oc-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.WA_AUTH_DIR = path.join(tmp, 'wa');
process.env.GMAPS_JOBS_FILE = path.join(tmp, 'jobs.json');
process.env.OPENCODE_AI_DIR = path.join(tmp, 'ai');
const BIN = path.join(tmp, 'opencode');
const LOG = path.join(tmp, 'calls.log');
const REPLY = path.join(tmp, 'reply.txt');
// Logs its working dir and model, then prints opencode-style JSON events with the text in reply.txt
fs.writeFileSync(BIN, `#!/bin/sh
echo "$PWD|$5" >> "${LOG}"
TEXT=$(cat "${REPLY}")
printf '{"type":"step_start","part":{}}\\n'
printf '{"type":"text","part":{"type":"text","text":%s}}\\n' "$TEXT"
`, { mode: 0o755 });
process.env.OPENCODE_BIN = BIN;

let AI, pid;
before(async () => {
  const { getDB } = await import('../db.js');
  AI = await import('../lib/ai.js');
  pid = getDB().prepare('SELECT id FROM projects ORDER BY created_at LIMIT 1').get().id;
});
after(() => { setTimeout(() => process.exit(0), 50); });

test('opencode needs no key and is on when the CLI is installed', () => {
  const c = AI.saveAiConfig(pid, { provider: 'opencode' });
  assert.equal(c.enabled, true);
  assert.equal(c.has_key, false);
  assert.equal(c.model, 'opencode/deepseek-v4.1-flash-free');
});

test('JSON answers are parsed, in an empty folder whose config denies shell, edits and the web', async () => {
  fs.writeFileSync(REPLY, JSON.stringify('Sure:\n```json\n{"label":"interested","why":"asked for the price"}\n```'));
  const out = await AI.aiJson(pid, { system: 's', prompt: 'p', schema: z.object({ label: z.string(), why: z.string() }) });
  assert.deepEqual(out, { label: 'interested', why: 'asked for the price' });
  const [dir, model] = fs.readFileSync(LOG, 'utf8').trim().split('\n')[0].split('|');
  assert.equal(dir, process.env.OPENCODE_AI_DIR);
  assert.equal(model, 'opencode/deepseek-v4.1-flash-free');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8')).permission, { edit: 'deny', bash: 'deny', webfetch: 'deny' });
  assert.deepEqual(fs.readdirSync(dir), ['opencode.json']);
});

test('an unreadable answer tries the next free models, then fails with a clear error', async () => {
  fs.writeFileSync(LOG, '');
  fs.writeFileSync(REPLY, JSON.stringify('no json here'));
  await assert.rejects(() => AI.aiJson(pid, { system: 's', prompt: 'p', schema: z.object({ a: z.string() }) }), /could not be read/);
  assert.equal(fs.readFileSync(LOG, 'utf8').trim().split('\n').length, 3, 'three models tried');
  fs.writeFileSync(REPLY, JSON.stringify('Hello there'));
  assert.equal(await AI.aiText(pid, { system: 's', prompt: 'p' }), 'Hello there');
});
