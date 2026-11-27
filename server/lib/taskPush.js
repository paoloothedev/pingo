import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as webPush from 'web-push';
import { DB_PATH, getDB } from '../db.js';
import { getUserById, hasPermission } from '../routes/auth.js';
import { canAccessProject } from '../middleware/project.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const file = path.resolve(process.env.PUSH_VAPID_FILE || path.join(path.dirname(DB_PATH), '.pingo-push-keys.json'));
let keys;
let timer;
let scanning = false;

function vapidKeys() {
  if (keys) return keys;
  try { keys = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) {
    if (err.code !== 'ENOENT') throw err;
    const next = webPush.generateVAPIDKeys();
    const staged = `${file}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(staged, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
    try {
      fs.linkSync(staged, file);
      keys = next;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      keys = JSON.parse(fs.readFileSync(file, 'utf8'));
    } finally {
      fs.unlinkSync(staged);
    }
  }
  return keys;
}

export function pushPublicKey() { return vapidKeys().publicKey; }
export const endpointHash = endpoint => crypto.createHash('sha256').update(endpoint).digest('hex');

const providers = ['push.apple.com', 'push.services.mozilla.com', 'notify.windows.com'];
export function validTaskPushSubscription(value) {
  if (typeof value?.endpoint !== 'string' || value.endpoint.length > 2048) return false;
  let url;
  try { url = new URL(value.endpoint); } catch { return false; }
  const host = url.hostname;
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.pathname === '/' ||
      !(host === 'fcm.googleapis.com' || providers.some(domain => host === domain || host.endsWith('.' + domain)))) return false;
  const { p256dh, auth } = value.keys || {};
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(auth)) return false;
  const publicKey = Buffer.from(p256dh, 'base64url');
  try { return crypto.ECDH.convertKey(publicKey, 'prime256v1').length === 65 && publicKey[0] === 4; }
  catch { return false; }
}

export function registerTaskPush(projectId, accountId, { endpoint, keys: { p256dh, auth } }) {
  const db = getDB();
  return db.transaction(() => {
    db.prepare('DELETE FROM task_push_devices WHERE project_id = ? AND endpoint = ? AND account_id != ?').run(projectId, endpoint, accountId);
    db.prepare(`INSERT INTO task_push_devices (id, project_id, account_id, endpoint, public_key, auth_secret, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, endpoint) DO UPDATE SET public_key = excluded.public_key, auth_secret = excluded.auth_secret`)
      .run(crypto.randomUUID(), projectId, accountId, endpoint, p256dh, auth, Date.now());
    return db.prepare('SELECT id FROM task_push_devices WHERE project_id = ? AND account_id = ? AND endpoint = ?').get(projectId, accountId, endpoint).id;
  })();
}

const push = (subscription, payload) => {
  const { publicKey, privateKey } = vapidKeys();
  return webPush.sendNotification(subscription, JSON.stringify(payload), {
    TTL: 3600, timeout: 8000, urgency: 'normal',
    vapidDetails: { subject: process.env.PUSH_VAPID_SUBJECT || 'https://github.com/paoloothedev/pingo', publicKey, privateKey },
  });
};

export async function sendDueTaskReminders({ now = Date.now(), send = push } = {}) {
  const db = getDB();
  const candidates = db.prepare(`
    SELECT d.*, t.id AS task_id, t.due_at
    FROM task_push_devices d
    JOIN tasks t ON t.project_id = d.project_id AND COALESCE(t.assignee_id, t.created_by) = d.account_id
    LEFT JOIN task_push_deliveries x ON x.project_id = d.project_id AND x.device_id = d.id
      AND x.task_id = t.id AND x.due_at = t.due_at
    WHERE t.done_at IS NULL AND t.due_at > ? AND t.due_at <= ? AND t.due_at >= d.created_at
      AND x.sent_at IS NULL AND (x.attempted_at IS NULL OR x.attempted_at <= ?)
    ORDER BY t.due_at, d.id LIMIT 24
  `).all(now - DAY, now, now - 5 * MINUTE);
  await Promise.all(candidates.map(async d => {
    const user = getUserById(d.account_id);
    if (user?.must_change_password || !canAccessProject(user, d.project_id) ||
        !(hasPermission(user, 'leads.view') || hasPermission(user, 'deals.view'))) {
      db.prepare('DELETE FROM task_push_devices WHERE project_id = ? AND id = ?').run(d.project_id, d.id);
      return;
    }
    const claim = db.prepare(`INSERT INTO task_push_deliveries (id, project_id, device_id, task_id, due_at, attempted_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(device_id, task_id, due_at) DO UPDATE SET attempted_at = excluded.attempted_at
      WHERE project_id = excluded.project_id AND sent_at IS NULL AND attempted_at <= ?
    `).run(crypto.randomUUID(), d.project_id, d.id, d.task_id, d.due_at, now, now - 5 * MINUTE);
    if (!claim.changes) return;
    try {
      await send({ endpoint: d.endpoint, keys: { p256dh: d.public_key, auth: d.auth_secret } }, {
        url: `/p/${encodeURIComponent(d.project_id)}/tasks`,
        tag: `task:${d.task_id}:${d.due_at}`,
      });
      db.prepare('UPDATE task_push_deliveries SET sent_at = ? WHERE project_id = ? AND device_id = ? AND task_id = ? AND due_at = ?')
        .run(now, d.project_id, d.id, d.task_id, d.due_at);
    } catch (error) {
      if (error.statusCode === 404 || error.statusCode === 410) {
        db.prepare('DELETE FROM task_push_devices WHERE project_id = ? AND id = ?').run(d.project_id, d.id);
      }
    }
  }));
  // Closed or rescheduled tasks may never be picked up again. Old receipts cannot match a due reminder.
  db.prepare('DELETE FROM task_push_deliveries WHERE due_at <= ?').run(now - 7 * DAY);
}

export async function notifyCampaignReady(projectId, accountId, campaignId) {
  const user = getUserById(accountId);
  if (!canAccessProject(user, projectId) || !hasPermission(user, 'campaigns.view')) return;
  const db = getDB();
  if (!db.prepare('SELECT 1 FROM campaigns WHERE project_id = ? AND id = ?').get(projectId, campaignId)) return;
  const devices = db.prepare('SELECT * FROM task_push_devices WHERE project_id = ? AND account_id = ?')
    .all(projectId, accountId);
  await Promise.allSettled(devices.map(async device => {
    try {
      await push({ endpoint: device.endpoint, keys: { p256dh: device.public_key, auth: device.auth_secret } }, {
        kind: 'campaign', url: `/p/${encodeURIComponent(projectId)}/campaigns`,
        tag: `campaign:${campaignId}`,
      });
    } catch (error) {
      if (error.statusCode === 404 || error.statusCode === 410) {
        db.prepare('DELETE FROM task_push_devices WHERE project_id = ? AND id = ?').run(projectId, device.id);
      }
    }
  }));
}

export function startTaskReminders() {
  if (timer) return;
  const tick = async () => {
    if (scanning) return;
    scanning = true;
    try { await sendDueTaskReminders(); }
    catch { console.error('[task-push] Could not check due reminders'); }
    finally { scanning = false; }
  };
  timer = setInterval(tick, MINUTE);
  timer.unref();
  tick();
}

export function stopTaskReminders() {
  clearInterval(timer);
  timer = null;
}
