import { test, expect } from 'bun:test';
import { consentRecord } from '../src/consent.js';
import { hashKey } from '../src/hash.js';
import { localDay } from '../src/events.js';
import { validateStorageSettings } from '../src/portability.js';

const text = 'We found a thimble beside the thread and practiced today.';
const candidate = { o: 'thimble', f: 'dedal', g: 'finger guard for sewing', ctx: 'a thimble beside' };
const until = async (condition) => {
  for (let i = 0; i < 100; i++) {
    if (condition()) return;
    await new Promise((done) => setTimeout(done, 1));
  }
  throw new Error('Badge did not settle');
};

async function fixture(run) {
  const saved = { chrome: globalThis.chrome, fetch: globalThis.fetch };
  const data = { settings: { gradual: true, newWordsPerDay: 2 }, geminiConsent: consentRecord(true), apiKey: 'fixture' };
  const tab = { id: 7, windowId: 1, url: 'https://reading.example/story', title: 'Sewing', active: true };
  const id = 'discovery-test';
  const getURL = (path) => `chrome-extension://${id}/${path}`;
  const page = { id, url: tab.url, tab, frameId: 0, documentId: 'doc-1', documentLifecycle: 'active' };
  const popup = { id, url: getURL('src/popup.html') };
  const review = { id, url: getURL('src/review.html') };
  const events = {}, requests = [], badges = {}, writes = [];
  const on = (name) => ({ addListener(fn) { (events[name] ||= []).push(fn); } });
  const fire = (name, ...args) => Promise.all((events[name] || []).map((fn) => fn(...args)));
  const controls = { alive: true, swaps: [], origins: ['<all_urls>'] };
  const send = (msg, sender = popup) => new Promise((resolve) => {
    if (!events.message.some((fn) => fn(msg, sender, resolve))) resolve(undefined);
  });
  const read = async (passage = text) => {
    const { revision } = await send({ type: 'config' }, page);
    const key = `${revision}:${hashKey(passage)}`;
    return send({ type: 'swaps', revision, items: [{ key, text: passage }] }, page);
  };
  const get = async () => (await send({ type: 'getDiscovery', tabId: tab.id })).offer;
  const keep = (token, sender) => send({ type: 'keepDiscovery', token, tabId: tab.id, target: 'forged' }, sender);
  const toggle = (pageDiscovery) => send({ type: 'save', settings: { pageDiscovery } });
  globalThis.chrome = {
    storage: { onChanged: on('storage'), local: {
      async setAccessLevel() {},
      async get(keys) {
        const pick = keys == null ? Object.keys(data) : [keys].flat();
        return structuredClone(Object.fromEntries(pick.filter((k) => k in data).map((k) => [k, data[k]])));
      },
      async set(patch) {
        if (controls.fail && patch.personalVocabularyV1) throw new Error('Storage full');
        writes.push(structuredClone(patch));
        Object.assign(data, structuredClone(patch));
      },
      async remove(keys) { for (const key of [keys].flat()) delete data[key]; },
    } },
    runtime: { id, getURL, getManifest: () => ({ version: '0.0.0' }), onMessage: on('message'),
      onInstalled: on('installed'), onStartup: on('startup') },
    tabs: { get: async () => ({ ...tab }), query: async () => [tab], onRemoved: on('closed'),
      onUpdated: on('updated'), onActivated: on('activated'),
      async sendMessage(tabId, msg, dest) {
        if (msg.type !== 'discoveryAlive') return;
        controls.challenge = { tabId, msg, dest };
        if (controls.duringCheck) controls.duringCheck();
        return { ok: controls.alive && dest.documentId === page.documentId };
      } },
    action: {
      async setBadgeText({ tabId, text }) { badges[tabId] = { text }; },
      async setTitle({ tabId, title }) { badges[tabId].title = title; },
    },
    permissions: { getAll: async () => ({ origins: controls.origins }), onAdded: on('added'), onRemoved: on('revoked') },
    alarms: { onAlarm: on('alarm') },
    scripting: { getRegisteredContentScripts: async () => [], registerContentScripts: async () => {},
      updateContentScripts: async () => {}, unregisterContentScripts: async () => {} },
  };
  globalThis.fetch = async (url, init) => {
    if (url === getURL('manifest.json')) return { json: async () => ({ version: '0.0.0' }) };
    const body = JSON.parse(init.body);
    requests.push(body);
    const [{ id }] = JSON.parse(body.contents[0].parts[0].text.slice('Passages:\n'.length));
    const result = { passages: [{ id, swaps: controls.swaps }], discovery: { id, ...candidate } };
    if (controls.duringCall) await controls.duringCall();
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] }) };
  };
  try {
    await import(`../src/background.js?discovery-${crypto.randomUUID()}`);
    await run({ send, toggle, read, get, keep, tab, page, review, badges, requests, data, controls, fire, writes });
  } finally {
    await fire('closed', tab.id);
    await new Promise((done) => setTimeout(done, 0));
    Object.assign(globalThis, saved);
  }
}

