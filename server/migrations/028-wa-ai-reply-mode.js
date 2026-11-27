export const id = '028-wa-ai-reply-mode';

export function up(db) {
  db.exec("ALTER TABLE wa_inbox_chats ADD COLUMN ai_reply_mode TEXT NOT NULL DEFAULT 'new' CHECK (ai_reply_mode IN ('new', 'paused', 'enabled'))");
}
