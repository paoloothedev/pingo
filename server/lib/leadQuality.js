// Lead score (0–100) and "ready to contact", computed from facts on the contact — nothing is set by hand, so they never
// go stale. SQL and JS share the same rules: SQL to filter / sort lists, explainScore() to show why a contact scored
// what it did. Keep them in sync (test/lead-quality.test.js checks that they agree).

// Per-contact facts that need other tables. Used inside a subquery over `leads l`.
export const FLAGS_SQL = `
  (EXISTS (SELECT 1 FROM wa_sends s WHERE s.project_id = l.project_id AND s.lead_id = l.id)
    OR EXISTS (SELECT 1 FROM wa_sends s WHERE s.project_id = l.project_id AND l.phone != '' AND s.phone = REPLACE(l.phone, '+', ''))) AS contacted,
  (EXISTS (SELECT 1 FROM wa_sends s WHERE s.project_id = l.project_id AND s.lead_id = l.id AND s.replied_at IS NOT NULL)
    OR EXISTS (SELECT 1 FROM wa_sends s WHERE s.project_id = l.project_id AND l.phone != '' AND s.phone = REPLACE(l.phone, '+', '') AND s.replied_at IS NOT NULL)) AS replied,
  EXISTS (SELECT 1 FROM lead_tags lt INNER JOIN tags t ON t.id = lt.tag_id WHERE lt.lead_id = l.id AND t.name = 'MaybeClosed') AS maybe_closed`;

// Rule points, in the order explainScore() lists them.
export const RULES = {
  whatsapp: 25, whatsappUnknown: 10, website: 15, social: 8,
  rating45: 20, rating40: 15, rating30: 5, reviews200: 15, reviews50: 10, reviews10: 5,
  email: 5, replied: 20, maybeClosed: -40,
};
const AI_WEIGHT = 0.4;

const R = RULES;
const RULE_SQL = `(
  CASE WHEN q.wa_status = 'yes' THEN ${R.whatsapp} WHEN q.wa_status IS NULL THEN ${R.whatsappUnknown} ELSE 0 END
  + CASE WHEN q.link != '' THEN ${R.website} WHEN q.facebook != '' OR q.instagram != '' OR q.tiktok != '' THEN ${R.social} ELSE 0 END
  + CASE WHEN q.rating >= 4.5 THEN ${R.rating45} WHEN q.rating >= 4.0 THEN ${R.rating40} WHEN q.rating >= 3.0 THEN ${R.rating30} ELSE 0 END
  + CASE WHEN q.review_count >= 200 THEN ${R.reviews200} WHEN q.review_count >= 50 THEN ${R.reviews50} WHEN q.review_count >= 10 THEN ${R.reviews10} ELSE 0 END
  + CASE WHEN q.email != '' THEN ${R.email} ELSE 0 END
  + CASE WHEN q.replied THEN ${R.replied} ELSE 0 END
  + CASE WHEN q.maybe_closed THEN ${R.maybeClosed} ELSE 0 END)`;

// 0 when the contact can't be messaged at all; otherwise the rule total, blended with the AI fit score when there is one.
export const SCORE_SQL = `CASE WHEN q.phone_valid = 0 OR q.status != 'active' OR q.wa_status = 'no' THEN 0 ELSE
  MAX(0, MIN(100, CAST(ROUND(CASE WHEN q.ai_fit IS NULL THEN ${RULE_SQL}
    ELSE ${RULE_SQL} * ${1 - AI_WEIGHT} + q.ai_fit * ${AI_WEIGHT} END) AS INTEGER))) END`;

// Can get a first message now: a valid number not known to be off WhatsApp, never messaged, not opted out, not closed.
export const READY_SQL = `(q.status = 'active' AND q.phone_valid = 1 AND q.do_not_contact = 0 AND COALESCE(q.wa_status, '') != 'no'
  AND q.contacted = 0 AND q.maybe_closed = 0)`;