test('zero matches, default off and cache hits add no requests. Keep once, review and reuse from personal alone', () =>
  fixture(async ({ send, toggle, read, get, keep, page, review, badges, requests, data, controls, writes }) => {
    const before = await send({ type: 'config' }, page);
    await read();
    expect(requests[0].generationConfig.responseSchema.properties.discovery).toBeUndefined();
    expect(await get()).toBeNull();
    await toggle(true);
    expect(data.settings.pageDiscovery).toBe(true);
    validateStorageSettings(data.settings);
    expect((await send({ type: 'config' }, page)).revision).toBe(before.revision);
    await read();
    const personalOnly = 'Mira tucked her thimble beside embroidered linen scraps.';
    await read(personalOnly);
    expect(requests).toHaveLength(1);
    await read(text + ' Another quilt awaits.');
    expect(requests[1].generationConfig.responseSchema.properties.discovery).toBeTruthy();
    await until(() => badges[7]?.text === '+');
    expect(badges[7].title).toBe('New Spanish word from this page. Open Lang Weave to review it.');
    const offer = await get();
    expect(offer).toMatchObject({ source: 'thimble', target: 'dedal', sense: candidate.g, context: candidate.ctx });
    expect(controls.challenge.dest).toEqual({ documentId: page.documentId, frameId: 0 });
    expect(JSON.stringify(writes)).not.toMatch(/thimble|dedal|finger guard|reading\.example|doc-1/);
    expect(await keep(offer.token, page)).toBeUndefined();
    expect(await keep('wrong')).toEqual({ ok: false });
    controls.fail = true;
    expect((await keep(offer.token)).error).toBe('Storage full');
    expect(data.personalVocabularyV1).toBeUndefined();
    controls.fail = false;
    const [saved, replay] = await Promise.all([keep(offer.token), keep(offer.token)]);
    expect(saved.ok).toBe(true);
    expect(replay.ok).toBe(false);
    await until(() => badges[7]?.text === '');
    const personal = data.personalVocabularyV1;
    expect(personal.entries).toHaveLength(1);
    expect(personal.entries[0]).toMatchObject({ id: saved.id, source: 'thimble', target: 'dedal', sense: candidate.g });
    expect(personal.history.es.learning.count).toBe(1);
    expect(personal.history.es.cards[saved.id].reviews).toBe(0);
    expect(JSON.stringify(personal)).not.toMatch(/thimble beside|reading\.example|doc-1/);
    const { card } = await send({ type: 'reviewNext' }, review);
    expect(card.en).toBe('thimble');
    expect((await send({ type: 'reviewReveal', ticket: card.ticket }, review)).answer.fr).toBe('dedal');
    expect((await send({ type: 'reviewRate', ticket: card.ticket, rating: 'medium' }, review)).ok).toBe(true);
    expect(requests).toHaveLength(2);
    controls.swaps = [candidate];
    const reused = await read(personalOnly);
    expect(Object.values(reused.results)[0][0]).toMatchObject({ word: 'dedal', status: 'active' });
    expect(requests[2].systemInstruction.parts[0].text).toContain('dedal = thimble');
    expect(JSON.stringify(requests[2])).not.toContain(candidate.g);
    expect(data.modelCalls.count).toBe(3);
    expect(await get()).toBeNull();
    expect(data.personalVocabularyV1.history.es.cards[saved.id].reviews).toBe(1);
  }));

