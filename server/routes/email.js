// Settings → Email: the workspace's SMTP server. The password is write-only.
import { Router } from 'express';
import { wrap } from '../lib/async.js';
import { requirePermission } from './auth.js';
import { logAudit } from '../db.js';
import { publicEmailConfig, saveEmailConfig, verifyEmail, EmailError } from '../lib/email.js';

const router = Router();

router.get('/settings', requirePermission('settings.edit'), (req, res) => res.json(publicEmailConfig(req.project.id)));

router.put('/settings', requirePermission('settings.edit'), (req, res) => {
  try {
    const out = saveEmailConfig(req.project.id, req.body || {});
    logAudit('email_settings', 'settings', null, 'email', { host: out.host, from: out.from }, req.project.id);
    res.json(out);
  } catch (err) {
    if (err instanceof EmailError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
});

router.post('/test', requirePermission('settings.edit'), wrap(async (req, res) => {
  try { res.json(await verifyEmail(req.project.id)); } catch (err) {
    if (err instanceof EmailError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
}));

export default router;
