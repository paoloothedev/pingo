// Recorded meetings: created and fed by the Meeting Notes desktop app (personal access token), read and summarised in the UI
// and over MCP. All scoped to req.project.
import { Router } from 'express';
import multer from 'multer';
import { audioType, audioPath, saveMeetingAudio, removeMeetingAudio } from '../lib/meetingAudio.js';
import { wrap } from '../lib/async.js';
import { requirePermission } from './auth.js';
import { getDB, logAudit } from '../db.js';
import { isOwned } from '../lib/scope.js';
import { AiError } from '../lib/ai.js';
import {
  createMeeting, getMeeting, addSegments, segments, summarize, summarizeLater, saveNotes, applyNotes, normalizeNotes, matchByUrl, shape, transcriptText,
} from '../lib/meetings.js';

const router = Router();
const contactRouter = Router();
const audioUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 1, fields: 0 } }).single('file');

function meeting(req, res) {
  const m = getMeeting(req.project.id, req.params.id);
  if (!m) res.status(404).json({ error: 'Meeting not found' });
  return m;
}
const withNames = (rows, projectId) => {
  const db = getDB();
  const lead = db.prepare('SELECT name FROM leads WHERE id = ? AND project_id = ?');
  const count = db.prepare('SELECT COUNT(*) AS n, MAX(at) AS last FROM meeting_segments WHERE meeting_id = ?');
  return rows.map(({ audio_key: audioKey, ...r }) => ({ ...shape(r), contact_name: r.lead_id ? lead.get(r.lead_id, projectId)?.name || null : null, segment_count: count.get(r.id).n }));
};
const links = (req, b) => {
  if (b.lead_id && !isOwned('leads', req.project.id, b.lead_id)) return 'Contact not found';
  if (b.deal_id && !isOwned('deals', req.project.id, b.deal_id)) return 'Deal not found';
  return null;
};

router.get('/', requirePermission('leads.view'), (req, res) => {
  const db = getDB();
  const args = [req.project.id];
  let where = 'project_id = ?';
  if (req.query.lead_id) { where += ' AND lead_id = ?'; args.push(String(req.query.lead_id)); }
  const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 200);
  res.json(withNames(db.prepare(`SELECT * FROM meetings WHERE ${where} ORDER BY started_at DESC LIMIT ?`).all(...args, limit), req.project.id));
});

// Which contact a meeting link belongs to (the desktop app asks before starting)
router.get('/match', requirePermission('leads.view'), (req, res) => {
  res.json({ match: matchByUrl(req.project.id, req.query.url) });
});

router.post('/', requirePermission('leads.edit'), (req, res) => {
  const b = req.body || {};
  const bad = links(req, b);
  if (bad) return res.status(404).json({ error: bad });
  if (b.external === true) {
    const title = typeof b.title === 'string' ? b.title.trim() : '';
    const startedAt = Number(b.started_at);
    const notes = typeof b.notes === 'string' ? b.notes.trim() : '';
    const transcript = typeof b.transcript === 'string' ? b.transcript.trim() : '';
    const url = typeof b.url === 'string' ? b.url.trim() : '';
    if (!title || title.length > 300 || !Number.isFinite(startedAt) || startedAt <= 0 || startedAt > Date.now() + 60_000 ||
        notes.length > 5000 || transcript.length > 24000) {
      return res.status(400).json({ error: 'Enter a title and a past meeting date. Notes can have 5,000 characters and transcript 24,000.' });
    }
    if (url) {
      try {
        if (!['http:', 'https:'].includes(new URL(url).protocol) || url.length > 1000) throw new Error();
      } catch { return res.status(400).json({ error: 'Enter a valid HTTP or HTTPS meeting link.' }); }
    }
    const projectId = req.project.id;
    const db = getDB();
    const m = db.transaction(() => {
      const meeting = createMeeting(projectId, {
        title, url, platform: 'external', startedAt, leadId: b.lead_id || null, dealId: b.deal_id || null, accountId: req.user.id,
      });
      db.prepare("UPDATE meetings SET status = 'ended', ended_at = started_at WHERE id = ? AND project_id = ?").run(meeting.id, projectId);
      if (transcript) {
        addSegments(projectId, meeting.id, transcript.match(/[\s\S]{1,3800}/gu).map((text, i) => ({
          at: startedAt + i, speaker: 'Transcript', text, source: 'manual',
        })));
      }
      if (notes) saveNotes(projectId, meeting.id, {
        summary: notes, key_points: [], decisions: [], prices_or_offers: [], action_items: [],
        next_step: '', followup_message: '', temperature: null,
      }, { apply: false });
      logAudit('create', 'meeting', meeting.id, meeting.title, { external: true, lead: meeting.lead_id }, projectId);
      return getMeeting(projectId, meeting.id);
    })();
    return res.status(201).json(withNames([m], projectId)[0]);
  }
  const started = Number(b.started_at);
  const now = Number.isFinite(started) && started > Date.now() - 30 * 24 * 3600 * 1000 && started <= Date.now() + 60000 ? Math.round(started) : Date.now();
  const m = createMeeting(req.project.id, { title: b.title, url: b.url, platform: b.platform, leadId: b.lead_id || null, dealId: b.deal_id || null, accountId: req.user.id, now });
  logAudit('create', 'meeting', m.id, m.title || m.url, { lead: m.lead_id }, req.project.id);
  res.status(201).json(withNames([m], req.project.id)[0]);
});

