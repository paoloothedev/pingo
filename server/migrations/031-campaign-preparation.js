export const id = '031-campaign-preparation';

export function up(db) {
  db.exec(`
    CREATE TABLE campaign_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      created_by TEXT,
      goal TEXT NOT NULL,
      business_type TEXT NOT NULL,
      area TEXT NOT NULL,
      lead_limit INTEGER NOT NULL CHECK (lead_limit BETWEEN 1 AND 20),
      status TEXT NOT NULL CHECK (status IN ('queued','searching','reviewing','ready','failed')),
      map_job_id TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX idx_campaign_runs_recent ON campaign_runs(project_id, created_at DESC);
    CREATE UNIQUE INDEX idx_campaign_runs_active ON campaign_runs(project_id) WHERE status IN ('queued','searching','reviewing');
    CREATE TABLE campaign_run_leads (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES campaign_runs(id) ON DELETE CASCADE,
      lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      reason TEXT NOT NULL,
      audit_json TEXT,
      screenshot TEXT,
      draft TEXT NOT NULL DEFAULT '',
      draft_error TEXT,
      decision TEXT NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending','approved','skipped')),
      UNIQUE(run_id, lead_id)
    );
    CREATE INDEX idx_campaign_run_leads_order ON campaign_run_leads(project_id, run_id, position);
  `);
}
