// Workspace AI configuration, chat and drafting.
import { Router } from 'express';
import multer from 'multer';
import { hasPermission, requirePermission } from './auth.js';
import { wrap } from '../lib/async.js';
import { logAudit } from '../db.js';
import { ownedIds, isOwned } from '../lib/scope.js';
import { getAiConfig, publicAiConfig, saveAiConfig, discoverAiModels, chatWithAi, aiText, featureOn, AiError } from '../lib/ai.js';
import { beginChatGpt, finishChatGpt, disconnectChatGpt, ChatGptError } from '../lib/chatgptAuth.js';
import { assistantHistory, confirmAssistantMeeting, sendAssistantMessage } from '../lib/aiChatHistory.js';
import { suggestReply, writeMessages, scoreFit, dailyBrief, classifyChat, LABELS } from '../lib/aiFeatures.js';

const router = Router();
const audioUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 1, fields: 0 } }).single('audio');

function fail(res, err) {
  if (err instanceof AiError || err instanceof ChatGptError) return res.status(err.status).json({ error: err.message });
  return res.status(500).json({ error: 'AI request failed' });
}
const needFeature = (req, res, feature) => {
  if (featureOn(req.project.id, feature)) return true;
  res.status(409).json({ error: 'This AI feature is off or AI is not set up. See Settings → AI.' });
  return false;
};

router.get('/settings', requirePermission('settings.edit'), (req, res) => res.json(publicAiConfig(req.project.id)));

router.put('/settings', requirePermission('settings.edit'), (req, res) => {
  try {
    const body = req.body || {};
    if (body.features?.auto_reply !== undefined) {
      if (typeof body.features.auto_reply !== 'boolean') return res.status(400).json({ error: 'Automatic replies must be on or off.' });
      if (body.features.auto_reply !== getAiConfig(req.project.id).features.auto_reply && !hasPermission(req.user, 'campaigns.send')) {
        return res.status(403).json({ error: 'WhatsApp sending permission is required to change automatic replies.' });
      }
    }
    if (body.stage_map) {
      for (const [label, stageId] of Object.entries(body.stage_map)) {
        if (!LABELS.includes(label) || (stageId && !isOwned('stages', req.project.id, stageId))) return res.status(400).json({ error: 'Invalid stage mapping' });
        if (!stageId) delete body.stage_map[label];
      }
    }
    const out = saveAiConfig(req.project.id, body);
    logAudit('edit', 'settings', 'ai', 'AI settings', { provider: out.provider, model: out.model, key_changed: !!body.api_key || !!body.clear_key, auto_reply: out.features.auto_reply }, req.project.id);
    res.json(out);
  } catch (err) { fail(res, err); }
});

router.post('/chatgpt/connect', requirePermission('settings.edit'), (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json({ url: beginChatGpt(req) });
  } catch (err) { fail(res, err); }
});

router.delete('/chatgpt/connect', requirePermission('settings.edit'), wrap(async (req, res) => {
  try {
    const revoked = await disconnectChatGpt(req.project.id);
    logAudit('edit', 'settings', 'ai', 'ChatGPT disconnected', { revoked }, req.project.id);
    res.json({ revoked });
  } catch (err) { fail(res, err); }
}));

// Browsers return directly from OpenAI. The single-use state carries the workspace
// and is bound to the authenticated browser session that started the connection.
export const chatGptCallback = [requirePermission('settings.edit'), wrap(async (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const result = await finishChatGpt(req);
  if (!result) return res.status(400).send('This ChatGPT connection request expired or was opened in a different browser session.');
  if (result.status === 'connected') {
    saveAiConfig(result.projectId, { provider: 'chatgpt', base_url: '' });
    logAudit('edit', 'settings', 'ai', 'ChatGPT connected', {}, result.projectId);
  }
  res.redirect(303, `/p/${encodeURIComponent(result.projectId)}/settings?tab=ai&chatgpt=${result.status}`);
})];

router.post('/models', requirePermission('settings.edit'), wrap(async (req, res) => {
  try { res.json(await discoverAiModels(req.project.id, req.body || {})); } catch (err) { fail(res, err); }
}));

router.post('/chat', requirePermission('settings.edit'), wrap(async (req, res) => {
  try { res.json({ text: await chatWithAi(req.project.id, req.body?.messages) }); } catch (err) { fail(res, err); }
}));

router.get('/chat/history', requirePermission('settings.edit'), (req, res) => {
  res.set('Cache-Control', 'no-store').json(assistantHistory(req.project.id, req.user.id));
});

router.post('/chat/history', requirePermission('settings.edit'), wrap(async (req, res) => {
  try { res.json(await sendAssistantMessage(req.project.id, req.user, req.body)); } catch (err) { fail(res, err); }
}));

router.post('/chat/confirm-meeting', requirePermission('settings.edit'), (req, res) => {
  try { res.json(confirmAssistantMeeting(req.project.id, req.user, req.body)); } catch (err) { fail(res, err); }
});

router.post('/chat/transcribe', requirePermission('settings.edit'), (req, res) => {
  audioUpload(req, res, async error => {
    if (error || !req.file || req.file.mimetype !== 'audio/wav') return res.status(400).json({ error: 'Record a short voice message and try again.' });
    try {
      const { transcribeLocal } = await import('../lib/localSpeech.js');
      const text = await transcribeLocal(req.file.buffer, String(req.body?.language || 'en'));
      res.json({ text });
    } catch (err) { fail(res, err); }
  });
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
