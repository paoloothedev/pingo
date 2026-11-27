const API = '/api';

// Current project id — set by ProjectShell when inside /p/:projectId/*
let currentProjectId = null;
export function setCurrentProjectId(id) { currentProjectId = id || null; }
export function getCurrentProjectId() { return currentProjectId; }

function projectHeaders(extra = {}) {
  const h = { ...extra };
  if (currentProjectId) h['X-Project-Id'] = currentProjectId;
  return h;
}

async function request(path, options = {}) {
  const res = await fetch(API + path, {
    credentials: 'include',
    headers: projectHeaders({ 'Content-Type': 'application/json', ...options.headers }),
    ...options,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || 'Request failed');
  }
  return res.json();
}

// Change an account's password (your own, or one you manage). Also clears the "must change the default password" lock.
export function changePassword(accountId, password) {
  return request(`/accounts/${encodeURIComponent(accountId)}/change-password`, { method: 'POST', body: JSON.stringify({ password }) });
}

// ── Projects (no project header required) ───────────────────────
export function getProjects() {
  return request('/projects');
}
export function createProject(data) {
  return request('/projects', { method: 'POST', body: JSON.stringify(data) });
}
export function updateProject(id, data) {
  return request('/projects/' + id, { method: 'PUT', body: JSON.stringify(data) });
}
export function deleteProject(id) {
  return request('/projects/' + id, { method: 'DELETE' });
}

// ── Stats ───────────────────────────────────────────────────────
export function getStats() {
  return request('/stats');
}

// ── Leads ───────────────────────────────────────────────────────
export function getLeads(params = {}) {
  const qs = new URLSearchParams(params).toString();
  return request('/leads' + (qs ? '?' + qs : ''));
}

export function getLead(id) {
  return request('/leads/' + id);
}

export function createLead(data) {
  return request('/leads', { method: 'POST', body: JSON.stringify(data) });
}

export function updateLead(id, data) {
  return request('/leads/' + id, { method: 'PUT', body: JSON.stringify(data) });
}

export function deleteLead(id) {
  return request('/leads/' + id, { method: 'DELETE' });
}

// Look up which numbers are on WhatsApp (sends nothing). No ids = up to 200 unchecked contacts.
export function checkWhatsApp(ids) {
  return request('/contacts/check-whatsapp', { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) })
}

export function bulkAction(ids, action, stageId, tagId, value) {
  return request('/leads/bulk', { method: 'POST', body: JSON.stringify({ ids, action, stageId, tagId, value }) });
}

export function importPreview(file) {
  const formData = new FormData();
  formData.append('file', file);
  const headers = {};
  if (currentProjectId) headers['X-Project-Id'] = currentProjectId;
  return fetch(API + '/leads/import/preview', { method: 'POST', body: formData, credentials: 'include', headers }).then(r => r.json());
}

export function importConfirm(rows, skipDupes, updateMode, checkWhatsApp, filename) {
  return request('/leads/import/confirm', { method: 'POST', body: JSON.stringify({ rows, skipDupes, updateMode, checkWhatsApp, filename }) });
}

// ── Stages ──────────────────────────────────────────────────────
export function getStages() {
  return request('/stages');
}
export function createStage(data) {
  return request('/stages', { method: 'POST', body: JSON.stringify(data) });
}
export function updateStage(id, data) {
  return request('/stages/' + id, { method: 'PUT', body: JSON.stringify(data) });
}
export function deleteStage(id) {
  return request('/stages/' + id, { method: 'DELETE' });
}
export function reorderStages(orderedIds) {
  return request('/stages/reorder', { method: 'POST', body: JSON.stringify({ orderedIds }) });
}

// ── First-run setup ─────────────────────────────────────────────
export function getSetupStatus() {
  return request('/setup/status');
}
export function completeSetup(data) {
  return request('/setup', { method: 'POST', body: JSON.stringify(data) });
}

