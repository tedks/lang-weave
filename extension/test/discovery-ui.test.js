import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';

const settle = async (predicate) => {
  for (let n = 0; n < 100; n++) {
    if (predicate()) return;
    await new Promise((done) => setTimeout(done, 1));
  }
  throw new Error('Discovery UI did not settle');
};

test('popup explicitly opts in, displays evidence as text and sends only the token before offering review', async () => {
  const saved = { window: globalThis.window, document: globalThis.document, chrome: globalThis.chrome };
  const win = new Window({ url: 'chrome-extension://demo/src/popup.html' });
  win.document.write(readFileSync(new URL('../src/popup.html', import.meta.url), 'utf8'));
  const $ = (id) => win.document.getElementById(id);
  const settings = { enabled: true, gradual: true, newSitesEnabled: true, siteOverrides: {} };
  const events = [];
  let allowed = false;
  globalThis.window = win;
  globalThis.document = win.document;
  globalThis.chrome = {
    tabs: { query: async () => [{ id: 12, url: 'https://reading.example/story' }], sendMessage: async () => ({}) },
    windows: { getCurrent: async () => ({ id: 8 }) },
    runtime: { async sendMessage(msg) {
      events.push(msg);
      if (msg.type === 'status') return { config: { settings, language: 'es', consent: 'agreed', hasKey: true,
        origins: ['<all_urls>'] }, review: { due: 0, new: 1 } };
      if (msg.type === 'save') Object.assign(settings, msg.settings);
      if (msg.type === 'getDiscovery') return { offer: { token: 'opaque', expiresAt: Date.now() + 25000, source: 'thimble', target: 'dedal',
        sense: 'finger guard <button>for sewing</button>', context: 'a thimble beside' } };
      if (msg.type === 'keepDiscovery') return allowed ? { ok: true, id: 'saved' } : { ok: false };
      return null;
    } },
  };
  try {
    await import('../src/popup.js?discovery');
    await settle(() => !$('discoveryPanel').hidden);
    expect($('pageDiscovery').checked).toBe(false);
    expect($('discoverySuggestion').hidden).toBe(true);
    expect(events.some((e) => e.type === 'getDiscovery')).toBe(false);
    $('pageDiscovery').click();
    await settle(() => !$('discoverySuggestion').hidden);
    expect(events).toContainEqual({ type: 'save', settings: { pageDiscovery: true } });
    expect($('discoveryPair').textContent).toBe('thimble → dedal');
    expect($('discoverySense').querySelector('button')).toBeNull();
    expect($('discoveryContext').textContent).toContain('a thimble beside');
    expect(events.some((e) => e.type === 'keepDiscovery')).toBe(false);
    $('keepDiscovery').click();
    await settle(() => $('discoveryStatus').textContent.includes('expired'));
    expect(events.at(-1)).toEqual({ type: 'keepDiscovery', tabId: 12, token: 'opaque' });
    expect($('reviewDiscovery').hidden).toBe(true);
    allowed = true;
    $('pageDiscovery').dispatchEvent(new win.Event('change'));
    await settle(() => !$('discoverySuggestion').hidden);
    $('keepDiscovery').click();
    await settle(() => !$('reviewDiscovery').hidden);
    expect($('discoverySuggestion').hidden).toBe(true);
    $('reviewDiscovery').click();
    await settle(() => events.at(-1).type === 'openReview');
    expect(events.at(-1)).toEqual({ type: 'openReview', windowId: 8, discoveryId: 'saved' });
  } finally {
    Object.assign(globalThis, saved);
    win.happyDOM.cancelAsync();
  }
});

test('only the worker can verify a current offer, on a live eligible text node outside links, code and hidden text', async () => {
  const win = new Window({ url: 'https://reading.example/story' });
  const id = 'discovery-reader';
  const config = { settings: { enabled: true, gradual: true, pageDiscovery: true, siteOverrides: {}, newSitesEnabled: true },
    level: 1, revision: 'test', language: 'es', origins: ['<all_urls>'], hasKey: true, paused: false };
  const listeners = [], items = [], dismissed = [];
  let tick;
  const overrides = {
    window: win, document: win.document, location: win.location, MutationObserver: win.MutationObserver,
    setInterval(fn) { tick = fn; return 1; }, setTimeout: win.setTimeout.bind(win), clearTimeout: win.clearTimeout.bind(win),
    IntersectionObserver: class {
      constructor(fn, opts) { if (opts.rootMargin) this.fn = fn; }
      observe(target) { if (this.fn) queueMicrotask(() => this.fn([{ isIntersecting: true, target }])); }
      unobserve() {}
      disconnect() {}
    },
    chrome: { runtime: { id, onMessage: { addListener(fn) { listeners.push(fn); } },
      async sendMessage(msg) {
        if (msg.type === 'config') return config;
        if (msg.type === 'discoveryGone') dismissed.push(msg.token);
        if (msg.type === 'swaps') {
          items.push(...msg.items);
          return { results: Object.fromEntries(msg.items.map(({ key }) => [key, []])) };
        }
        return { ok: true };
      } } },
  };
  const saved = Object.fromEntries(Object.keys(overrides).map((name) => [name, globalThis[name]]));
  Object.assign(globalThis, overrides);
  const verify = (source, initial = true, sender = 'background') => {
    const key = items.find((item) => item.text.includes(source))?.key;
    let response;
    for (const listener of listeners) listener({ type: 'discoveryAlive', key, token: 'one',
      expiresAt: Date.now() + 25000, source, initial, url: win.location.href },
    { id, url: `chrome-extension://${id}/src/${sender}.js` }, (result) => { response = result; });
    return response?.ok;
  };
  try {
    win.document.body.innerHTML = `<p>Here is a <em>thimble</em> for sewing on buttons.</p>
      <p>He found another <a href="#">needle</a> beside the scissors.</p>
      <p>Today our <code>spool</code> sits on this table.</p>
      <p>The <span style="display:none">seam</span> is long and very neat.</p>`;
    await import('../src/content.js?discovery');
    await win.happyDOM.waitUntilComplete();
    expect(items).toHaveLength(4);
    for (const source of ['needle', 'spool', 'seam']) expect(verify(source)).toBe(false);
    expect(verify('thimble', true, 'popup')).toBeUndefined();
    expect(verify('thimble', false)).toBe(false);
    expect(verify('thimble')).toBe(true);
    expect(verify('thimble', false)).toBe(true);
    const el = win.document.querySelector('em');
    el.style.visibility = 'hidden';
    tick();
    expect(dismissed).toEqual(['one']);
    expect(verify('thimble', false)).toBe(false);
    el.style.visibility = 'visible';
    expect(verify('thimble')).toBe(true);
    el.textContent = 'ribbon';
    expect(verify('thimble', false)).toBe(false);
    await settle(() => dismissed.length === 2);
  } finally {
    win.happyDOM.cancelAsync();
    Object.assign(globalThis, saved);
  }
});
