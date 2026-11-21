// Email to contacts who asked for it, through the workspace's own SMTP server (Settings → Email). One message at a time,
// from the contact page; every email is logged on the contact's timeline. The password is never sent back to the browser.
import nodemailer from 'nodemailer';
import { getDB } from '../db.js';

export const SMTP_KEYS = ['smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'smtp_pass', 'smtp_from'];

const get = (projectId, key) => getDB().prepare('SELECT value FROM settings WHERE project_id = ? AND key = ?').get(projectId, key)?.value ?? null;
const set = (projectId, key, value) => {
  if (value === null || value === undefined || value === '') getDB().prepare('DELETE FROM settings WHERE project_id = ? AND key = ?').run(projectId, key);
  else getDB().prepare(`INSERT INTO settings (project_id, key, value) VALUES (?, ?, ?)
    ON CONFLICT(project_id, key) DO UPDATE SET value = excluded.value`).run(projectId, key, String(value));
};

export class EmailError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function config(projectId) {
  return {
    host: get(projectId, 'smtp_host') || '', port: Number(get(projectId, 'smtp_port')) || 587, secure: get(projectId, 'smtp_secure') === '1',
    user: get(projectId, 'smtp_user') || '', pass: get(projectId, 'smtp_pass') || '', from: get(projectId, 'smtp_from') || '',
  };
}

export function publicEmailConfig(projectId) {
  const c = config(projectId);
  return { host: c.host, port: c.port, secure: c.secure, user: c.user, from: c.from, has_password: !!c.pass, enabled: !!(c.host && c.from) };
}

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const fromOk = (f) => EMAIL_RE.test(f) || /^[^<>]*<[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>$/.test(f);

export function saveEmailConfig(projectId, input = {}) {
  if (input.host !== undefined) {
    const h = String(input.host || '').trim();
    if (h && !/^[a-z0-9.-]+$/i.test(h)) throw new EmailError('SMTP host: a name like smtp.gmail.com');
    set(projectId, 'smtp_host', h);
  }
  if (input.port !== undefined) {
    const p = Number(input.port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) throw new EmailError('SMTP port: 1–65535 (usually 587 or 465)');
    set(projectId, 'smtp_port', p);
  }
  if (input.secure !== undefined) set(projectId, 'smtp_secure', input.secure ? '1' : '0');
  if (input.user !== undefined) set(projectId, 'smtp_user', String(input.user || '').trim().slice(0, 200));
  if (input.pass !== undefined && String(input.pass)) set(projectId, 'smtp_pass', String(input.pass).slice(0, 500));
  if (input.clear_password) set(projectId, 'smtp_pass', null);
  if (input.from !== undefined) {
    const f = String(input.from || '').trim().slice(0, 300);
    if (f && !fromOk(f)) throw new EmailError('From: an address like you@company.com or "Name <you@company.com>"');
    set(projectId, 'smtp_from', f);
  }
  return publicEmailConfig(projectId);
}

// Tests swap the transport so nothing leaves the machine.
let makeTransport = (c) => nodemailer.createTransport({
  host: c.host, port: c.port, secure: c.secure, auth: c.user ? { user: c.user, pass: c.pass } : undefined,
  connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000,
});
export function _setTransportFactory(fn) { makeTransport = fn; }

export async function sendEmail(projectId, { to, subject, text }) {
  const c = config(projectId);
  if (!c.host || !c.from) throw new EmailError('Set up email first: Settings → Email (SMTP server and From address).', 409);
  const addr = String(to || '').trim();
  if (!EMAIL_RE.test(addr)) throw new EmailError('This contact has no valid email address');
  const subj = String(subject || '').trim().slice(0, 300);
  const body = String(text || '').trim();
  if (!subj) throw new EmailError('Write a subject');
  if (!body) throw new EmailError('Write the email');
  if (body.length > 50000) throw new EmailError('The email is too long');
  try {
    const info = await makeTransport(c).sendMail({ from: c.from, to: addr, subject: subj, text: body });
    return { message_id: info?.messageId || null, to: addr, subject: subj };
  } catch (err) {
    throw new EmailError(`The mail server refused it: ${err.message}`, 502);
  }
}

export async function verifyEmail(projectId) {
  const c = config(projectId);
  if (!c.host) throw new EmailError('No SMTP server set');
  try { await makeTransport(c).verify(); return { ok: true }; } catch (err) { throw new EmailError(`Could not log in to the mail server: ${err.message}`, 502); }
}
