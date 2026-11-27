// Speech to text on this PC with Whisper (transformers.js + ONNX Runtime: WebGPU when the graphics card allows it,
// otherwise the CPU). The model is downloaded from Hugging Face once and then kept in the app's cache.
import { pipeline, env } from '@huggingface/transformers';
import { cleanText } from './text.js';

// Model files come from the app itself (./models/…): the main process downloads them from Hugging Face once and keeps
// them on disk. Downloading straight from the page can hit Hugging Face's bot check.
env.allowLocalModels = false;
env.useBrowserCache = false;
env.remoteHost = new URL('./models/', self.location.href).href;
env.remotePathTemplate = '{model}/resolve/{revision}/';
env.backends.onnx.wasm.wasmPaths = new URL('./ort/', self.location.href).href;
// The custom Electron scheme may lack shared memory on some Windows configurations.
if (!self.crossOriginIsolated) env.backends.onnx.wasm.numThreads = 1;

export const MODELS = {
  base: 'onnx-community/whisper-base',
  small: 'onnx-community/whisper-small',
  turbo: 'onnx-community/whisper-large-v3-turbo',
};

let asr = null, loadedKey = null, device = 'wasm';

async function gpu() {
  try { return self.navigator?.gpu ? await self.navigator.gpu.requestAdapter() : null; } catch { return null; }
}

async function load(model, { cpuOnly = false } = {}) {
  const adapter = cpuOnly ? null : await gpu();
  const progress = (p) => { if (p.status === 'progress' && p.total) self.postMessage({ type: 'progress', file: p.file, loaded: p.loaded, total: p.total }); };
  // Auto: the better model when the graphics card can run it, the fast one on the processor
  const pick = (dev) => MODELS[model === 'auto' ? (dev === 'webgpu' ? 'small' : 'base') : model] || MODELS.base;
  const tries = [];
  if (adapter) {
    // Many graphics cards can't do 16-bit floats (shader-f16): use 32-bit there
    const f16 = adapter.features?.has?.('shader-f16');
    tries.push({ device: 'webgpu', dtype: { encoder_model: f16 ? 'fp16' : 'fp32', decoder_model_merged: 'q4' } });
  }
  tries.push({ device: 'wasm', dtype: 'q8' });
  if (model !== 'auto' && model !== 'base') tries.push({ device: 'wasm', dtype: 'q8', model: MODELS.base });
  let lastErr;
  for (const t of tries) {
    const id = t.model || pick(t.device);
    if (asr && loadedKey === `${id}|${t.device}`) return;
    try {
      asr = await pipeline('automatic-speech-recognition', id, { device: t.device, dtype: t.dtype, progress_callback: progress });
      loadedKey = `${id}|${t.device}`;
      device = t.device;
      return;
    } catch (err) { lastErr = err; asr = null; }
  }
  throw lastErr;
}

const queue = [];
let busy = false;
let requestedModel = 'auto';

function transcribe(job) {
  return asr(job.audio, {
    ...(job.language && job.language !== 'auto' ? { language: job.language } : {}),
    task: 'transcribe',
    chunk_length_s: 30,
  });
}

async function drain() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const job = queue.shift();
    try {
      const t0 = performance.now();
      if (!asr) throw new Error('Speech model unavailable. Stop and restart recording to retry.');
      let out;
      try {
        out = await transcribe(job);
      } catch (error) {
        if (device !== 'webgpu') throw error;
        self.postMessage({ type: 'engine-fallback' });
        try { await asr.dispose(); } catch {}
        asr = null;
        await load(requestedModel, { cpuOnly: true });
        self.postMessage({ type: 'engine-changed', device });
        out = await transcribe(job);
      }
      const text = cleanText(out?.text);
      self.postMessage({ type: 'text', id: job.id, speaker: job.speaker, at: job.at, end_at: job.end_at, text, ms: Math.round(performance.now() - t0), backlog: queue.length });
    } catch (err) {
      self.postMessage({ type: 'error', id: job.id, error: err.message });
    }
  }
  busy = false;
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'load') {
    requestedModel = m.model;
    try { await load(m.model); self.postMessage({ type: 'ready', device, model: loadedKey.split('|')[0] }); }
    catch (err) { self.postMessage({ type: 'load-error', error: err.message }); }
  } else if (m.type === 'transcribe') {
    if (!asr && !busy) return self.postMessage({ type: 'error', id: m.id, error: 'Model not loaded' });
    // Bound queued audio memory and report skipped segments explicitly
    if (queue.length >= 60) { const dropped = queue.shift(); self.postMessage({ type: 'dropped', id: dropped.id }); }
    queue.push(m);
    drain();
  }
};
