// The window: connect to Pingo, pick the contact, record. Two streams are transcribed separately so the notes know who
// said what: the microphone ("Me") and the PC's sound ("Them": everyone else in the meeting).
import { Segmenter, RATE } from './segmenter.js';

const $ = (s) => document.querySelector(s);
const show = (id) => { for (const v of document.querySelectorAll('[data-view]')) v.hidden = v.dataset.view !== id; };
const toast = (msg, warn = false) => { const t = $('#toast'); t.textContent = msg; t.className = warn ? 'toast warn' : 'toast'; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 4500); };

let cfg = null, meeting = null, contact = null;
let worker = null, ready = false, ctx = null, streams = [], pending = [], flushTimer = null, nextId = 1, startedAt = 0, clock = null;

// ── Setup ───────────────────────────────────────────────────────

async function init() {
  cfg = await window.ld.getConfig();
  $('#url').value = cfg.url || '';
  $('#model').value = cfg.model || 'auto';
  $('#language').value = cfg.language || 'arabic';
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
$('#forget').onclick = async () => { await window.ld.forget(); toast('Disconnected from Pingo.'); };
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
    if (worker && ready) return resolve();
    worker = new Worker('./whisper-worker.js', { type: 'module' });
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') { $('#status').textContent = `Downloading the speech model (once): ${Math.round((m.loaded / m.total) * 100)}%`; }
      else if (m.type === 'ready') { ready = true; $('#engine').textContent = m.device === 'webgpu' ? 'graphics card' : 'processor'; resolve(); }
      else if (m.type === 'load-error') reject(new Error(`Could not load the speech model: ${m.error}`));
      else if (m.type === 'text') onText(m);
      else if (m.type === 'error') console.warn('transcribe', m.error);
    };
    worker.postMessage({ type: 'load', model });
  });
}

async function openStreams() {
  const out = [];
  // Everyone else: the PC's sound. Windows shares it with the screen; the picture is dropped at once.
  const sys = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  sys.getVideoTracks().forEach(t => t.stop());
  if (!sys.getAudioTracks().length) throw new Error('Windows did not share the PC sound');
  out.push({ stream: sys, speaker: 'Them' });
  try {
    const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    out.push({ stream: mic, speaker: $('#me-name').value.trim() || 'Me' });
  } catch { toast('No microphone: only the other side will be written down.', true); }
  return out;
}

async function start() {
  $('#start').disabled = true;
  try {
    if (!$('#consent').checked) throw new Error('Tick the box: tell the others you are recording first.');
    $('#status').textContent = 'Loading the speech model… The first time it downloads it (150 MB to 1 GB), this can take a few minutes.';
    await startWorker($('#model').value);
    const list = await openStreams();
    meeting = await window.ld.start({ title: $('#title').value.trim() || `Meeting ${new Date().toLocaleString()}`, url: $('#link').value.trim(), lead_id: contact?.id });
    if (!contact && meeting.contact_name) pickContact({ id: meeting.lead_id, name: meeting.contact_name });
    ctx = new AudioContext({ sampleRate: RATE });
    await ctx.audioWorklet.addModule('./capture-worklet.js');
    streams = list.map(({ stream, speaker }) => {
      const src = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'capture');
      const seg = new Segmenter({ onSegment: ({ audio, at, end_at }) => worker.postMessage({ type: 'transcribe', id: nextId++, speaker, at, end_at, audio, language: $('#language').value }, [audio.buffer]) });
      let t = Date.now();
      node.port.onmessage = (e) => { seg.push(e.data, t); t += (e.data.length / RATE) * 1000; };
      src.connect(node);
      stream.getAudioTracks()[0].onended = () => { if (meeting) stop(); };
      return { stream, node, seg, speaker };
    });
    startedAt = Date.now();
    $('#lines').innerHTML = '';
    show('live');
    $('#live-title').textContent = meeting.title;
    $('#live-contact').textContent = meeting.contact_name || contact?.name || 'no contact';
    clock = setInterval(() => { const s = Math.round((Date.now() - startedAt) / 1000); $('#clock').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; }, 1000);
    flushTimer = setInterval(flush, 5000);
    $('#status').textContent = '';
  } catch (e) {
    toast(e.message, true);
    $('#status').textContent = '';
    for (const s of streams) s.stream.getTracks().forEach(t => t.stop());
    streams = [];
  }
  $('#start').disabled = false;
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
  $('#backlog').textContent = m.backlog > 2 ? `${m.backlog} lines waiting (a smaller model is faster)` : '';
  if (meeting) pending.push({ at: m.at, end_at: m.end_at, speaker: m.speaker, text: m.text, source: 'whisper' });
}

async function flush() {
  if (!meeting || !pending.length) return;
  const batch = pending.splice(0, 200);
  try { await window.ld.segments(meeting.id, batch); $('#sync').textContent = 'Saved to Pingo'; }
  catch (e) { pending.unshift(...batch); $('#sync').textContent = `Not saved yet (will retry): ${e.message}`; }
}

async function stop() {
  if (!meeting) return;
  $('#stop').disabled = true;
  for (const s of streams) { s.seg.flush(Date.now()); s.stream.getTracks().forEach(t => t.stop()); s.node.disconnect(); }
  streams = [];
  // Give the last lines a moment to be written down
  for (let i = 0; i < 20 && worker; i++) { await new Promise(r => setTimeout(r, 500)); if (!$('#backlog').textContent) break; }
  clearInterval(flushTimer); clearInterval(clock);
  await flush();
  try { await ctx?.close(); } catch {}
  const m = meeting;
  meeting = null;
  try {
    const r = await window.ld.end(m.id);
    $('#done-text').textContent = r.notes_queued ? 'Pingo is writing the notes now. They will be on the contact in a minute.' : 'Saved. Open it in Pingo to write the notes.';
    $('#done-open').onclick = () => window.ld.open(r);
  } catch (e) { $('#done-text').textContent = `The transcript is saved, but ending failed: ${e.message}`; $('#done-open').onclick = () => window.ld.open(m); }
  show('done');
  $('#stop').disabled = false;
}

$('#start').onclick = start;
$('#stop').onclick = stop;
$('#again').onclick = () => { pickContact(null); $('#title').value = ''; $('#link').value = ''; show('meeting'); };
let floating = false;
$('#float').onclick = async () => { floating = !floating; document.body.classList.toggle('floating', floating); await window.ld.float(floating); };

init();
