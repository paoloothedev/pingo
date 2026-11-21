// 024 — after a real number was restricted: restriction mode, auto-pause reasons and a post-restriction re-warm on each
// number, and saved limits pulled back to the new safe defaults (saved settings override defaults, so they must be
// tightened here or the new defaults would never reach existing workspaces).

export const id = '024-safer-whatsapp';

const SAFE = { maxNewChatsPerDay: 15, maxNewChatsPerHour: 3, windowStartHour: 10, windowEndHour: 19 };

function addColumn(db, table, col, type) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  if (cols.length && !cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
}

export function up(db) {
  for (const t of ['wa_number', 'wa_numbers']) {
    addColumn(db, t, 'restricted_until', 'INTEGER');
    addColumn(db, t, 'restricted_reason', 'TEXT');
    addColumn(db, t, 'rewarm_until', 'INTEGER');
    addColumn(db, t, 'pause_reason', 'TEXT');
  }
  const now = Date.now();
  for (const row of db.prepare("SELECT project_id, value FROM settings WHERE key = 'wa_limits'").all()) {
    let l = {};
    try { l = JSON.parse(row.value || '{}'); } catch {}
    const before = JSON.stringify(l);
    if (l.maxNewChatsPerDay === undefined || l.maxNewChatsPerDay > SAFE.maxNewChatsPerDay) l.maxNewChatsPerDay = SAFE.maxNewChatsPerDay;
    if (l.maxNewChatsPerHour === undefined || l.maxNewChatsPerHour > SAFE.maxNewChatsPerHour) l.maxNewChatsPerHour = SAFE.maxNewChatsPerHour;
    if (l.windowStartHour === undefined || l.windowStartHour < SAFE.windowStartHour) l.windowStartHour = SAFE.windowStartHour;
    if (l.windowEndHour === undefined || l.windowEndHour > SAFE.windowEndHour) l.windowEndHour = SAFE.windowEndHour;
    if (JSON.stringify(l) === before) continue;
    db.prepare("UPDATE settings SET value = ? WHERE project_id = ? AND key = 'wa_limits'").run(JSON.stringify(l), row.project_id);
    db.prepare("INSERT INTO wa_events (project_id, type, points, detail, at) VALUES (?, 'limits_tightened', 0, ?, ?)")
      .run(row.project_id, 'Safer defaults: at most 15 new chats a day and 3 an hour, 4–12 min apart, 10:00–19:00 recipient time', now);
  }
}
