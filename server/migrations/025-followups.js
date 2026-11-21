// 025 — follow-ups as a first-class part of outreach:
// - contact fields: the follow-up draft (next to the first-outreach "message"), when to follow up next, how many follow-ups
//   went out, when we last wrote / they last wrote (kept up to date from WhatsApp messages), next step, temperature,
//   offer quoted, segment (picks follow-up templates), meeting date/link, and a stage suggestion from the AI reply label;
// - meeting date/link on deals;
// - assets (PDFs, videos, demo links) and a log of which asset went to which contact;
// - follow-up templates per segment, and a log of every follow-up sent (for reply rate per template).
// Workspaces that kept these as custom fields (followup_draft, next_step, next_followup_date, offer, sent_assets,
// followups_sent, lead_temp) get the values moved into the new fields; the custom fields are then removed. The old
// custom JSON of each changed contact is kept in migration_025_backup.

import { isAutoReply } from '../lib/waRules.js';

export const id = '025-followups';

function addColumn(db, table, col, type) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  if (cols.length && !cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
}

const TEMPS = { hot: 'hot', warm: 'warm', cold: 'cold', partner: 'partner' };
export function toTemperature(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return null;
  const word = s.split(/[^a-z]/)[0];
  return TEMPS[word] || null;
}

function toTime(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}

const LEGACY_KEYS = ['followup_draft', 'next_step', 'next_followup_date', 'offer', 'sent_assets', 'followups_sent', 'lead_temp'];

