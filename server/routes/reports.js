// Outreach reports: the funnel (sent → delivered → replied → interested → meeting → won) by segment, country or opening
// line; reply rate per follow-up template; time to first reply. Read-only, computed from what is already recorded.
import { Router } from 'express';
import { requirePermission } from './auth.js';
import { getDB } from '../db.js';
import { getFollowupSettings } from '../lib/followups.js';

const router = Router();
const DAY = 24 * 3600 * 1000;

// Calling codes → country, longest prefix first
const COUNTRIES = [
  ['966', 'Saudi Arabia'], ['971', 'UAE'], ['965', 'Kuwait'], ['974', 'Qatar'], ['973', 'Bahrain'], ['968', 'Oman'], ['962', 'Jordan'],
  ['961', 'Lebanon'], ['964', 'Iraq'], ['963', 'Syria'], ['970', 'Palestine'], ['967', 'Yemen'], ['212', 'Morocco'], ['213', 'Algeria'],
  ['216', 'Tunisia'], ['218', 'Libya'], ['249', 'Sudan'], ['20', 'Egypt'], ['90', 'Turkey'], ['44', 'UK'], ['49', 'Germany'], ['33', 'France'],
  ['91', 'India'], ['92', 'Pakistan'], ['1', 'US / Canada'],
].sort((a, b) => b[0].length - a[0].length);
export function countryOf(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (!d) return 'Unknown';
  return COUNTRIES.find(([p]) => d.startsWith(p))?.[1] || 'Other';
}

// The first words of the first message: personalised messages still share their opening ("Hi, I saw your shop on…")
export function openingOf(text) {
  const line = String(text || '').trim().split(/\n/)[0].replace(/\s+/g, ' ').trim();
  if (!line) return null;
  return line.split(' ').slice(0, 4).join(' ').slice(0, 60);
}

function contactsData(projectId) {
  const db = getDB();
  const s = getFollowupSettings(projectId).stages;
  const order = new Map(db.prepare('SELECT id, sort_order FROM stages WHERE project_id = ?').all(projectId).map(r => [r.id, r.sort_order]));
  const leads = db.prepare(`SELECT id, phone, segment, stage_id, lifecycle, meeting_at, last_outbound_at, last_inbound_at FROM leads
    WHERE project_id = ? AND last_outbound_at IS NOT NULL`).all(projectId);
  const firstSend = new Map(db.prepare(`SELECT lead_id, text, MIN(sent_at) AS at FROM wa_sends WHERE project_id = ? AND lead_id IS NOT NULL GROUP BY lead_id`)
    .all(projectId).map(r => [r.lead_id, r]));
  const firstOut = new Map(db.prepare(`SELECT c.lead_id, MIN(m.at) AS at FROM wa_inbox_messages m JOIN wa_inbox_chats c ON c.id = m.chat_id AND c.project_id = m.project_id
    WHERE m.project_id = ? AND c.lead_id IS NOT NULL AND m.direction = 'out' GROUP BY c.lead_id`).all(projectId).map(r => [r.lead_id, r.at]));
  const delivered = new Set([
    ...db.prepare('SELECT DISTINCT lead_id FROM wa_sends WHERE project_id = ? AND lead_id IS NOT NULL AND (delivered_at IS NOT NULL OR replied_at IS NOT NULL)').all(projectId).map(r => r.lead_id),
    ...db.prepare(`SELECT DISTINCT c.lead_id FROM wa_inbox_messages m JOIN wa_inbox_chats c ON c.id = m.chat_id AND c.project_id = m.project_id
      WHERE m.project_id = ? AND c.lead_id IS NOT NULL AND m.direction = 'out' AND m.status >= 3`).all(projectId).map(r => r.lead_id),
  ]);
  const everInterested = new Set(s.interested ? db.prepare(`SELECT DISTINCT h.lead_id FROM stage_history h JOIN leads l ON l.id = h.lead_id
    WHERE l.project_id = ? AND h.stage_id = ?`).all(projectId, s.interested).map(r => r.lead_id) : []);
  const dealMeeting = new Set(db.prepare('SELECT DISTINCT contact_id FROM deals WHERE project_id = ? AND contact_id IS NOT NULL AND meeting_at IS NOT NULL').all(projectId).map(r => r.contact_id));
  const actMeeting = new Set(db.prepare("SELECT DISTINCT entity_id FROM activities WHERE project_id = ? AND entity_type = 'contact' AND type = 'meeting'").all(projectId).map(r => r.entity_id));
  const dealWon = new Set(db.prepare("SELECT DISTINCT contact_id FROM deals WHERE project_id = ? AND contact_id IS NOT NULL AND status = 'won'").all(projectId).map(r => r.contact_id));
  const iOrder = s.interested ? order.get(s.interested) : undefined;

  return leads.map(l => {
    const won = l.lifecycle === 'customer' || (s.won && l.stage_id === s.won) || dealWon.has(l.id);
    const meeting = !!l.meeting_at || dealMeeting.has(l.id) || actMeeting.has(l.id);
    const atOrPast = iOrder !== undefined && l.stage_id !== s.lost && (order.get(l.stage_id) ?? -1) >= iOrder;
    const interested = won || meeting || everInterested.has(l.id) || atOrPast || l.lifecycle === 'qualified';
    const replied = !!l.last_inbound_at;
    const first = firstSend.get(l.id);
    return {
      id: l.id, segment: l.segment || '(no segment)', country: countryOf(l.phone), opening: openingOf(first?.text) || '(unknown)',
      sent: true, delivered: delivered.has(l.id) || replied, replied, interested, meeting, won,
      first_out: Math.min(first?.at ?? Infinity, firstOut.get(l.id) ?? Infinity, l.last_outbound_at),
    };
  });
}