router.post('/:id/audio', requirePermission('leads.edit'), (req, res, next) => {
  const m = meeting(req, res);
  if (!m) return;
  audioUpload(req, res, err => {
    if (err) return res.status(400).json({ error: 'Upload a single audio file of up to 50 MB.' });
    if (!req.file) return res.status(400).json({ error: 'Select an audio file.' });
    const mime = audioType(req.file.buffer);
    if (!mime) return res.status(400).json({ error: 'Choose an MP3, M4A, WAV, WebM, Ogg or FLAC recording.' });
    try {
      const current = meeting(req, res);
      if (!current) return;
      saveMeetingAudio(req.project.id, current, req.file, mime);
      logAudit('edit', 'meeting', m.id, m.title, { audio_attached: true, size: req.file.size }, req.project.id);
      res.json({ ok: true });
    } catch (error) { next(error); }
  });
});

router.get('/:id/audio', requirePermission('leads.view'), (req, res) => {
  const m = meeting(req, res);
  if (!m) return;
  if (!m.audio_key) return res.status(404).json({ error: 'Audio recording not found' });
  res.set({ 'Content-Type': m.audio_type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
  res.sendFile(audioPath(req.project.id, m.audio_key));
});

router.get('/:id', requirePermission('leads.view'), (req, res) => {
  const m = meeting(req, res);
  if (!m) return;
  res.json({ ...withNames([m], req.project.id)[0], segments: segments(req.project.id, m.id) });
});

router.get('/:id/transcript', requirePermission('leads.view'), (req, res) => {
  const m = meeting(req, res);
  if (!m) return;
  res.type('text/plain; charset=utf-8').send(transcriptText(req.project.id, m.id, m.started_at));
});

router.post('/:id/segments', requirePermission('leads.edit'), (req, res) => {
  const m = meeting(req, res);
  if (!m) return;
  const list = Array.isArray(req.body?.segments) ? req.body.segments.slice(0, 200) : [];
  if (!list.length) return res.status(400).json({ error: 'Send segments: [{speaker, text, ts}]' });
  res.json({ added: addSegments(req.project.id, m.id, list) });
});

router.put('/:id', requirePermission('leads.edit'), (req, res) => {
  const m = meeting(req, res);
  if (!m) return;
  const b = req.body || {};
  const bad = links(req, b);
  if (bad) return res.status(404).json({ error: bad });
  const sets = {};
  if (b.lead_id !== undefined) sets.lead_id = b.lead_id || null;
  if (b.deal_id !== undefined) sets.deal_id = b.deal_id || null;
  if (b.title !== undefined) sets.title = String(b.title).slice(0, 300);
  if (b.ended_at !== undefined) sets.ended_at = Number.isFinite(Number(b.ended_at)) ? Math.round(Number(b.ended_at)) : null;
  if (b.summary !== undefined) sets.summary = String(b.summary || '').slice(0, 5000);
  if (b.next_steps !== undefined) sets.next_steps = String(b.next_steps || '').slice(0, 500);
  if (!Object.keys(sets).length) return res.status(400).json({ error: 'Nothing to change' });
  sets.updated_at = Date.now();
  getDB().prepare(`UPDATE meetings SET ${Object.keys(sets).map(k => `${k} = ?`).join(', ')} WHERE id = ? AND project_id = ?`).run(...Object.values(sets), m.id, req.project.id);
  // Notes written before a contact was picked go on that contact now
  if (sets.lead_id && m.notes && !m.applied_at) applyNotes(req.project.id, m.id);
  res.json(withNames([getMeeting(req.project.id, m.id)], req.project.id)[0]);
});

// The desktop app stopped: the AI writes the notes in the background when it is set up
router.post('/:id/end', requirePermission('leads.edit'), (req, res) => {
  const m = meeting(req, res);
  if (!m) return;
  if (m.status === 'recording') getDB().prepare("UPDATE meetings SET status = 'ended', ended_at = ?, updated_at = ? WHERE id = ?").run(Date.now(), Date.now(), m.id);
  const queued = req.body?.summarize === false ? false : segments(req.project.id, m.id).length > 0 && summarizeLater(req.project.id, m.id);
  res.json({ ...withNames([getMeeting(req.project.id, m.id)], req.project.id)[0], notes_queued: queued });
});

router.post('/:id/summarize', requirePermission('leads.edit'), wrap(async (req, res) => {
  const m = meeting(req, res);
  if (!m) return;
  try { res.json(withNames([await summarize(req.project.id, m.id)], req.project.id)[0]); } catch (err) {
    if (err instanceof AiError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
}));

// Notes written elsewhere (an AI assistant over MCP, or the user). Applied to the contact unless apply: false.
router.put('/:id/notes', requirePermission('leads.edit'), (req, res) => {
  const m = meeting(req, res);
  if (!m) return;
  const n = normalizeNotes(req.body?.notes || req.body);
  if (n.error) return res.status(400).json({ error: n.error });
  saveNotes(req.project.id, m.id, n.value, { by: req.body?.by === 'assistant' ? 'assistant' : 'user', apply: req.body?.apply !== false });
  res.json(withNames([getMeeting(req.project.id, m.id)], req.project.id)[0]);
});

router.post('/:id/apply', requirePermission('leads.edit'), (req, res) => {
  const m = meeting(req, res);
  if (!m) return;
  if (!m.notes) return res.status(400).json({ error: 'No notes yet' });
  if (!m.lead_id) return res.status(400).json({ error: 'Pick the contact first' });
  if (m.applied_at) return res.status(409).json({ error: 'Already added to the contact' });
  res.json(withNames([applyNotes(req.project.id, m.id)], req.project.id)[0]);
});

router.delete('/:id', requirePermission('leads.edit'), (req, res) => {
  const m = meeting(req, res);
  if (!m) return;
  const db = getDB();
  db.prepare('DELETE FROM meeting_segments WHERE meeting_id = ? AND project_id = ?').run(m.id, req.project.id);
  db.prepare('DELETE FROM meetings WHERE id = ? AND project_id = ?').run(m.id, req.project.id);
  removeMeetingAudio(req.project.id, m.audio_key);
  logAudit('delete', 'meeting', m.id, m.title || m.url, {}, req.project.id);
  res.json({ ok: true });
});

// Contact-scoped aliases: /api/contacts/:contactId/meetings (what the CRM screens use).
contactRouter.get('/:contactId/meetings', requirePermission('leads.view'), (req, res) => {
  const contactId = req.params.contactId;
  if (!isOwned('leads', req.project.id, contactId)) return res.status(404).json({ error: 'Contact not found' });
  const db = getDB();
  const rows = db.prepare('SELECT * FROM meetings WHERE project_id = ? AND lead_id = ? ORDER BY started_at DESC LIMIT 200')
    .all(req.project.id, contactId);
  res.json(withNames(rows, req.project.id));
});

contactRouter.post('/:contactId/meetings', requirePermission('leads.edit'), (req, res) => {
  const contactId = req.params.contactId;
  if (!isOwned('leads', req.project.id, contactId)) return res.status(404).json({ error: 'Contact not found' });
  const b = req.body || {};
  const m = createMeeting(req.project.id, {
    title: b.title, startedAt: b.started_at, leadId: contactId, accountId: req.user.id,
  });
  logAudit('create', 'meeting', m.id, m.title, { lead: contactId }, req.project.id);
  res.status(201).json(withNames([m], req.project.id)[0]);
});

export { contactRouter };
export default router;