// ── Campaigns ───────────────────────────────────────────────────
export const getCampaignWeeklyReport = () => request('/reports/campaign-weekly');
export const getCampaignPreparations = () => request('/campaign-prep');
export const getCampaignPreparation = id => request('/campaign-prep/' + encodeURIComponent(id));
export const startCampaignPreparation = data => request('/campaign-prep', { method: 'POST', body: JSON.stringify(data) });
export const reviewCampaignPreparation = (runId, id, data) => request(
  `/campaign-prep/${encodeURIComponent(runId)}/leads/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(data) },
);
export const campaignReviewImage = (runId, id) =>
  `/api/campaign-prep/${encodeURIComponent(runId)}/leads/${encodeURIComponent(id)}/screenshot?project=${encodeURIComponent(getCurrentProjectId())}`;

export function getCampaigns() {
  return request('/campaigns');
}
export function getCampaign(id) {
  return request('/campaigns/' + id);
}
export function updateCampaign(id, data) {
  return request('/campaigns/' + id, { method: 'PUT', body: JSON.stringify(data) });
}
export function createCampaign(data) {
  return request('/campaigns', { method: 'POST', body: JSON.stringify(data) });
}
export function deleteCampaign(id) {
  return request('/campaigns/' + id, { method: 'DELETE' });
}
export function addFilteredToCampaign(id, filters) {
  return request('/campaigns/' + id + '/leads', { method: 'POST', body: JSON.stringify(filters) });
}
export function getCategories() {
  return request('/contacts/categories');
}
export function getTagCleanup() {
  return request('/tags/cleanup');
}
export function runTagCleanup(options) {
  return request('/tags/cleanup', { method: 'POST', body: JSON.stringify(options) });
}
export function mergeTag(id, into) {
  return request('/tags/' + id + '/merge', { method: 'POST', body: JSON.stringify({ into }) });
}
export function removeLeadFromCampaign(id, leadId) {
  return request('/campaigns/' + id + '/leads/' + leadId, { method: 'DELETE' });
}
export function addLeadsToCampaign(id, leadIds, count, force) {
  const body = leadIds ? { leadIds, force } : { count, force };
  return request('/campaigns/' + id + '/leads', { method: 'POST', body: JSON.stringify(body) });
}

// ── Export / Import backup ──────────────────────────────────────
export function exportBackup() {
  return request('/export');
}
export function exportCSV() {
  const q = currentProjectId ? '?project=' + encodeURIComponent(currentProjectId) : '';
  window.open('/api/export/csv' + q, '_blank');
}
export function importBackup(data) {
  return request('/import/backup', { method: 'POST', body: JSON.stringify(data) });
}

// ── Tags ────────────────────────────────────────────────────────
export function getTags() {
  return request('/tags');
}
export function createTag(data) {
  return request('/tags', { method: 'POST', body: JSON.stringify(data) });
}
export function updateTag(id, data) {
  return request('/tags/' + id, { method: 'PUT', body: JSON.stringify(data) });
}
export function deleteTag(id) {
  return request('/tags/' + id, { method: 'DELETE' });
}

// ── Broadcast jobs ──────────────────────────────────────────────
export function createJob(data) {
  return request('/jobs', { method: 'POST', body: JSON.stringify(data) });
}
export function getJobs(campaignId) {
  return request('/jobs' + (campaignId ? '?campaign=' + encodeURIComponent(campaignId) : ''));
}
export function getDailyStatus() {
  return request('/jobs/daily-status');
}
export function estimateJob(data) {
  return request('/jobs/estimate', { method: 'POST', body: JSON.stringify(data) });
}
export function rescheduleJob(id, scheduledAt) {
  return request('/jobs/' + id + '/schedule', { method: 'PUT', body: JSON.stringify({ scheduledAt }) });
}

// ── WhatsApp inbox ──────────────────────────────────────────────
export function getChats(params = {}) {
  return request('/inbox/chats?' + new URLSearchParams(params).toString());
}
export function getChat(id) {
  return request('/inbox/chats/' + id);
}
export function getChatMessages(id, params = {}) {
  return request('/inbox/chats/' + id + '/messages?' + new URLSearchParams(params).toString());
}
export function getInboxUnread() {
  return request('/inbox/unread');
}
export function openChat(data) {
  return request('/inbox/chats', { method: 'POST', body: JSON.stringify(data) });
}
export function markChatRead(id, takeOver = false) {
  return request('/inbox/chats/' + id + '/read', { method: 'POST', body: JSON.stringify({ take_over: takeOver }) });
}
export function sendChatMessage(id, text) {
  return request('/inbox/chats/' + id + '/messages', { method: 'POST', body: JSON.stringify({ text }) });
}
export function updateChat(id, data) {
  return request('/inbox/chats/' + id, { method: 'PATCH', body: JSON.stringify(data) });
}
export function createContactFromChat(id, name) {
  return request('/inbox/chats/' + id + '/contact', { method: 'POST', body: JSON.stringify({ name }) });
}
export async function getChatMedia(messageId) {
  const res = await fetch(API + '/inbox/media/' + messageId, { credentials: 'include', headers: projectHeaders() });
  if (!res.ok) throw new Error('File not available');
  return res.blob();
}

// ── WhatsApp safety (anti-ban limits + number health) ───────────
export function getWaHealth() {
  return request('/jobs/health');
}
export function getWaLimits() {
  return request('/jobs/limits');
}
export function saveWaLimits(limits) {
  return request('/jobs/limits', { method: 'PUT', body: JSON.stringify({ limits }) });
}
export function setWarmupDays(daysAgo) {
  return request('/jobs/health/warmup', { method: 'PUT', body: JSON.stringify({ days_ago: daysAgo }) });
}
export function getWaNumbers() {
  return request('/jobs/numbers');
}
// Restriction mode and automatic pauses (Settings → WhatsApp)
export function markWaRestricted(reason) {
  return request('/jobs/health/restricted', { method: 'POST', body: JSON.stringify({ reason }) });
}
export function clearWaRestriction() {
  return request('/jobs/health/clear-restriction', { method: 'POST', body: '{}' });
}
export function resumeWaOutreach() {
  return request('/jobs/health/resume', { method: 'POST', body: '{}' });
}

export function dismissWaAlert() {
  return request('/jobs/health/dismiss-alert', { method: 'POST' });
}
export function getJob(id) {
  return request('/jobs/' + id);
}
export function pauseJob(id) {
  return request('/jobs/' + id + '/pause', { method: 'POST' });
}
export function resumeJob(id) {
  return request('/jobs/' + id + '/resume', { method: 'POST' });
}
export function stopJob(id) {
  return request('/jobs/' + id + '/stop', { method: 'POST' });
}
export function deleteJob(id) {
  return request('/jobs/' + id, { method: 'DELETE' });
}

// ── Message templates ───────────────────────────────────────────
export function getTemplates() {
  return request('/templates');
}
export function createTemplate(data) {
  return request('/templates', { method: 'POST', body: JSON.stringify(data) });
}
export function updateTemplate(id, data) {
  return request('/templates/' + id, { method: 'PUT', body: JSON.stringify(data) });
}
export function deleteTemplate(id) {
  return request('/templates/' + id, { method: 'DELETE' });
}

// ── Logs ────────────────────────────────────────────────────────
export function getImportLogs() {
  return request('/import-logs');
}

// ── Settings ────────────────────────────────────────────────────
export function getSettings() {
  return request('/settings');
}
export function saveSetting(key, value) {
  return request('/settings', { method: 'PUT', body: JSON.stringify({ key, value }) });
}

// ── Google Maps Scraper ─────────────────────────────────────────
export function scrapeGmaps(data) {
  return request('/gmaps/scrape', { method: 'POST', body: JSON.stringify(data) });
}
export function getGmapsJobs() {
  return request('/gmaps/jobs');
}
export function getGmapsJob(id) {
  return request('/gmaps/jobs/' + id);
}
export function deleteGmapsJob(id) {
  return request('/gmaps/jobs/' + id, { method: 'DELETE' });
}
export function importGmapsJob(id, options = {}) {
  return request('/gmaps/jobs/' + id + '/import', { method: 'POST', body: JSON.stringify(options) });
}
export async function downloadGmapsCSV(id) {
  const headers = {};
  if (currentProjectId) headers['X-Project-Id'] = currentProjectId;
  const res = await fetch(`/api/gmaps/jobs/${id}/download`, { credentials: 'include', headers });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Download failed' }));
    throw new Error(err.error || 'Download failed');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = res.headers.get('content-disposition')?.match(/filename="(.+)"/)?.[1] || 'gmaps-results.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ── Contacts (same records as leads) ───────────────────────────
export function getContacts(params = {}) {
  const qs = new URLSearchParams(params).toString();
  return request('/contacts' + (qs ? '?' + qs : ''));
}
export function getContact(id) {
  return request('/contacts/' + id);
}

// ── Workspace members (owner pickers) ──────────────────────────
export function getProjectMembers(projectId = currentProjectId) {
  return request('/projects/' + projectId + '/members');
}

// ── Companies ───────────────────────────────────────────────────
export function getCompanies(params = {}) {
  const qs = new URLSearchParams(params).toString();
  return request('/companies' + (qs ? '?' + qs : ''));
}
export function getCompany(id) {
  return request('/companies/' + id);
}
export function createCompany(data) {
  return request('/companies', { method: 'POST', body: JSON.stringify(data) });
}
export function updateCompany(id, data) {
  return request('/companies/' + id, { method: 'PUT', body: JSON.stringify(data) });
}
export function deleteCompany(id) {
  return request('/companies/' + id, { method: 'DELETE' });
}
export function linkCompanyContacts(id, contactIds) {
  return request('/companies/' + id + '/contacts', { method: 'POST', body: JSON.stringify({ contactIds }) });
}

// ── Pipelines ───────────────────────────────────────────────────
export function getPipelines() {
  return request('/pipelines');
}
export function createPipeline(data) {
  return request('/pipelines', { method: 'POST', body: JSON.stringify(data) });
}
export function updatePipeline(id, data) {
  return request('/pipelines/' + id, { method: 'PUT', body: JSON.stringify(data) });
}
export function deletePipeline(id) {
  return request('/pipelines/' + id, { method: 'DELETE' });
}
export function createPipelineStage(pipelineId, data) {
  return request('/pipelines/' + pipelineId + '/stages', { method: 'POST', body: JSON.stringify(data) });
}
export function updatePipelineStage(stageId, data) {
  return request('/pipelines/stages/' + stageId, { method: 'PUT', body: JSON.stringify(data) });
}
export function deletePipelineStage(stageId, moveTo) {
  return request('/pipelines/stages/' + stageId + (moveTo ? '?moveTo=' + encodeURIComponent(moveTo) : ''), { method: 'DELETE' });
}
export function reorderPipelineStages(pipelineId, orderedIds) {
  return request('/pipelines/' + pipelineId + '/stages/reorder', { method: 'POST', body: JSON.stringify({ orderedIds }) });
}

// ── Deals ───────────────────────────────────────────────────────
export function getDealsBoard(params = {}) {
  const qs = new URLSearchParams(params).toString();
  return request('/deals/board' + (qs ? '?' + qs : ''));
}
export function getDeal(id) {
  return request('/deals/' + id);
}
export function createDeal(data) {
  return request('/deals', { method: 'POST', body: JSON.stringify(data) });
}
export function updateDeal(id, data) {
  return request('/deals/' + id, { method: 'PUT', body: JSON.stringify(data) });
}
export function moveDeal(id, stageId, lostReason) {
  return request('/deals/' + id + '/move', { method: 'POST', body: JSON.stringify({ stage_id: stageId, lost_reason: lostReason }) });
}
export function deleteDeal(id) {
  return request('/deals/' + id, { method: 'DELETE' });
}

// ── Custom fields ───────────────────────────────────────────────
export function getCustomFields(entity) {
  return request('/custom-fields' + (entity ? '?entity=' + entity : ''));
}
export function createCustomField(data) {
  return request('/custom-fields', { method: 'POST', body: JSON.stringify(data) });
}
export function updateCustomField(id, data) {
  return request('/custom-fields/' + id, { method: 'PUT', body: JSON.stringify(data) });
}
export function deleteCustomField(id) {
  return request('/custom-fields/' + id, { method: 'DELETE' });
}

// ── Search & saved views ────────────────────────────────────────
export function globalSearch(q) {
  return request('/search?q=' + encodeURIComponent(q));
}
export function getViews(entity) {
  return request('/views' + (entity ? '?entity=' + entity : ''));
}
export function createView(data) {
  return request('/views', { method: 'POST', body: JSON.stringify(data) });
}
export function deleteView(id) {
  return request('/views/' + id, { method: 'DELETE' });
}

// ── Duplicates ──────────────────────────────────────────────────
export function getDuplicates() {
  return request('/contacts/duplicates');
}
export function mergeContacts(primaryId, duplicateIds) {
  return request('/contacts/merge', { method: 'POST', body: JSON.stringify({ primaryId, duplicateIds }) });
}
export function dismissDuplicate(reason, value) {
  return request('/contacts/duplicates/dismiss', { method: 'POST', body: JSON.stringify({ reason, value }) });
}

// ── Personal access tokens (AI assistants over MCP; no project header needed) ──
export function getApiTokens() {
  return request('/tokens');
}
export function createApiToken(name, scope = 'full') {
  return request('/tokens', { method: 'POST', body: JSON.stringify({ name, scope }) });
}
export function deleteApiToken(id) {
  return request('/tokens/' + id, { method: 'DELETE' });
}

// ── Timeline & tasks ────────────────────────────────────────────
export function getActivities(entityType, entityId) {
  return request(`/activities?entity_type=${entityType}&entity_id=${encodeURIComponent(entityId)}`);
}
export function addActivity(data) {
  return request('/activities', { method: 'POST', body: JSON.stringify(data) });
}
export function deleteActivity(id) {
  return request('/activities/' + id, { method: 'DELETE' });
}
export function getTaskReminderSettings() {
  return request('/tasks/reminders');
}
export function saveTaskReminderDevice(subscription) {
  return request('/tasks/reminders', { method: 'PUT', body: JSON.stringify(subscription.toJSON()) });
}
export function removeTaskReminderDevice(endpoint) {
  return request('/tasks/reminders', { method: 'DELETE', body: JSON.stringify({ endpoint }) });
}
export function getTasks(params = {}) {
  const qs = new URLSearchParams(params).toString();
  return request('/tasks' + (qs ? '?' + qs : ''));
}
export function getTaskCounts() {
  return request('/tasks/counts');
}
export function createTask(data) {
  return request('/tasks', { method: 'POST', body: JSON.stringify(data) });
}
export function updateTask(id, data) {
  return request('/tasks/' + id, { method: 'PUT', body: JSON.stringify(data) });
}
export function deleteTask(id) {
  return request('/tasks/' + id, { method: 'DELETE' });
}

// ── Built-in AI ──
export function getAiSettings() {
  return request('/ai/settings');
}
export function saveAiSettings(data) {
  return request('/ai/settings', { method: 'PUT', body: JSON.stringify(data) });
}
export function beginChatGptConnection() {
  return request('/ai/chatgpt/connect', { method: 'POST', body: '{}' });
}
export function disconnectChatGptConnection() {
  return request('/ai/chatgpt/connect', { method: 'DELETE' });
}
export function detectAiModels(data) {
  return request('/ai/models', { method: 'POST', body: JSON.stringify(data) });
}
export function getAssistantHistory() {
  return request('/ai/chat/history');
}
export function sendAssistantMessage(chatId, message, pageContext) {
  return request('/ai/chat/history', { method: 'POST', body: JSON.stringify({ chat_id: chatId, message, page_context: pageContext }) });
}
export async function transcribeAssistantAudio(blob, language) {
  const form = new FormData();
  form.append('audio', blob, 'voice.wav');
  form.append('language', language);
  const res = await fetch(API + '/ai/chat/transcribe', { method: 'POST', credentials: 'include', headers: projectHeaders(), body: form });
  const result = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(result.error || 'Voice transcription failed');
  return result.text;
}
export function confirmAssistantMeeting(chatId, revision) {
  return request('/ai/chat/confirm-meeting', { method: 'POST', body: JSON.stringify({ chat_id: chatId, revision }) });
}
export function chatWithAi(messages) {
  return request('/ai/chat', { method: 'POST', body: JSON.stringify({ messages }) });
}
export function testAi() {
  return request('/ai/test', { method: 'POST', body: '{}' });
}
export function getBrief(refresh = false) {
  return request('/ai/brief' + (refresh ? '?refresh=1' : ''));
}
export function suggestReply(chatId, instructions) {
  return request('/ai/suggest-reply', { method: 'POST', body: JSON.stringify({ chat_id: chatId, instructions }) });
}
export function classifyChat(chatId) {
  return request('/ai/classify', { method: 'POST', body: JSON.stringify({ chat_id: chatId }) });
}
export function aiWriteMessages(leadIds, instructions, overwrite) {
  return request('/ai/write-messages', { method: 'POST', body: JSON.stringify({ lead_ids: leadIds, instructions, overwrite }) });
}
export function aiFitScore(leadIds) {
  return request('/ai/fit-score', { method: 'POST', body: JSON.stringify({ lead_ids: leadIds }) });
}

// ── Follow-up sequences ─────────────────────────────────────────
export function getSequences() {
  return request('/sequences');
}
export function getSequence(id) {
  return request('/sequences/' + id);
}
export function createSequence(data) {
  return request('/sequences', { method: 'POST', body: JSON.stringify(data) });
}
export function updateSequence(id, data) {
  return request('/sequences/' + id, { method: 'PUT', body: JSON.stringify(data) });
}
export function deleteSequence(id) {
  return request('/sequences/' + id, { method: 'DELETE' });
}
export function enrollInSequence(id, leadIds) {
  return request(`/sequences/${id}/enroll`, { method: 'POST', body: JSON.stringify({ lead_ids: leadIds }) });
}
export function stopEnrollment(id, enrollmentId) {
  return request(`/sequences/${id}/enrollments/${enrollmentId}/stop`, { method: 'POST', body: '{}' });
}

// ── Follow-ups ──────────────────────────────────────────────────
const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body || {}) });
const put = (path, body) => request(path, { method: 'PUT', body: JSON.stringify(body || {}) });
const enc = encodeURIComponent;
export const getFollowups = () => request('/followups');
export const getFollowupCounts = () => request('/followups/counts');
export const getFollowupSettings = () => request('/followups/settings');
export const saveFollowupSettings = (data) => put('/followups/settings', data);
export const sendFollowup = (id, text, templateId) => post(`/followups/${enc(id)}/send`, { text, ...(templateId !== undefined ? { template_id: templateId } : {}) });
export const markFollowupSent = (id, data) => post(`/followups/${enc(id)}/mark-sent`, data);
export const snoozeFollowup = (id, days) => post(`/followups/${enc(id)}/snooze`, { days });
export const markLost = (id, reason) => post(`/followups/${enc(id)}/lost`, { reason });
export const applyStageSuggestion = (id, accept) => post(`/followups/${enc(id)}/suggestion`, { accept });
export const fillFollowupTemplate = (id, templateId) => post(`/followups/${enc(id)}/template`, templateId ? { template_id: templateId } : {});
export const aiFollowupDraft = (id, instructions, templateId) => post(`/followups/${enc(id)}/ai-draft`, { instructions, template_id: templateId || undefined });
export const getMeetings = (days = 30) => request(`/followups/meetings?days=${days}`);
export const getFollowupTemplates = () => request('/followups/templates');
export const createFollowupTemplate = (data) => post('/followups/templates', data);
export const updateFollowupTemplate = (id, data) => put(`/followups/templates/${enc(id)}`, data);
export const deleteFollowupTemplate = (id) => request(`/followups/templates/${enc(id)}`, { method: 'DELETE' });
export const getContactAssets = (id) => request(`/followups/${enc(id)}/assets`);
export const logContactAsset = (id, data) => post(`/followups/${enc(id)}/assets`, data);
export const removeContactAsset = (id, sendId) => request(`/followups/${enc(id)}/assets/${enc(sendId)}`, { method: 'DELETE' });
export const emailContact = (id, data) => post(`/followups/${enc(id)}/email`, data);
export const getScheduledFollowups = (status) => request(`/followups/scheduled${status ? `?status=${enc(status)}` : ''}`);
export const getContactSchedule = (id) => request(`/followups/${enc(id)}/schedule`);
export const scheduleFollowup = (id, sendAt, text) => post(`/followups/${enc(id)}/schedule`, { send_at: sendAt, ...(text !== undefined ? { text } : {}) });
export const unscheduleFollowup = (id) => request(`/followups/${enc(id)}/schedule`, { method: 'DELETE' });
export const cancelScheduledFollowup = (sid) => request(`/followups/scheduled/${enc(sid)}`, { method: 'DELETE' });
export const autoScheduleFollowups = (data) => post('/followups/scheduled/auto', data);

// ── Assets library ──────────────────────────────────────────────
export const getAssets = () => request('/assets');
export const createLinkAsset = (data) => post('/assets', data);
export const updateAsset = (id, data) => put(`/assets/${enc(id)}`, data);
export const deleteAsset = (id) => request(`/assets/${enc(id)}`, { method: 'DELETE' });
export const assetFileUrl = (id) => `${API}/assets/${enc(id)}/file`;
export async function uploadAsset(file, name, notes) {
  const fd = new FormData();
  fd.append('file', file);
  if (name) fd.append('name', name);
  if (notes) fd.append('notes', notes);
  const res = await fetch(API + '/assets', { method: 'POST', credentials: 'include', headers: projectHeaders(), body: fd });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Upload failed');
  return res.json();
}

// ── Reports and email settings ──────────────────────────────────
export const getFunnelReport = (by) => request(`/reports/funnel?by=${enc(by)}`);
export const getTemplateReport = () => request('/reports/templates');
export const getReplyTimeReport = () => request('/reports/reply-time');
export const getEmailSettings = () => request('/email/settings');
export const saveEmailSettings = (data) => put('/email/settings', data);
export const testEmailSettings = () => post('/email/test');

// ── Recorded meetings ───────────────────────────────────────────
export const MEETING_APP_URL = '/downloads/Pingo-Meeting-Notes-win32-x64.zip?v=1.0.2';
export const getRecordedMeetings = (params = {}) => request('/meetings?' + new URLSearchParams(params).toString());
export const addExternalMeeting = (data) => request('/meetings', { method: 'POST', body: JSON.stringify({ ...data, external: true }) });
export function recordedMeetingAudioUrl(id, size) {
  return `/api/meetings/${encodeURIComponent(id)}/audio?project=${encodeURIComponent(getCurrentProjectId())}&size=${size || 0}`;
}
export async function attachRecordedMeetingAudio(id, file) {
  const form = new FormData();
  form.append('file', file);
  const response = await fetch(API + '/meetings/' + encodeURIComponent(id) + '/audio', {
    method: 'POST', credentials: 'include', headers: projectHeaders(), body: form,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Could not upload the recording.');
  return result;
}
export const getRecordedMeeting = (id) => request(`/meetings/${encodeURIComponent(id)}`);
export const updateRecordedMeeting = (id, data) => request(`/meetings/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(data) });
export const summarizeMeeting = (id) => request(`/meetings/${encodeURIComponent(id)}/summarize`, { method: 'POST', body: '{}' });
export const applyMeetingNotes = (id) => request(`/meetings/${encodeURIComponent(id)}/apply`, { method: 'POST', body: '{}' });
export const deleteRecordedMeeting = (id) => request(`/meetings/${encodeURIComponent(id)}`, { method: 'DELETE' });