const STEPS = ['sent', 'delivered', 'replied', 'interested', 'meeting', 'won'];

router.get('/funnel', requirePermission('leads.view'), (req, res) => {
  const by = ['segment', 'country', 'opening'].includes(req.query.by) ? req.query.by : 'segment';
  const rows = contactsData(req.project.id);
  const sum = (list) => Object.fromEntries(STEPS.map(k => [k, list.filter(r => r[k]).length]));
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r[by])) groups.set(r[by], []);
    groups.get(r[by]).push(r);
  }
  let out = [...groups.entries()].map(([key, list]) => ({ key, ...sum(list) })).sort((a, b) => b.sent - a.sent);
  // Openings are many: keep the 15 most used, fold the rest
  if (by === 'opening' && out.length > 16) {
    const rest = out.slice(15);
    out = [...out.slice(0, 15), { key: `Other (${rest.length} openings)`, ...Object.fromEntries(STEPS.map(k => [k, rest.reduce((n, r) => n + r[k], 0)])) }];
  }
  res.json({ by, steps: STEPS, total: sum(rows), rows: out });
});

// Each follow-up counts as answered when the contact wrote back before the next follow-up (or within 14 days).
router.get('/templates', requirePermission('leads.view'), (req, res) => {
  const db = getDB();
  const pid = req.project.id;
  const logs = db.prepare('SELECT lead_id, template_id, channel, at FROM followup_log WHERE project_id = ? ORDER BY lead_id, at').all(pid);
  const inbound = db.prepare(`SELECT 1 FROM wa_inbox_messages m JOIN wa_inbox_chats c ON c.id = m.chat_id AND c.project_id = m.project_id
    WHERE m.project_id = ? AND c.lead_id = ? AND m.direction = 'in' AND m.at > ? AND m.at <= ? LIMIT 1`);
  const names = new Map(db.prepare('SELECT id, name, segment FROM followup_templates WHERE project_id = ?').all(pid).map(t => [t.id, t]));
  const stats = new Map();
  for (let i = 0; i < logs.length; i++) {
    const l = logs[i];
    const next = logs[i + 1]?.lead_id === l.lead_id ? logs[i + 1].at : Infinity;
    const until = Math.min(next, l.at + 14 * DAY);
    const key = l.template_id && names.has(l.template_id) ? l.template_id : (l.template_id ? 'deleted' : 'none');
    if (!stats.has(key)) stats.set(key, { sent: 0, replied: 0 });
    const s = stats.get(key);
    s.sent++;
    if (inbound.get(pid, l.lead_id, l.at, until)) s.replied++;
  }
  const rows = [...stats.entries()].map(([id, s]) => ({
    template_id: ['none', 'deleted'].includes(id) ? null : id,
    name: id === 'none' ? 'Written by hand / AI (no template)' : id === 'deleted' ? 'Deleted templates' : names.get(id).name,
    segment: names.get(id)?.segment || '',
    ...s, reply_rate: s.sent ? s.replied / s.sent : null,
  })).sort((a, b) => b.sent - a.sent);
  res.json({ rows });
});

