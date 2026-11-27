import { Router } from 'express';
import { requirePermission } from './auth.js';
import { wrap } from '../lib/async.js';
import { getDB } from '../db.js';
import { isOwned } from '../lib/scope.js';
import {
  campaignPrepPermissions, startCampaignRun, listCampaignRuns, campaignRun, reviewCampaignLead,
} from '../lib/campaignPrep.js';

const router = Router();
const read = requirePermission('campaigns.view');
const write = campaignPrepPermissions.map(permission => requirePermission(permission));
const respondError = (res, error) => error?.status >= 400 && error.status < 600
  ? res.status(error.status).json({ error: error.message })
  : res.status(500).json({ error: 'Campaign preparation request failed.' });

router.get('/', read, (req, res) => res.json(listCampaignRuns(req.project.id)));

router.post('/', ...write, wrap(async (req, res) => {
  try { res.status(202).json(await startCampaignRun(req.project.id, req.user, req.body)); }
  catch (error) { respondError(res, error); }
}));

router.get('/:runId', read, (req, res) => {
  const run = campaignRun(req.project.id, req.params.runId);
  if (!run) return res.status(404).json({ error: 'Campaign preparation not found.' });
  res.json(run);
});

router.get('/:runId/leads/:id/screenshot', read, (req, res) => {
  const row = getDB().prepare('SELECT screenshot FROM campaign_run_leads WHERE project_id = ? AND run_id = ? AND id = ?')
    .get(req.project.id, req.params.runId, req.params.id);
  if (!row?.screenshot) return res.status(404).json({ error: 'Website preview unavailable.' });
  res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.type('jpeg').send(Buffer.from(row.screenshot, 'base64'));
});

router.patch('/:runId/leads/:id', ...write, (req, res) => {
  const { runId, id } = req.params;
  const projectId = req.project.id;
  if (!isOwned('campaign_runs', projectId, runId) || !isOwned('campaign_run_leads', projectId, id)) {
    return res.status(404).json({ error: 'Campaign lead not found.' });
  }
  try { res.json(reviewCampaignLead(projectId, runId, id, req.body, req.user.id)); }
  catch (error) { respondError(res, error); }
});

export default router;
