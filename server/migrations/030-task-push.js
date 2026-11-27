export const id = '030-task-push';

export function up(db) {
  db.exec(`
    CREATE TABLE task_push_devices (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL,
      public_key TEXT NOT NULL,
      auth_secret TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE(project_id, endpoint)
    );
    CREATE INDEX idx_task_push_devices_owner ON task_push_devices(project_id, account_id);
    CREATE TABLE task_push_deliveries (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL REFERENCES task_push_devices(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      due_at INTEGER NOT NULL,
      attempted_at INTEGER NOT NULL,
      sent_at INTEGER,
      UNIQUE(device_id, task_id, due_at)
    );
  `);
}
