// Timeline events and tasks on contacts, companies and deals (migration 020). Routes, the AI and sequences all add
// through here so every entry is scoped and shaped the same way.
import crypto from 'crypto';
import { getDB } from '../db.js';
import { isOwned } from './scope.js';

export const ENTITY_TABLES = { contact: 'leads', company: 'companies', deal: 'deals' };
export const ACTIVITY_TYPES = ['note', 'call', 'meeting', 'email', 'ai', 'system'];
export const PRIORITIES = ['low', 'normal', 'high'];

const nid = (p) => `${p}_${crypto.randomBytes(8).toString('hex')}`;

// True when entity_type is known and entity_id belongs to the workspace.
export function entityOwned(projectId, type, id) {
  const table = ENTITY_TABLES[type];
  return !!table && isOwned(table, projectId, id);
}

export function addActivity(projectId, { entityType, entityId, type = 'note', body = '', meta = null, accountId = null, at = Date.now() }) {
  const id = nid('act');
  getDB().prepare(`INSERT INTO activities (id, project_id, entity_type, entity_id, type, body, meta, account_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, projectId, entityType, entityId, ACTIVITY_TYPES.includes(type) ? type : 'note',
    String(body || '').slice(0, 20000), meta ? JSON.stringify(meta) : null, accountId, at);
  return getActivity(projectId, id);
}

export function getActivity(projectId, id) {
  const a = getDB().prepare('SELECT * FROM activities WHERE id = ? AND project_id = ?').get(id, projectId);
  return a ? { ...a, meta: a.meta ? JSON.parse(a.meta) : null } : null;
}

export function createTask(projectId, { title, notes = '', dueAt = null, priority = 'normal', assigneeId = null, entityType = null, entityId = null,
  source = 'manual', createdBy = null }) {
  const id = nid('task');
  getDB().prepare(`INSERT INTO tasks (id, project_id, title, notes, due_at, priority, assignee_id, entity_type, entity_id, source, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, projectId, String(title).trim().slice(0, 300), String(notes || '').slice(0, 5000),
    Number.isFinite(dueAt) ? dueAt : null, PRIORITIES.includes(priority) ? priority : 'normal', assigneeId || null,
    entityType || null, entityId || null, source, createdBy, Date.now());
  return getTask(projectId, id);
}

// A task with the name of the record it is about.
export function getTask(projectId, id) {
  return decorateTasks(projectId, getDB().prepare('SELECT * FROM tasks WHERE id = ? AND project_id = ?').all(id, projectId))[0] || null;
}

export function decorateTasks(projectId, rows) {
  const db = getDB();
  const name = {
    contact: db.prepare('SELECT name FROM leads WHERE id = ? AND project_id = ?'),
    company: db.prepare('SELECT name FROM companies WHERE id = ? AND project_id = ?'),
    deal: db.prepare('SELECT title AS name FROM deals WHERE id = ? AND project_id = ?'),
  };
  return rows.map(t => ({ ...t, done: !!t.done_at, entity_name: t.entity_type && name[t.entity_type] ? name[t.entity_type].get(t.entity_id, projectId)?.name || null : null }));
}

// Open follow-up for a contact that doesn't already have one (AI reply triage, sequences).
export function ensureFollowUp(projectId, contactId, { title, dueAt, source, notes = '' }) {
  const open = getDB().prepare("SELECT id FROM tasks WHERE project_id = ? AND entity_type = 'contact' AND entity_id = ? AND done_at IS NULL AND source = ?")
    .get(projectId, contactId, source);
  if (open) return null;
  return createTask(projectId, { title, notes, dueAt, entityType: 'contact', entityId: contactId, source });
}

// When records are deleted, their timeline and tasks go with them.
export function removeRecordLinks(projectId, entityType, ids) {
  const db = getDB();
  for (const id of ids) {
    db.prepare('DELETE FROM activities WHERE project_id = ? AND entity_type = ? AND entity_id = ?').run(projectId, entityType, id);
    db.prepare('DELETE FROM tasks WHERE project_id = ? AND entity_type = ? AND entity_id = ?').run(projectId, entityType, id);
    if (entityType === 'contact') {
      db.prepare('DELETE FROM sequence_enrollments WHERE project_id = ? AND lead_id = ?').run(projectId, id);
      db.prepare('DELETE FROM asset_sends WHERE project_id = ? AND lead_id = ?').run(projectId, id);
      db.prepare('DELETE FROM followup_log WHERE project_id = ? AND lead_id = ?').run(projectId, id);
      db.prepare('UPDATE meetings SET lead_id = NULL WHERE project_id = ? AND lead_id = ?').run(projectId, id);
    }
  }
}