export function up(db) {
  addColumn(db, 'leads', 'followup_message', "TEXT NOT NULL DEFAULT ''");
  addColumn(db, 'leads', 'next_followup_at', 'INTEGER');
  addColumn(db, 'leads', 'followups_sent', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'leads', 'last_outbound_at', 'INTEGER');
  addColumn(db, 'leads', 'last_inbound_at', 'INTEGER');
  addColumn(db, 'leads', 'next_step', "TEXT NOT NULL DEFAULT ''");
  addColumn(db, 'leads', 'temperature', 'TEXT');
  addColumn(db, 'leads', 'offer_quoted', "TEXT NOT NULL DEFAULT ''");
  addColumn(db, 'leads', 'segment', "TEXT NOT NULL DEFAULT ''");
  addColumn(db, 'leads', 'followup_template_id', 'TEXT');
  addColumn(db, 'leads', 'meeting_at', 'INTEGER');
  addColumn(db, 'leads', 'meeting_link', "TEXT NOT NULL DEFAULT ''");
  addColumn(db, 'leads', 'stage_suggestion', 'TEXT');
  addColumn(db, 'deals', 'meeting_at', 'INTEGER');
  addColumn(db, 'deals', 'meeting_link', "TEXT NOT NULL DEFAULT ''");

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_leads_followup ON leads(project_id, next_followup_at);
    CREATE INDEX IF NOT EXISTS idx_leads_meeting ON leads(project_id, meeting_at);

    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'link',
      name TEXT NOT NULL,
      url TEXT NOT NULL DEFAULT '',
      file_name TEXT,
      mime TEXT,
      size INTEGER,
      notes TEXT NOT NULL DEFAULT '',
      created_by TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_assets_project ON assets(project_id, created_at);

    CREATE TABLE IF NOT EXISTS asset_sends (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      lead_id TEXT NOT NULL,
      asset_id TEXT,
      kind TEXT NOT NULL DEFAULT 'other',
      name TEXT NOT NULL,
      url TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      account_id TEXT,
      sent_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_asset_sends_lead ON asset_sends(project_id, lead_id, sent_at);

    CREATE TABLE IF NOT EXISTS followup_templates (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      segment TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      body TEXT NOT NULL,
      step INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_followup_templates ON followup_templates(project_id, segment);

    CREATE TABLE IF NOT EXISTS followup_log (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      lead_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      template_id TEXT,
      number INTEGER NOT NULL,
      text TEXT NOT NULL DEFAULT '',
      account_id TEXT,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_followup_log_lead ON followup_log(project_id, lead_id, at);
    CREATE INDEX IF NOT EXISTS idx_followup_log_template ON followup_log(project_id, template_id);

    CREATE TABLE IF NOT EXISTS migration_025_backup (
      lead_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      custom TEXT NOT NULL,
      at INTEGER NOT NULL
    );
  `);

  migrateCustomFields(db);
  backfillMessageTimes(db);
}

// Custom fields → real fields, per workspace that has them
function migrateCustomFields(db) {
  const now = Date.now();
  const defs = db.prepare(`SELECT project_id, key FROM custom_fields WHERE entity = 'contact' AND key IN (${LEGACY_KEYS.map(() => '?').join(',')})`).all(...LEGACY_KEYS);
  const byProject = new Map();
  for (const d of defs) {
    if (!byProject.has(d.project_id)) byProject.set(d.project_id, new Set());
    byProject.get(d.project_id).add(d.key);
  }
  const backup = db.prepare('INSERT OR IGNORE INTO migration_025_backup (lead_id, project_id, custom, at) VALUES (?, ?, ?, ?)');
  const logAsset = db.prepare(`INSERT INTO asset_sends (id, project_id, lead_id, asset_id, kind, name, url, note, sent_at) VALUES (?, ?, ?, NULL, 'other', ?, '', 'Moved from the "sent so far" field', ?)`);
  let n = 0;
  for (const [projectId, keys] of byProject) {
    const leads = db.prepare("SELECT id, custom, updated_at, created_at FROM leads WHERE project_id = ? AND custom != '{}' AND custom != ''").all(projectId);
    for (const l of leads) {
      let c;
      try { c = JSON.parse(l.custom || '{}'); } catch { continue; }
      if (!LEGACY_KEYS.some(k => keys.has(k) && k in c)) continue;
      backup.run(l.id, projectId, l.custom, now);
      const set = {};
      if (keys.has('followup_draft') && String(c.followup_draft ?? '').trim()) set.followup_message = String(c.followup_draft).slice(0, 10000);
      if (keys.has('next_step') && String(c.next_step ?? '').trim()) set.next_step = String(c.next_step).slice(0, 500);
      if (keys.has('next_followup_date')) { const t = toTime(c.next_followup_date); if (t) set.next_followup_at = t; }
      if (keys.has('offer') && String(c.offer ?? '').trim()) set.offer_quoted = String(c.offer).slice(0, 500);
      if (keys.has('followups_sent') && Number.isFinite(Number(c.followups_sent))) set.followups_sent = Math.max(0, Math.round(Number(c.followups_sent)));
      if (keys.has('lead_temp')) { const t = toTemperature(c.lead_temp); if (t) set.temperature = t; }
      if (keys.has('sent_assets') && String(c.sent_assets ?? '').trim()) {
        logAsset.run(`asnd_m025_${(++n).toString(36)}_${l.id.slice(-8)}`, projectId, l.id, String(c.sent_assets).slice(0, 500), l.updated_at || l.created_at || now);
      }
      for (const k of LEGACY_KEYS) if (keys.has(k)) delete c[k];
      set.custom = JSON.stringify(c);
      const cols = Object.keys(set);
      db.prepare(`UPDATE leads SET ${cols.map(k => `${k} = ?`).join(', ')} WHERE id = ? AND project_id = ?`).run(...cols.map(k => set[k]), l.id, projectId);
    }
    db.prepare(`DELETE FROM custom_fields WHERE project_id = ? AND entity = 'contact' AND key IN (${[...keys].map(() => '?').join(',')})`).run(projectId, ...keys);
  }
}

// last_outbound_at / last_inbound_at from what WhatsApp already recorded. Automatic greetings ("Thank you for contacting…")
// are not answers, so they don't count as the contact writing.
function backfillMessageTimes(db) {
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const setOut = db.prepare('UPDATE leads SET last_outbound_at = MAX(COALESCE(last_outbound_at, 0), ?) WHERE id = ? AND project_id = ?');
  const setIn = db.prepare('UPDATE leads SET last_inbound_at = MAX(COALESCE(last_inbound_at, 0), ?) WHERE id = ? AND project_id = ?');
  const withChat = new Set();
  if (has('wa_inbox_messages') && has('wa_inbox_chats')) {
    for (const r of db.prepare(`SELECT c.project_id, c.lead_id, MAX(m.at) AS at FROM wa_inbox_messages m JOIN wa_inbox_chats c ON c.id = m.chat_id
      WHERE c.lead_id IS NOT NULL AND m.direction = 'out' GROUP BY c.project_id, c.lead_id`).all()) setOut.run(r.at, r.lead_id, r.project_id);
    const last = new Map();
    for (const m of db.prepare(`SELECT c.project_id, c.lead_id, m.text, m.at FROM wa_inbox_messages m JOIN wa_inbox_chats c ON c.id = m.chat_id
      WHERE c.lead_id IS NOT NULL AND m.direction = 'in' AND m.deleted_at IS NULL`).iterate()) {
      withChat.add(m.lead_id);
      if (isAutoReply(m.text)) continue;
      const k = `${m.project_id}|${m.lead_id}`;
      if (!last.has(k) || last.get(k) < m.at) last.set(k, m.at);
    }
    for (const [k, at] of last) { const [p, id] = k.split('|'); setIn.run(at, id, p); }
  }
  if (has('wa_sends')) {
    for (const r of db.prepare('SELECT project_id, lead_id, MAX(sent_at) AS at FROM wa_sends WHERE lead_id IS NOT NULL GROUP BY project_id, lead_id').all()) setOut.run(r.at, r.lead_id, r.project_id);
    // Replies from before the inbox recorded messages (their text isn't known)
    for (const r of db.prepare('SELECT project_id, lead_id, MAX(replied_at) AS at FROM wa_sends WHERE lead_id IS NOT NULL AND replied_at IS NOT NULL GROUP BY project_id, lead_id').all()) {
      if (!withChat.has(r.lead_id)) setIn.run(r.at, r.lead_id, r.project_id);
    }
  }
}
