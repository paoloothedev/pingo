import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditWebsite } from '../lib/websiteAudit.js';

const publicAddress = { address: '93.184.215.14', family: 4 };
const lookup = async () => [publicAddress];

function preview(pages, { screenshot = async () => '/9j/2Q==', close = async () => {} } = {}) {
  return async () => ({
    inspect: async key => pages[key], screenshot, close,
  });
}

test('reviews at most three pages and uses only same-origin, labeled supporting pages', async () => {
  const calls = [];
  const pages = {
    '/': { title: 'Practice name', blocks: [], viewport: false, signals: { services: true }, links: [
      { href: 'https://another-company.com/contact', label: 'Contact' },
      { href: '/contact?tracking=1#details', label: 'Contact us' },
      { href: '/services', label: 'Services' },
      { href: '/hours', label: 'Opening hours' },
    ] },
    '/contact': { title: 'Contact', signals: { contact: true }, links: [], blocks: [] },
    '/services': { title: 'Services', signals: { services: true }, links: [], blocks: [] },
  };
  const result = await auditWebsite('https://clinic.com/?unused=1', {
    lookup, preview: preview(pages),
    request: async (url, address) => {
      assert.deepEqual(address, publicAddress);
      calls.push(url.href);
      return { status: 200, html: url.pathname };
    },
  });
  assert.equal(result.status, 'checked');
  assert.deepEqual(calls, ['https://clinic.com/', 'https://clinic.com/contact', 'https://clinic.com/services']);
  assert.deepEqual(result.pages.map(page => page.title), ['Practice name', 'Contact', 'Services']);
  assert.deepEqual(result.findings.map(finding => finding.title), [
    'Mobile viewport declaration', 'Booking action is hard to find', 'Opening hours are hard to find',
  ]);
  assert.equal(result.screenshot, '/9j/2Q==');
});

test('rejects private addresses, non-web URLs and mixed DNS answers before opening a connection', async () => {
  let attempts = 0;
  const request = async () => { attempts++; };
  const mixed = async () => [publicAddress, { address: '10.0.0.3', family: 4 }];
  for (const url of [
    'ftp://clinic.com', 'http://localhost/', 'http://127.1/', 'http://0x7f000001/', 'http://192.168.2.1/',
    'http://100.64.2.1/', 'http://169.254.169.254/', 'http://168.63.129.16/', 'http://[::1]/', 'http://[::ffff:7f00:1]/',
    'http://[2001:db8::1]/', 'http://[2002:7f00:1::]/', 'https://clinic.com:8000/', 'https://someone:secret@clinic.com/',
  ]) {
    assert.equal((await auditWebsite(url, { lookup, request })).status, 'unavailable', url);
  }
  assert.equal((await auditWebsite('clinic.com', { lookup: mixed, request })).status, 'unavailable');
  assert.equal((await auditWebsite(' ', { lookup, request })).status, 'missing');
  assert.equal(attempts, 0);
});

test('revalidates redirects and delivers findings when the screenshot is unavailable', async () => {
  const calls = [];
  const blocked = await auditWebsite('clinic.com', {
    lookup: async host => host === 'clinic.com' ? [publicAddress] : [{ address: '172.16.1.2', family: 4 }],
    request: async url => {
      calls.push(url.href);
      return { status: 302, location: 'https://redirect.clinic.com/contact' };
    },
  });
  assert.deepEqual(calls, ['https://clinic.com/']);
  assert.equal(blocked.status, 'unavailable');

  let closed = false;
  const pages = { home: { title: 'Home', links: [], blocks: [], signals: {}, viewport: true } };
  const result = await auditWebsite('clinic.com', {
    lookup, request: async () => ({ status: 200, html: 'home' }),
    preview: preview(pages, {
      screenshot: async () => { throw new Error('screenshot unavailable'); },
      close: async () => { closed = true; },
    }),
  });
  assert.equal(result.status, 'checked');
  assert.equal(result.screenshot, null);
  assert.equal(result.findings.length, 3);
  assert.ok(closed);
});
