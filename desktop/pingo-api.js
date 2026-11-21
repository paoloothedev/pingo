// Small Pingo API client used by the main process (Node's fetch, personal access token as Bearer).
class Pingo {
  constructor(url, token) {
    const u = new URL(String(url || '').trim());
    if (!/^https?:$/.test(u.protocol)) throw new Error('The Pingo address must start with https://');
    this.base = `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`.replace(/\/api$/, '');
    this.token = String(token || '').trim();
    if (!/^ldk_\w+$/.test(this.token)) throw new Error('Paste a Pingo access token (Settings → AI assistants → New token). It starts with ldk_');
  }

  async req(method, path, { workspace, body, query } = {}) {
    const url = new URL(this.base + '/api' + path);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    const headers = { Authorization: `Bearer ${this.token}` };
    if (workspace) headers['X-Project-Id'] = workspace;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let r;
    try { r = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) }); }
    catch (err) { throw new Error(`Can't reach Pingo at ${this.base} (${err.cause?.code || err.message})`); }
    const text = await r.text();
    let data = text;
    try { data = JSON.parse(text); } catch {}
    if (r.status === 401) throw new Error('Pingo refused the token. Make a new one in Settings → AI assistants.');
    if (r.status === 403 && data?.code === 'password_change_required') throw new Error('Change the default admin password in Pingo first (Settings → Account).');
    if (!r.ok) throw new Error(data?.error || `Pingo error ${r.status}`);
    return data;
  }

  async workspaces() { return (await this.req('GET', '/projects')).map(p => ({ id: p.id, name: p.name })); }
  async contacts(workspace, q) {
    const r = await this.req('GET', '/contacts', { workspace, query: { search: q, limit: 8 } });
    return (r.items || r).map(c => ({ id: c.id, name: c.name, phone: c.phone || '' }));
  }
  async match(workspace, url) { return (await this.req('GET', '/meetings/match', { workspace, query: { url } })).match; }
  startMeeting(workspace, { title, url, lead_id, platform }) { return this.req('POST', '/meetings', { workspace, body: { title, url, lead_id: lead_id || undefined, platform: platform || 'desktop' } }); }
  addSegments(workspace, id, segments) { return this.req('POST', `/meetings/${encodeURIComponent(id)}/segments`, { workspace, body: { segments } }); }
  endMeeting(workspace, id) { return this.req('POST', `/meetings/${encodeURIComponent(id)}/end`, { workspace, body: {} }); }
}

module.exports = { Pingo };
