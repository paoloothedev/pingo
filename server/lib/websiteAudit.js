import dns from 'node:dns/promises';
import { existsSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { chromium } from 'playwright';

const MAX_HTML = 768 * 1024;
const MAX_PREVIEW = 180_000;
const MAX_PAGES = 3;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const BLOCKED_SUFFIX = /(^|\.)(localhost|local|internal|lan|home|arpa|onion|test|invalid|example)$/i;

function publicUrl(raw, base) {
  if (typeof raw !== 'string' || raw.length > 2048) throw new Error('Invalid website address');
  const url = new URL(raw, base);
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
      (!isIP(host) && (!host.includes('.') || BLOCKED_SUFFIX.test(host)))) {
    throw new Error('Website must use a public HTTP or HTTPS address');
  }
  // Stored links can include tracking or account identifiers. Review the public page path.
  url.hash = '';
  url.search = '';
  return url;
}

function isPublicIp(address) {
  if (isIP(address) === 4) {
    if (address === '168.63.129.16') return false; // Azure host services
    const [a, b, c] = address.split('.').map(Number);
    return a > 0 && a < 224 && ![10, 127].includes(a) &&
      !(a === 100 && b >= 64 && b <= 127) &&
      !(a === 169 && b === 254) &&
      !(a === 172 && b >= 16 && b <= 31) &&
      !(a === 192 && (b === 168 || (b === 0 && [0, 2].includes(c)) || (b === 88 && c === 99))) &&
      !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
      !(a === 203 && b === 0 && c === 113);
  }
  if (isIP(address) !== 6 || address.includes('%')) return false;
  // Canonicalize to handle compressed and expanded spellings consistently.
  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const [first, second = '', third = ''] = canonical.split(':');
  const a = Number.parseInt(first, 16);
  const b = Number.parseInt(second, 16) || 0;
  const c = Number.parseInt(third, 16) || 0;
  // Limit to global unicast. Exclude translation, tunnelling, special-use and documentation ranges.
  return a >= 0x2000 && a < 0x4000 && a !== 0x2002 &&
    !(a === 0x2001 && (b < 0x200 || b === 0x0db8)) &&
    !(a === 0x3fff && b < 0x1000) &&
    !(a === 0x2620 && b === 0x004f && c === 0x8000);
}

async function resolvePublic(url, lookup, signal) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const ipFamily = isIP(host);
  let results;
  if (ipFamily) results = [{ address: host, family: ipFamily }];
  else {
    signal.throwIfAborted();
    let onAbort;
    try {
      const deadline = new Promise((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      results = await Promise.race([lookup(host, { all: true }), deadline]);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }
  if (!Array.isArray(results) || !results.length ||
      results.some(({ address, family }) => isIP(address) !== family || !isPublicIp(address))) {
    throw new Error('Website resolves to an unsupported address');
  }
  return results.find(({ family }) => family === 4) || results[0];
}

function requestPage(url, pinned, signal) {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).get(url, {
      signal, agent: false, family: pinned.family, autoSelectFamily: false,
      lookup: (_host, options, callback) => {
        if (options.all) callback(null, [pinned]);
        else callback(null, pinned.address, pinned.family);
      },
      headers: {
        'User-Agent': 'Pingo Website Review',
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Encoding': 'identity',
      },
    }, response => {
      response.once('error', reject);
      const status = response.statusCode;
      if (REDIRECTS.has(status)) {
        response.destroy();
        resolve({ status, location: response.headers.location });
        return;
      }
      const type = response.headers['content-type'] || '';
      const encoding = response.headers['content-encoding'];
      if (status < 200 || status >= 300 || !/^(text\/html|application\/xhtml\+xml)(;|$)/i.test(type) ||
          (encoding && encoding !== 'identity') || Number(response.headers['content-length']) > MAX_HTML) {
        response.destroy();
        reject(new Error('Page returned no readable HTML'));
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_HTML) {
          response.destroy(new Error('Page was too large to review'));
          return;
        }
        chunks.push(chunk);
      });
      response.once('end', () => resolve({ status, html: Buffer.concat(chunks).toString('utf8') }));
    });
    request.once('error', reject);
  });
}

