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
  const saved = { document: globalThis.document, chrome: globalThis.chrome };
  const win = new Window({ url: 'chrome-extension://demo/src/popup.html' });
  win.document.write(readFileSync(new URL('../src/popup.html', import.meta.url), 'utf8'));
  const $ = (id) => win.document.getElementById(id);
  const settings = { enabled: true, gradual: true, newSitesEnabled: true, siteOverrides: {} };
  const events = [];
  let allowed = false;
  globalThis.document = win.document;
  globalThis.chrome = {
    tabs: { query: async () => [{ id: 12, url: 'https://reading.example/story' }], sendMessage: async () => ({}) },
    windows: { getCurrent: async () => ({ id: 8 }) },
    runtime: { async sendMessage(msg) {
      events.push(msg);
      if (msg.type === 'status') return { config: { settings, language: 'es', consent: 'agreed', hasKey: true,
        origins: ['<all_urls>'] }, review: { due: 0, new: 1 } };
      if (msg.type === 'save') Object.assign(settings, msg.settings);
      if (msg.type === 'getDiscovery') return { offer: { token: 'opaque', source: 'thimble', target: 'dedal',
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
