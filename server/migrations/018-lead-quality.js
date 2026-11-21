// 018 — lead quality: the facts the lead score and "ready to contact" are computed from (lib/leadQuality.js).
// rating / review_count come from Google Maps (until now only written into notes), wa_status records whether the number
// is on WhatsApp ('yes' / 'no', NULL = not checked yet), ai_fit is the optional AI fit score (0–100) with its reason.
// The old manual "verified" flag stays in the table (nothing is lost) but is no longer shown or used.

export const id = '018-lead-quality';

function addColumn(db, table, col, type) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
}

export function up(db) {
  addColumn(db, 'leads', 'rating', 'REAL');
  addColumn(db, 'leads', 'review_count', 'INTEGER');
  addColumn(db, 'leads', 'wa_status', 'TEXT');
  addColumn(db, 'leads', 'wa_checked_at', 'INTEGER');
  addColumn(db, 'leads', 'ai_fit', 'INTEGER');
  addColumn(db, 'leads', 'ai_fit_reason', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_wa_sends_replied ON wa_sends(project_id, phone, replied_at)');

  // Rating and review count from the "Rating: 4.5/5 (116 reviews)" line Maps imports wrote into notes
  const upd = db.prepare('UPDATE leads SET rating = ?, review_count = ? WHERE id = ?');
  for (const l of db.prepare("SELECT id, notes FROM leads WHERE notes LIKE '%Rating:%'").all()) {
    const m = /Rating:\s*([\d.]+)\s*\/\s*5(?:\s*\((\d+)\s*reviews?\))?/i.exec(l.notes || '');
    if (m) upd.run(parseFloat(m[1]) || null, m[2] ? parseInt(m[2]) : null, l.id);
  }

  // On WhatsApp: "no" where a check tagged the contact "Not WhatsApp"; "yes" where a message to it was delivered or it
  // has a WhatsApp conversation.
  db.exec(`UPDATE leads SET wa_status = 'no', wa_checked_at = created_at WHERE id IN (
    SELECT lt.lead_id FROM lead_tags lt INNER JOIN tags t ON t.id = lt.tag_id AND t.name = 'Not WhatsApp')`);
  db.exec(`UPDATE leads SET wa_status = 'yes', wa_checked_at = COALESCE(wa_checked_at, created_at) WHERE wa_status IS NULL AND (
    id IN (SELECT lead_id FROM wa_sends WHERE lead_id IS NOT NULL AND delivered_at IS NOT NULL)
    OR id IN (SELECT lead_id FROM wa_inbox_chats WHERE lead_id IS NOT NULL))`);
}