router.get('/reply-time', requirePermission('leads.view'), (req, res) => {
  const db = getDB();
  const pid = req.project.id;
  const rows = contactsData(pid).filter(r => Number.isFinite(r.first_out));
  const firstIn = db.prepare(`SELECT MIN(m.at) AS at FROM wa_inbox_messages m JOIN wa_inbox_chats c ON c.id = m.chat_id AND c.project_id = m.project_id
    WHERE m.project_id = ? AND c.lead_id = ? AND m.direction = 'in' AND m.at > ?`);
  const firstReply = db.prepare('SELECT MIN(replied_at) AS at FROM wa_sends WHERE project_id = ? AND lead_id = ? AND replied_at > ?');
  const hours = [];
  const bySegment = new Map();
  for (const r of rows) {
    const a = firstIn.get(pid, r.id, r.first_out)?.at, b = firstReply.get(pid, r.id, r.first_out)?.at;
    const t = Math.min(a ?? Infinity, b ?? Infinity);
    if (!Number.isFinite(t)) continue;
    const h = (t - r.first_out) / 3600000;
    hours.push(h);
    if (!bySegment.has(r.segment)) bySegment.set(r.segment, []);
    bySegment.get(r.segment).push(h);
  }
  const summary = (list) => {
    if (!list.length) return { replies: 0, median_hours: null, average_hours: null };
    const s = [...list].sort((x, y) => x - y);
    const median = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
    return { replies: s.length, median_hours: Math.round(median * 10) / 10, average_hours: Math.round((s.reduce((n, x) => n + x, 0) / s.length) * 10) / 10 };
  };
  const buckets = [['Under 1 hour', 1], ['1–24 hours', 24], ['1–3 days', 72], ['3–7 days', 168], ['Over a week', Infinity]];
  let prev = 0;
  const dist = buckets.map(([label, max]) => { const n = hours.filter(h => h >= prev && h < max).length; prev = max; return { label, count: n }; });
  res.json({ contacted: rows.length, ...summary(hours), buckets: dist,
    by_segment: [...bySegment.entries()].map(([segment, list]) => ({ segment, ...summary(list) })).sort((a, b) => b.replies - a.replies) });
});

const WEEKLY_METRICS = ['sent', 'delivered', 'replied', 'meeting', 'won'];

function weeklyTotals(rows) {
  return Object.fromEntries(WEEKLY_METRICS.map(key => [key, rows.reduce((total, row) => total + Number(row[key]), 0)]));
}

function weeklyGroups(rows, labelOf, keyOf = labelOf) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.entries()].map(([id, members]) => ({ id, label: labelOf(members[0]), ...weeklyTotals(members) }))
    .sort((a, b) => b.sent - a.sent || a.label.localeCompare(b.label));
}

