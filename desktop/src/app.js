// The window: connect to Pingo, pick the contact, record. Two streams are transcribed separately so the notes know who
// said what: the microphone ("Me") and the PC's sound ("Them": everyone else in the meeting).
import { Segmenter, RATE } from './segmenter.js';
import { explain } from './errors.js';

const $ = (s) => document.querySelector(s);
const show = (id) => {
  for (const v of document.querySelectorAll('[data-view]')) v.hidden = v.dataset.view !== id;
  $('#settings').hidden = id !== 'meeting';
  $('#back').hidden = id !== 'setup' || !$('#workspace').value;
};
// Problems stay on screen (and in the app's log) until the next try: a toast alone is easy to miss
const fail = (msg) => { const st = $('#status'); st.textContent = msg; st.className = 'status error'; toast(msg, true); window.ld.log?.(msg).catch?.(() => {}); };
const progress = (msg) => { const st = $('#status'); st.textContent = msg; st.className = 'status'; };
const toast = (msg, warn = false) => { const t = $('#toast'); t.textContent = msg; t.className = warn ? 'toast warn' : 'toast'; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 4500); };

let cfg = null, meeting = null, contact = null;
const jobs = new Set();
let loadedModel = null, saving = null, stopping = false, missed = 0, speechError = '';
let worker = null, ready = false, ctx = null, streams = [], pending = [], flushTimer = null, nextId = 1, startedAt = 0, clock = null;

// ── Setup ───────────────────────────────────────────────────────

async function init() {
  cfg = await window.ld.getConfig();
  $('#url').value = cfg.url || '';
  $('#model').value = cfg.model || 'auto';
  $('#language').value = cfg.language || 'auto';
  $('#me-name').value = cfg.meName || 'Me';
  if (cfg.url && cfg.hasToken) {
    try { await loadWorkspaces(await window.ld.workspaces(), cfg.workspace); show('meeting'); }
    catch (e) { toast(e.message, true); show('setup'); }
  } else show('setup');
}

async function loadWorkspaces(list, current) {
  const sel = $('#workspace');
  sel.innerHTML = '';
  for (const w of list) { const o = document.createElement('option'); o.value = w.id; o.textContent = w.name; sel.appendChild(o); }
  sel.value = current && list.some(w => w.id === current) ? current : list[0]?.id || '';
  await window.ld.setConfig({ workspace: sel.value });
}

$('#connect').onclick = async () => {
  $('#connect').disabled = true;
  try {
    const r = await window.ld.connect({ url: $('#url').value, token: $('#token').value.trim() });
    $('#token').value = '';
    await loadWorkspaces(r.workspaces, r.workspace);
    show('meeting');
  } catch (e) { toast(e.message, true); }
  $('#connect').disabled = false;
};
$('#settings').onclick = () => show('setup');
$('#back').onclick = () => show('meeting');
$('#forget').onclick = async () => { await window.ld.forget(); $('#workspace').replaceChildren(); $('#back').hidden = true; toast('Disconnected from Pingo.'); };
$('#workspace').onchange = (e) => window.ld.setConfig({ workspace: e.target.value });
for (const [id, key] of [['#model', 'model'], ['#language', 'language'], ['#me-name', 'meName']]) $(id).onchange = (e) => window.ld.setConfig({ [key]: e.target.value });

// ── Contact ─────────────────────────────────────────────────────

