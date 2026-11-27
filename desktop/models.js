// Whisper model files for the page: downloaded from Hugging Face by the main process the first time they are asked for,
// then served from disk. Only onnx-community/whisper-* files are allowed.
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const MODEL_PATH = /^onnx-community\/whisper-[a-z0-9.-]+\/resolve\/main\/[\w./-]+$/;

function createModelStore({ dir, fetch, origin = 'https://huggingface.co', onProgress = () => {} }) {
  const downloads = new Map();
  async function download(rel, file) {
    const r = await fetch(`${origin}/${rel}`);
    if (r.status === 404) return 404;
    if (!r.ok) throw new Error(`Hugging Face answered ${r.status}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const total = Number(r.headers.get('content-length')) || 0;
    let loaded = 0, last = 0;
    const counter = new (require('stream').Transform)({ transform(chunk, enc, cb) {
      loaded += chunk.length;
      if (loaded - last > 2e6 || (total && loaded === total)) { last = loaded; try { onProgress({ file: rel, loaded, total }); } catch {} }
      cb(null, chunk);
    } });
    await pipeline(Readable.fromWeb(r.body), counter, fs.createWriteStream(`${file}.part`));
    fs.renameSync(`${file}.part`, file);
    return 200;
  }
  // → a web Response for the page
  return async function get(rel) {
    if (!MODEL_PATH.test(rel) || rel.split('/').includes('..')) return new Response('Not found', { status: 404 });
    const file = path.join(dir, ...rel.replace('/resolve/main/', '/').split('/'));
    if (!fs.existsSync(file)) {
      if (!downloads.has(file)) downloads.set(file, download(rel, file).finally(() => downloads.delete(file)));
      try { if (await downloads.get(file) === 404) return new Response('Not found', { status: 404 }); }
      catch (err) { return new Response(`Download failed: ${err.message}`, { status: 502 }); }
    }
    return new Response(Readable.toWeb(fs.createReadStream(file)), { headers: { 'Content-Length': String(fs.statSync(file).size), 'Content-Type': 'application/octet-stream', 'Cross-Origin-Resource-Policy': 'same-origin' } });
  };
}

module.exports = { createModelStore, MODEL_PATH };
