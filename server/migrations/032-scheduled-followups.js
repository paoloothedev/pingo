export const id = '032-scheduled-followups';

// Follow-ups set to go out on their own at a chosen time (lib/scheduledFollowups.js). One open schedule per contact.
export function up(db) {
  db.exec(`
    CREATE TABLE scheduled_followups (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      send_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','sending','sent','skipped','cancelled','failed')),
      reason TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      sent_at INTEGER
    );
    CREATE INDEX idx_sched_fu_due ON scheduled_followups(status, send_at);
    CREATE INDEX idx_sched_fu_lead ON scheduled_followups(project_id, lead_id);
    CREATE UNIQUE INDEX idx_sched_fu_open ON scheduled_followups(project_id, lead_id) WHERE status IN ('scheduled','sending');
  `);
}
