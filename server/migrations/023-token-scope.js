// 023 — personal access tokens can be read-only ('read'): they can look at everything their user can, but change and send nothing.

export const id = '023-token-scope';

export function up(db) {
  const cols = db.prepare('PRAGMA table_info(api_tokens)').all().map(c => c.name);
  if (!cols.includes('scope')) db.exec("ALTER TABLE api_tokens ADD COLUMN scope TEXT NOT NULL DEFAULT 'full'");
}