let searchTimer = null;
$('#contact-q').oninput = (e) => {
  clearTimeout(searchTimer);
  const q = e.target.value.trim();
  if (q.length < 2) { $('#contact-results').innerHTML = ''; return; }
  searchTimer = setTimeout(async () => {
    try {
      const list = await window.ld.contacts(q);
      const ul = $('#contact-results');
      ul.innerHTML = '';
      for (const c of list) {
        const li = document.createElement('li');
        li.textContent = c.phone ? `${c.name} · ${c.phone}` : c.name;
        li.dir = 'auto';
        li.onclick = () => pickContact(c);
        ul.appendChild(li);
      }
      if (!list.length) ul.innerHTML = '<li class="muted">No contact found</li>';
    } catch (err) { toast(err.message, true); }
  }, 250);
};
function pickContact(c) {
  contact = c;
  $('#contact-picked').textContent = c ? c.name : 'No contact (you can link one later in Pingo)';
  $('#contact-results').innerHTML = '';
  $('#contact-q').value = '';
}
$('#contact-clear').onclick = () => pickContact(null);
$('#link').onchange = async (e) => {
  const url = e.target.value.trim();
  if (!url || contact) return;
  try { const m = await window.ld.match(url); if (m?.lead_id) { pickContact({ id: m.lead_id, name: m.name }); toast(`Found in Pingo: ${m.name}`); } } catch {}
};

// ── Recording ───────────────────────────────────────────────────

function startWorker(model) {
  return new Promise((resolve, reject) => {
    if (worker && ready && loadedModel === model) return resolve();
    if (worker) worker.terminate();
    ready = false;
    try { worker = new Worker('./whisper-worker.js', { type: 'module' }); }
    catch (err) { return reject(new Error(`Could not start the speech engine: ${err.message}`)); }
    const giveUp = (msg) => {
      clearTimeout(timeout);
      try { worker.terminate(); } catch {}
      worker = null;
      ready = false;
      reject(new Error(msg));
    };
    const timeout = setTimeout(() => giveUp('Loading the speech model timed out. Check your connection or choose the Fast model.'), 8 * 60_000);
    worker.onerror = (e) => {
      if (ready) {
        missed += jobs.size;
        jobs.clear();
        $('#backlog').textContent = 'Speech engine stopped. Save the transcript captured so far.';
      }
      giveUp(`The speech engine crashed: ${e.message || 'unknown error'}`);
    };
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') { progress(`Preparing the speech model: ${Math.round((m.loaded / m.total) * 100)}%`); }
      else if (m.type === 'ready') { clearTimeout(timeout); ready = true; loadedModel = model; $('#engine').textContent = m.device === 'webgpu' ? 'graphics card' : 'processor'; resolve(); }
      else if (m.type === 'load-error') giveUp(`Could not load the speech model: ${m.error}. Check your internet connection (the first time it downloads the model), or pick "Fast" under Settings → Model.`);
      else if (m.type === 'engine-fallback') { $('#engine').textContent = 'switching to processor'; }
      else if (m.type === 'engine-changed') { $('#engine').textContent = 'processor'; }
      else if (jobs.delete(m.id)) {
        if (m.type === 'text') onText(m);
        else if (m.type === 'error' || m.type === 'dropped') {
          missed++;
          if (m.error) {
            speechError = m.error;
            window.ld.log?.(`Transcription failed: ${m.error}`).catch?.(() => {});
          }
        }
        showQueue();
      }
    };
    worker.postMessage({ type: 'load', model });
  });
}

async function openStreams(mode) {
  const sources = [];
  const unavailable = [];
  if (mode !== 'microphone') {
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      if (!display.getAudioTracks().length) {
        for (const track of display.getTracks()) track.stop();
        throw new Error('Windows shared the screen without PC audio.');
      }
      // Electron's loopback is tied to the display session. Keep its tracks alive and consume only audio.
      sources.push({ stream: display, speaker: 'Them', label: 'PC audio' });
    } catch (error) { unavailable.push(`PC audio: ${explain(error)}`); }
  }
  if (mode !== 'computer') {
    try {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      sources.push({ stream: mic, speaker: $('#me-name').value.trim() || 'Me', label: 'Microphone' });
    } catch (error) { unavailable.push(`Microphone: ${explain(error)}`); }
  }
  if (!sources.length) throw new Error(unavailable.join(' '));
  return { sources, unavailable };
}