function nextCampaign(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (row.country === 'Unknown' || row.country === 'Other' || row.category === 'Unclassified') continue;
    const countryGroup = groups.get(row.country) || new Map();
    if (!countryGroup.has(row.category)) countryGroup.set(row.category, []);
    countryGroup.get(row.category).push(row);
    groups.set(row.country, countryGroup);
  }
  const candidates = [...groups].flatMap(([country, categories]) =>
    [...categories].map(([category, members]) => ({ country, category, ...weeklyTotals(members) })));
  const rate = (a, b, key) => b[key] / b.sent - a[key] / a.sent;
  return candidates.filter(group => group.sent >= 3 && (group.won || group.meeting || group.replied))
    .sort((a, b) => rate(a, b, 'won') || rate(a, b, 'meeting') || rate(a, b, 'replied') ||
      b.sent - a.sent || a.category.localeCompare(b.category) || a.country.localeCompare(b.country))[0] || null;
}

router.get('/campaign-weekly', requirePermission('campaigns.view'), (req, res) => {
  const end = Date.now();
  const start = end - 7 * DAY;
  const pid = req.project.id;
  const rows = getDB().prepare(`
    WITH touches AS (
      SELECT l.id AS lead_id, l.category, l.phone, l.last_inbound_at, jl.id AS touch_id, jl.sent_at,
        c.name AS campaign_name, c.id AS campaign_id,
        ROW_NUMBER() OVER (PARTITION BY l.id ORDER BY jl.sent_at DESC, jl.id DESC) AS recency
      FROM broadcast_jobs j
      JOIN campaigns c ON c.id = j.campaign_id AND c.project_id = j.project_id
      JOIN job_leads jl ON jl.job_id = j.id
      JOIN leads l ON l.id = jl.lead_id AND l.project_id = j.project_id
      WHERE j.project_id = @pid AND jl.status = 'sent' AND jl.sent_at >= @start AND jl.sent_at <= @end
    ), latest AS (SELECT * FROM touches WHERE recency = 1)
    SELECT t.*,
      (SELECT s.text FROM wa_sends s WHERE s.project_id = @pid AND s.job_lead_id = t.touch_id
        AND s.text IS NOT NULL ORDER BY s.sent_at, s.id LIMIT 1) AS opening_text,
      EXISTS(SELECT 1 FROM wa_sends s WHERE s.project_id = @pid AND s.job_lead_id = t.touch_id
        AND s.delivered_at BETWEEN t.sent_at AND @end) AS delivered,
      (COALESCE(t.last_inbound_at BETWEEN t.sent_at AND @end, 0) OR EXISTS (
        SELECT 1 FROM wa_sends s WHERE s.project_id = @pid AND s.job_lead_id = t.touch_id
          AND s.replied_at BETWEEN t.sent_at AND @end
      )) AS replied,
      (EXISTS (SELECT 1 FROM meetings m WHERE m.project_id = @pid AND m.lead_id = t.lead_id
         AND m.started_at BETWEEN t.sent_at AND @end)
        OR EXISTS (SELECT 1 FROM activities a WHERE a.project_id = @pid AND a.entity_type = 'contact'
         AND a.entity_id = t.lead_id AND a.type = 'meeting' AND a.created_at BETWEEN t.sent_at AND @end)) AS meeting,
      EXISTS (SELECT 1 FROM deals d WHERE d.project_id = @pid AND d.contact_id = t.lead_id AND d.status = 'won'
        AND d.won_at BETWEEN t.sent_at AND @end) AS won
    FROM latest t
  `).all({ pid, start, end }).map(row => ({
    sent: true, delivered: !!(row.delivered || row.replied), replied: !!row.replied, meeting: !!row.meeting, won: !!row.won,
    category: row.category?.trim() || 'Unclassified', country: countryOf(row.phone), opening: openingOf(row.opening_text) || 'Unknown',
    campaign: row.campaign_name, campaign_id: row.campaign_id,
  }));
  res.json({
    start, end, total: weeklyTotals(rows),
    breakdowns: {
      campaign: weeklyGroups(rows, r => r.campaign, r => r.campaign_id).slice(0, 10),
      category: weeklyGroups(rows, r => r.category).slice(0, 10),
      country: weeklyGroups(rows, r => r.country).slice(0, 10),
      opening: weeklyGroups(rows, r => r.opening).slice(0, 10),
    },
    suggestion: nextCampaign(rows),
  });
});

export default router;
