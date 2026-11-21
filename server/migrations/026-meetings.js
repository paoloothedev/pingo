// 026 — recorded meetings: what the Pingo Meeting Notes desktop app hears (transcribed on the user's own
// computer, or read from Google Meet's captions), linked to a contact or deal, plus the notes written from it.

export const id = '026-meetings';

export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meetings (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      lead_id TEXT,
      deal_id TEXT,
      title TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'recording',
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      transcript TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      next_steps TEXT NOT NULL DEFAULT '',
      notes TEXT,
      notes_by TEXT,
      notes_at INTEGER,
      notes_error TEXT,
      applied_at INTEGER,
      account_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_meetings_project ON meetings(project_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_meetings_lead ON meetings(project_id, lead_id);
    CREATE INDEX IF NOT EXISTS idx_meetings_contact ON meetings(lead_id);
    CREATE INDEX IF NOT EXISTS idx_meetings_workspace ON meetings(project_id);

    CREATE TABLE IF NOT EXISTS meeting_segments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      meeting_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      end_at INTEGER,
      speaker TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'whisper'
    );
    CREATE INDEX IF NOT EXISTS idx_meeting_segments ON meeting_segments(meeting_id, at);
    CREATE INDEX IF NOT EXISTS idx_segments_meeting ON meeting_segments(meeting_id);
  `);
}
