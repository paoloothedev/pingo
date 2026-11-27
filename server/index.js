import express from 'express';
import cors from 'cors';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { getDB, logAudit } from './db.js';
import { exportProject, restoreProject } from './lib/backup.js';
import leadsRouter from './routes/leads.js';
import stagesRouter from './routes/stages.js';
import campaignsRouter from './routes/campaigns.js';
import campaignPrepRouter from './routes/campaignPrep.js';
import { initCampaignPrep } from './lib/campaignPrep.js';
import tagsRouter from './routes/tags.js';
import templatesRouter from './routes/templates.js';
import jobsRouter, { resumeAllProjectJobs } from './routes/jobs.js';
import settingsRouter from './routes/settings.js';
import authRouter, { authMiddleware, requirePermission, getUserFromToken, getUserById, parseCookies } from './routes/auth.js';
import accountsRouter from './routes/accounts.js';
import gmapsRouter from './routes/gmaps.js';
import projectsRouter from './routes/projects.js';
import companiesRouter from './routes/companies.js';
import pipelinesRouter from './routes/pipelines.js';
import dealsRouter from './routes/deals.js';
import customFieldsRouter from './routes/customFields.js';
import { searchRouter, viewsRouter } from './routes/search.js';
import apiTokensRouter from './routes/apiTokens.js';
import mcpRouter from './mcp.js';
import activitiesRouter from './routes/activities.js';
import tasksRouter from './routes/tasks.js';
import aiRouter, { chatGptCallback } from './routes/ai.js';
import sequencesRouter from './routes/sequences.js';
import followupsRouter from './routes/followups.js';
import assetsRouter from './routes/assets.js';
import reportsRouter from './routes/reports.js';
import emailRouter from './routes/email.js';
import meetingsRouter, { contactRouter as contactMeetingsRouter } from './routes/meetings.js';
import { resetStuck as resetStuckMeetings } from './lib/meetings.js';
import { initFollowups } from './lib/followups.js';
import { startSequences } from './lib/sequences.js';
import { initAiFeatures } from './lib/aiFeatures.js';
import { SCORED_LEADS_SQL } from './lib/leadQuality.js';
import setupRouter from './routes/setup.js';
import inboxRouter from './routes/inbox.js';
import { initWaInbox, onInboxChange } from './lib/waInbox.js';
import { initWaGuard, setAutoConnect, autoConnectProjects } from './lib/waGuard.js';
import { resolveProject, canAccessProject } from './middleware/project.js';
import { adoptLegacyJobs, resumePendingJobs } from './gmaps/jobs.js';
import { startTaskReminders, stopTaskReminders } from './lib/taskPush.js';
import { startWorker, stopWorker } from './worker/index.js';
import { startScheduledFollowups } from './lib/scheduledFollowups.js';
import { initClient, getStatus, onStatusChange, destroyClient, destroyAllClients, logoutClient, migrateLegacyAuth, hasSession } from './whatsapp.js';

import os from 'os';

process.on('unhandledRejection', (err) => {
  console.error('Unhandled rejection:', err?.message || err);
});

