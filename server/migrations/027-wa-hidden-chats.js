export const id = '027-wa-hidden-chats';

export function up(db) {
  db.exec('ALTER TABLE wa_inbox_chats ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1))');
}
