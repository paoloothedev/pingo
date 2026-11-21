// Built-in AI (lib/ai.js, lib/aiFeatures.js). Mounted at /api/ai. Nothing here sends a WhatsApp message.
import { Router } from 'express';
import { requirePermission } from './auth.js';
import { wrap } from '../lib/async.js';
import { logAudit } from '../db.js';
import { ownedIds, isOwned } from '../lib/scope.js';
import { publicAiConfig, saveAiConfig, aiText, featureOn, AiError } from '../lib/ai.js';
import { suggestReply, writeMessages, scoreFit, dailyBrief, classifyChat, LABELS } from '../lib/aiFeatures.js';

const router = Router();

const fail = (res, err) => res.status(err instanceof AiError ? err.status : 500).json({ error: err.message || 'AI request failed' });
const needFeature = (req, res, feature) => {
  if (featureOn(req.project.id, feature)) return true;
  res.status(409).json({ error: 'This AI feature is off or AI is not set up. See Settings → AI.' });
  return false;
};

router.get('/settings', requirePermission('settings.edit'), (req, res) => res.json(publicAiConfig(req.project.id)));

router.put('/settings', requirePermission('settings.edit'), (req, res) => {
  try {
    const body = req.body || {};
    if (body.stage_map) {
      for (const [label, stageId] of Object.entries(body.stage_map)) {
        if (!LABELS.includes(label) || (stageId && !isOwned('stages', req.project.id, stageId))) return res.status(400).json({ error: 'Invalid stage mapping' });
        if (!stageId) delete body.stage_map[label];
      }
    }
    const out = saveAiConfig(req.project.id, body);
    logAudit('edit', 'settings', 'ai', 'AI settings', { provider: out.provider, model: out.model, key_changed: !!body.api_key || !!body.clear_key }, req.project.id);
    res.json(out);
  } catch (err) { fail(res, err); }
});

// A tiny request to check the key and model work.
router.post('/test', requirePermission('settings.edit'), wrap(async (req, res) => {
  try {
    const text = await aiText(req.project.id, { system: 'Answer with one word.', prompt: 'Say OK.', maxTokens: 200, effort: 'low' });
    res.json({ ok: true, reply: text.slice(0, 100) });
  } catch (err) { fail(res, err); }
}));

router.get('/brief', requirePermission('dashboard.view', 'leads.view'), wrap(async (req, res) => {
  try { res.json(await dailyBrief(req.project.id, req.user.id, { refresh: req.query.refresh === '1' })); } catch (err) { fail(res, err); }
}));

router.post('/suggest-reply', requirePermission('whatsapp.view'), wrap(async (req, res) => {
  if (!needFeature(req, res, 'suggest_replies')) return;
  if (!isOwned('wa_inbox_chats', req.project.id, req.body?.chat_id)) return res.status(404).json({ error: 'Conversation not found' });
  try { res.json({ text: await suggestReply(req.project.id, req.body.chat_id, req.body?.instructions || '') }); } catch (err) { fail(res, err); }
}));

// Re-read one conversation now (the label normally updates a minute after each reply).
router.post('/classify', requirePermission('whatsapp.view'), wrap(async (req, res) => {
  if (!needFeature(req, res, 'classify_replies')) return;
  if (!isOwned('wa_inbox_chats', req.project.id, req.body?.chat_id)) return res.status(404).json({ error: 'Conversation not found' });
  try { res.json({ result: await classifyChat(req.project.id, req.body.chat_id) }); } catch (err) { fail(res, err); }
}));

router.post('/write-messages', requirePermission('leads.edit'), wrap(async (req, res) => {
  if (!needFeature(req, res, 'write_messages')) return;
  const ids = ownedIds('leads', req.project.id, req.body?.lead_ids).slice(0, 20);
  if (!ids.length) return res.status(400).json({ error: 'No contacts' });
  try { res.json(await writeMessages(req.project.id, ids, { instructions: req.body?.instructions || '', overwrite: !!req.body?.overwrite })); } catch (err) { fail(res, err); }
}));

router.post('/fit-score', requirePermission('leads.edit'), wrap(async (req, res) => {
  if (!needFeature(req, res, 'fit_score')) return;
  const ids = ownedIds('leads', req.project.id, req.body?.lead_ids).slice(0, 50);
  if (!ids.length) return res.status(400).json({ error: 'No contacts' });
  try { res.json(await scoreFit(req.project.id, ids)); } catch (err) { fail(res, err); }
}));

export default router;
