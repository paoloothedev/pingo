// 021 — built-in AI (lib/ai.js): what the AI made of a WhatsApp conversation's latest reply.
// ai_label: interested | question | not_now | not_interested | wrong_number | opt_out | other.

export const id = '021-ai';

export function up(db) {
  const cols = db.prepare('PRAGMA table_info(wa_inbox_chats)').all().map(c => c.name);
  if (!cols.includes('ai_label')) db.exec('ALTER TABLE wa_inbox_chats ADD COLUMN ai_label TEXT');
  if (!cols.includes('ai_summary')) db.exec('ALTER TABLE wa_inbox_chats ADD COLUMN ai_summary TEXT');
  if (!cols.includes('ai_at')) db.exec('ALTER TABLE wa_inbox_chats ADD COLUMN ai_at INTEGER');
}
