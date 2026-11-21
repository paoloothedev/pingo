// Timeline (notes, calls, meetings, AI and system events) of a contact, company or deal. Mounted at /api/activities.
import { Router } from 'express';
import { requirePermission } from './auth.js';
import { getDB, logAudit } from '../db.js';
import { addActivity, entityOwned, ACTIVITY_TYPES } from '../lib/activities.js';

const router = Router();

// GET ?entity_type=contact&entity_id=… → newest first. Contacts also get their outreach stage changes.
router.get('/', requirePermission('leads.view', 'deals.view'), (req, res) => {
  const { entity_type: type, entity_id: id } = req.query;
  if (!entityOwned(req.project.id, type, id)) return res.status(404).json({ error: 'Record not found' });
  const db = getDB();
  const items = db.prepare(`SELECT a.*, acc.display_name AS author_name, acc.username AS author_username FROM activities a
    LEFT JOIN accounts acc ON acc.id = a.account_id
    WHERE a.project_id = ? AND a.entity_type = ? AND a.entity_id = ? ORDER BY a.created_at DESC LIMIT 200`).all(req.project.id, type, id)
    .map(a => ({ ...a, meta: a.meta ? JSON.parse(a.meta) : null, author: a.author_name || a.author_username || null }));
  if (type === 'contact') {
    for (const h of db.prepare(`SELECT h.at, s.name FROM stage_history h LEFT JOIN stages s ON s.id = h.stage_id
      WHERE h.lead_id = ? ORDER BY h.at DESC LIMIT 50`).all(id)) {
      items.push({ id: `stage_${h.at}`, type: 'system', body: `Stage set to ${h.name || 'a deleted stage'}`, created_at: h.at, readonly: true });
    }
    items.sort((a, b) => b.created_at - a.created_at);
  }
  res.json(items);
});

router.post('/', requirePermission('leads.edit', 'deals.edit'), (req, res) => {
  const { entity_type: type, entity_id: id, body } = req.body || {};
  const kind = ['note', 'call', 'meeting', 'email'].includes(req.body?.type) ? req.body.type : 'note';
  if (!entityOwned(req.project.id, type, id)) return res.status(404).json({ error: 'Record not found' });
  if (!String(body || '').trim()) return res.status(400).json({ error: 'Write something first' });
  const a = addActivity(req.project.id, { entityType: type, entityId: id, type: kind, body: String(body).trim(), accountId: req.user.id });
  logAudit('create', 'activity', a.id, kind, { entity_type: type, entity_id: id }, req.project.id);
  res.status(201).json(a);
});

// Only the author (or an admin) can remove a note; AI and system events can't be edited by hand.
router.delete('/:id', requirePermission('leads.edit', 'deals.edit'), (req, res) => {
  const db = getDB();
  const a = db.prepare('SELECT * FROM activities WHERE id = ? AND project_id = ?').get(req.params.id, req.project.id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  if (a.account_id !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ error: 'Only the author can delete this' });
  db.prepare('DELETE FROM activities WHERE id = ? AND project_id = ?').run(a.id, req.project.id);
  logAudit('delete', 'activity', a.id, a.type, { entity_type: a.entity_type, entity_id: a.entity_id }, req.project.id);
  res.json({ ok: true });
});

export const _types = ACTIVITY_TYPES;
export default router;
