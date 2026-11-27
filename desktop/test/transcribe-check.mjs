// Headless check of the speech pipeline (segmenter + Whisper worker) in Chromium, with a WAV file instead of a meeting.
//   node test/transcribe-check.mjs <file.wav> [model=base] [language=english]
// Needs `node build.mjs` first. Uses the system Chromium through the server's Playwright.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(path.join(ROOT, '../server/package.json'));
const { chromium } = require('playwright');
const [wav, model = 'base', language = 'english'] = process.argv.slice(2);
const R = path.join(ROOT, 'stage/renderer');
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.wav': 'audio/wav' };

const page = `<!doctype html><script type="module">
import { Segmenter, RATE } from '/seg.js';
const buf = await (await fetch('/audio.wav')).arrayBuffer();
const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(buf);
const frameCount = Math.ceil(decoded.duration * RATE / 1600);
const ctx = new OfflineAudioContext(1, frameCount * 1600, RATE);
await ctx.audioWorklet.addModule('/capture-worklet.js');
const src = ctx.createBufferSource(); src.buffer = decoded;
const capture = new AudioWorkletNode(ctx, 'capture', { channelCount: 1, channelCountMode: 'explicit' });
const frames = [];
let finishCapture;
const captured = new Promise(res => { finishCapture = res; });
capture.port.onmessage = ({ data }) => {
  frames.push(data);
  if (frames.length >= frameCount) finishCapture();
};
const silence = ctx.createConstantSource(); silence.offset.value = 1e-8;
src.connect(capture); silence.connect(capture); capture.connect(ctx.destination); src.start(); silence.start();
await ctx.startRendering();
await Promise.race([captured, new Promise(res => setTimeout(res, 1500))]);
if (frames.length < frameCount - 1) throw new Error('The audio worklet did not deliver all of the sample');
const w = new Worker('/whisper-worker.js', { type: 'module' });
const out = []; let pending = 0; const t0 = performance.now();
const done = new Promise(res => { w.onerror = (e) => res({ error: e.message || 'Speech worker crashed' }); w.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'ready') { window.device = m.device; start(); }
  if (m.type === 'load-error') res({ error: m.error });
  if (m.type === 'text') { out.push(m); if (--pending === 0 && fed) res({ out, ms: performance.now() - t0, device: window.device }); }
  if (m.type === 'error') res({ error: m.error });
}; });
let fed = false;
function start() {
  const seg = new Segmenter({ onSegment: (s) => { pending++; w.postMessage({ type: 'transcribe', id: pending, speaker: 'Them', language: ${JSON.stringify(language)}, ...s }, [s.audio.buffer]); } });
  for (const [i, frame] of frames.entries()) seg.push(frame, 1000 + i * 100);
  // trailing silence so the last utterance ends
  for (let i = 0; i < 10; i++) seg.push(new Float32Array(1600), 1000 + (frames.length + i) * 100);
  fed = true;
  if (!pending) window.result = { error: 'The input produced no speech segments' };
}
w.postMessage({ type: 'load', model: ${JSON.stringify(model)} });
window.result = await done;
</script>`;

const segSrc = fs.readFileSync(path.join(ROOT, 'src/segmenter.js'));
// Same as the app's main process: model files are fetched from Hugging Face by Node and cached on disk
const CACHE = process.env.MODEL_CACHE || path.join(ROOT, 'stage/.models');
async function modelFile(rel, res) {
  const file = path.join(CACHE, rel);
  if (!fs.existsSync(file)) {
    const r = await fetch(`https://huggingface.co/${rel}`);
    if (!r.ok) return res.writeHead(r.status).end();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  }
  res.writeHead(200, { 'Content-Length': fs.statSync(file).size, 'Cross-Origin-Resource-Policy': 'same-origin' }).end(fs.readFileSync(file));
}
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (u.startsWith('/models/')) return void modelFile(decodeURIComponent(u.slice(8)), res).catch(e => res.writeHead(502).end(e.message));
  if (u === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(page);
  if (u === '/seg.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(segSrc);
  if (u === '/audio.wav') return res.writeHead(200, { 'Content-Type': 'audio/wav' }).end(fs.readFileSync(wav));
  const f = path.join(R, path.normalize(u));
  if (!f.startsWith(R) || !fs.existsSync(f)) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }).end(fs.readFileSync(f));
}).listen(0, '127.0.0.1');
await new Promise(r => server.on('listening', r));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const p = await browser.newPage();
p.on('console', m => { if (m.type() === 'error') console.error('page:', m.text()); });
p.on('pageerror', err => console.error('page error:', err.message));
await p.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'commit' });
const result = await p.waitForFunction(() => window.result, null, { timeout: 120000, polling: 1000 }).then(h => h.jsonValue());
await browser.close(); server.close();
if (result.error) { console.error('FAILED:', result.error); process.exit(1); }
if (!result.out.some(m => m.text?.trim())) { console.error('FAILED: Empty transcript'); process.exit(1); }
if (language === 'arabic' && !result.out.some(m => /\p{Script=Arabic}/u.test(m.text))) { console.error('FAILED: No Arabic script in transcript'); process.exit(1); }
console.log(`device=${result.device} segments=${result.out.length} time=${Math.round(result.ms / 1000)}s`);
for (const m of result.out) console.log(`[${((m.at - 1000) / 1000).toFixed(1)}s] ${m.text} (${m.ms} ms)`);