const shutdown = async () => {
  console.log('Shutting down, cleaning up WhatsApp...');
  stopWorker();
  stopTaskReminders();
  try { await destroyAllClients(); } catch {}
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

initWaGuard();
initWaInbox();
initAiFeatures();
initCampaignPrep();
initFollowups();

const app = express();
const server = http.createServer(app);
// Browsers may only call the API from Pingo's own origin, plus any listed in CORS_ORIGINS (comma separated).
// A Vite dev server on localhost is allowed outside production.
const CORS_ORIGINS = (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const originAllowed = (origin) => CORS_ORIGINS.includes(origin) || (process.env.NODE_ENV !== 'production' && LOCAL_ORIGIN.test(origin));
const io = new SocketIOServer(server, { cors: { origin: (origin, cb) => cb(null, !origin || originAllowed(origin)), credentials: true } });
const PORT = parseInt(process.env.PORT) || 3001;
const HOST = process.env.HOST || '0.0.0.0';

app.use(cors((req, cb) => {
  const origin = req.headers.origin;
  let sameHost = false;
  try { sameHost = !!origin && new URL(origin).host === req.headers.host; } catch {}
  cb(null, { origin: sameHost || (!!origin && originAllowed(origin)), credentials: true });
}));
app.use(express.json({ limit: '10mb' }));
app.use((req, res, next) => {
  req.cookies = parseCookies(req.headers.cookie);
  next();
});

// ── Auth routes (no project scope) ──────────────────────────────
app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api/setup', setupRouter);
app.use('/api/auth', authRouter);

// ── Project management (auth only, no project scope) ────────────
app.use('/api/projects', authMiddleware, projectsRouter);

// ── Accounts (global, auth only) ────────────────────────────────
app.use('/api/accounts', authMiddleware, accountsRouter);

// ── Personal access tokens + MCP endpoint (token auth, see mcp.js) ──
app.use('/api/tokens', authMiddleware, apiTokensRouter);
app.use('/mcp', mcpRouter);

// ── Global auth for everything else ─────────────────────────────
app.use('/api', authMiddleware);
app.get('/api/chatgpt/callback', chatGptCallback);

// ── Project-scoped routers ──────────────────────────────────────
app.use('/api/leads', resolveProject, leadsRouter);
// Contacts are the same records as leads
app.use('/api/contacts', resolveProject, leadsRouter);
app.use('/api/contacts', resolveProject, contactMeetingsRouter);
app.use('/api/companies', resolveProject, companiesRouter);
app.use('/api/pipelines', resolveProject, pipelinesRouter);
app.use('/api/deals', resolveProject, dealsRouter);
app.use('/api/custom-fields', resolveProject, customFieldsRouter);
app.use('/api/search', resolveProject, searchRouter);
app.use('/api/views', resolveProject, viewsRouter);
app.use('/api/stages', resolveProject, stagesRouter);
app.use('/api/campaigns', resolveProject, campaignsRouter);
app.use('/api/campaign-prep', resolveProject, campaignPrepRouter);
app.use('/api/tags', resolveProject, tagsRouter);
app.use('/api/templates', resolveProject, templatesRouter);
app.use('/api/jobs', resolveProject, jobsRouter);
app.use('/api/settings', resolveProject, settingsRouter);
app.use('/api/gmaps', resolveProject, gmapsRouter);
app.use('/api/inbox', resolveProject, inboxRouter);
app.use('/api/activities', resolveProject, activitiesRouter);
app.use('/api/tasks', resolveProject, tasksRouter);
app.use('/api/ai', resolveProject, aiRouter);
app.use('/api/sequences', resolveProject, sequencesRouter);
app.use('/api/followups', resolveProject, followupsRouter);
app.use('/api/assets', resolveProject, assetsRouter);
app.use('/api/reports', resolveProject, reportsRouter);
app.use('/api/email', resolveProject, emailRouter);
app.use('/api/meetings', resolveProject, meetingsRouter);

// ── Project-scoped inline routes ────────────────────────────────
app.get('/api/stats', resolveProject, requirePermission('dashboard.view', 'leads.view'), (req, res) => {
  const db = getDB();
  const pid = req.project.id;

  const q = db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(ready), 0) AS ready,
    COALESCE(SUM(CASE WHEN wa_status IS NULL AND phone_valid = 1 THEN 1 ELSE 0 END), 0) AS waUnchecked,
    COALESCE(SUM(CASE WHEN wa_status = 'no' THEN 1 ELSE 0 END), 0) AS notOnWhatsApp,
    COALESCE(SUM(CASE WHEN score >= 60 THEN 1 ELSE 0 END), 0) AS highScore,
    COALESCE(SUM(contacted), 0) AS contacted, COALESCE(SUM(replied), 0) AS replied,
    CAST(COALESCE(ROUND(AVG(CASE WHEN score > 0 THEN score END)), 0) AS INTEGER) AS avgScore
    FROM (${SCORED_LEADS_SQL} AND status = 'active')`).get(pid);
  const total = q.total;
  const readyNoCampaign = db.prepare(`SELECT COUNT(*) AS c FROM (${SCORED_LEADS_SQL} AND ready = 1
    AND id NOT IN (SELECT lead_id FROM campaign_leads))`).get(pid).c;
  const dead = db.prepare('SELECT COUNT(*) as c FROM leads WHERE project_id = ? AND status = ?').get(pid, 'dead').c;
  const invalidPhone = db.prepare('SELECT COUNT(*) as c FROM leads WHERE project_id = ? AND status = ? AND phone_valid = ?').get(pid, 'active', 0).c;
  const inCampaign = db.prepare(`
    SELECT COUNT(DISTINCT l.id) as c FROM leads l
    INNER JOIN campaign_leads cl ON cl.lead_id = l.id
    WHERE l.project_id = ? AND l.status = ?
  `).get(pid, 'active').c;

  // Keys kept for saved dashboard configs: totalClients = customers, activeClients = qualified contacts
  const totalClients = db.prepare("SELECT COUNT(*) as c FROM leads WHERE project_id = ? AND status = 'active' AND lifecycle = 'customer'").get(pid).c;
  const activeClients = db.prepare("SELECT COUNT(*) as c FROM leads WHERE project_id = ? AND status = 'active' AND lifecycle = 'qualified'").get(pid).c;
  const openDealsRow = db.prepare("SELECT COUNT(*) as c, COALESCE(SUM(value), 0) as v FROM deals WHERE project_id = ? AND status = 'open'").get(pid);
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const wonRow = db.prepare("SELECT COUNT(*) as c, COALESCE(SUM(value), 0) as v FROM deals WHERE project_id = ? AND status = 'won' AND won_at >= ?").get(pid, monthStart.getTime());

  const totalCampaigns = db.prepare('SELECT COUNT(*) as c FROM campaigns WHERE project_id = ?').get(pid).c;
  const activeJobs = db.prepare("SELECT COUNT(*) as c FROM broadcast_jobs WHERE project_id = ? AND status IN ('pending', 'running')").get(pid).c;

  const stageBreakdown = db.prepare(`
    SELECT s.id, s.name, s.color,
      COUNT(l.id) as count,
      COALESCE(SUM(l.ready), 0) as ready_count
    FROM stages s
    LEFT JOIN (${SCORED_LEADS_SQL} AND status = 'active') l ON l.stage_id = s.id
    WHERE s.project_id = ?
    GROUP BY s.id ORDER BY s.sort_order
  `).all(pid, pid);

  const tagBreakdown = db.prepare(`
    SELECT t.id, t.name, t.color,
      COUNT(lt.lead_id) as total,
      COALESCE(SUM(l.ready), 0) as ready_count,
      COALESCE(SUM(l.contacted), 0) as contacted_count
    FROM tags t
    LEFT JOIN lead_tags lt ON lt.tag_id = t.id
    LEFT JOIN (${SCORED_LEADS_SQL} AND status = 'active') l ON l.id = lt.lead_id
    WHERE t.project_id = ? AND t.show_in_dashboard = 1
    GROUP BY t.id ORDER BY t.name
  `).all(pid, pid);

  const recentImports = db.prepare(`
    SELECT * FROM import_logs WHERE project_id = ? ORDER BY created_at DESC LIMIT 10
  `).all(pid);

  const recentActivity = db.prepare(`
    SELECT * FROM audit_log WHERE project_id = ? ORDER BY created_at DESC LIMIT 20
  `).all(pid);

  const since = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const outreach = {
    ...db.prepare(`SELECT COUNT(DISTINCT COALESCE(job_lead_id, id)) AS sent,
      COUNT(DISTINCT CASE WHEN delivered_at IS NOT NULL THEN COALESCE(job_lead_id, id) END) AS delivered,
      COUNT(DISTINCT CASE WHEN replied_at IS NOT NULL THEN phone END) AS replied
      FROM wa_sends WHERE project_id = ? AND legacy = 0 AND sent_at > ?`).get(pid, since),
    running: db.prepare("SELECT COUNT(*) AS n FROM broadcast_jobs WHERE project_id = ? AND status IN ('running', 'pending')").get(pid).n,
    scheduled: db.prepare("SELECT COUNT(*) AS n FROM broadcast_jobs WHERE project_id = ? AND status = 'scheduled'").get(pid).n,
  };

  res.json({
    outreach,
    total, dead, invalidPhone, inCampaign,
    ready: q.ready, readyNoCampaign, waUnchecked: q.waUnchecked, notOnWhatsApp: q.notOnWhatsApp, highScore: q.highScore,
    avgScore: q.avgScore, contacted: q.contacted, replied: q.replied,
    readyPercent: total > 0 ? Math.round((q.ready / total) * 100) : 0,
    totalClients, activeClients, totalCampaigns, activeJobs,
    openDeals: openDealsRow.c, openDealValue: openDealsRow.v, wonDealsThisMonth: wonRow.c, wonValueThisMonth: wonRow.v,
    stageBreakdown,
    tagBreakdown,
    recentImports,
    recentActivity,
    metrics: [
      { key: 'total', label: 'Total Leads', type: 'stat' },
      { key: 'ready', label: 'Ready to contact', type: 'stat' },
      { key: 'readyNoCampaign', label: 'Ready, not in a campaign', type: 'stat' },
      { key: 'highScore', label: 'Score 60+', type: 'stat' },
      { key: 'avgScore', label: 'Average score', type: 'stat' },
      { key: 'waUnchecked', label: 'WhatsApp not checked', type: 'stat' },
      { key: 'contacted', label: 'Contacted', type: 'stat' },
      { key: 'replied', label: 'Replied', type: 'stat' },
      { key: 'dead', label: 'Dead Leads', type: 'stat' },
      { key: 'invalidPhone', label: 'Invalid Phone', type: 'stat' },
      { key: 'inCampaign', label: 'In Campaign', type: 'stat' },
      { key: 'totalClients', label: 'Customers', type: 'stat' },
      { key: 'activeClients', label: 'Qualified contacts', type: 'stat' },
      { key: 'openDeals', label: 'Open deals', type: 'stat' },
      { key: 'openDealValue', label: 'Open pipeline value', type: 'stat' },
      { key: 'wonDealsThisMonth', label: 'Deals won this month', type: 'stat' },
      { key: 'wonValueThisMonth', label: 'Revenue won this month', type: 'stat' },
      { key: 'totalCampaigns', label: 'Total Campaigns', type: 'stat' },
      { key: 'activeJobs', label: 'Active Broadcast Jobs', type: 'stat' },
      ...stageBreakdown.map(s => ({ key: `stage:${s.id}`, label: `Stage: ${s.name}`, type: 'stage', stageId: s.id, color: s.color })),
      ...tagBreakdown.map(t => ({ key: `tag:${t.id}`, label: `Tag: ${t.name}`, type: 'tag', tagId: t.id, color: t.color })),
    ],
  });
});

app.get('/api/import-logs', resolveProject, requirePermission('leads.import', 'dashboard.view'), (req, res) => {
  const db = getDB();
  const logs = db.prepare('SELECT * FROM import_logs WHERE project_id = ? ORDER BY created_at DESC LIMIT 50').all(req.project.id);
  res.json(logs);
});

app.get('/api/audit-log', resolveProject, requirePermission('settings.view', 'dashboard.view'), (req, res) => {
  const db = getDB();
  const { limit } = req.query;
  const logs = db.prepare('SELECT * FROM audit_log WHERE project_id = ? ORDER BY created_at DESC LIMIT ?').all(req.project.id, parseInt(limit) || 100);
  res.json(logs);
});

app.get('/api/export', resolveProject, requirePermission('settings.edit'), (req, res) => {
  res.json(exportProject(getDB(), req.project.id));
});

app.post('/api/import/backup', resolveProject, requirePermission('settings.edit'), (req, res) => {
  const db = getDB();
  const pid = req.project.id;
  if (!req.body || !Array.isArray(req.body.leads)) return res.status(400).json({ error: 'Invalid backup file' });
  let counts;
  try {
    counts = db.transaction(() => restoreProject(db, pid, req.body))();
  } catch (err) {
    return res.status(400).json({ error: 'Restore failed, nothing was changed: ' + err.message });
  }
  logAudit('restore', 'project', pid, req.project.name, counts, pid);
  res.json({ ok: true, ...counts });
});

// CSV export
app.get('/api/export/csv', resolveProject, requirePermission('leads.view'), (req, res) => {
  const db = getDB();
  const pid = req.project.id;
  const leads = db.prepare(`${SCORED_LEADS_SQL} AND status = 'active' ORDER BY created_at ASC`).all(pid);
  const header = 'Name,Phone,Phone Valid,Email,Facebook,Instagram,TikTok,Link,Location,Notes,Score,Ready,On WhatsApp,Stage,Campaigns';
  const rows = leads.map(l => {
    const campNames = db.prepare('SELECT c.name FROM campaigns c INNER JOIN campaign_leads cl ON cl.campaign_id = c.id WHERE cl.lead_id = ?').all(l.id).map(c => c.name).join('; ');
    const stage = db.prepare('SELECT name FROM stages WHERE id = ?').get(l.stage_id);
    return [
      csvEscape(l.name),
      phoneCsv(l.phone),
      l.phone_valid ? 'Yes' : 'No',
      csvEscape(l.email),
      csvEscape(l.facebook),
      csvEscape(l.instagram),
      csvEscape(l.tiktok),
      csvEscape(l.link),
      csvEscape(l.location),
      csvEscape(l.notes),
      l.score,
      l.ready ? 'Yes' : 'No',
      l.wa_status === 'yes' ? 'Yes' : l.wa_status === 'no' ? 'No' : '',
      csvEscape(stage?.name || ''),
      csvEscape(campNames),
    ].join(',');
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="pingo-export-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send('\uFEFF' + header + '\n' + rows.join('\n'));
});

function csvEscape(v) {
  if (!v) return '';
  const s = String(v);
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function phoneCsv(v) {
  if (!v) return '';
  return '="' + String(v).replace(/"/g, '""') + '"';
}

// ── Socket.IO — WhatsApp events (per-project rooms) ─────────────
// WhatsApp status (it can carry the QR code that links a phone) only goes to people allowed to see it right now:
// sockets keep their room when someone loses access, so every send re-checks against the database.
const canSeeWhatsApp = (accountId, projectId) => {
  const user = getUserById(accountId);
  return !!user && !!canAccessProject(user, projectId) && (user.role === 'admin' || ['whatsapp.view', 'whatsapp.control'].some(p => user.permissions.includes(p)));
};

async function emitToWhatsAppViewers(projectId, event, payload) {
  const room = 'project:' + projectId;
  for (const s of await io.in(room).fetchSockets()) {
    if (canSeeWhatsApp(s.data.user.id, projectId)) s.emit(event, payload);
    else s.leave(room);
  }
}
const emitWaStatus = (projectId) => emitToWhatsAppViewers(projectId, 'wa_status', { projectId, ...getStatus(projectId) });

const waStatusUnsubscribe = onStatusChange((projectId) => { emitWaStatus(projectId).catch(() => {}); });
// Only says which chat changed; message text is fetched over the API, which checks permissions
onInboxChange((projectId, chatId) => { emitToWhatsAppViewers(projectId, 'wa_inbox', { projectId, chatId }).catch(() => {}); });

// Sockets use the same session cookie as HTTP; every event re-checks project access.
io.use((socket, next) => {
  const user = getUserFromToken(parseCookies(socket.handshake.headers.cookie).lead_session);
  if (!user) return next(new Error('Not authenticated'));
  socket.data.user = user;
  next();
});

io.on('connection', (socket) => {
  // Read the account on every event: a permission removed while connected must stop working at once
  const me = () => getUserById(socket.data.user.id);
  const allowed = (projectId) => !!canAccessProject(me(), projectId);
  const canControl = () => {
    const u = me();
    return !!u && (u.role === 'admin' || u.permissions.includes('whatsapp.control'));
  };

  // Client joins a project room to receive its WA status
  socket.on('join_project', (projectId) => {
    if (!canSeeWhatsApp(socket.data.user.id, projectId)) return;
    socket.join('project:' + projectId);
    socket.emit('wa_status', { projectId, ...getStatus(projectId) });
  });

  socket.on('leave_project', (projectId) => {
    if (!projectId) return;
    socket.leave('project:' + projectId);
  });

  socket.on('wa_init', async ({ projectId } = {}) => {
    if (!allowed(projectId) || !canControl()) return;
    await initClient(projectId).catch(err => console.error('[wa] init failed:', err.message));
    await emitWaStatus(projectId);
  });

  socket.on('wa_disconnect', async ({ projectId } = {}) => {
    if (!allowed(projectId) || !canControl()) return;
    setAutoConnect(projectId, false);
    await destroyClient(projectId);
    await emitWaStatus(projectId);
  });

  socket.on('wa_logout', async ({ projectId } = {}) => {
    if (!allowed(projectId) || !canControl()) return;
    await logoutClient(projectId);
    await emitWaStatus(projectId);
  });
});

// JSON errors for API routes (async handlers must use lib/async.js wrap() to reach this)
app.use('/api', (err, req, res, next) => {
  console.error(`[api] ${req.method} ${req.originalUrl}:`, err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Internal server error' });
});

// Serve static in production
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import fs from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
// The Meeting Notes desktop app (desktop/, `npm run package:win` there), downloadable from Settings: logged-in users only
const DOWNLOADS = process.env.DOWNLOADS_DIR || join(__dirname, 'downloads');
app.get('/downloads/:file', authMiddleware, (req, res) => {
  const name = String(req.params.file);
  if (!/^Pingo-Meeting-Notes-[\w.-]+\.zip$/.test(name)) return res.status(404).end();
  const file = join(DOWNLOADS, name);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'The Meeting Notes app has not been built on this server yet' });
  res.download(file, name);
});

const publicPath = join(__dirname, '..', 'client', 'dist');
if (fs.existsSync(publicPath)) {
  app.use(express.static(publicPath));
  app.get('*', (req, res) => {
    if (!req.path.startsWith('/api')) {
      res.sendFile(join(publicPath, 'index.html'));
    }
  });
}

// Opens the database and runs migrations. A failed migration must stop the server here: the boot code below swallows
// errors, which would leave a site that looks up but fails on every request.
getDB();
resetStuckMeetings();

server.listen(PORT, HOST, () => {
  const ifaces = os.networkInterfaces();
  const addrs = [];
  Object.values(ifaces).forEach(ifs => {
    if (!ifs) return;
    ifs.forEach(iface => {
      if (iface.family === 'IPv4' && !iface.internal) addrs.push(iface.address);
    });
  });
  console.log(`\n  Pingo server running on:\n`);
  console.log(`    Local:   http://localhost:${PORT}`);
  if (HOST === '0.0.0.0') {
    addrs.forEach(ip => console.log(`    Network: http://${ip}:${PORT}`));
  } else {
    console.log(`    Host:    http://${HOST}:${PORT}`);
  }
  if (!addrs.length && HOST === '0.0.0.0') {
    console.log(`    Network: (use your machine's LAN IP)`);
  }
  console.log('');

  // Migrate legacy flat baileys_auth into Default project's dir
  try {
    const db = getDB();
    const def = db.prepare('SELECT id FROM projects ORDER BY created_at ASC LIMIT 1').get();
    if (def) {
      migrateLegacyAuth(def.id);
      adoptLegacyJobs(def.id);
    }
  } catch {}

  // Resume any pending broadcast jobs (per project, lazily)
  setTimeout(() => {
    // Reconnect first: scheduled broadcasts would otherwise wait for someone to press Connect after a reboot
    try {
      for (const projectId of autoConnectProjects()) {
        if (hasSession(projectId)) initClient(projectId).catch(err => console.error(`[wa:${projectId}] Reconnect failed: ${err.message}`));
      }
    } catch (err) { console.error('[wa] Auto-connect failed:', err.message); }
    try { resumeAllProjectJobs(); } catch {}
    resumePendingJobs().catch(() => {});
  }, 3000);

  // Background job queue (reminders, email, sequences…). WORKER=off disables it, e.g. for a second instance.
  if (process.env.WORKER !== 'off') { startWorker(); startSequences(); startTaskReminders(); startScheduledFollowups(); }

  // WhatsApp clients are now lazy-initialized per project (no global boot init)
  console.log('  WhatsApp: clients initialize per-project on demand.\n');
});