test('shared slots include pending swaps, other scopes, rollback and backlog', () =>
  fixture(async ({ read, get, toggle, data, controls, requests, send }) => {
    await toggle(true);
    await send({ type: 'save', settings: { newWordsPerDay: 1 } });
    controls.swaps = [{ o: 'today', f: 'hoy' }];
    const result = await read();
    expect(Object.values(result.results)[0][0].introTicket).toBeTruthy();
    expect(await get()).toBeNull();
    expect(data.personalVocabularyV1).toBeUndefined();
    const ledger = data.recallReview;
    ledger.learning = { day: localDay(), count: 1, pending: [] };
    ledger.cards.hoy = { due: Date.now(), reviews: 1, interval: 1 };
    await read(text + ' Hand sewn.');
    expect(requests.at(-1).generationConfig.responseSchema.properties.discovery).toBeUndefined();
    ledger.learning = { day: '2999-01-01', count: 0, pending: [] };
    await read(text + ' Bright blue.');
    expect(await get()).toBeNull();
    ledger.learning.day = localDay();
    for (const word of ['y', 'pero', 'con', 'muy']) ledger.cards[word] = { ...ledger.cards.hoy };
    await read(text + ' Deep green.');
    expect(requests).toHaveLength(4);
    expect(requests.at(-1).generationConfig.responseSchema.properties.discovery).toBeUndefined();
    expect(await get()).toBeNull();
  }));

test('an active offer cannot survive a lost document, tab change, navigation, pause or a held revoke', () =>
  fixture(async ({ get, toggle, read, keep, page, controls, tab, fire, data, badges, send }) => {
    await toggle(true);
    for (const change of ['hidden', 'switch', 'navigation', 'different document', 'sensitive title',
      'slot spent', 'pause', 'turned off', 'source removed', 'revoked']) {
      await read(text + ' Version ' + change + '.');
      const offer = await get();
      expect([change, !!offer]).toEqual([change, true]);
      await until(() => badges[7]?.text === '+');
      if (change === 'hidden') controls.alive = false;
      if (change === 'switch') await fire('activated', { tabId: 9, windowId: 1 });
      if (change === 'navigation') await fire('updated', 7, { status: 'loading' });
      if (change === 'different document') page.documentId += '-new';
      if (change === 'sensitive title') tab.title = 'Medication advice';
      if (change === 'slot spent') data.recallReview = { version: 1, cards: {},
        learning: { day: localDay(), count: 2, pending: [] } };
      if (change === 'pause') await send({ type: 'save', settings: { enabled: false } });
      if (change === 'turned off') await toggle(false);
      if (change === 'source removed') await send({ type: 'discoveryGone', token: offer.token }, page);
      let revoked;
      if (change === 'revoked') controls.duringCheck = () => { revoked = fire('revoked'); };
      expect([change, (await keep(offer.token)).ok]).toEqual([change, false]);
      if (revoked) await revoked;
      expect(await get()).toBeNull();
      expect(data.personalVocabularyV1).toBeUndefined();
      await until(() => badges[7]?.text !== '+');
      tab.title = 'Sewing';
      controls.alive = true;
      delete data.recallReview;
      if (change === 'pause') await send({ type: 'save', settings: { enabled: true } });
      if (change === 'turned off') await toggle(true);
    }
  }));

test('in-flight withdrawal and active-tab round trips cannot revive a suggestion', () =>
  fixture(async ({ read, toggle, get, controls, fire, data, send, page }) => {
    await toggle(true);
    controls.duringCall = async () => {
      await fire('activated', { tabId: 2, windowId: 1 });
      await fire('activated', { tabId: 7, windowId: 1 });
    };
    await read();
    expect(await get()).toBeNull();
    controls.duringCall = () => send({ type: 'geminiConsent', agreed: false },
      { id: page.id, url: chrome.runtime.getURL('src/welcome.html') });
    expect((await read(text + ' More thread.')).stale).toBe(true);
    expect(await get()).toBeNull();
    expect(data.modelCalls.count).toBe(2);
    expect(data.personalVocabularyV1).toBeUndefined();
  }));

test('badge respects higher priority status and clears on expiry without charging a word', () =>
  fixture(async ({ read, toggle, get, keep, data, badges, fire }) => {
    const original = globalThis.setTimeout;
    let expire;
    globalThis.setTimeout = (fn, delay, ...args) => {
      if (delay !== 25000) return original(fn, delay, ...args);
      expire = fn;
      return 0;
    };
    try {
      await toggle(true);
      await read();
      const offer = await get();
      await until(() => badges[7]?.text === '+');
      data.modelStatus = { category: 'request_failed', at: Date.now() };
      await fire('storage', { modelStatus: {} }, 'local');
      await until(() => badges[7]?.text === '–');
      data.modelStatus = null;
      await fire('storage', { modelStatus: {} }, 'local');
      await until(() => badges[7]?.text === '+');
      expire();
      await until(() => badges[7]?.text === '');
      expect(await get()).toBeNull();
      expect(await keep(offer.token)).toEqual({ ok: false });
      expect(data.personalVocabularyV1).toBeUndefined();
    } finally { globalThis.setTimeout = original; }
  }));