// `SELECT * FROM (…) WHERE …` over a workspace's contacts with contacted / replied / maybe_closed / score / ready columns.
// Callers append ` AND …` conditions on plain column names; the first parameter is the project id.
export const SCORED_LEADS_SQL = `SELECT * FROM (SELECT q.*, ${SCORE_SQL} AS score, ${READY_SQL} AS ready FROM (
  SELECT l.*, ${FLAGS_SQL} FROM leads l WHERE l.project_id = ?) q) WHERE 1 = 1`;

// Why a contact scored what it did: [{ label, points }]. `l` is a row from SCORED_LEADS_SQL (or the same fields).
export function explainScore(l) {
  const out = [];
  if (!l.phone_valid) return { score: 0, reasons: [{ label: 'No valid phone number', points: 0 }] };
  if (l.status !== 'active') return { score: 0, reasons: [{ label: 'On the dead list', points: 0 }] };
  if (l.wa_status === 'no') return { score: 0, reasons: [{ label: 'Not on WhatsApp', points: 0 }] };
  if (l.wa_status === 'yes') out.push({ label: 'On WhatsApp', points: R.whatsapp });
  else out.push({ label: 'WhatsApp not checked yet', points: R.whatsappUnknown });
  if (l.link) out.push({ label: 'Has a website', points: R.website });
  else if (l.facebook || l.instagram || l.tiktok) out.push({ label: 'Has social media', points: R.social });
  if (l.rating >= 4.5) out.push({ label: `Rated ${l.rating}/5`, points: R.rating45 });
  else if (l.rating >= 4.0) out.push({ label: `Rated ${l.rating}/5`, points: R.rating40 });
  else if (l.rating >= 3.0) out.push({ label: `Rated ${l.rating}/5`, points: R.rating30 });
  if (l.review_count >= 200) out.push({ label: `${l.review_count} reviews`, points: R.reviews200 });
  else if (l.review_count >= 50) out.push({ label: `${l.review_count} reviews`, points: R.reviews50 });
  else if (l.review_count >= 10) out.push({ label: `${l.review_count} reviews`, points: R.reviews10 });
  if (l.email) out.push({ label: 'Has an email', points: R.email });
  if (l.replied) out.push({ label: 'Replied before', points: R.replied });
  if (l.maybe_closed) out.push({ label: 'May be closed', points: R.maybeClosed });
  const rules = out.reduce((s, r) => s + r.points, 0);
  let score = rules;
  if (l.ai_fit !== null && l.ai_fit !== undefined) {
    out.push({ label: `AI fit ${l.ai_fit}/100${l.ai_fit_reason ? `: ${l.ai_fit_reason}` : ''}`, points: null });
    score = rules * (1 - AI_WEIGHT) + l.ai_fit * AI_WEIGHT;
  }
  return { score: Math.max(0, Math.min(100, Math.round(score))), reasons: out };
}

// Why a contact is (not) ready for a first message.
export function readyReason(l) {
  if (l.status !== 'active') return 'On the dead list';
  if (!l.phone_valid) return 'No valid phone number';
  if (l.do_not_contact) return 'Do not contact';
  if (l.wa_status === 'no') return 'Not on WhatsApp';
  if (l.maybe_closed) return 'May be closed';
  if (l.contacted) return 'Already messaged';
  return null;
}

// One scored contact by id (or null), for record pages.
export function scoredLead(db, projectId, id) {
  return db.prepare(`${SCORED_LEADS_SQL} AND id = ?`).get(projectId, id) || null;
}

// The quality fields every contact payload carries.
export function qualityFields(l) {
  const { score, reasons } = explainScore(l);
  return {
    score: l.score ?? score, score_reasons: reasons, ready: !!l.ready, not_ready_reason: readyReason(l),
    contacted: !!l.contacted, replied: !!l.replied, wa_status: l.wa_status || null,
    rating: l.rating ?? null, review_count: l.review_count ?? null, ai_fit: l.ai_fit ?? null, ai_fit_reason: l.ai_fit_reason || null,
  };
}
