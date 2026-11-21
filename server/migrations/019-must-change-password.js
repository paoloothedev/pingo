// 019 — accounts that must change their password before using Pingo. Set for an "admin" account that still has the
// default password "admin" (here, and again at every login with it); cleared when the password changes.
import bcrypt from 'bcrypt';

export const id = '019-must-change-password';

export function up(db) {
  const cols = db.prepare('PRAGMA table_info(accounts)').all().map(c => c.name);
  if (!cols.includes('must_change_password')) db.exec('ALTER TABLE accounts ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
  const admin = db.prepare("SELECT id, password_hash FROM accounts WHERE username = 'admin'").get();
  if (admin?.password_hash && bcrypt.compareSync('admin', admin.password_hash)) {
    db.prepare('UPDATE accounts SET must_change_password = 1 WHERE id = ?').run(admin.id);
  }
}
