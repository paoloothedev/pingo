// lib/waInbox.js against a throwaway DB, in-process. Baileys messages are hand-made and the transport is a stub:
// nothing touches WhatsApp and nothing is sent.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pingo-inbox-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.WA_AUTH_DIR = path.join(tmp, 'wa');
process.env.GMAPS_JOBS_FILE = path.join(tmp, 'jobs.json');

let db, I, G, pid, leadId, stage;
const PHONE = '966500000001';
let sentLog = [];
let waId = 0;

const incoming = (text, over = {}) => ({
  key: { id: `IN${++waId}`, fromMe: false, remoteJid: `${PHONE}@s.whatsapp.net` },
  message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'Sara', ...over,
});
const event = (msg, over = {}) => ({ type: 'message', projectId: pid, msg, phone: PHONE, lid: null, upsert: 'notify', senderPhone: '966599999999', ...over });
const chatOf = (phone = PHONE) => db.prepare('SELECT * FROM wa_inbox_chats WHERE project_id = ? AND phone = ?').get(pid, phone);
const messagesOf = (id) => db.prepare('SELECT * FROM wa_inbox_messages WHERE chat_id = ? ORDER BY at, rowid').all(id);

before(async () => {
  const { getDB } = await import('../db.js');
  I = await import('../lib/waInbox.js');
  G = await import('../lib/waGuard.js');
  db = getDB();
  pid = db.prepare('SELECT id FROM projects ORDER BY created_at LIMIT 1').get().id;
  stage = db.prepare('SELECT id FROM stages WHERE project_id = ? LIMIT 1').get(pid).id;
  leadId = 'lead_inbox1';
  db.prepare(`INSERT INTO leads (id, name, phone, phone_valid, stage_id, created_at, project_id) VALUES (?, 'Sara Shop', '+966 50 000 0001', 1, ?, ?, ?)`).run(leadId, stage, Date.now(), pid);
  G.saveLimits(pid, { windowStartHour: 0, windowEndHour: 24, blockFridayMorning: false, fridayOffKsa: false, warmup: false });
  I._setTransport({
    ready: () => true,
    exists: async () => true,
    send: async (projectId, jid, text) => { sentLog.push({ jid, text }); return { key: { id: `OUT${++waId}` } }; },
  });
});
after(() => { db?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('parseMessage understands the kinds of message people send, and skips technical ones', () => {
  const P = I.parseMessage;
  assert.deepEqual(P({ conversation: 'hi' }), { kind: 'message', type: 'text', text: 'hi' });
  assert.equal(P({ extendedTextMessage: { text: 'link' } }).text, 'link');
  const img = P({ imageMessage: { caption: 'look', mimetype: 'image/jpeg', fileLength: 2048 } });
  assert.deepEqual([img.type, img.text, img.mime, img.size], ['image', 'look', 'image/jpeg', 2048]);
  assert.equal(P({ audioMessage: { mimetype: 'audio/ogg', ptt: true } }).type, 'audio');
  assert.equal(P({ documentMessage: { fileName: 'a.pdf' } }).fileName, 'a.pdf');
  assert.equal(P({ ephemeralMessage: { message: { conversation: 'wrapped' } } }).text, 'wrapped');
  assert.equal(P({ locationMessage: { degreesLatitude: 30, degreesLongitude: 31 } }).text, '30,31');
  assert.equal(P({ reactionMessage: { text: '👍' } }), null);
  assert.equal(P(null), null);
  assert.deepEqual(P({ protocolMessage: { type: 0, key: { id: 'X' } } }), { kind: 'revoke', id: 'X' });
  assert.deepEqual(P({ protocolMessage: { type: 14, key: { id: 'X' }, editedMessage: { conversation: 'new' } } }), { kind: 'edit', id: 'X', text: 'new' });
});

test('an incoming message creates the chat, links the contact by phone, counts as unread', () => {
  I._onEvent(event(incoming('السلام عليكم')));
  const c = chatOf();
  assert.equal(c.lead_id, leadId, 'stored as +966 50 000 0001, still matched');
  assert.equal(c.unread, 1);
  assert.equal(c.name, 'Sara');
  assert.equal(c.last_text, 'السلام عليكم');
  const [m] = messagesOf(c.id);
  assert.deepEqual([m.direction, m.source, m.text], ['in', 'contact', 'السلام عليكم']);
});

test('the same message delivered twice is recorded once', () => {
  const msg = incoming('once');
  const before = chatOf();
  I._onEvent(event(msg));
  I._onEvent(event(msg, { upsert: 'append' }));
  const c = chatOf();
  assert.equal(c.unread, before.unread + 1);
  assert.equal(messagesOf(c.id).filter(m => m.text === 'once').length, 1);
});

test('messages sent from the phone are recorded, and clear unread', () => {
  I._onEvent(event(incoming('from phone', { key: { id: `PH${++waId}`, fromMe: true, remoteJid: `${PHONE}@s.whatsapp.net` } })));
  const c = chatOf();
  assert.equal(c.unread, 0);
  const m = messagesOf(c.id).at(-1);
  assert.deepEqual([m.direction, m.source, m.text], ['out', 'phone', 'from phone']);
  assert.equal(c.name, 'Sara', "our own push name must not rename the chat");
});

test('groups, status and channels never reach the inbox (no address)', () => {
  const count = db.prepare('SELECT COUNT(*) AS n FROM wa_inbox_messages').get().n;
  I._onEvent(event(incoming('group'), { phone: null, lid: null }));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wa_inbox_messages').get().n, count);
});

test('a broadcast seen on the socket first keeps its broadcast label once recorded', () => {
  const id = 'BROADCAST1';
  I._onEvent(event(incoming('hello from job', { key: { id, fromMe: true, remoteJid: `${PHONE}@s.whatsapp.net` } }), { upsert: 'append' }));
  assert.equal(db.prepare('SELECT source FROM wa_inbox_messages WHERE wa_msg_id = ?').get(id).source, 'phone');
  I.recordOutbound({ projectId: pid, phone: PHONE, leadId, waMsgId: id, text: 'hello from job', source: 'broadcast', jobId: 'job_1' });
  const rows = db.prepare('SELECT source, job_id FROM wa_inbox_messages WHERE wa_msg_id = ?').all(id);
  assert.deepEqual(rows.map(r => [r.source, r.job_id]), [['broadcast', 'job_1']]);
  // And in the other order
  I.recordOutbound({ projectId: pid, phone: PHONE, leadId, waMsgId: 'BROADCAST2', text: 'second', source: 'broadcast', jobId: 'job_1' });
  I._onEvent(event(incoming('second', { key: { id: 'BROADCAST2', fromMe: true, remoteJid: `${PHONE}@s.whatsapp.net` } }), { upsert: 'append' }));
  assert.equal(db.prepare('SELECT source FROM wa_inbox_messages WHERE wa_msg_id = ?').get('BROADCAST2').source, 'broadcast');
});

test('delivery acks update the status and never go backwards; errors show', () => {
  I._onEvent({ type: 'ack', projectId: pid, id: 'BROADCAST1', status: 4 });
  I._onEvent({ type: 'ack', projectId: pid, id: 'BROADCAST1', status: 3 });
  assert.equal(db.prepare('SELECT status FROM wa_inbox_messages WHERE wa_msg_id = ?').get('BROADCAST1').status, 4);
  I._onEvent({ type: 'ack', projectId: pid, id: 'BROADCAST2', status: 0 });
  assert.equal(db.prepare('SELECT status FROM wa_inbox_messages WHERE wa_msg_id = ?').get('BROADCAST2').status, 0);
});

test('a message deleted on WhatsApp stays recorded; an edit keeps the original', () => {
  const msg = incoming('secret offer');
  I._onEvent(event(msg));
  I._onEvent(event(incoming('', { message: { protocolMessage: { type: 14, key: { id: msg.key.id }, editedMessage: { conversation: 'better offer' } } } })));
  let m = db.prepare('SELECT * FROM wa_inbox_messages WHERE wa_msg_id = ?').get(msg.key.id);
  assert.deepEqual([m.text, m.original_text], ['better offer', 'secret offer']);
  assert.ok(m.edited_at);
  I._onEvent(event(incoming('', { message: { protocolMessage: { type: 0, key: { id: msg.key.id } } } })));
  m = db.prepare('SELECT * FROM wa_inbox_messages WHERE wa_msg_id = ?').get(msg.key.id);
  assert.ok(m.deleted_at);
  assert.equal(m.text, 'better offer', 'the text is kept');
});

test('history from linking a phone is recorded without unread', () => {
  const phone = '966500000002';
  I._onEvent(event(incoming('old message', { key: { id: 'HIST1', fromMe: false, remoteJid: `${phone}@s.whatsapp.net` } }), { phone, upsert: 'history' }));
  const c = chatOf(phone);
  assert.equal(c.unread, 0);
  assert.equal(messagesOf(c.id).length, 1);
});

test('a LID-only chat becomes the phone chat when the phone is learned', () => {
  const phone = '966500000003', lid = '12345678';
  I._onEvent(event(incoming('via lid', { key: { id: 'LID1', fromMe: false, remoteJid: `${lid}@lid` } }), { phone: null, lid }));
  const lidChat = db.prepare('SELECT * FROM wa_inbox_chats WHERE project_id = ? AND lid = ?').get(pid, lid);
  assert.equal(lidChat.phone, null);
  I._onEvent(event(incoming('now with phone', { key: { id: 'LID2', fromMe: false, remoteJid: `${lid}@lid` } }), { phone, lid }));
  const c = chatOf(phone);
  assert.equal(c.id, lidChat.id);
  assert.equal(messagesOf(c.id).length, 2);
});

test('separate LID and phone chats of one person merge with their messages', () => {
  const phone = '966500000004', lid = '87654321';
  I._onEvent(event(incoming('by phone', { key: { id: 'M1', fromMe: false, remoteJid: `${phone}@s.whatsapp.net` } }), { phone, lid: null }));
  I._onEvent(event(incoming('by lid', { key: { id: 'M2', fromMe: false, remoteJid: `${lid}@lid` } }), { phone: null, lid }));
  I._onEvent(event(incoming('both', { key: { id: 'M3', fromMe: false, remoteJid: `${lid}@lid` } }), { phone, lid }));
  const c = chatOf(phone);
  assert.equal(messagesOf(c.id).length, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wa_inbox_chats WHERE project_id = ? AND lid = ?').get(pid, lid).n, 1);
  assert.equal(c.lid, lid);
  assert.equal(c.unread, 3);
});

test('replying in a chat sends, records who sent it, and counts towards the limits', async () => {
  const before = G.counts(pid).lastHour;
  sentLog = [];
  const m = await I.sendInChat({ projectId: pid, chatId: chatOf().id, text: ' Thanks! ', accountId: 'acc_1' });
  assert.deepEqual(sentLog, [{ jid: `${PHONE}@s.whatsapp.net`, text: 'Thanks!' }]);
  assert.deepEqual([m.direction, m.source, m.account_id, m.text], ['out', 'inbox', 'acc_1', 'Thanks!']);
  assert.equal(G.counts(pid).lastHour, before + 1);
});

test('replies are allowed outside sending hours; while paused or restricted only to people who wrote in the last 24 h', async () => {
  G.saveLimits(pid, { windowStartHour: 3, windowEndHour: 4 });
  const nightTime = new Date(); nightTime.setHours(12, 0, 0, 0);
  await I.sendInChat({ projectId: pid, chatId: chatOf().id, text: 'Reply at noon', now: nightTime.getTime() });
  G.saveLimits(pid, { windowStartHour: 0, windowEndHour: 24 });
  G._setReplyDelayMs([0, 0]);
  try {
    db.prepare('UPDATE wa_number SET paused_until = ? WHERE project_id = ?').run(Date.now() + 3600000, pid);
    await I.sendInChat({ projectId: pid, chatId: chatOf().id, text: 'still answering a recent message' });
    // Their last message is older than 24 h: a "reply" now would be unsolicited
    db.prepare("UPDATE wa_inbox_messages SET at = at - 2 * 86400000 WHERE chat_id = ? AND direction = 'in'").run(chatOf().id);
    db.prepare('UPDATE wa_sends SET replied_at = replied_at - 2 * 86400000 WHERE project_id = ? AND replied_at IS NOT NULL').run(pid);
    await assert.rejects(() => I.sendInChat({ projectId: pid, chatId: chatOf().id, text: 'blocked' }), (e) => e.status === 409 && /last 24 h/.test(e.message));
    db.prepare('UPDATE wa_number SET paused_until = 0, restricted_until = ? WHERE project_id = ?').run(Date.now() + 3600000, pid);
    await assert.rejects(() => I.sendInChat({ projectId: pid, chatId: chatOf().id, text: 'blocked' }), (e) => e.status === 409 && /restricted/.test(e.message));
  } finally {
    db.prepare("UPDATE wa_inbox_messages SET at = at + 2 * 86400000 WHERE chat_id = ? AND direction = 'in' AND at < ?").run(chatOf().id, Date.now() - 86400000);
    db.prepare('UPDATE wa_number SET paused_until = 0, restricted_until = NULL, rewarm_until = NULL WHERE project_id = ?').run(pid);
    G._setReplyDelayMs([20000, 90000]);
  }
});

test('answering someone who just wrote is never blocked as "already messaged today" (even across chats)', async () => {
  // We messaged them today, they answered in a different chat row (WhatsApp may split a person into a LID chat)
  const phone = '966500000031';
  const older = () => db.prepare('UPDATE wa_sends SET sent_at = sent_at - 120000 WHERE project_id = ?').run(pid); // keep the per-minute cap out of it
  older();
  G.recordSent({ projectId: pid, phone, waMsgId: 'TR1', text: 'Hi, do you take orders?', newChat: true });
  const chat = I.openChatFor(pid, phone);
  G._onIncoming(pid, phone, 'Yes we do, tell me more');
  sentLog = [];
  older();
  await I.sendInChat({ projectId: pid, chatId: chat.id, text: 'Great, here are the details' });
  assert.equal(sentLog.length, 1);
  older();
});

test('a first message follows the broadcast rules: daily new-chat cap and sending hours', async () => {
  const chat = I.openChatFor(pid, '966500000010');
  G.saveLimits(pid, { windowStartHour: 0, windowEndHour: 24, warmup: false, maxNewChatsPerDay: 0 });
  sentLog = [];
  await assert.rejects(() => I.sendInChat({ projectId: pid, chatId: chat.id, text: 'Hello, are you open?' }), (e) => e.status === 409 && e.code === 'limit');
  assert.equal(sentLog.length, 0);
  G.saveLimits(pid, { maxNewChatsPerDay: 20 });
  G.saveLimits(pid, { windowStartHour: 3, windowEndHour: 4 });
  const noon = new Date(); noon.setHours(12, 0, 0, 0);
  const chat2 = I.openChatFor(pid, '966500000011');
  await assert.rejects(() => I.sendInChat({ projectId: pid, chatId: chat2.id, text: 'Hello?', now: noon.getTime() }), (e) => e.status === 409 && /sending hours/.test(e.message));
  G.saveLimits(pid, { windowStartHour: 0, windowEndHour: 24 });
});

test('a first message is refused when the number is not on WhatsApp', async () => {
  const chat = I.openChatFor(pid, '966500000012');
  I._setTransport({ exists: async () => false });
  await assert.rejects(() => I.sendInChat({ projectId: pid, chatId: chat.id, text: 'Hello?' }), (e) => e.code === 'not_on_whatsapp');
  I._setTransport({ exists: async () => true });
});

test('opted-out contacts, empty text, long text, offline and other workspaces are all refused', async () => {
  const id = chatOf().id;
  await assert.rejects(() => I.sendInChat({ projectId: pid, chatId: id, text: '   ' }), (e) => e.status === 400);
  await assert.rejects(() => I.sendInChat({ projectId: pid, chatId: id, text: 'x'.repeat(4001) }), (e) => e.status === 400);
  await assert.rejects(() => I.sendInChat({ projectId: 'proj_other', chatId: id, text: 'hi' }), (e) => e.status === 404);
  I._setTransport({ ready: () => false });
  await assert.rejects(() => I.sendInChat({ projectId: pid, chatId: id, text: 'hi' }), (e) => e.code === 'offline');
  I._setTransport({ ready: () => true });
  db.prepare('UPDATE leads SET do_not_contact = 1 WHERE id = ?').run(leadId);
  sentLog = [];
  await assert.rejects(() => I.sendInChat({ projectId: pid, chatId: id, text: 'hi' }), (e) => e.code === 'dnc');
  assert.equal(sentLog.length, 0);
  db.prepare('UPDATE leads SET do_not_contact = 0 WHERE id = ?').run(leadId);
});

test('a failed reply reports why without recording a message or adding health points', async () => {
  const id = chatOf().id;
  const count = messagesOf(id).length;
  const healthEvents = G.healthStatus(pid).events.length;
  I._setTransport({ send: async () => { throw new Error('socket closed'); } });
  await assert.rejects(() => I.sendInChat({ projectId: pid, chatId: id, text: 'will fail' }), (e) => e.status === 502 && /socket closed/.test(e.message));
  assert.equal(messagesOf(id).length, count);
  assert.equal(G.healthStatus(pid).events.length, healthEvents);
  I._setTransport({ send: async (p, jid, text) => { sentLog.push({ jid, text }); return { key: { id: `OUT${++waId}` } }; } });
});

test('replying to a LID-only chat goes to its jid and stays in that chat', async () => {
  const lid = '55555555';
  I._onEvent(event(incoming('no phone known', { key: { id: 'LID9', fromMe: false, remoteJid: `${lid}@lid` } }), { phone: null, lid }));
  const chat = db.prepare('SELECT * FROM wa_inbox_chats WHERE project_id = ? AND lid = ?').get(pid, lid);
  sentLog = [];
  await I.sendInChat({ projectId: pid, chatId: chat.id, text: 'hello lid' });
  assert.equal(sentLog[0].jid, `${lid}@lid`);
  assert.equal(messagesOf(chat.id).length, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wa_inbox_chats WHERE project_id = ? AND lid = ?').get(pid, lid).n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM wa_inbox_chats WHERE project_id = ? AND phone IS NULL AND lid IS NULL").get(pid).n, 0, 'no stray empty chat');
});

test('replies that came in while offline still count as replies and opt-outs', () => {
  const phone = '966500000020';
  G.recordSent({ projectId: pid, phone, leadId, waMsgId: 'OFF1', text: 'Hi there?', newChat: true });
  I._onEvent(event(incoming('Yes please', { key: { id: 'OFFIN', fromMe: false, remoteJid: `${phone}@s.whatsapp.net` } }), { phone, upsert: 'append' }));
  assert.ok(db.prepare('SELECT replied_at FROM wa_sends WHERE wa_msg_id = ?').get('OFF1').replied_at);
});

test('a contact created later is linked; a deleted contact is unlinked', () => {
  const phone = '966500000030';
  I._onEvent(event(incoming('hi', { key: { id: 'LATE1', fromMe: false, remoteJid: `${phone}@s.whatsapp.net` } }), { phone }));
  assert.equal(chatOf(phone).lead_id, null);
  db.prepare(`INSERT INTO leads (id, name, phone, phone_valid, stage_id, created_at, project_id) VALUES ('lead_late', 'Late', '0500000030', 1, ?, ?, ?)`).run(stage, Date.now(), pid);
  I.relinkChats(pid);
  assert.equal(chatOf(phone).lead_id, 'lead_late', 'matched on the last nine digits');
  db.prepare("DELETE FROM leads WHERE id = 'lead_late'").run();
  I.relinkChats(pid);
  assert.equal(chatOf(phone).lead_id, null);
});

test('a contact from another workspace is never linked', () => {
  const other = db.prepare("INSERT INTO projects (id, name, created_at) VALUES ('proj_other', 'Other', ?) RETURNING id").get(Date.now()).id;
  const s2 = 'stage_other';
  db.prepare("INSERT INTO stages (id, name, color, sort_order, project_id) VALUES (?, 'S', '#000', 0, ?)").run(s2, other);
  db.prepare(`INSERT INTO leads (id, name, phone, phone_valid, stage_id, created_at, project_id) VALUES ('lead_other', 'Other', '+966500000040', 1, ?, ?, ?)`).run(s2, Date.now(), other);
  const phone = '966500000040';
  I._onEvent(event(incoming('hi', { key: { id: 'XW1', fromMe: false, remoteJid: `${phone}@s.whatsapp.net` } }), { phone }));
  assert.equal(chatOf(phone).lead_id, null);
});

test('an old install with legacy wa_chats / wa_messages tables migrates, and they are left alone', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pingo-legacy-'));
  const file = path.join(dir, 'old.db');
  const setup = new (db.constructor)(file);
  setup.exec(`CREATE TABLE wa_chats (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, wa_jid TEXT NOT NULL);
    CREATE TABLE wa_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT);
    INSERT INTO wa_chats (session_id, wa_jid) VALUES ('s', 'j');`);
  setup.close();
  const script = `import('./db.js').then(({ getDB }) => {
    const d = getDB();
    console.log(JSON.stringify({
      inbox: d.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('wa_inbox_chats', 'wa_inbox_messages')").get().n,
      legacy: d.prepare('SELECT wa_jid FROM wa_chats').get().wa_jid,
      applied: !!d.prepare("SELECT 1 FROM schema_migrations WHERE id = '017-wa-inbox'").get(),
    }));
    d.close();
  })`;
  const r = spawnSync(process.execPath, ['-e', script], { cwd: path.join(import.meta.dirname, '..'), encoding: 'utf8',
    env: { ...process.env, DB_PATH: file, WA_AUTH_DIR: path.join(dir, 'wa'), GMAPS_JOBS_FILE: path.join(dir, 'j.json') } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim().split('\n').pop()), { inbox: 2, legacy: 'j', applied: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('migration 017 copies broadcast texts into chats', async () => {
  const { up } = await import('../migrations/017-wa-inbox.js');
  const phone = '966500000050';
  db.prepare(`INSERT INTO wa_sends (project_id, phone, lead_id, job_id, wa_msg_id, text_hash, text, new_chat, sent_at, delivered_at, legacy) VALUES (?, ?, ?, 'job_old', 'OLD1', 'h', 'old broadcast', 1, 1000, 2000, 0)`).run(pid, phone, leadId);
  db.prepare(`INSERT INTO wa_sends (project_id, phone, wa_msg_id, sent_at, legacy) VALUES (?, ?, 'OLD2', 500, 1)`).run(pid, phone);
  up(db);
  up(db); // running twice changes nothing
  const c = chatOf(phone);
  const msgs = messagesOf(c.id);
  assert.deepEqual(msgs.map(m => [m.text, m.source, m.status]), [['old broadcast', 'broadcast', 3]]);
  assert.equal(c.lead_id, leadId);
});

test('a hidden chat skips new messages and stays hidden when its phone and LID merge', () => {
  const phone = '966500000130';
  const lid = '130@lid';
  const send = (address) => I._onEvent(event(incoming('Private example'), address));
  send({ phone: null, lid });
  const privateChat = db.prepare('SELECT id FROM wa_inbox_chats WHERE lid = ? AND project_id = ?').get(lid, pid);
  db.prepare('UPDATE wa_inbox_chats SET hidden = 1 WHERE id = ?').run(privateChat.id);
  send({ phone });
  send({ phone, lid });
  send({ phone });
  const chat = chatOf(phone);
  assert.equal(chat.hidden, 1);
  assert.equal(messagesOf(chat.id).length, 2);
});

test('automatic AI replies are opt-in, recorded as AI, and yield to a newer message or opt-out', async () => {
  const { createProject } = await import('../db.js');
  const { saveAiConfig } = await import('../lib/ai.js');
  const { initAiFeatures } = await import('../lib/aiFeatures.js');
  const { drain } = await import('../worker/index.js');
  const projectId = createProject('Auto reply test').id;
  const phone = '966507654321';
  const inChat = text => I._onEvent(event(incoming(text, {
    key: { id: `AUTO${++waId}`, fromMe: false, remoteJid: `${phone}@s.whatsapp.net` },
    messageTimestamp: undefined,
  }), { projectId, phone }));
  const aiCount = () => db.prepare("SELECT COUNT(*) AS n FROM wa_inbox_messages WHERE project_id = ? AND source = 'ai'").get(projectId).n;
  const due = () => db.prepare("UPDATE queue SET run_at = 0 WHERE project_id = ? AND type = 'ai.auto_reply'").run(projectId);
  const realFetch = globalThis.fetch;
  let generations = 0;
  let beforeAnswer = () => {};
  globalThis.fetch = async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:1999/chat/completions');
    generations++;
    beforeAnswer();
    assert.match(JSON.stringify(JSON.parse(options.body).messages), /Short Egyptian Arabic/);
    assert.match(JSON.stringify(JSON.parse(options.body).messages), /give the opening time/);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ rule_number: 1, reply: 'Automated assistant: We open at 9.' }) } }] });
  };
  try {
    initAiFeatures();
    saveAiConfig(projectId, {
      provider: 'openai', base_url: 'http://127.0.0.1:1999', model: 'test',
      business: 'We open at 9 AM.', reply_rules: [{ when: 'they ask about hours', then: 'give the opening time' }], persona: 'Short Egyptian Arabic', features: { classify_replies: false },
    });
    inChat('Are you open today?');
    due(); await drain();
    assert.equal(generations, 0);
    saveAiConfig(projectId, { features: { classify_replies: false, auto_reply: true } });
    inChat('When do you open?');
    due(); await drain();
    assert.equal(generations, 1);
    assert.equal(aiCount(), 1);

    inChat('Are you still open?');
    due(); await drain();
    assert.equal(generations, 1, 'default mode sends only the first reply');
    const chatId = db.prepare('SELECT id FROM wa_inbox_chats WHERE project_id = ?').get(projectId).id;
    const enable = () => db.prepare("UPDATE wa_inbox_chats SET ai_reply_mode = 'enabled' WHERE id = ? AND project_id = ?").run(chatId, projectId);
    enable();
    inChat('Do I need an appointment?');
    I._onEvent({ projectId, type: 'chat_read', phone });
    due(); await drain();
    assert.equal(generations, 1, 'a synchronized phone read takes over');
    enable();
    inChat('Stop messaging me');
    due(); await drain();
    assert.equal(generations, 1);

    inChat('Are you open tomorrow?');
    beforeAnswer = () => I.recordOutbound({ projectId, phone, waMsgId: 'AUTO_HUMAN', text: 'A teammate answered.', source: 'inbox' });
    due(); await drain();
    assert.equal(generations, 2);
    assert.equal(aiCount(), 1);
    enable();
    I._onEvent(event(incoming('I answered on my phone', {
      key: { id: 'PHONE_TAKEOVER', fromMe: true, remoteJid: `${phone}@s.whatsapp.net` },
    }), { projectId, phone }));
    assert.equal(db.prepare('SELECT ai_reply_mode FROM wa_inbox_chats WHERE id = ?').get(chatId).ai_reply_mode, 'paused');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('matched reply and handoff rules leave a contact timeline and handoff creates a task without sending', async () => {
  const { createProject } = await import('../db.js');
  const { saveAiConfig } = await import('../lib/ai.js');
  const { initAiFeatures } = await import('../lib/aiFeatures.js');
  const { drain } = await import('../worker/index.js');
  const projectId = createProject('Reply rule handoff test').id;
  const stageId = db.prepare('SELECT id FROM stages WHERE project_id = ? LIMIT 1').get(projectId).id;
  const phone = '966507650321';
  const otherPhone = '966507650322';
  const contactId = 'lead_handoff_test';
  const sentCount = sentLog.length;
  db.prepare('INSERT INTO leads (id, name, phone, phone_valid, stage_id, created_at, project_id) VALUES (?, ?, ?, 1, ?, ?, ?)')
    .run(contactId, 'Handoff contact', phone, stageId, Date.now(), projectId);
  saveAiConfig(projectId, {
    provider: 'openai', base_url: 'http://127.0.0.1:1999', model: 'test', business: 'We open at 9.',
    features: { classify_replies: false, auto_reply: true },
    reply_rules: [{ when: 'they ask about opening hours', then: 'give the opening time' },
      { when: 'they need a new quote', action: 'handoff', then: 'Ask sales to confirm the quote' }],
  });
  const realFetch = globalThis.fetch;
  let decision;
  globalThis.fetch = async (_url, { body }) => {
    assert.match(JSON.parse(body).messages[0].content, /hand off to a teammate/);
    return Response.json({ choices: [{ message: { content: JSON.stringify(decision) } }] });
  };
  const send = async (address, text) => {
    I._onEvent(event(incoming(text, {
      key: { id: `RULE${++waId}`, fromMe: false, remoteJid: `${address}@s.whatsapp.net` },
      messageTimestamp: undefined,
    }), { projectId, phone: address }));
    db.prepare("UPDATE queue SET run_at = 0 WHERE project_id = ? AND type = 'ai.auto_reply'").run(projectId);
    await drain();
  };
  try {
    initAiFeatures();
    decision = { rule_number: 1, reply: 'Automated assistant: We open at 9.' };
    await send(phone, 'When do you open?');
    assert.equal(sentLog.length, sentCount + 1);
    const first = db.prepare('SELECT body FROM activities WHERE project_id = ? AND entity_id = ?').get(projectId, contactId);
    assert.match(first.body, /rule 1 .*Automated reply sent/);

    decision = { rule_number: 20, reply: 'Invalid rule' };
    await send(otherPhone, 'Could you help?');
    assert.equal(sentLog.length, sentCount + 1, 'a non-configured rule cannot send');

    db.prepare("UPDATE wa_inbox_chats SET ai_reply_mode = 'enabled' WHERE project_id = ? AND phone = ?").run(projectId, phone);
    decision = { rule_number: 2, reply: 'A model-proposed reply despite the handoff rule.' };
    await send(phone, 'Can you send me a new quote?');
    assert.equal(sentLog.length, sentCount + 1, 'the stored handoff action takes precedence over model text');
    assert.equal(db.prepare('SELECT ai_reply_mode FROM wa_inbox_chats WHERE project_id = ? AND phone = ?').get(projectId, phone).ai_reply_mode, 'paused');
    const [task] = db.prepare('SELECT * FROM tasks WHERE project_id = ? AND entity_id = ?').all(projectId, contactId);
    assert.match(task.notes, /Ask sales to confirm the quote/);
    const timeline = db.prepare('SELECT body, meta FROM activities WHERE project_id = ? AND entity_id = ? ORDER BY rowid DESC')
      .get(projectId, contactId);
    assert.match(timeline.body, /rule 2 .*AI paused/);
    assert.equal(JSON.parse(timeline.meta).task_id, task.id);
    await send(phone, 'Could you confirm my quote?');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM tasks WHERE project_id = ? AND entity_id = ?').get(projectId, contactId).count, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});