async function start() {
  $('#start').disabled = true;
  $('#settings').disabled = true;
  let list = [];
  try {
    if (!$('#workspace').value) throw new Error('Select a workspace first.');
    if (!$('#consent').checked) throw new Error('Tick the box first: tell the others in the meeting that you are recording.');
    // Ask Windows for the sound right away, while the click still counts: waiting for the model first made it refuse
    const mode = $('#input-source').value;
    progress(mode === 'microphone' ? 'Opening the microphone…' : 'Opening Windows PC audio…');
    const opened = await openStreams(mode);
    list = opened.sources;
    $('#capture-warning').textContent = opened.unavailable.join(' ');
    progress('Loading the speech model… The first time it is downloaded (150 MB to 1 GB): this can take a few minutes.');
    await startWorker($('#model').value);
    progress('Starting the meeting in Pingo…');
    meeting = await window.ld.start({ title: $('#title').value.trim() || `Meeting ${new Date().toLocaleString()}`, url: $('#link').value.trim(), lead_id: contact?.id });
    if (!contact && meeting.contact_name) pickContact({ id: meeting.lead_id, name: meeting.contact_name });
    jobs.clear();
    missed = 0;
    speechError = '';
    $('#input-levels').replaceChildren();
    $('#clock').textContent = '00:00';
    $('#sync').textContent = 'Listening for speech';
    $('#backlog').textContent = '';
    ctx = new AudioContext({ sampleRate: RATE });
    await ctx.resume();
    const silent = ctx.createGain();
    silent.gain.value = 0;
    silent.connect(ctx.destination);
    const language = $('#language').value;
    $('#live-language').textContent = $('#language').selectedOptions[0].textContent;
    await ctx.audioWorklet.addModule('./capture-worklet.js');
    streams = list.map(({ stream, speaker, label }) => {
      const level = document.createElement('label');
      level.className = 'input-level';
      const meter = document.createElement('meter');
      meter.min = 0;
      meter.max = 1;
      meter.value = 0;
      const status = document.createElement('span');
      status.textContent = 'Waiting for sound';
      level.append(label, meter, status);
      $('#input-levels').append(level);
      const src = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'capture', { channelCount: 1, channelCountMode: 'explicit' });
      const seg = new Segmenter({ onSegment: ({ audio, at, end_at }) => {
        if (!worker) { missed++; return; }
        const id = nextId++;
        jobs.add(id);
        worker.postMessage({ type: 'transcribe', id, speaker, at, end_at, audio, language }, [audio.buffer]);
        showQueue();
      } });
      let t = Date.now();
      node.port.onmessage = ({ data }) => {
        let peak = 0;
        for (const sample of data) peak = Math.max(peak, Math.abs(sample));
        meter.value = Math.min(1, peak * 5);
        status.textContent = peak >= 0.004 ? 'Sound detected' : 'Quiet';
        seg.push(data, t);
        t += (data.length / RATE) * 1000;
      };
      src.connect(node);
      node.connect(silent);
      stream.getAudioTracks()[0].onended = () => {
        meter.value = 0;
        status.textContent = 'Input ended';
        if (meeting && streams.every(input => input.stream.getAudioTracks().every(track => track.readyState === 'ended'))) stop();
      };
      return { stream, node, seg, speaker };
    });
    startedAt = Date.now();
    $('#lines').innerHTML = '';
    show('live');
    $('#live-title').textContent = meeting.title;
    $('#live-contact').textContent = meeting.contact_name || contact?.name || 'no contact';
    clock = setInterval(() => { const s = Math.round((Date.now() - startedAt) / 1000); $('#clock').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; }, 1000);
    flushTimer = setInterval(() => flush()?.catch(() => {}), 5000);
    progress('');
  } catch (e) {
    fail(explain(e));
    for (const s of list) s.stream.getTracks().forEach(t => t.stop());
    streams = [];
    await ctx?.close().catch(() => {});
    ctx = null;
    if (meeting) { window.ld.end(meeting.id).catch(() => {}); meeting = null; }
  }
  $('#start').disabled = false;
  $('#settings').disabled = false;
}

