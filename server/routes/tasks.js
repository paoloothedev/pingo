// Tasks: follow-ups and reminders, optionally about a contact, company or deal. Mounted at /api/tasks.
import { Router } from 'express';
import { requirePermission } from './auth.js';
import { getDB, logAudit } from '../db.js';
import { isProjectMember } from '../lib/scope.js';
import { createTask, getTask, decorateTasks, entityOwned, addActivity, PRIORITIES } from '../lib/activities.js';
import { endpointHash, pushPublicKey, registerTaskPush, validTaskPushSubscription } from '../lib/taskPush.js';
import { pageParams, runPaged, sendList } from '../lib/paginate.js';

const router = Router();
const DAY = 24 * 3600 * 1000;

function endOfToday() { const d = new Date(); d.setHours(23, 59, 59, 999); return d.getTime(); }

// GET ?status=open|done|all (default open) &when=overdue|today|week|later|none &assignee=me|<id>|none
//     &entity_type=…&entity_id=… (assignee=me includes unassigned tasks, e.g. ones the AI created) → open tasks by due date (no date last); done tasks newest first.
router.get('/', requirePermission('leads.view', 'deals.view'), (req, res) => {
  const pid = req.project.id;
  const { status = 'open', when, assignee, entity_type: et, entity_id: eid } = req.query;
  let sql = 'SELECT * FROM tasks WHERE project_id = ?';
  const args = [pid];
  if (status === 'open') sql += ' AND done_at IS NULL';
  else if (status === 'done') sql += ' AND done_at IS NOT NULL';
  const now = Date.now(), eod = endOfToday();
  if (when === 'overdue') { sql += ' AND due_at < ?'; args.push(now); }
  else if (when === 'today') { sql += ' AND due_at <= ?'; args.push(eod); }
  else if (when === 'week') { sql += ' AND due_at <= ?'; args.push(eod + 6 * DAY); }
  else if (when === 'later') { sql += ' AND due_at > ?'; args.push(eod + 6 * DAY); }
  else if (when === 'none') sql += ' AND due_at IS NULL';
  if (assignee === 'me') { sql += ' AND (assignee_id = ? OR assignee_id IS NULL)'; args.push(req.user.id); } // mine + unassigned
  else if (assignee === 'none') sql += ' AND assignee_id IS NULL';
  else if (assignee) { sql += ' AND assignee_id = ?'; args.push(assignee); }
  if (et && eid) { sql += ' AND entity_type = ? AND entity_id = ?'; args.push(et, eid); }
  sql += status === 'done' ? ' ORDER BY done_at DESC' : ' ORDER BY due_at IS NULL, due_at ASC, created_at ASC';
  const paging = pageParams(req.query);
  const { rows, total } = runPaged(getDB(), sql, args, paging);
  sendList(res, decorateTasks(pid, rows), total, paging);
});