async function loadPage(start, lookup, request, allowedOrigin = null) {
  const signal = AbortSignal.timeout(6500);
  let url = start;
  for (let redirect = 0; redirect <= 3; redirect++) {
    if (allowedOrigin && url.origin !== allowedOrigin) throw new Error('Supporting page redirected to a different website');
    const resolved = await resolvePublic(url, lookup, signal);
    const result = await request(url, resolved, signal);
    if (REDIRECTS.has(result.status) && result.location) {
      url = publicUrl(result.location, url);
      continue;
    }
    if (typeof result.html === 'string' && result.html.trim()) return { url, html: result.html };
    throw new Error('Page was unavailable');
  }
  throw new Error('Too many redirects');
}

const REVIEW_TERMS = {
  contact: 'contact|get in touch|reach us|call us|اتصل بنا|تواصل معنا|اتصل|kontakt|contáct|contac|contactez',
  booking: 'book (now|an? |online|appointment)|booking|schedule (a|an) |make an appointment|reserv[ae]|rendez-vous|termin buchen|احجز|حجز موعد|预约',
  hours: 'opening hours|business hours|office hours|working hours|hours of operation|open(ing)? times|ساعات العمل|مواعيد العمل|horario|horaires|öffnungszeiten',
  services: 'services|treatments|what we do|our offerings|خدمات|العلاجات|servicios|prestations|leistungen',
};
const MOBILE = { width: 390, height: 844 };

async function openPreview() {
  const executablePath = process.env.CHROMIUM || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
  const browser = await chromium.launch({
    executablePath, headless: true, timeout: 7000,
    args: ['--disable-background-networking', '--disable-dev-shm-usage'],
  });
  let context;
  try {
    context = await browser.newContext({ viewport: MOBILE, offline: true, serviceWorkers: 'block' });
    await context.route('**/*', route => route.abort());
    const page = await context.newPage();
    await page.setContent('<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><body></body>',
      { waitUntil: 'domcontentloaded', timeout: 3000 });
    return {
      async inspect(html) {
        return page.evaluate(({ html, terms }) => {
          // No scripts or external resources are loaded. Only text is copied into the preview below.
          const doc = new DOMParser().parseFromString(html, 'text/html');
          for (const n of doc.querySelectorAll('script,style,noscript,template,svg,[hidden],[aria-hidden="true"]')) n.remove();
          const clean = (text, limit) => (text || '').replace(/\s+/g, ' ').trim().slice(0, limit);
          const links = Array.from(doc.querySelectorAll('a[href]')).slice(0, 400).map(link => ({
            href: clean(link.getAttribute('href'), 2048), label: clean(link.textContent, 180),
          }));
          const visibleText = clean(doc.body.textContent, 150_000);
          const semantic = visibleText + ' ' + links.map(link => `${link.label} ${link.href.replace(/[-_/]/g, ' ')}`).join(' ');
          const signals = Object.fromEntries(Object.entries(terms).map(([key, term]) => [key, new RegExp(term, 'iu').test(semantic)]));
          signals.contact ||= links.some(link => /^(tel:|mailto:|https:\/\/(wa\.me|api\.whatsapp\.com)\/)/i.test(link.href)) ||
            /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(visibleText);
          signals.hours ||= !!doc.querySelector('[itemprop="openingHours"],[itemtype$="/OpeningHoursSpecification"]');
          const blocks = [];
          for (const n of doc.querySelectorAll('h1,h2,h3,p,li,address,a,button,summary')) {
            if (n.parentElement?.closest('li,p,address,summary')) continue;
            const text = clean(n.textContent || n.getAttribute('aria-label'), 240);
            if (text && !blocks.some(block => block.text === text)) blocks.push({ text, kind: n.tagName.toLowerCase() });
            if (blocks.length >= 24) break;
          }
          return {
            title: clean(doc.title, 160), links, signals, blocks,
            viewport: /width\s*=\s*device-width/i.test(doc.querySelector('meta[name="viewport" i]')?.content || ''),
          };
        }, { html, terms: REVIEW_TERMS });
      },
      async screenshot(title, host, blocks) {
        await page.evaluate(({ title, host, blocks }) => {
          const add = (parent, tag, text) => {
            const n = document.createElement(tag);
            n.textContent = text;
            n.dir = 'auto';
            parent.append(n);
            return n;
          };
          const styles = document.createElement('style');
          styles.textContent = `
            body { margin:0; background:#f1f5f9; color:#172b42; font:15px/1.55 system-ui,sans-serif; }
            header { background:#17364c; color:#fff; padding:20px; }
            header small { display:block; color:#d5e6f4; font-size:12px; }
            header h1 { font-size:20px; margin:6px 0 0; overflow-wrap:anywhere; }
            main { margin:14px; background:#fff; border-radius:12px; padding:20px; overflow-wrap:anywhere; }
            main h1,main h2,main h3 { margin:14px 0 4px; line-height:1.3; }
            main p { margin:6px 0; }
            main span { display:inline-block; margin:3px 6px 3px 0; padding:3px 8px; color:#103b5a; background:#eaf2fa; border-radius:5px; }
          `;
          document.head.append(styles);
          document.body.replaceChildren();
          const header = document.createElement('header');
          document.body.append(header);
          add(header, 'small', 'Mobile text preview · styles and media omitted');
          add(header, 'h1', title || host);
          if (title && host) add(header, 'small', host);
          const main = document.createElement('main');
          document.body.append(main);
          for (const { kind, text } of blocks) {
            const tag = ['h1', 'h2', 'h3'].includes(kind) ? kind : (['a', 'button'].includes(kind) ? 'span' : 'p');
            add(main, tag, text);
          }
          if (!blocks.length) add(main, 'p', 'No prominent text was found in the page HTML.');
        }, { title, host, blocks });
        const data = (await page.screenshot({ type: 'jpeg', quality: 72, timeout: 4000 })).toString('base64');
        return data.length <= MAX_PREVIEW ? data : null;
      },
      async close() { await browser.close(); },
    };
  } catch (error) {
    await browser.close().catch(() => {});
    throw error;
  }
}

