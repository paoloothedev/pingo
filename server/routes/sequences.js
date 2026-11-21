// Follow-up sequences (lib/sequences.js). Mounted at /api/sequences.
import { Router } from 'express';
import crypto from 'crypto';
import { requirePermission } from './auth.js';
import { getDB, logAudit } from '../db.js';
import { ownedIds } from '../lib/scope.js';
import { parseSteps, getSequence, enroll, stopEnrollments } from '../lib/sequences.js';
import { checkFirstMessage } from '../lib/waRules.js';
import { getLimits } from '../lib/waGuard.js';

const router = Router();

function counts(sequenceId) {
  const out = { active: 0, replied: 0, completed: 0, stopped: 0, failed: 0 };
  for (const r of getDB().prepare('SELECT status, COUNT(*) AS n FROM sequence_enrollments WHERE sequence_id = ? GROUP BY status').all(sequenceId)) out[r.status] = r.n;
  return out;
}
// Warnings, not errors: step 1 to someone never messaged must follow the first-message rules (the send checks again).
const warnings = (projectId, steps) => checkFirstMessage(steps[0].message, getLimits(projectId)).map(p => `Step 1: ${p.message}`);

router.get('/', requirePermission('campaigns.view'), (req, res) => {
  res.json(getDB().prepare('SELECT * FROM sequences WHERE project_id = ? ORDER BY created_at DESC').all(req.project.id)
    .map(s => ({ ...s, steps: JSON.parse(s.steps), active: !!s.active, counts: counts(s.id) })));
});

router.get('/:id', requirePermission('campaigns.view'), (req, res) => {
  const s = getSequence(req.project.id, req.params.id);
  if (!s) return res.status(404).json({ error: 'Sequence not found' });
  const enrollments = getDB().prepare(`SELECT e.*, l.name AS lead_name, l.phone AS lead_phone FROM sequence_enrollments e
    LEFT JOIN leads l ON l.id = e.lead_id AND l.project_id = e.project_id
    WHERE e.sequence_id = ? AND e.project_id = ? ORDER BY e.enrolled_at DESC LIMIT 500`).all(s.id, req.project.id);
  res.json({ ...s, counts: counts(s.id), enrollments, warnings: warnings(req.project.id, s.steps) });
});

router.post('/', requirePermission('campaigns.send'), (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 120);
  if (!name) return res.status(400).json({ error: 'Name required' });
  const p = parseSteps(req.body?.steps);
  if (p.error) return res.status(400).json({ error: p.error });
  const id = 'seq_' + crypto.randomBytes(6).toString('hex');
  const now = Date.now();
  getDB().prepare('INSERT INTO sequences (id, project_id, name, steps, active, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)')
    .run(id, req.project.id, name, JSON.stringify(p.steps), req.user.id, now, now);
  logAudit('create', 'sequence', id, name, { steps: p.steps.length }, req.project.id);
  res.status(201).json({ ...getSequence(req.project.id, id), counts: counts(id), warnings: warnings(req.project.id, p.steps) });
});

router.put('/:id', requirePermission('campaigns.send'), (req, res) => {
  const s = getSequence(req.project.id, req.params.id);
  if (!s) return res.status(404).json({ error: 'Sequence not found' });
  const sets = { updated_at: Date.now() };
  if (req.body?.name !== undefined) {
    sets.name = String(req.body.name || '').trim().slice(0, 120);
    if (!sets.name) return res.status(400).json({ error: 'Name required' });
  }
  if (req.body?.steps !== undefined) {
    const p = parseSteps(req.body.steps);
    if (p.error) return res.status(400).json({ error: p.error });
    sets.steps = JSON.stringify(p.steps);
  }
  if (req.body?.active !== undefined) sets.active = req.body.active ? 1 : 0;
  getDB().prepare(`UPDATE sequences SET ${Object.keys(sets).map(k => `${k} = ?`).join(', ')} WHERE id = ? AND project_id = ?`).run(...Object.values(sets), s.id, req.project.id);
  logAudit('edit', 'sequence', s.id, sets.name || s.name, { active: sets.active }, req.project.id);
  const out = getSequence(req.project.id, s.id);
  res.json({ ...out, counts: counts(s.id), warnings: warnings(req.project.id, out.steps) });
});

router.delete('/:id', requirePermission('campaigns.send'), (req, res) => {
  const s = getSequence(req.project.id, req.params.id);
  if (!s) return res.status(404).json({ error: 'Sequence not found' });
  const db = getDB();
  db.transaction(() => {
    stopEnrollments(req.project.id, 'sequence_id = ?', [s.id]);
    db.prepare(`UPDATE job_leads SET status = 'skipped', error = 'Sequence deleted' WHERE status = 'pending'
      AND job_id IN (SELECT id FROM broadcast_jobs WHERE project_id = ? AND sequence_id = ?)`).run(req.project.id, s.id);
    db.prepare('DELETE FROM sequence_enrollments WHERE sequence_id = ? AND project_id = ?').run(s.id, req.project.id);
    db.prepare('DELETE FROM sequences WHERE id = ? AND project_id = ?').run(s.id, req.project.id);
  })();
  logAudit('delete', 'sequence', s.id, s.name, {}, req.project.id);
  res.json({ ok: true });
});

router.post('/:id/enroll', requirePermission('campaigns.send'), (req, res) => {
  const s = getSequence(req.project.id, req.params.id);
  if (!s) return res.status(404).json({ error: 'Sequence not found' });
  const ids = ownedIds('leads', req.project.id, req.body?.lead_ids).slice(0, 2000);
  if (!ids.length) return res.status(400).json({ error: 'No contacts' });
  const r = enroll(req.project.id, s.id, ids);
  logAudit('enroll', 'sequence', s.id, s.name, { enrolled: r.enrolled, skipped: r.skipped.length }, req.project.id);
  res.json(r);
});

router.post('/:id/enrollments/:eid/stop', requirePermission('campaigns.send'), (req, res) => {
  const n = stopEnrollments(req.project.id, 'sequence_id = ? AND id = ?', [req.params.id, req.params.eid]);
  if (!n) return res.status(404).json({ error: 'Not active' });
  res.json({ ok: true });
});

export default router;
