// The model store: downloads once (concurrent requests share one download), serves from disk, refuses other paths.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { createModelStore } = createRequire(import.meta.url)('../models.js');

let srv, origin, hits = 0;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ldm-models-'));
before(async () => {
  srv = http.createServer((req, res) => {
    hits++;
    if (req.url.endsWith('/missing.json')) return res.writeHead(404).end();
    if (!req.url.startsWith('/cdn') && req.url.includes('/resolve/main/')) return res.writeHead(302, { Location: '/cdn' + req.url }).end();
    res.writeHead(200).end(`file:${req.url}`);
  }).listen(0, '127.0.0.1');
  await new Promise(r => srv.on('listening', r));
  origin = `http://127.0.0.1:${srv.address().port}`;
});
after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('downloads once, follows redirects, then serves from disk', async () => {
  const get = createModelStore({ dir, fetch, origin });
  const rel = 'onnx-community/whisper-base/resolve/main/onnx/encoder_model_quantized.onnx';
  const [a, b] = await Promise.all([get(rel), get(rel)]);
  assert.equal(a.status, 200);
  assert.equal(await a.text(), `file:/cdn/${rel}`);
  assert.equal(await b.text(), `file:/cdn/${rel}`);
  assert.equal(hits, 2, 'one download (redirect + file) for two requests');
  assert.equal(a.headers.get('content-length'), String(`file:/cdn/${rel}`.length));
  assert.equal(await (await get(rel)).text(), `file:/cdn/${rel}`);
  assert.equal(hits, 2, 'cached');
  assert.ok(fs.existsSync(path.join(dir, 'onnx-community/whisper-base/onnx/encoder_model_quantized.onnx')));
});

test('only Whisper model files; missing files are 404', async () => {
  const get = createModelStore({ dir, fetch, origin });
  for (const rel of ['someone/else/resolve/main/x.onnx', 'onnx-community/whisper-base/resolve/main/../../../etc/passwd', 'onnx-community/whisper-base/blob/main/x']) {
    assert.equal((await get(rel)).status, 404, rel);
  }
  assert.equal((await get('onnx-community/whisper-base/resolve/main/missing.json')).status, 404);
});

test('download progress is reported while a model file comes in', async () => {
  const seen = [];
  const big = 'x'.repeat(5e6);
  const srv2 = http.createServer((req, res) => res.writeHead(200, { 'Content-Length': big.length }).end(big)).listen(0, '127.0.0.1');
  await new Promise(r => srv2.on('listening', r));
  const get = createModelStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'ldm-p-')), fetch, origin: `http://127.0.0.1:${srv2.address().port}`, onProgress: (p) => seen.push(p) });
  assert.equal((await get('onnx-community/whisper-base/resolve/main/big.onnx')).status, 200);
  srv2.close();
  assert.ok(seen.length >= 2, `progress events: ${seen.length}`);
  assert.equal(seen.at(-1).loaded, big.length);
  assert.equal(seen.at(-1).total, big.length);
});
