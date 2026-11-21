// The only bridge between the page and the main process: named calls, no Node in the page.
const { contextBridge, ipcRenderer } = require('electron');
const call = (name) => (...args) => ipcRenderer.invoke(name, ...args).then(r => { if (!r.ok) throw new Error(r.error); return r.data; });
contextBridge.exposeInMainWorld('ld', {
  getConfig: call('config:get'), connect: call('config:connect'), setConfig: call('config:set'), forget: call('config:forget'),
  workspaces: call('ld:workspaces'), contacts: call('ld:contacts'), match: call('ld:match'),
  log: call('app:log'), onModelProgress: (fn) => ipcRenderer.on('model:progress', (e, p) => fn(p)),
  start: call('ld:start'), segments: call('ld:segments'), end: call('ld:end'), open: call('ld:open'), float: call('win:float'),
});
