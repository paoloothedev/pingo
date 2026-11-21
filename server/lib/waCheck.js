// Stores the result of a "who is on WhatsApp" lookup (whatsapp.checkPhones) on the workspace's contacts.
import { getDB } from '../db.js';

const digits = (p) => String(p || '').replace(/\D/g, '');

// results: [{ phone, exists, error }] → sets leads.wa_status to 'yes' / 'no' for every contact with that number.
export function applyWaResults(projectId, results) {
  const db = getDB();
  const byDigits = new Map();
  for (const l of db.prepare("SELECT id, phone FROM leads WHERE project_id = ? AND phone != ''").all(projectId)) {
    const d = digits(l.phone);
    if (!byDigits.has(d)) byDigits.set(d, []);
    byDigits.get(d).push(l.id);
  }
  const set = db.prepare('UPDATE leads SET wa_status = ?, wa_checked_at = ? WHERE id = ? AND project_id = ?');
  const now = Date.now();
  let yes = 0, no = 0;
  db.transaction(() => {
    for (const r of results || []) {
      if (!r || r.error) continue;
      for (const id of byDigits.get(digits(r.phone)) || []) {
        set.run(r.exists ? 'yes' : 'no', now, id, projectId);
        r.exists ? yes++ : no++;
      }
    }
  })();
  return { yes, no };
}

// "4.5" / "4,5" / 4.5 → 4.5; anything else → null. Same for whole counts.
export const toRating = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return n > 0 && n <= 5 ? n : null; };
export const toCount = (v) => { const n = parseInt(String(v ?? '').replace(/[^\d]/g, '')); return Number.isFinite(n) ? n : null; };