function onText(m) {
  if (!m.text) return;
  const li = document.createElement('li');
  li.className = m.speaker === 'Them' ? 'them' : 'me';
  const who = document.createElement('b'); who.textContent = m.speaker;
  const txt = document.createElement('span'); txt.textContent = m.text; txt.dir = 'auto';
  li.append(who, txt);
  const ul = $('#lines');
  ul.appendChild(li);
  ul.scrollTop = ul.scrollHeight;
  if (meeting) pending.push({ at: m.at, end_at: m.end_at, speaker: m.speaker, text: m.text, source: 'whisper' });
}

function showQueue() {
  const wait = jobs.size ? `${jobs.size} audio segment(s) waiting` : '';
  const gap = missed ? `${missed} audio segment(s) could not be transcribed` : '';
  $('#backlog').textContent = [wait, gap, speechError && `Speech engine: ${speechError}`].filter(Boolean).join(' · ');
}

function flush() {
  if (saving) return saving;
  if (!meeting || !pending.length) return;
  const batch = pending.splice(0, 200);
  saving = window.ld.segments(meeting.id, batch).then(() => {
    $('#sync').textContent = 'Saved to Pingo';
  }).catch(e => {
    pending.unshift(...batch);
    $('#sync').textContent = `Upload failed: ${e.message}`;
    throw e;
  }).finally(() => { saving = null; });
  return saving;
}

async function stop() {
  if (!meeting || stopping) return;
  stopping = true;
  $('#stop').disabled = true;
  $('#stop').textContent = 'Finishing transcript…';
  clearInterval(flushTimer);
  clearInterval(clock);
  try {
    for (const s of streams) {
      s.node.port.onmessage = null;
      s.seg.flush();
      s.stream.getTracks().forEach(t => t.stop());
      s.node.disconnect();
    }
    streams = [];
    if (ctx) { await ctx.close(); ctx = null; }
    const deadline = Date.now() + 120000;
    while (jobs.size && worker && Date.now() < deadline) await new Promise(r => setTimeout(r, 250));
    if (jobs.size) {
      missed += jobs.size;
      jobs.clear();
      worker?.terminate();
      worker = null;
      ready = false;
      showQueue();
    }
    await saving;
    while (pending.length) await flush();
    const r = await window.ld.end(meeting.id);
    meeting = null;
    const saved = $('#lines').children.length
      ? (r.notes_queued ? 'Transcript saved. Pingo is writing the notes.' : 'Transcript saved. Open the meeting in Pingo to write notes.')
      : 'Meeting ended without a transcript. Check that Windows shared audio and the correct microphone.';
    $('#done-text').textContent = missed ? `${saved} ${missed} audio segment(s) could not be transcribed.` : saved;
    $('#done-open').onclick = () => window.ld.open(r);
    show('done');
  } catch (e) {
    $('#sync').textContent = `Could not finish saving: ${e.message}`;
  } finally {
    stopping = false;
    $('#stop').disabled = false;
    $('#stop').textContent = meeting ? 'Retry saving' : 'Stop and save';
  }
}

$('#start').onclick = start;
$('#stop').onclick = stop;
$('#again').onclick = () => { pickContact(null); $('#title').value = ''; $('#link').value = ''; show('meeting'); };
let floating = false;
$('#float').onclick = async () => { floating = !floating; document.body.classList.toggle('floating', floating); await window.ld.float(floating); };

window.addEventListener('error', (e) => window.ld.log?.(`page error: ${e.message}`).catch?.(() => {}));
window.addEventListener('unhandledrejection', (e) => window.ld.log?.(`page error: ${e.reason?.message || e.reason}`).catch?.(() => {}));
window.ld.onModelProgress?.((p) => { if (!ready) progress(p.total ? `Downloading the speech model (once): ${Math.round((p.loaded / p.total) * 100)}% of ${Math.round(p.total / 1e6)} MB` : `Downloading the speech model (once): ${Math.round(p.loaded / 1e6)} MB`); });

init();