function reviewLinks(home, root) {
  const chosen = new Set([root.href]);
  for (const type of ['contact', 'booking', 'services', 'hours']) {
    const matcher = new RegExp(REVIEW_TERMS[type], 'iu');
    for (const { href, label } of home.links) {
      if (!matcher.test(`${label} ${href.replace(/[-_/]/g, ' ')}`)) continue;
      let link;
      try { link = publicUrl(href, root); } catch { continue; }
      if (link.origin !== root.origin || chosen.has(link.href)) continue;
      chosen.add(link.href);
      break;
    }
    if (chosen.size >= MAX_PAGES) break;
  }
  return [...chosen].slice(1).map(href => new URL(href));
}

const RULES = [
  ['Mobile viewport declaration', 'The first page has no viewport declaration using device-width.'],
  ['Booking action is hard to find', 'No clearly labeled booking action was detected in the checked page HTML.', 'booking'],
  ['Contact details are hard to find', 'No phone, email, or clearly labeled contact action was detected in the checked page HTML.', 'contact'],
  ['Opening hours are hard to find', 'No clearly labeled opening hours were detected in the checked page HTML.', 'hours'],
  ['Services are hard to find', 'No clearly labeled services were detected in the checked page HTML.', 'services'],
];

export async function auditWebsite(raw, { lookup = dns.lookup, request = requestPage, preview = openPreview } = {}) {
  const unavailable = { status: 'unavailable', url: null, pages: [], findings: [], screenshot: null };
  if (typeof raw !== 'string' || !raw.trim()) return { ...unavailable, status: 'missing' };
  let url;
  let browser;
  try {
    const value = raw.trim();
    url = publicUrl(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`);
    const root = await loadPage(url, lookup, request);
    url = root.url;
    browser = await preview();
    const home = await browser.inspect(root.html);
    const pages = [{ url: url.href, title: home.title }];
    const observed = [home];
    for (const target of reviewLinks(home, url)) {
      let secondary;
      try {
        secondary = await loadPage(target, lookup, request, url.origin);
        if (pages.some(page => page.url === secondary.url.href)) continue;
        const details = await browser.inspect(secondary.html);
        pages.push({ url: secondary.url.href, title: details.title });
        observed.push(details);
      } catch { /* Unavailable optional pages are omitted from evidence. */ }
    }
    const findings = RULES.filter(([, , key]) => key ? !observed.some(page => page.signals[key]) : !home.viewport)
      .slice(0, 3).map(([title, evidence]) => ({ title, evidence, url: url.href }));
    let screenshot = null;
    try { screenshot = await browser.screenshot(home.title, url.hostname, home.blocks); } catch { /* HTML findings remain usable. */ }
    return { status: 'checked', url: url.href, pages, findings, screenshot };
  } catch {
    return { ...unavailable, url: url?.href || null };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}
