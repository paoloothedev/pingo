// README screenshots from made-up demo data: starts a throwaway Pingo (temp DB, no WhatsApp session), fills it with
// fictional businesses, conversations and tasks, and saves PNGs to docs/screenshots/. Nothing real is read or sent.
//
//   node scripts/demo-screenshots.mjs            # needs `npm run build` first (the server serves client/dist)
//   CHROMIUM=/usr/bin/chromium node scripts/demo-screenshots.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(path.join(ROOT, 'server', 'package.json'));
const Database = require('better-sqlite3');
const { chromium } = require('playwright');
const OUT = path.join(ROOT, 'docs', 'screenshots');
const DAY = 24 * 3600 * 1000;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pingo-demo-'));
const port = 21000 + Math.floor(Math.random() * 9000);
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['index.js'], {
  cwd: path.join(ROOT, 'server'),
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', SEED_ADMIN: '1', ALLOW_DEFAULT_PASSWORD: '1', WORKER: 'off',
    DB_PATH: path.join(tmp, 'demo.db'), GMAPS_JOBS_FILE: path.join(tmp, 'jobs.json'), WA_AUTH_DIR: path.join(tmp, 'wa') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
await new Promise((resolve, reject) => {
  let out = '';
  const t = setTimeout(() => reject(new Error('server did not start\n' + out)), 20000);
  const on = (d) => { out += d; if (out.includes('Pingo server running')) { clearTimeout(t); resolve(); } };
  server.stdout.on('data', on); server.stderr.on('data', on);
});

let cookie = '';
async function api(method, p, body, pid) {
  const r = await fetch(`${base}/api${p}`, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie, ...(pid ? { 'X-Project-Id': pid } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${JSON.stringify(data)}`);
  return data;
}

try {
  await api('POST', '/auth/login', { username: 'admin', password: 'admin' });
  const pid = (await api('POST', '/projects', { name: 'Riyadh cafés' })).id;
  const businesses = [
    ['Bluebird Bakery', 'Bakery', 4.8, 412, true], ['Saffron & Steam', 'Cafe', 4.6, 238, true], ['Corner Grind Coffee', 'Cafe', 4.4, 96, false],
    ['Olive Tree Kitchen', 'Restaurant', 4.7, 1205, true], ['Night Owl Roasters', 'Coffee roaster', 4.2, 61, true], ['Little Dates Sweets', 'Dessert shop', 4.9, 87, false],
    ['Al Noor Café', 'Cafe', 3.9, 34, false], ['Palm Court Brunch', 'Brunch restaurant', 4.5, 520, true], ['Copper Kettle Tea House', 'Tea house', 4.3, 145, true],
    ['Sunrise Juice Bar', 'Juice bar', 4.1, 22, false], ['Desert Rose Patisserie', 'Bakery', 4.6, 301, true], ['Harbor Street Diner', 'Restaurant', 3.6, 18, false],
  ];
  const ids = [];
  for (const [i, [name, category, , , site]] of businesses.entries()) {
    const c = await api('POST', '/contacts', { name, phone: `+96650${String(1000000 + i * 7919).slice(-7)}`, category, link: site ? `https://${name.toLowerCase().replace(/[^a-z]+/g, '')}.example` : '', email: i % 3 === 0 ? `hello@${name.toLowerCase().replace(/[^a-z]+/g, '')}.example` : '' }, pid);
    ids.push(c.id);
  }
  const db = new Database(path.join(tmp, 'demo.db'));
  const now = Date.now();
  businesses.forEach(([, , rating, reviews], i) => db.prepare("UPDATE leads SET rating = ?, review_count = ?, wa_status = ?, location = 'https://maps.example/place' WHERE id = ?")
    .run(rating, reviews, i === 11 ? 'no' : i % 4 === 3 ? null : 'yes', ids[i]));
  db.prepare("UPDATE leads SET message = ? WHERE id = ?").run('Hi Bluebird team, I saw your 4.8 rating on Google Maps. Do you take custom cake orders on WhatsApp?', ids[0]);
  db.prepare("UPDATE leads SET message = ? WHERE id = ?").run('Hello Saffron & Steam, your brunch photos look great. Do most of your guests find you on Maps or Instagram?', ids[1]);

  // Conversations with AI labels, as if replies had come in and been triaged
  const chats = [[0, 'Yes please, can you call me tomorrow after 4?', 'interested', 'Wants a call tomorrow after 4 pm. Next: call them.'],
    [1, 'How much does it cost for a small café?', 'question', 'Asks about pricing for a small café. Next: send the starter package.'],
    [3, 'Busy with Ramadan prep, maybe next month', 'not_now', 'Busy until next month. Next: follow up in 30 days.'],
    [6, 'No thanks', 'not_interested', 'Declined.']];
  for (const [i, text, label, summary] of chats) {
    const chat = `chat_demo${i}`;
    const at = now - (4 - chats.findIndex(c => c[0] === i)) * 3600 * 1000;
    db.prepare(`INSERT INTO wa_inbox_chats (id, project_id, phone, name, lead_id, status, unread, last_message_at, last_text, last_direction, created_at, ai_label, ai_summary, ai_at)
      VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, 'in', ?, ?, ?, ?)`).run(chat, pid, `96650${i}`, businesses[i][0], ids[i], label === 'interested' ? 1 : 0, at, text, at, label, summary, at);
    const msg = db.prepare("INSERT INTO wa_inbox_messages (id, project_id, chat_id, direction, source, type, text, at) VALUES (?, ?, ?, ?, ?, 'text', ?, ?)");
    msg.run(`${chat}_1`, pid, chat, 'out', 'broadcast', db.prepare('SELECT message FROM leads WHERE id = ?').get(ids[i]).message || `Hi ${businesses[i][0]}, do you take orders on WhatsApp?`, at - 2 * 3600 * 1000);
    msg.run(`${chat}_2`, pid, chat, 'in', 'contact', text, at);
    db.prepare("INSERT INTO wa_sends (project_id, phone, lead_id, text_hash, sent_at, delivered_at, replied_at, legacy, new_chat) VALUES (?, ?, ?, 'x', ?, ?, ?, 0, 1)")
      .run(pid, `96650${i}`, ids[i], at - 2 * 3600 * 1000, at - 2 * 3600 * 1000 + 60000, at);
  }
  db.close();
  await api('POST', '/tasks', { title: 'Call Bluebird Bakery back (interested)', due_at: now + 2 * 3600 * 1000, priority: 'high', entity_type: 'contact', entity_id: ids[0] }, pid);
  await api('POST', '/tasks', { title: 'Send the starter package to Saffron & Steam', due_at: now - 3600 * 1000, entity_type: 'contact', entity_id: ids[1] }, pid);
  await api('POST', '/tasks', { title: 'Follow up with Olive Tree Kitchen', due_at: now + 30 * DAY, entity_type: 'contact', entity_id: ids[3] }, pid);
  await api('POST', '/activities', { entity_type: 'contact', entity_id: ids[0], type: 'call', body: 'Spoke with the owner. Wants a website with online cake orders; send two time slots for a demo.' }, pid);
  const camp = await api('POST', '/campaigns', { name: 'Cafés with great reviews', leadIds: ids.slice(0, 8) }, pid);
  await api('POST', '/sequences', { name: 'Cafés: 3 touches', steps: [{ message: '{{message}}', delay_days: 0 }, { message: 'Just checking in, did you get a chance to look?', delay_days: 3 }, { message: 'Last note from me: should I send a short example?', delay_days: 5 }] }, pid);

  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const shots = [['dashboard', 'dashboard'], ['contacts', 'leads'], ['contact', `contact/${ids[0]}`], ['inbox', `inbox/chat_demo0`], ['campaign', `campaigns/${camp.id}`], ['tasks', 'tasks'], ['ai-settings', 'settings?tab=ai']];
  for (const dark of [false, true]) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: base }]);
    await ctx.addInitScript((d) => { localStorage.setItem('pingo_tour_done', '1'); localStorage.setItem('darkMode', String(d)) }, dark);
    const page = await ctx.newPage();
    for (const [name, view] of shots) {
      if (dark && !['dashboard', 'inbox'].includes(name)) continue;
      await page.goto(`${base}/p/${pid}/${view}`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2500);
      // The demo logs in as admin/admin: hide the reminder so the shots show the product
      await page.evaluate(() => { for (const el of document.querySelectorAll('span')) if (/^You are still using the default admin password/.test(el.textContent || '')) el.parentElement.remove(); });
      await page.screenshot({ path: path.join(OUT, `${name}${dark ? '-dark' : ''}.png`), timeout: 60000 });
      console.log('saved', `${name}${dark ? '-dark' : ''}.png`);
    }
    await ctx.close();
  }
  await browser.close();
} finally {
  server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
