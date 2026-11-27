// Pingo Meeting Notes — main process. Owns the window, the system-audio permission (Windows loopback), the saved
// Pingo address + personal access token (encrypted with the OS keychain), and every call to Pingo: the page never
// talks to the network except to download the speech model once.
const { app, BrowserWindow, ipcMain, session, desktopCapturer, safeStorage, shell, protocol, net } = require('electron');
const { pathToFileURL } = require('url');
const fs = require('fs');
const path = require('path');
const { Pingo } = require('./pingo-api');
const { createModelStore } = require('./models');

// The page is served from app://ui/ (a secure origin: the microphone, screen-audio sharing, WebGPU and module workers need one)
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
const UI_DIR = path.join(__dirname, 'renderer');

const rendererTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
};
const rendererHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

let modelFile = null;

const CONFIG = () => path.join(app.getPath('userData'), 'config.json');
let win = null;
let client = null;
let config = { url: '', workspace: '', token: '', model: 'auto', language: 'auto', meName: 'Me' };

function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG(), 'utf8'));
    let token = '';
    if (raw.token_enc && safeStorage.isEncryptionAvailable()) token = safeStorage.decryptString(Buffer.from(raw.token_enc, 'base64'));
    config = { ...config, ...raw, token };
    delete config.token_enc;
  } catch {}
  client = config.url && config.token ? new Pingo(config.url, config.token) : null;
}

function saveConfig() {
  const out = { ...config, token: undefined };
  if (config.token) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows could not protect the token on this PC');
    out.token_enc = safeStorage.encryptString(config.token).toString('base64');
  }
  fs.mkdirSync(path.dirname(CONFIG()), { recursive: true });
  fs.writeFileSync(CONFIG(), JSON.stringify(out, null, 1));
}

function createWindow() {
  win = new BrowserWindow({
    width: 460, height: 720, minWidth: 360, minHeight: 200, title: 'Pingo Meeting Notes', backgroundColor: '#18181b', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadURL('app://ui/index.html');
  // Links open in the normal browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://ui/')) e.preventDefault(); });
}

app.whenReady().then(() => {
  loadConfig();
  modelFile = createModelStore({ dir: path.join(app.getPath('userData'), 'models'), fetch: (u) => net.fetch(u), onProgress: (p) => win?.webContents.send('model:progress', p) });
  protocol.handle('app', async (req) => {
    const { host, pathname } = new URL(req.url);
    if (host === 'ui' && pathname.startsWith('/models/')) return modelFile(decodeURIComponent(pathname.slice('/models/'.length)));
    const file = path.normalize(path.join(UI_DIR, decodeURIComponent(pathname)));
    if (host !== 'ui' || !file.startsWith(UI_DIR + path.sep)) return new Response('Not found', { status: 404 });
    try {
      const response = await net.fetch(pathToFileURL(file).toString());
      const headers = new Headers(response.headers);
      for (const [name, value] of Object.entries(rendererHeaders)) headers.set(name, value);
      const type = rendererTypes[path.extname(file)];
      if (type) headers.set('Content-Type', type);
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
  // getDisplayMedia from the page gets the whole PC's sound (what the other people in the meeting say). Windows only.
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    desktopCapturer.getSources({ types: ['screen'] }).then(sources => callback({ video: sources[0], audio: 'loopback' })).catch(() => callback({}));
  });
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(['media', 'display-capture'].includes(permission)));
  createWindow();
});
app.on('window-all-closed', () => app.quit());

const handle = (name, fn) => ipcMain.handle(name, async (e, ...args) => {
  try { return { ok: true, data: await fn(...args) }; } catch (err) { log(`${name}: ${err.message || err}`); return { ok: false, error: err.message || String(err) }; }
});
const needClient = () => { if (!client) throw new Error('Connect to Pingo first'); return client; };

// A small log next to the settings, for when something goes wrong on a user's PC
const LOG = () => path.join(app.getPath('userData'), 'pingo.log');
function log(line) {
  try {
    const f = LOG();
    if (fs.existsSync(f) && fs.statSync(f).size > 1e6) fs.renameSync(f, `${f}.1`);
    fs.appendFileSync(f, `${new Date().toISOString()} ${String(line).slice(0, 2000)}\n`);
  } catch {}
}
process.on('uncaughtException', (e) => log(`main error: ${e.stack || e.message}`));
handle('app:log', (line) => { log(line); return true; });

handle('config:get', () => ({ url: config.url, workspace: config.workspace, hasToken: !!config.token, model: config.model, language: config.language, meName: config.meName }));
handle('config:connect', async ({ url, token }) => {
  const c = new Pingo(url, token || config.token);
  const workspaces = await c.workspaces();
  config.url = c.base; if (token) config.token = token;
  if (!workspaces.some(w => w.id === config.workspace)) config.workspace = workspaces[0]?.id || '';
  client = c;
  saveConfig();
  return { workspaces, workspace: config.workspace };
});
handle('config:set', (patch) => {
  for (const k of ['workspace', 'model', 'language', 'meName']) if (patch[k] !== undefined) config[k] = String(patch[k]).slice(0, 100);
  saveConfig();
  return true;
});
handle('config:forget', () => { config.token = ''; client = null; saveConfig(); return true; });
handle('ld:workspaces', () => needClient().workspaces());
handle('ld:contacts', (q) => needClient().contacts(config.workspace, q));
handle('ld:match', (url) => needClient().match(config.workspace, url));
handle('ld:start', (m) => needClient().startMeeting(config.workspace, m));
handle('ld:segments', (id, list) => needClient().addSegments(config.workspace, id, list));
handle('ld:end', (id) => needClient().endMeeting(config.workspace, id));
handle('ld:open', (meeting) => shell.openExternal(`${config.url}/p/${encodeURIComponent(config.workspace)}/${meeting.lead_id ? `contact/${encodeURIComponent(meeting.lead_id)}` : 'followups/meetings'}`));
handle('win:float', (on) => { win.setAlwaysOnTop(!!on, 'screen-saver'); if (on) win.setSize(520, 220); else win.setSize(460, 720); return true; });
