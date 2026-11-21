// Follow-up sequences (migration 022). A sequence is up to 10 steps: { message, delay_days } where delay_days is the wait
// before that step (the first one counts from enrolment). Every few minutes the due steps of each sequence become one
// broadcast, so contact rules, content rules, sending hours and anti-ban pacing all apply exactly as for a manual send.
// A reply from the contact stops their sequence at once and cancels anything still queued for them.
import crypto from 'crypto';
import { getDB, logAudit } from '../db.js';
import { createBroadcast } from '../routes/jobs.js';
import { onIncomingMessage } from './waInbox.js';
import { addActivity } from './activities.js';

const DAY = 24 * 3600 * 1000;
export const MAX_STEPS = 10;
const nid = (p) => `${p}_${crypto.randomBytes(8).toString('hex')}`;

export function parseSteps(steps) {
  if (!Array.isArray(steps) || !steps.length) return { error: 'Add at least one step' };
  if (steps.length > MAX_STEPS) return { error: `At most ${MAX_STEPS} steps` };
  const out = [];
  for (const [i, s] of steps.entries()) {
    const message = String(s?.message || '').trim();
    const delay = Number(s?.delay_days ?? (i === 0 ? 0 : 3));
    if (!message) return { error: `Step ${i + 1} has no message` };
    if (message.length > 4000) return { error: `Step ${i + 1} is too long` };
    if (!Number.isFinite(delay) || delay < 0 || delay > 90) return { error: `Step ${i + 1}: wait must be 0–90 days` };
    if (i > 0 && delay < 1) return { error: `Step ${i + 1}: wait at least 1 day after the previous step` };
    out.push({ message, delay_days: Math.round(delay * 10) / 10 });
  }
  return { steps: out };
}

export const getSequence = (projectId, id) => {
  const s = getDB().prepare('SELECT * FROM sequences WHERE id = ? AND project_id = ?').get(id, projectId);
  return s ? { ...s, steps: JSON.parse(s.steps), active: !!s.active } : null;
};

// Enrol contacts. One active sequence per contact; opted-out contacts are left out.
export function enroll(projectId, sequenceId, leadIds) {
  const db = getDB();
  const seq = getSequence(projectId, sequenceId);
  const now = Date.now();
  const out = { enrolled: 0, skipped: [] };
  const lead = db.prepare('SELECT id, name, do_not_contact, status FROM leads WHERE id = ? AND project_id = ?');
  const busy = db.prepare("SELECT 1 FROM sequence_enrollments WHERE project_id = ? AND lead_id = ? AND status = 'active'");
  const ins = db.prepare(`INSERT INTO sequence_enrollments (id, project_id, sequence_id, lead_id, step_index, next_at, status, enrolled_at, updated_at)
    VALUES (?, ?, ?, ?, 0, ?, 'active', ?, ?)`);
  db.transaction(() => {
    for (const id of leadIds) {
      const l = lead.get(id, projectId);
      if (!l) continue;
      if (l.do_not_contact) { out.skipped.push({ id, name: l.name, reason: 'Do not contact' }); continue; }
      if (l.status !== 'active') { out.skipped.push({ id, name: l.name, reason: 'On the dead list' }); continue; }
      if (busy.get(projectId, id)) { out.skipped.push({ id, name: l.name, reason: 'Already in a sequence' }); continue; }
      ins.run(nid('enr'), projectId, sequenceId, id, now + seq.steps[0].delay_days * DAY, now, now);
      out.enrolled++;
    }
  })();
  return out;
}

export function stopEnrollments(projectId, where, args, status = 'stopped') {
  return getDB().prepare(`UPDATE sequence_enrollments SET status = ?, next_at = NULL, updated_at = ? WHERE project_id = ? AND status = 'active' AND ${where}`)
    .run(status, Date.now(), projectId, ...args).changes;
}

// The contact replied: stop their sequence and drop sequence messages still waiting to be sent to them.
export function onReply(projectId, leadId) {
  const db = getDB();
  const stopped = stopEnrollments(projectId, 'lead_id = ?', [leadId], 'replied');
  const dropped = db.prepare(`UPDATE job_leads SET status = 'skipped', error = 'Replied: sequence stopped' WHERE lead_id = ? AND status = 'pending'
    AND job_id IN (SELECT id FROM broadcast_jobs WHERE project_id = ? AND sequence_id IS NOT NULL)`).run(leadId, projectId).changes;
  if (stopped) addActivity(projectId, { entityType: 'contact', entityId: leadId, type: 'system', body: 'Replied: follow-up sequence stopped' });
  return { stopped, dropped };
}

// Turn due steps into broadcasts. Returns how many broadcasts were created.
export function runDueSteps(now = Date.now()) {
  const db = getDB();
  const groups = db.prepare(`SELECT e.project_id, e.sequence_id, e.step_index, GROUP_CONCAT(e.id) AS ids FROM sequence_enrollments e
    INNER JOIN sequences s ON s.id = e.sequence_id AND s.project_id = e.project_id AND s.active = 1
    WHERE e.status = 'active' AND e.next_at <= ? GROUP BY e.project_id, e.sequence_id, e.step_index`).all(now);
  let created = 0;
  for (const g of groups) {
    const seq = getSequence(g.project_id, g.sequence_id);
    const enrollIds = g.ids.split(',');
    const rows = db.prepare(`SELECT * FROM sequence_enrollments WHERE id IN (${enrollIds.map(() => '?').join(',')})`).all(...enrollIds);
    const step = seq.steps[g.step_index];
    const upd = db.prepare('UPDATE sequence_enrollments SET step_index = ?, next_at = ?, status = ?, last_job_id = ?, last_error = ?, updated_at = ? WHERE id = ?');
    if (!step) { for (const r of rows) upd.run(r.step_index, null, 'completed', r.last_job_id, null, now, r.id); continue; }
    const r = createBroadcast(g.project_id, {
      ids: rows.map(e => e.lead_id), messages: [step.message], name: `${seq.name} · step ${g.step_index + 1}`, sequenceId: seq.id,
    });
    const next = seq.steps[g.step_index + 1];
    db.transaction(() => {
      for (const e of rows) {
        if (r.error) upd.run(e.step_index, null, 'failed', e.last_job_id, r.error.slice(0, 500), now, e.id);
        else if (next) upd.run(e.step_index + 1, now + next.delay_days * DAY, 'active', r.job.id, null, now, e.id);
        else upd.run(e.step_index + 1, null, 'completed', r.job.id, null, now, e.id);
      }
    })();
    if (r.job) created++;
    logAudit('sequence_step', 'sequence', seq.id, seq.name, { step: g.step_index + 1, contacts: rows.length, job: r.job?.id, error: r.error }, g.project_id);
  }
  return created;
}

let timer = null;
export function startSequences() {
  if (timer) return;
  onIncomingMessage(({ projectId, chatId }) => {
    const leadId = getDB().prepare('SELECT lead_id FROM wa_inbox_chats WHERE id = ? AND project_id = ?').get(chatId, projectId)?.lead_id;
    if (leadId) onReply(projectId, leadId);
  });
  const tick = () => { try { runDueSteps(); } catch (err) { console.error('[sequences]', err.message); } };
  timer = setInterval(tick, 5 * 60 * 1000);
  timer.unref?.();
  setTimeout(tick, 30_000).unref?.();
}