// Counts for the sidebar badge and the dashboard: open tasks of this user that are overdue / due today.
router.get('/counts', requirePermission('leads.view', 'deals.view'), (req, res) => {
  const db = getDB();
  const mine = 'project_id = ? AND done_at IS NULL AND (assignee_id = ? OR assignee_id IS NULL)';
  res.json({
    overdue: db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE ${mine} AND due_at < ?`).get(req.project.id, req.user.id, Date.now()).n,
    today: db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE ${mine} AND due_at <= ?`).get(req.project.id, req.user.id, endOfToday()).n,
    open: db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE ${mine}`).get(req.project.id, req.user.id).n,
  });
});

router.get('/reminders', requirePermission('leads.view', 'deals.view'), (req, res) => {
  const devices = getDB().prepare('SELECT endpoint FROM task_push_devices WHERE project_id = ? AND account_id = ?')
    .all(req.project.id, req.user.id);
  res.set('Cache-Control', 'no-store').json({ public_key: pushPublicKey(), devices: devices.map(device => endpointHash(device.endpoint)) });
});

router.put('/reminders', requirePermission('leads.view', 'deals.view'), (req, res) => {
  if (!validTaskPushSubscription(req.body)) return res.status(400).json({ error: 'This browser’s push subscription is invalid or unsupported.' });
  const id = registerTaskPush(req.project.id, req.user.id, req.body);
  logAudit('edit', 'task_push_device', id, 'Task reminders enabled', { account_id: req.user.id }, req.project.id);
  res.json({ ok: true });
});

router.delete('/reminders', requirePermission('leads.view', 'deals.view'), (req, res) => {
  const endpoint = req.body?.endpoint;
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return res.status(400).json({ error: 'Browser subscription required.' });
  const removed = getDB().prepare('DELETE FROM task_push_devices WHERE project_id = ? AND account_id = ? AND endpoint = ? RETURNING id')
    .get(req.project.id, req.user.id, endpoint);
  if (removed) logAudit('delete', 'task_push_device', removed.id, 'Task reminders disabled', { account_id: req.user.id }, req.project.id);
  res.json({ ok: true });
});

function readTask(req, res, existing = {}) {
  const b = req.body || {};
  const out = {};
  if (b.title !== undefined || !existing.id) {
    out.title = String(b.title ?? '').trim();
    if (!out.title) { res.status(400).json({ error: 'Title required' }); return null; }
  }
  if (b.notes !== undefined) out.notes = String(b.notes || '').slice(0, 5000);
  if (b.due_at !== undefined) {
    out.dueAt = b.due_at === null || b.due_at === '' ? null : Number(b.due_at);
    if (out.dueAt !== null && !Number.isFinite(out.dueAt)) { res.status(400).json({ error: 'due_at must be a timestamp' }); return null; }
  }
  if (b.priority !== undefined) {
    if (!PRIORITIES.includes(b.priority)) { res.status(400).json({ error: 'priority must be low, normal or high' }); return null; }
    out.priority = b.priority;
  }
  if (b.assignee_id !== undefined) {
    if (b.assignee_id && !isProjectMember(req.project.id, b.assignee_id)) { res.status(400).json({ error: 'Assignee must be a member of this workspace' }); return null; }
    out.assigneeId = b.assignee_id || null;
  }
  if (b.entity_type !== undefined || b.entity_id !== undefined) {
    if (b.entity_type || b.entity_id) {
      if (!entityOwned(req.project.id, b.entity_type, b.entity_id)) { res.status(404).json({ error: 'Record not found' }); return null; }
      out.entityType = b.entity_type; out.entityId = b.entity_id;
    } else { out.entityType = null; out.entityId = null; }
  }
  return out;
}

router.post('/', requirePermission('leads.edit', 'deals.edit'), (req, res) => {
  const t = readTask(req, res);
  if (!t) return;
  const task = createTask(req.project.id, { assigneeId: req.user.id, ...t, source: 'manual', createdBy: req.user.id });
  logAudit('create', 'task', task.id, task.title, {}, req.project.id);
  res.status(201).json(task);
});

router.put('/:id', requirePermission('leads.edit', 'deals.edit'), (req, res) => {
  const db = getDB();
  const pid = req.project.id;
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ? AND project_id = ?').get(req.params.id, pid);
  if (!existing) return res.status(404).json({ error: 'Task not found' });
  const t = readTask(req, res, existing);
  if (!t) return;
  const cols = { title: 'title', notes: 'notes', dueAt: 'due_at', priority: 'priority', assigneeId: 'assignee_id', entityType: 'entity_type', entityId: 'entity_id' };
  const sets = Object.entries(t).map(([k, v]) => [cols[k], v]);
  if (req.body?.done !== undefined) sets.push(['done_at', req.body.done ? (existing.done_at || Date.now()) : null]);
  if (sets.length) db.prepare(`UPDATE tasks SET ${sets.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ? AND project_id = ?`).run(...sets.map(([, v]) => v), existing.id, pid);
  if (req.body?.done && !existing.done_at && existing.entity_type) {
    addActivity(pid, { entityType: existing.entity_type, entityId: existing.entity_id, type: 'system', body: `Task done: ${existing.title}`, accountId: req.user.id });
  }
  logAudit('edit', 'task', existing.id, existing.title, { done: req.body?.done }, pid);
  res.json(getTask(pid, existing.id));
});

router.delete('/:id', requirePermission('leads.edit', 'deals.edit'), (req, res) => {
  const db = getDB();
  const t = db.prepare('SELECT * FROM tasks WHERE id = ? AND project_id = ?').get(req.params.id, req.project.id);
  if (!t) return res.status(404).json({ error: 'Task not found' });
  db.prepare('DELETE FROM tasks WHERE id = ? AND project_id = ?').run(t.id, req.project.id);
  logAudit('delete', 'task', t.id, t.title, {}, req.project.id);
  res.json({ ok: true });
});

export default router;
