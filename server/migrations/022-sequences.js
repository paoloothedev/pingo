// 022 — follow-up sequences: a series of WhatsApp messages with waits in between, stopped as soon as the contact replies.
// Each due step becomes an ordinary broadcast (broadcast_jobs.sequence_id), so all the anti-ban rules apply.

export const id = '022-sequences';

export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sequences (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      steps TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sequences_project ON sequences(project_id);

    CREATE TABLE IF NOT EXISTS sequence_enrollments (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      sequence_id TEXT NOT NULL,
      lead_id TEXT NOT NULL,
      step_index INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER,
      status TEXT NOT NULL DEFAULT 'active',
      last_job_id TEXT,
      last_error TEXT,
      enrolled_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_seq_enroll_due ON sequence_enrollments(status, next_at);
    CREATE INDEX IF NOT EXISTS idx_seq_enroll_lead ON sequence_enrollments(project_id, lead_id, status);
    CREATE INDEX IF NOT EXISTS idx_seq_enroll_seq ON sequence_enrollments(sequence_id, status);
  `);
  const cols = db.prepare('PRAGMA table_info(broadcast_jobs)').all().map(c => c.name);
  if (!cols.includes('sequence_id')) db.exec('ALTER TABLE broadcast_jobs ADD COLUMN sequence_id TEXT');
}
