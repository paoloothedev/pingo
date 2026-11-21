// 020 — timeline and tasks. activities: notes, calls, meetings and system/AI events on a contact, company or deal.
// tasks: things to do by a date, optionally about one of those records (follow-ups, reminders; AI and sequences add some).

export const id = '020-activities-tasks';

export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS activities (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      type TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      meta TEXT,
      account_id TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_activities_entity ON activities(project_id, entity_type, entity_id, created_at);

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      due_at INTEGER,
      priority TEXT NOT NULL DEFAULT 'normal',
      assignee_id TEXT,
      entity_type TEXT,
      entity_id TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      created_by TEXT,
      created_at INTEGER NOT NULL,
      done_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_tasks_open ON tasks(project_id, done_at, due_at);
    CREATE INDEX IF NOT EXISTS idx_tasks_entity ON tasks(project_id, entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_id, done_at);
  `);
}
