// Assets library: PDFs, videos, images uploaded here, and links (demo, portfolio, video on YouTube/Drive). Attaching one
// from a contact logs it in that contact's "sent" list (routes/followups.js). Nothing is sent automatically.
import { Router } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { requirePermission } from './auth.js';
import { getDB, logAudit, DB_PATH } from '../db.js';
import { ASSET_KINDS } from '../lib/followups.js';

export const ASSETS_ROOT = process.env.ASSETS_DIR || path.join(path.dirname(DB_PATH), 'assets');
const MAX_BYTES = 50 * 1024 * 1024;
const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } });
const nid = (p) => `${p}_${crypto.randomBytes(8).toString('hex')}`;

const kindOf = (mime, name) => {
  if (/pdf/i.test(mime) || /\.pdf$/i.test(name)) return 'pdf';
  if (/^video\//i.test(mime)) return 'video';
  if (/^image\//i.test(mime)) return 'image';
  return 'other';
};
const shape = (a) => ({ ...a, has_file: !!a.file_name });
const fileOf = (projectId, id) => path.join(ASSETS_ROOT, path.basename(projectId), path.basename(id));

router.get('/', requirePermission('leads.view'), (req, res) => {
  const db = getDB();
  const rows = db.prepare(`SELECT a.*, (SELECT COUNT(*) FROM asset_sends s WHERE s.asset_id = a.id AND s.project_id = a.project_id) AS times_sent
    FROM assets a WHERE a.project_id = ? ORDER BY a.created_at DESC`).all(req.project.id);
  res.json(rows.map(shape));
});

// JSON { name, url, kind, notes } for a link, or multipart (file + name, notes) for an upload
router.post('/', requirePermission('leads.edit'), (req, res, next) => {
  if (req.is('multipart/form-data')) {
    upload.single('file')(req, res, (err) => {
      if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File too large (max 50 MB). Upload big videos to YouTube or Drive and add the link instead.' : err.message });
      next();
    });
  } else next();
}, (req, res) => {
  const db = getDB();
  const pid = req.project.id;
  const b = req.body || {};
  const id = nid('ast');
  const now = Date.now();
  const notes = String(b.notes || '').slice(0, 1000);
  if (req.file) {
    const fileName = path.basename(String(req.file.originalname || 'file')).slice(0, 200);
    const name = String(b.name || fileName).trim().slice(0, 200);
    fs.mkdirSync(path.join(ASSETS_ROOT, path.basename(pid)), { recursive: true });
    fs.writeFileSync(fileOf(pid, id), req.file.buffer);
    db.prepare('INSERT INTO assets (id, project_id, kind, name, url, file_name, mime, size, notes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, pid, kindOf(req.file.mimetype, fileName), name, '', fileName, req.file.mimetype || 'application/octet-stream', req.file.size, notes, req.user.id, now);
  } else {
    const url = String(b.url || '').trim().slice(0, 1000);
    const name = String(b.name || '').trim().slice(0, 200);
    if (!name) return res.status(400).json({ error: 'Give the asset a name' });
    if (!/^https?:\/\/\S+$/i.test(url)) return res.status(400).json({ error: 'Add a link starting with http:// or https://, or upload a file' });
    const kind = ASSET_KINDS.includes(b.kind) ? b.kind : 'link';
    db.prepare('INSERT INTO assets (id, project_id, kind, name, url, notes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, pid, kind, name, url, notes, req.user.id, now);
  }
  const a = db.prepare('SELECT * FROM assets WHERE id = ?').get(id);
  logAudit('create', 'asset', id, a.name, { kind: a.kind }, pid);
  res.status(201).json(shape(a));
});

router.put('/:id', requirePermission('leads.edit'), (req, res) => {
  const db = getDB();
  const a = db.prepare('SELECT * FROM assets WHERE id = ? AND project_id = ?').get(req.params.id, req.project.id);
  if (!a) return res.status(404).json({ error: 'Asset not found' });
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 200) : a.name;
  if (!name) return res.status(400).json({ error: 'Give the asset a name' });
  let url = a.url;
  if (b.url !== undefined && !a.file_name) {
    url = String(b.url).trim().slice(0, 1000);
    if (!/^https?:\/\/\S+$/i.test(url)) return res.status(400).json({ error: 'The link must start with http:// or https://' });
  }
  const kind = b.kind !== undefined && ASSET_KINDS.includes(b.kind) ? b.kind : a.kind;
  const notes = b.notes !== undefined ? String(b.notes).slice(0, 1000) : a.notes;
  db.prepare('UPDATE assets SET name = ?, url = ?, kind = ?, notes = ? WHERE id = ? AND project_id = ?').run(name, url, kind, notes, a.id, req.project.id);
  res.json(shape(db.prepare('SELECT * FROM assets WHERE id = ?').get(a.id)));
});

router.delete('/:id', requirePermission('leads.edit'), (req, res) => {
  const db = getDB();
  const a = db.prepare('SELECT * FROM assets WHERE id = ? AND project_id = ?').get(req.params.id, req.project.id);
  if (!a) return res.status(404).json({ error: 'Asset not found' });
  db.prepare('DELETE FROM assets WHERE id = ? AND project_id = ?').run(a.id, req.project.id);
  // The log of what was sent stays (it is history); it just no longer links to the file
  db.prepare('UPDATE asset_sends SET asset_id = NULL WHERE asset_id = ? AND project_id = ?').run(a.id, req.project.id);
  if (a.file_name) { try { fs.rmSync(fileOf(req.project.id, a.id), { force: true }); } catch {} }
  logAudit('delete', 'asset', a.id, a.name, {}, req.project.id);
  res.json({ ok: true });
});

router.get('/:id/file', requirePermission('leads.view'), (req, res) => {
  const a = getDB().prepare('SELECT * FROM assets WHERE id = ? AND project_id = ?').get(req.params.id, req.project.id);
  if (!a || !a.file_name) return res.status(404).json({ error: 'No file' });
  const file = fileOf(req.project.id, a.id);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'The file is missing on the server' });
  res.setHeader('Content-Type', a.mime || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(a.file_name)}`);
  // Uploaded files are served from our origin: never let one run as a page here
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
  fs.createReadStream(file).pipe(res);
});

export function removeProjectAssets(projectId) {
  try { fs.rmSync(path.join(ASSETS_ROOT, path.basename(projectId)), { recursive: true, force: true }); } catch {}
}

export default router;
