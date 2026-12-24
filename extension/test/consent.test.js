// The reader's answer about Gemini: what counts as a yes, what a no prevents, and what neither may touch.
// The worker tests run the real service worker over synthetic storage, Chrome APIs and provider replies.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { BADGE_ATTENTION, BADGE_MUTED, badgeAppearance } from '../src/badge.js';
import { CONSENT_KEY, DISCLOSURE, consentRecord, consentState } from '../src/consent.js';
import { localDay } from '../src/events.js';
import { hashKey } from '../src/hash.js';
import { RETRIEVALS_KEY } from '../src/learning-log.js';
import { remaining } from '../src/learning.js';
import { addPersonal, cleanPersonal, PERSONAL_KEY } from '../src/personal.js';
import { createBackup, learningPatch, parseBackup, targetFresh } from '../src/portability.js';
import { cleanSettings } from '../src/settings.js';
import { readingState } from '../src/state.js';
import { baseline } from './backup-fixture.js';

const ID = 'fw-consent';
const BASE = `chrome-extension://${ID}/`;
const from = (page) => ({ id: ID, url: `${BASE}src/${page}.html` });
const welcome = from('welcome'), popup = from('popup'), options = from('options'), review = from('review');
const article = 'https://reading.example/article';
const reader = { id: ID, url: article, frameId: 0, documentId: 'document-1', tab: { id: 7, title: 'Reading' } };
const PASSAGE = 'We read books and enjoy quiet evenings every week.';
const REFUSED = { results: {}, stale: true };
const ASK = 'Agree to Gemini use on the welcome page first';
const STALE = { ok: false, stale: true };
// What the three buttons send. Chrome must allow all sites first, so that press only asks the worker for a ticket,
// and the answer follows once Chrome has said yes.
const no = { type: 'geminiConsent', disclosure: DISCLOSURE, agreed: false };
const yesTo = (newSitesEnabled) => ({ type: 'geminiConsent', disclosure: DISCLOSURE, agreed: true, newSitesEnabled });
const pressedAll = { ...yesTo(true), prompt: 'open' };
const allowedAll = (ticket) => ({ ...yesTo(true), prompt: 'allowed', ticket });

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const until = async (done, what) => {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for ${typeof what === 'function' ? what() : what}`);
};
const event = () => { const listeners = []; return { listeners, addListener(fn) { listeners.push(fn); } }; };
// `entered` resolves when the held step begins; release() lets it finish.
const gate = () => {
  const held = {};
  held.entered = new Promise((resolve) => { held.enter = resolve; });
  held.open = new Promise((resolve) => { held.release = resolve; });
  return held;
};
const windows = new Set();
async function isolated(fn) {
  const saved = { chrome: globalThis.chrome, fetch: globalThis.fetch, document: globalThis.document };
  const { now } = Date;
  try { await fn(); }
  finally {
    Date.now = now;
    Object.assign(globalThis, saved);
    for (const window of windows) window.happyDOM.abort();
    windows.clear();
  }
}

// A profile as an earlier build left it: a saved key, a site the reader turned on, and learning to keep.
const profile = (extra = {}) => ({
  settings: cleanSettings({ gradual: false, density: 'heavy', newSitesEnabled: false,
    siteOverrides: { 'reading.example': true, 'off.example': false } }),
  apiKey: 'synthetic-key', keyEpoch: 'synthetic-key-epoch', epoch: 'earlier-epoch', spanishPlacement: 1,
  recallReview: { version: 1, cards: { y: { due: 1, interval: 3, reviews: 2 } }, learning: { day: '', count: 0 } },
  ...extra,
});
const agreedProfile = (extra = {}) => profile({ [CONSENT_KEY]: consentRecord(true), consentShown: true, ...extra });
const gradualProfile = (day, newWordsPerDay) => agreedProfile({
  settings: cleanSettings({ ...profile().settings, gradual: true, newWordsPerDay }),
  recallReview: { ...profile().recallReview, learning: { day, count: 1, pending: [] } },
});
const cached = (data) => Object.keys(data).filter((key) => key.startsWith('c:'));
const woven = [[expect.objectContaining({ f: 'y' })]];

const modelReply = (value) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{
  text: JSON.stringify(value) }] } }] }) });
function provider(text) {
  if (text === 'Reply OK.') return { ok: true, status: 200 };
  if (text.startsWith('Passages:\n')) return modelReply({ passages: JSON.parse(text.replace(/^Passages:\n/, ''))
    .map(({ id }) => ({ id, swaps: [{ o: 'and', f: 'y', g: 'and', h: '', ctx: '' }] })) });
  return modelReply({ words: Array.from({ length: 24 }, (_, i) => ({ fr: `mot${i}`, en: `gloss ${i}`,
    hint: `sound ${i}`, level: i < 12 ? 1 : 2 })) });
}

function gradualProvider(prompt) {
  const passages = JSON.parse(prompt.replace(/^Passages:\n/, ''));
  const pairs = [['the idea', 'la idea'], ['the question', 'la pregunta'], ['the answer', 'la respuesta'],
    ['shimmer', 'brillar'], ['and', 'y']];
  return modelReply({ passages: passages.map(({ id, text }) => ({ id, swaps: pairs
    .filter(([source]) => text.includes(source)).map(([o, f]) => ({ o, f, ctx: '' })) })) });
}

let boots = 0;
async function boot(data, { origins = ['https://reading.example/*'], tabs = [], replyToProvider = provider } = {}) {
  const message = event(), installed = event(), added = event(), removed = event(), changed = event();
  const sent = [], opened = [], injected = [], permissionCalls = [], messages = [];
  const heldWrites = new Map(), failedWrites = [];
  let failure = null, heldReply = null, heldLookup = null, heldRead = null;
  globalThis.chrome = {
    storage: { local: {
      async setAccessLevel() {},
      async getBytesInUse(key) { return Object.hasOwn(data, key) ? 1 : 0; },
      async get(keys) {
        const names = keys == null ? Object.keys(data) : [keys].flat();
        if (heldRead && names.includes(heldRead.key)) {
          const held = heldRead;
          heldRead = null;
          held.enter(new Error().stack);
          await held.open;
        }
        return structuredClone(Object.fromEntries(names.filter((key) => Object.hasOwn(data, key)).map((key) => [key, data[key]])));
      },
      async set(values) {
        const key = [...heldWrites.keys()].find((name) => Object.hasOwn(values, name));
        if (key) {
          const held = heldWrites.get(key);
          heldWrites.delete(key); // one write per hold: a later hold on the same key waits for the next write
          held.enter(structuredClone(values[key]));
          await held.open;
        }
        if (failure && Object.hasOwn(values, failure.key)) {
          failedWrites.push(failure.key);
          if (--failure.writes === 0) failure = null;
          throw new Error('Synthetic storage failure');
        }
        Object.assign(data, structuredClone(values));
        if (heldLookup?.afterWrite && Object.hasOwn(values, heldLookup.afterWrite)) heldLookup.afterWrite = null;
        const changes = Object.fromEntries(Object.entries(values).map(([name, newValue]) => [name, { newValue }]));
        for (const fn of changed.listeners) fn(changes, 'local');
      },
      async remove(keys) { for (const key of [keys].flat()) delete data[key]; },
    }, onChanged: changed },
    runtime: { id: ID, getURL: (path) => BASE + path, getManifest: () => ({ version: '0.17.0' }),
      onMessage: message, onInstalled: installed, onStartup: event(), onConnect: event(),
      openOptionsPage: async () => {},
      // A welcome tab's own messages. They arrive in the order sent unless a test sets worker.delivery.
      sendMessage: async (msg) => { messages.push(msg); await worker.delivery; return worker.send(msg, welcome); } },
    tabs: {
      async get(id) {
        if (heldLookup && !heldLookup.afterWrite && --heldLookup.lookups === 0) {
          const held = heldLookup;
          heldLookup = null;
          held.enter(new Error().stack);
          await held.open;
        }
        return tabs.find((tab) => tab.id === id) ?? { id, title: 'Reading', url: article };
      },
      query: async () => tabs,
      sendMessage: async () => { throw new Error('No receiving end'); },
      create: async (tab) => { opened.push(tab); },
    },
    permissions: { getAll: async () => ({ origins }), onAdded: added, onRemoved: removed,
      request: (wanted) => { permissionCalls.push(['request', wanted]); return worker.prompt(); },
      remove: async (dropped) => { permissionCalls.push(['remove', dropped]); return true; } },
    scripting: { getRegisteredContentScripts: async () => [], registerContentScripts: async () => {},
      updateContentScripts: async () => {}, unregisterContentScripts: async () => {}, insertCSS: async () => {},
      executeScript: async ({ target, files }) => {
        if (files) injected.push([target.tabId, ...files]);
        return [{ result: false }];
      } },
    action: { setBadgeText: async () => {} },
    alarms: { create: async () => {}, onAlarm: event() },
  };
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith(BASE)) return { ok: true, json: async () => ({ version: '0.17.0' }) };
    const { text } = JSON.parse(init.body).contents[0].parts[0];
    sent.push({ url: String(url), text });
    if (heldReply) {
      const held = heldReply;
      heldReply = null;
      held.enter();
      await held.open;
      if (held.reply) return held.reply;
    }
    return replyToProvider(text);
  };
  const send = (msg, sender) => new Promise((resolve) => {
    if (!message.listeners.some((fn) => fn(msg, sender, resolve))) resolve(undefined);
  });
  const worker = {
    data, sent, opened, injected, permissionCalls, messages, send, failedWrites,
    prompt: async () => true, // Chrome's all-sites prompt, for the page tests
    delivery: null, // a promise that holds back whatever a welcome tab sends while it is set
    holdWrite(key) { const held = gate(); heldWrites.set(key, held); return held; },
    holdRead(key) { heldRead = { ...gate(), key }; return heldRead; },
    holdReply(reply) { heldReply = Object.assign(gate(), { reply }); return heldReply; },
    holdLookupAfterWrite(afterWrite, lookups = 1) {
      heldLookup = { ...gate(), afterWrite, lookups };
      return heldLookup;
    },
    failNextWrite(key, writes = 1) { failure = { key, writes }; },
    config: () => send({ type: 'config' }, reader),
    async read(text = PASSAGE, sender = reader) {
      const { revision } = await send({ type: 'config' }, sender);
      const items = [text].flat().map((passage) => ({ text: passage, key: `${revision}:${hashKey(passage)}` }));
      return send({ type: 'swaps', revision, items }, sender);
    },
    testKey: () => send({ type: 'testKey' }, options),
    generate: () => send({ type: 'addLanguage', code: 'fr' }, options),
    stop: () => send(no, welcome),
    agree: async (all = false) => all ? worker.allowAll(await worker.pressAll()) : send(yesTo(false), welcome),
    pressAll: async () => (await send(pressedAll, welcome)).ticket,
    allowAll: (ticket) => send(allowedAll(ticket), welcome),
    async grant(next) {
      origins = next;
      await Promise.all(added.listeners.map((fn) => fn({ origins: next })));
    },
    async revoke() {
      const dropped = origins;
      origins = [];
      await Promise.all(removed.listeners.map((fn) => fn({ origins: dropped })));
    },
    async install(reason) {
      for (const fn of installed.listeners) fn({ reason });
      for (let i = 0; i < 20; i++) await tick();
    },
  };
  await import(`../src/background.js?consent-${++boots}`);
  await send({ type: 'status' }, popup); // a routed reply means startup has finished
  return worker;
}

test('only an explicit yes to the current explanation counts, and a no outlives the explanation', () => {
  expect(consentState(consentRecord(true))).toBe('agreed');
  for (const record of [undefined, null, true, false, 1, 'agreed', {}, { agreed: true }, { disclosure: DISCLOSURE },
    { disclosure: DISCLOSURE, agreed: 'true' }, { disclosure: String(DISCLOSURE), agreed: true },
    { disclosure: DISCLOSURE - 1, agreed: true }, { disclosure: DISCLOSURE + 1, agreed: true }])
    expect([record, consentState(record)]).toEqual([record, 'undecided']);
  for (const disclosure of [undefined, DISCLOSURE - 1, DISCLOSURE, DISCLOSURE + 1])
    expect(consentState({ disclosure, agreed: false })).toBe('declined');
});

describe('a profile from an earlier build', () => {
  for (const [name, flag] of [['chose its sites under the shorter explanation', { consentShown: true }],
    ['is older than the welcome page', {}], ['never chose', { consentShown: false }]]) {
    test(`that ${name} sends nothing until its reader agrees`, () => isolated(async () => {
      const worker = await boot(profile(flag));
      const sendsNothing = async () => {
        expect(await worker.config()).toMatchObject({ consent: 'undecided', paused: true, hasKey: true });
        expect(await worker.read()).toEqual(REFUSED);
        expect(await worker.testKey()).toEqual({ ok: false, category: 'consent_required' });
        expect(await worker.generate()).toEqual({ error: ASK });
        expect(worker.sent).toEqual([]);
        expect(worker.data.modelCalls).toBeUndefined(); // not even counted
      };
      await sendsNothing();
      expect(worker.data.consentShown).toBe(false); // rollback must stay paused
      expect(worker.data.epoch === 'earlier-epoch').toBe(flag.consentShown === false);
      // Chrome access to every site, a site turned on, a new key and the old flag are still not an answer.
      await worker.grant(['http://*/*', 'https://*/*']);
      for (const sender of [popup, options, welcome]) {
        expect(await worker.send({ type: 'save', apiKey: 'another-key', settings: { newSitesEnabled: true },
          siteOverride: { host: 'reading.example', enabled: true },
          consentShown: true, [CONSENT_KEY]: consentRecord(true), consent: consentRecord(true) }, sender)).toEqual({ ok: true });
      }
      expect(worker.data[CONSENT_KEY]).toBeUndefined();
      expect(worker.data.consentShown).toBe(false);
      await sendsNothing();

      expect(await worker.agree()).toEqual({ ok: true });
      expect(await worker.config()).toMatchObject({ consent: 'agreed', paused: false });
      expect(Object.values((await worker.read()).results)).toEqual(woven);
      expect(await worker.testKey()).toEqual({ ok: true, category: 'ok' });
      expect(await worker.generate()).toEqual({ ok: true, language: 'fr' });
      expect(worker.sent).toHaveLength(3);
    }));
  }

  test('keeps page text out of local learning too, until its reader agrees', () => isolated(async () => {
    const settings = cleanSettings({ ...profile().settings, gradual: true });
    const worker = await boot(profile({ settings, consentShown: true }));
    expect(await worker.read()).toEqual(REFUSED);
    const { revision } = await worker.config();
    expect(await worker.send({ type: 'event', event: 'seen', word: 'y', revision }, reader)).toEqual({ ok: false });
    expect(worker.data.vocabularyEncounters).toBeUndefined();
    expect(worker.data.readingEvents).toBeUndefined();
    await worker.agree();
    expect((await worker.read()).results).toBeDefined();
    expect(worker.data.vocabularyEncounters).toBeDefined(); // the same page does count once reading is allowed
  }));

  test('restores the local capture listener on a page left open through an update before agreement', () => isolated(async () => {
    const worker = await boot(profile({ consentShown: true }), { tabs: [{ id: 7, url: article, title: 'Reading' }] });
    await until(() => worker.injected.length, 'the open page to get its local capture listener');
    expect((await worker.config()).paused).toBe(true);
    expect(worker.sent).toEqual([]);
    await worker.agree();
    expect(worker.injected).toEqual([[7, 'src/content-loader.js']]);
  }));

  test('opens the welcome page after an update only when its reader has an answer to give', () => isolated(async () => {
    const url = `${BASE}src/welcome.html`;
    const opens = async (data, reason) => {
      const worker = await boot(data);
      await worker.install(reason);
      return worker.opened;
    };
    const behind = [{ url, active: false }]; // never in front of what the reader is doing
    expect(await opens(profile({ consentShown: true }), 'update')).toEqual(behind);
    expect(await opens(profile({ [CONSENT_KEY]: { disclosure: DISCLOSURE - 1, agreed: true } }), 'update')).toEqual(behind);
    for (const answer of [true, false])
      expect(await opens(profile({ [CONSENT_KEY]: consentRecord(answer) }), 'update')).toEqual([]);
    const { apiKey, ...keyless } = profile();
    expect(await opens(keyless, 'update')).toEqual([]); // nothing has stopped for this reader
    expect(await opens(profile(), 'chrome_update')).toEqual([]);
    expect(await opens({}, 'install')).toEqual([{ url }]);
  }));
});

describe('recording an answer', () => {
  test('only the welcome page can, and a yes must name the current explanation and a site policy', () => isolated(async () => {
    const worker = await boot(profile());
    const yes = yesTo(false);
    for (const sender of [popup, options, review, from('words'), from('paragraph'), reader])
      for (const message of [yes, pressedAll, no]) expect(await worker.send(message, sender)).toBeUndefined();
    for (const bad of [{ ...yes, disclosure: DISCLOSURE - 1 }, { ...yes, disclosure: undefined },
      { ...yes, newSitesEnabled: undefined }, { ...yes, agreed: 'yes' }, { type: 'geminiConsent' }])
      expect(await worker.send(bad, welcome)).toEqual({ error: 'Reload the welcome page and choose again' });
    expect(worker.data[CONSENT_KEY]).toBeUndefined();
    // A no needs nothing else, so even a page from an older explanation can stop.
    expect(await worker.send({ type: 'geminiConsent', agreed: false }, welcome)).toEqual({ ok: true });
    expect(worker.data[CONSENT_KEY]).toEqual(consentRecord(false));
  }));

  test('changes the answer and the site policy on its button, and nothing else', () => isolated(async () => {
    const worker = await boot(profile({ consentShown: true }));
    const before = structuredClone(worker.data);
    expect(await worker.agree(true)).toEqual({ ok: true });
    const agreed = structuredClone(worker.data);
    expect(agreed).toEqual({ ...before, settings: { ...before.settings, newSitesEnabled: true },
      [CONSENT_KEY]: consentRecord(true), consentShown: true, epoch: expect.any(String) });
    expect(agreed.epoch).not.toBe(before.epoch);
    expect(await worker.stop()).toEqual({ ok: true });
    // consentShown follows, because builds before 0.17.0 read only that: a rollback must honour the stop.
    expect(worker.data).toEqual({ ...agreed, [CONSENT_KEY]: consentRecord(false), consentShown: false,
      epoch: expect.any(String) });
    expect(worker.data.epoch).not.toBe(agreed.epoch);
    expect(worker.permissionCalls).toEqual([]); // Chrome grants are the reader's to keep or remove
  }));

  test('a no leaves every local feature working', () => isolated(async () => {
    const worker = await boot(profile());
    await worker.stop();
    expect(await worker.config()).toMatchObject({ consent: 'declined', paused: true });
    const { card } = await worker.send({ type: 'reviewNext' }, review);
    expect(card.en).toBe('and');
    expect((await worker.send({ type: 'reviewReveal', ticket: card.ticket }, review)).answer.fr).toBe('y');
    expect((await worker.send({ type: 'reviewRate', ticket: card.ticket, rating: 'medium' }, review)).ok).toBe(true);
    expect((await worker.send({ type: 'wordsList' }, from('words'))).rows.length).toBeGreaterThan(0);
    expect(await worker.read()).toEqual(REFUSED);
    expect(worker.sent).toEqual([]);
  }));

  test('stays out of a learning backup and never blocks an import', () => {
    const { source } = baseline();
    for (const answer of [true, false]) {
      const json = createBackup({ ...source, [CONSENT_KEY]: consentRecord(answer), consentShown: answer }, '0.17.0');
      expect(json).not.toContain(CONSENT_KEY);
      const target = { settings: { enabled: true, newSitesEnabled: false }, [CONSENT_KEY]: consentRecord(answer), consentShown: answer };
      expect(targetFresh(target)).toBe(true);
      const patch = learningPatch(parseBackup(json), target.settings);
      expect([Object.hasOwn(patch, CONSENT_KEY), Object.hasOwn(patch, 'consentShown')]).toEqual([false, false]);
    }
  });
});

describe('stopping', () => {
  const requests = { 'a reading request': (worker) => worker.read(), 'Test key': (worker) => worker.testKey(),
    'Generate vocabulary': (worker) => worker.generate() };
  for (const [name, start] of Object.entries(requests)) {
    test(`prevents ${name} that is being counted`, () => isolated(async () => {
      for (const stops of [false, true]) { // the same hold without a stop does send
        const worker = await boot(agreedProfile());
        const counting = worker.holdWrite('modelCalls');
        const pending = start(worker);
        await counting.entered;
        const stopping = stops ? worker.stop() : null;
        await tick();
        expect(worker.data[CONSENT_KEY]).toEqual(consentRecord(true)); // the no waits for the lock the count holds
        counting.release();
        const reply = await pending;
        if (stops) {
          expect(await stopping).toEqual({ ok: true });
          expect(reply.ok === true).toBe(false);
          expect(Object.keys(reply.results ?? {})).toEqual([]);
          expect(worker.data.languagePacks).toBeUndefined();
        }
        expect(worker.sent).toHaveLength(stops ? 0 : 1);
      }
    }));
  }

  test('prevents a page request during its very last check', () => isolated(async () => {
    const worker = await boot(agreedProfile());
    const lookup = worker.holdLookupAfterWrite('modelCalls'); // after the stored answer was read for the last time
    const pending = worker.read();
    await lookup.entered;
    const stopping = worker.stop();
    await tick();
    lookup.release();
    expect(await pending).toEqual(REFUSED);
    expect(await stopping).toEqual({ ok: true });
    expect(worker.sent).toEqual([]);
  }));

  test('drops the answer to a page request that had already left, and sends no fallback', () => isolated(async () => {
    const worker = await boot(agreedProfile());
    const late = worker.holdReply();
    const pending = worker.read();
    await late.entered;
    expect(await worker.stop()).toEqual({ ok: true });
    late.release();
    expect(await pending).toEqual(REFUSED);
    expect(cached(worker.data)).toEqual([]);

    const flash = await boot(agreedProfile({ settings: cleanSettings({ ...profile().settings, model: 'gemini-3.8-flash' }) }));
    const primary = flash.holdReply({ ok: false, status: 503, text: async () => '', headers: { get: () => null } });
    const falling = flash.read();
    await primary.entered;
    await flash.stop();
    primary.release();
    expect(await falling).toEqual(REFUSED);
    expect(flash.sent).toHaveLength(1);
  }));

  test('drops the results of Test key and Generate vocabulary that had already left', () => isolated(async () => {
    const worker = await boot(agreedProfile());
    const tested = worker.holdReply();
    const testing = worker.testKey();
    await tested.entered;
    await worker.stop();
    tested.release();
    expect(await testing).toEqual({ ok: false, category: 'changed' });
    expect(worker.data.modelStatus).toBeUndefined();

    const other = await boot(agreedProfile());
    const pack = other.holdReply();
    const generating = other.generate();
    await pack.entered;
    await other.stop();
    pack.release();
    expect(await generating).toEqual({ error: ASK });
    expect(other.data.languagePacks).toBeUndefined();
    expect(other.data.settings.language).toBe('es');
  }));

  test('withdrawal during the final pack write restores the previous selection and packs', () => isolated(async () => {
    let existing;
    for (const stop of [false, true]) {
      const worker = await boot(agreedProfile(existing ? { languagePacks: existing } : {}));
      const original = structuredClone(worker.data.settings);
      const held = worker.holdWrite('languagePacks');
      const generating = worker.generate();
      const proposed = await held.entered;
      expect(proposed.fr).toBeDefined();
      const stopping = stop ? worker.stop() : null;
      await tick();
      held.release();
      if (!stop) {
        expect(await generating).toEqual({ ok: true, language: 'fr' });
        expect(worker.data.settings.language).toBe('fr');
        expect(worker.data.languagePacks).toEqual(proposed);
        existing = { de: structuredClone(proposed.fr) };
        continue;
      }
      expect((await generating).error).toContain('choice changed');
      expect(await stopping).toEqual({ ok: true });
      expect(worker.data.settings).toEqual(original);
      expect(worker.data.languagePacks).toEqual(existing);
      expect(worker.data[CONSENT_KEY]).toEqual(consentRecord(false));
      expect(worker.sent).toHaveLength(1);
      expect(worker.data.modelCalls.count).toBe(1);
    }
  }));

  test('renewed agreement cannot install a pack requested before withdrawal', () => isolated(async () => {
    const worker = await boot(agreedProfile());
    const held = worker.holdReply();
    const generating = worker.generate();
    await held.entered;
    await worker.stop();
    await worker.agree();
    held.release();
    expect((await generating).error).toContain('choice changed');
    expect(worker.data.languagePacks).toBeUndefined();
    expect(worker.data.settings.language).toBe('es');
  }));

  test('a rejected old pack cannot invalidate the key after the reader agrees again', () => isolated(async () => {
    const worker = await boot(agreedProfile());
    const held = worker.holdReply({ ok: false, status: 403, text: async () => 'API key not valid' });
    const generating = worker.generate();
    await held.entered;
    await worker.stop();
    await worker.agree();
    held.release();
    expect((await generating).error).toContain('choice changed');
    expect(worker.data.modelStatus).toBeUndefined();
    expect(await worker.testKey()).toEqual({ ok: true, category: 'ok' });
  }));

  test('is not undone by agreeing again: a result from before the stop stays dropped', () => isolated(async () => {
    const worker = await boot(agreedProfile());
    const late = worker.holdReply();
    const pending = worker.read();
    await late.entered;
    await worker.stop();
    await worker.agree(); // the same site policy as before, so only the answer's own epoch tells them apart
    late.release();
    expect(await pending).toEqual(REFUSED);
    expect(cached(worker.data)).toEqual([]);
    expect(Object.values((await worker.read()).results)).toEqual(woven);
    expect(worker.sent).toHaveLength(2);
  }));

  test('holds for this worker even when the no cannot be saved, until an answer is', () => isolated(async () => {
    const worker = await boot(agreedProfile());
    worker.failNextWrite(CONSENT_KEY);
    expect(await worker.stop()).toEqual({ error: 'Synthetic storage failure' });
    expect(worker.data[CONSENT_KEY]).toEqual(consentRecord(true)); // the page reads this back and says so
    expect(await worker.config()).toMatchObject({ consent: 'declined', paused: true });
    expect(await worker.read()).toEqual(REFUSED);
    expect(await worker.testKey()).toEqual({ ok: false, category: 'consent_required' });
    expect(await worker.generate()).toEqual({ error: ASK });
    expect(worker.sent).toEqual([]);
    expect(await worker.agree()).toEqual({ ok: true });
    expect(Object.values((await worker.read()).results)).toEqual(woven);
  }));
});

test.each(['allowed', 'host revoked', 'reader withdrew'])('gradual reservation during a held write: %s',
  (scenario) => isolated(async () => {
    const day = localDay();
    const text = 'We discussed the idea with friends today.';
    const word = 'la idea';
    const newWordsPerDay = 2;
    const worker = await boot(gradualProfile(day, newWordsPerDay), { replyToProvider: gradualProvider });
    const { revision } = await worker.config();
    const learning = () => worker.data.recallReview.learning;
    const allowance = (rev) => remaining(learning(), day, newWordsPerDay, Date.now(), rev);
    const ack = (ticket, rev = revision, sender = reader) =>
      worker.send({ type: 'introAck', word, ticket, revision: rev }, sender);
    const held = worker.holdWrite('recallReview');
    const pending = worker.read(text);
    const proposed = await Promise.race([held.entered, pending.then(() => null)]);
    let reservation;
    let change;
    try {
      expect(proposed?.learning).toMatchObject({ day, count: 1, pending: [{ word, revision, day }] });
      [reservation] = proposed.learning.pending;
      expect(learning()).toEqual({ day, count: 1, pending: [] });
      expect(worker.sent).toHaveLength(1);
      if (scenario === 'host revoked') {
        change = worker.revoke();
        expect((await worker.config()).origins).toEqual([]);
      } else if (scenario === 'reader withdrew') {
        change = worker.stop();
        expect(await worker.config()).toMatchObject({ consent: 'declined', paused: true });
        expect(worker.data[CONSENT_KEY]).toEqual(consentRecord(true));
      }
    } finally { held.release(); }

    const reply = await pending;
    await change;
    expect(learning()).toEqual({ day, count: 1, pending: scenario === 'allowed' ? [reservation] : [] });
    expect(worker.data.recallReview.cards[word]).toBeUndefined();
    if (scenario === 'allowed') {
      expect(Object.values(reply.results).flat()).toEqual([expect.objectContaining({ word,
        status: 'new', introTicket: reservation.ticket })]);
      expect(allowance(revision)).toBe(0); // the sole free slot is held until acknowledgement
      expect(await ack(reservation.ticket)).toEqual({ ok: true });
    } else {
      expect(reply).toEqual(REFUSED);
      const off = await worker.config();
      expect(off.revision).not.toBe(revision);
      expect(allowance(off.revision)).toBe(1);
      expect(await worker.read(text)).toEqual(REFUSED);
      expect(await ack(reservation.ticket)).toEqual(STALE);
      expect(await ack(reservation.ticket, off.revision)).toEqual(STALE);
      expect(worker.sent).toHaveLength(1);
      expect(learning()).toEqual({ day, count: 1, pending: [] });

      if (scenario === 'host revoked') await worker.grant(['https://reading.example/*']);
      else expect(await worker.agree()).toEqual({ ok: true });
      const restored = await worker.config();
      expect(restored.revision).not.toBe(revision);
      expect(reservation.until).toBeGreaterThan(Date.now()); // prove revision fencing before expiry
      expect(allowance(restored.revision)).toBe(1);
      expect(await ack(reservation.ticket)).toEqual(STALE);
      expect(await ack(reservation.ticket, restored.revision)).toEqual(STALE);
      expect(worker.data.recallReview.cards[word]).toBeUndefined();

      const later = { ...reader, documentId: 'document-2' };
      const [swap] = Object.values((await worker.read(text, later)).results).flat();
      expect(swap).toMatchObject({ word, status: 'new' });
      const { introTicket } = swap;
      expect(typeof introTicket).toBe('string');
      expect(introTicket).not.toBe(reservation.ticket);
      expect(learning().pending.map(({ ticket }) => ticket)).toEqual([introTicket]);
      expect(learning().count).toBe(1);
      expect(await ack(introTicket, restored.revision, later)).toEqual({ ok: true });
    }
    expect(learning()).toEqual({ day, count: 2, pending: [] });
    expect(worker.data.recallReview.cards[word]).toMatchObject({ introducedDay: day, reviews: 0 });
    expect(worker.data.recallReview.cards.y.reviews).toBe(2);
  }));

test.each(['same worker', 'restarted worker', 'personal vocabulary'])('failed permission epochs free the last gradual slot: %s',
  (scenario) => isolated(async () => {
    const day = localDay();
    const data = gradualProfile(day, 3);
    const existingCard = structuredClone(data.recallReview.cards.y);
    const personal = scenario === 'personal vocabulary';
    let personalId;
    if (personal) {
      data[PERSONAL_KEY] = cleanPersonal(null);
      const { entry } = addPersonal(data[PERSONAL_KEY], { source: 'shimmer', target: 'brillar', sense: 'shimmer',
        direction: 'en-to-target' }, 'es', Date.now(), '00000000-0000-4000-8000-000000000001');
      personalId = entry.id;
    }
    const options = { replyToProvider: gradualProvider };
    const worker = await boot(data, options);
    const { revision, origins } = await worker.config();
    const epoch = data.epoch;
    const earlier = { ...reader, documentId: 'document-earlier' };
    const later = { ...reader, documentId: 'document-later' };
    const text = personal ? 'We saw shimmer around the quiet garden today.' : 'We discussed the idea with friends today.';
    const word = personal ? 'brillar' : 'la idea';
    const learning = () => data.recallReview.learning;
    const personalLearning = () => data[PERSONAL_KEY].history.es.learning;
    const ack = (target, word, ticket, sender) => target.send({ type: 'introAck', word, ticket, revision }, sender);

    const earlierReply = await worker.read('We discussed the question with friends today.', earlier);
    const [earlierSwap] = Object.values(earlierReply.results).flat();
    const [unrelated] = learning().pending;
    expect(earlierSwap).toMatchObject({ word: 'la pregunta', introTicket: unrelated.ticket });

    const held = worker.holdWrite(personal ? PERSONAL_KEY : 'recallReview');
    const pending = worker.read(text);
    const proposed = await Promise.race([held.entered, pending.then(() => null)]);
    let abandoned;
    let removing;
    try {
      const attempted = personal ? proposed?.history.es.learning.pending : proposed?.learning.pending;
      expect(attempted).toHaveLength(personal ? 1 : 2);
      abandoned = attempted.at(-1);
      expect(abandoned).toMatchObject({ word: personalId ?? word, revision, day });
      expect(learning()).toEqual({ day, count: 1, pending: [unrelated] });
      worker.failNextWrite('epoch');
      removing = worker.revoke();
      expect((await worker.config()).origins).toEqual([]);
    } finally { held.release(); }
    expect(await pending).toEqual(REFUSED);
    await removing;
    expect(worker.failedWrites).toEqual(['epoch']);
    expect(await worker.read(text)).toEqual(REFUSED);
    expect(learning().count).toBe(1);

    worker.failNextWrite('epoch');
    await worker.grant(origins);
    expect(worker.failedWrites).toEqual(['epoch', 'epoch']);
    expect(data.epoch).toBe(epoch);
    const authorized = scenario === 'restarted worker' ? await boot(data, options) : worker;
    expect(await authorized.config()).toMatchObject({ revision, origins, consent: 'agreed', paused: false });
    expect(abandoned.until).toBeGreaterThan(Date.now());

    const delivered = await authorized.read(text, later);
    expect(Object.values(delivered.results).flat().map((swap) => swap.word)).toEqual([word]);
    const [{ introTicket }] = Object.values(delivered.results).flat();
    expect(introTicket).not.toBe(abandoned.ticket);
    expect(learning().pending.map(({ ticket }) => ticket)).toEqual(personal ? [unrelated.ticket] : [unrelated.ticket, introTicket]);
    if (personal) expect(personalLearning().pending.map(({ ticket }) => ticket)).toEqual([introTicket]);
    expect(await ack(authorized, word, abandoned.ticket, reader)).toEqual(STALE);
    expect(await ack(authorized, word, introTicket, later)).toEqual({ ok: true });
    expect(learning()).toEqual({ day, count: personal ? 1 : 2, pending: [unrelated] });

    const capped = await authorized.read('We discussed the answer with friends today.', later);
    expect(Object.values(capped.results)).toEqual([[]]);
    expect(await ack(authorized, unrelated.word, unrelated.ticket, earlier)).toEqual({ ok: true });
    expect(learning()).toEqual({ day, count: personal ? 2 : 3, pending: [] });
    if (personal) expect(personalLearning()).toEqual({ day, count: 1, pending: [] });
    expect(data.recallReview.cards.y).toEqual(existingCard);
  }));

test.each(['cached allowed', 'cached withdrawn', 'cached guess allowed', 'cached guess withdrawn',
  'fresh status allowed', 'fresh status withdrawn', 'fresh title withdrawn'])(
  'gradual final delivery preserves issued tickets: %s', (scenario) => isolated(async () => {
    const day = localDay();
    const data = gradualProfile(day, 4);
    const guessing = scenario.startsWith('cached guess');
    if (guessing) data.settings.guessFirst = true;
    const worker = await boot(data, { replyToProvider: gradualProvider });
    const { revision, origins } = await worker.config();
    const epoch = data.epoch;
    const fromCache = scenario.startsWith('cached');
    const atStatusWrite = scenario.startsWith('fresh status');
    const withdrawn = scenario.endsWith('withdrawn');
    const other = { ...reader, tab: { ...reader.tab, id: 8 }, documentId: 'other-tab' };
    const later = { ...reader, documentId: 'later-document' };
    const learning = () => data.recallReview.learning;
    const ticketFor = (reply, word) => Object.values(reply.results).flat().find((swap) => swap.word === word)?.introTicket;
    const ack = (word, ticket, sender = reader) => worker.send({ type: 'introAck', word, ticket, revision }, sender);

    const issued = ticketFor(await worker.read('We discussed the question with friends today.'), 'la pregunta');
    const otherTicket = ticketFor(await worker.read('We discussed the answer with friends today.', other), 'la respuesta');
    const [previous, concurrent] = learning().pending;
    expect(issued).toBe(previous.ticket);
    expect(otherTicket).toBe(concurrent.ticket);
    const lead = 'Readers gathered beside oak benches during lunch. Neighbors described journeys along mountain trails among quiet gardens. Everyone recalled bright afternoons spent walking beneath tall trees near narrow streams across open meadows. ';
    const batch = [lead + 'Several neighbors discussed the idea before lunch.', lead + 'Several neighbors discussed the question before lunch.'];
    if (guessing) batch.push(lead + 'Friends paused and sketched tall trees near quiet streams. Neighbors shared memories during afternoon walks before returning home.');
    if (fromCache) {
      const primed = await worker.read(batch);
      expect(ticketFor(primed, 'la pregunta')).toBe(issued);
      const ticket = ticketFor(primed, 'la idea');
      expect(typeof ticket).toBe('string');
      expect(await worker.send({ type: 'introRelease', revision, word: 'la idea', ticket }, reader)).toEqual({ ok: true });
      expect(learning().pending).toEqual([previous, concurrent]);
    }

    const calls = worker.sent.length;
    // After the pack write the pre-personal guard reads title and URL. The third lookup is
    // the cached delivery's final title. Fresh delivery can instead be held at or after status.
    const held = guessing ? worker.holdRead(RETRIEVALS_KEY) : fromCache ? worker.holdLookupAfterWrite('recallReview', 3)
      : atStatusWrite ? worker.holdWrite('modelStatus') : worker.holdLookupAfterWrite('modelStatus');
    const pending = worker.read(batch);
    let reservation, removing, granting, queuedAck;
    try {
      const phase = await Promise.race([held.entered, pending.then(() => null)]);
      if (atStatusWrite) expect(phase).toMatchObject({ category: 'ok' });
      else expect(phase).toContain(guessing ? 'guessAllowed' : 'safePageTitle');
      expect(learning().pending).toHaveLength(3);
      reservation = learning().pending.at(-1);
      expect(reservation).toMatchObject({ word: 'la idea', revision, day });
      expect(learning().count).toBe(1);
      expect(worker.sent).toHaveLength(calls + (fromCache ? 0 : 1));
      if (withdrawn) {
        worker.failNextWrite('epoch', 2);
        removing = worker.revoke();
        expect((await worker.config()).origins).toEqual([]);
        granting = worker.grant(origins);
      }
      queuedAck = ack('la respuesta', otherTicket, other);
      expect(await Promise.race([queuedAck.then(() => 'acked'), tick().then(() => 'held')])).toBe('held');
    } finally { held.release(); }

    const reply = await pending;
    await Promise.all([removing, granting]);
    expect(await queuedAck).toEqual({ ok: true });
    expect(learning().count).toBe(2);
    expect(learning().pending[0]).toEqual(previous);
    expect(data.recallReview.cards['la respuesta']).toMatchObject({ introducedDay: day, reviews: 0 });
    expect(worker.sent).toHaveLength(calls + (fromCache ? 0 : 1));
    if (withdrawn) {
      expect(reply).toEqual(REFUSED);
      expect(worker.failedWrites).toEqual(['epoch', 'epoch']);
      expect(data.epoch).toBe(epoch);
      expect(await worker.config()).toMatchObject({ revision, origins, paused: false });
      expect(reservation.until).toBeGreaterThan(Date.now());
      const next = await worker.read(batch[0], later);
      const freshTicket = ticketFor(next, 'la idea');
      expect(typeof freshTicket).toBe('string');
      expect(freshTicket).not.toBe(reservation.ticket);
      expect(await ack('la idea', reservation.ticket)).toEqual(STALE);
      expect(await ack('la idea', freshTicket, later)).toEqual({ ok: true });
    } else {
      expect(ticketFor(reply, 'la pregunta')).toBe(issued);
      expect(ticketFor(reply, 'la idea')).toBe(reservation.ticket);
      if (guessing) expect(Object.values(reply.results).flat().find((swap) => swap.word === 'y'))
        .toMatchObject({ guessEligible: true });
      expect(await ack('la idea', reservation.ticket)).toEqual({ ok: true });
    }
    expect(learning()).toEqual({ day, count: 3, pending: [previous] });
    expect(await ack('la pregunta', issued)).toEqual({ ok: true });
    expect(learning()).toEqual({ day, count: 4, pending: [] });
    expect(data.recallReview.cards.y.reviews).toBe(2);
  }));

test('a yes that cannot be saved changes nothing', () => isolated(async () => {
  const worker = await boot(profile({ [CONSENT_KEY]: consentRecord(false), consentShown: false }));
  const before = structuredClone(worker.data);
  worker.failNextWrite(CONSENT_KEY);
  expect(await worker.agree(true)).toEqual({ error: 'Synthetic storage failure' });
  expect(worker.data).toEqual(before);
  expect(await worker.config()).toMatchObject({ consent: 'declined', paused: true });
  expect(await worker.read()).toEqual(REFUSED);
  expect(worker.sent).toEqual([]);
}));

test('when two answers overlap the later one wins, with nothing allowed in between', () => isolated(async () => {
  const worker = await boot(profile());
  const savingYes = worker.holdWrite(CONSENT_KEY);
  const agreeing = worker.agree();
  await savingYes.entered;
  const stopping = worker.stop();
  const savingNo = worker.holdWrite(CONSENT_KEY);
  savingYes.release();
  await savingNo.entered;
  expect(worker.data[CONSENT_KEY]).toEqual(consentRecord(true)); // the yes is stored, the no is being written
  expect(await worker.config()).toMatchObject({ consent: 'declined', paused: true });
  savingNo.release();
  expect(await Promise.all([agreeing, stopping])).toEqual([{ ok: true }, { ok: true }]);
  expect(worker.data[CONSENT_KEY]).toEqual(consentRecord(false));
  expect(await worker.read()).toEqual(REFUSED);
  expect(worker.sent).toEqual([]);

  expect(await Promise.all([worker.stop(), worker.agree()])).toEqual([{ ok: true }, { ok: true }]);
  expect(await worker.config()).toMatchObject({ consent: 'agreed', paused: false });
}));

test('a yes still waiting to be saved gives way to a later no, even one that cannot be saved', () => isolated(async () => {
  const worker = await boot(profile());
  const lock = worker.holdWrite('epoch');
  const clearing = worker.send({ type: 'clearCache' }, options); // holds the storage lock
  await lock.entered;
  const agreeing = worker.agree();
  const stopping = worker.stop();
  worker.failNextWrite(CONSENT_KEY);
  lock.release();
  await clearing;
  expect(await agreeing).toEqual(STALE);
  expect(await stopping).toEqual({ error: 'Synthetic storage failure' });
  expect(worker.data[CONSENT_KEY]).toBeUndefined(); // no yes is left behind for a restarted worker to act on
  expect(await worker.config()).toMatchObject({ consent: 'declined', paused: true });
}));

describe('agreeing to all sites, which waits on Chrome’s prompt', () => {
  test('records nothing when pressed, and counts once when Chrome allows it', () => isolated(async () => {
    const worker = await boot(profile({ consentShown: true }));
    const before = structuredClone(worker.data);
    const ticket = await worker.pressAll();
    expect(worker.data).toEqual(before);
    expect(await worker.config()).toMatchObject({ consent: 'undecided', paused: true });
    // A setting changed meanwhile is not an answer. It is kept, and the ticket stays good.
    expect(await worker.send({ type: 'save', settings: { density: 'light' } }, options)).toEqual({ ok: true });
    expect(await worker.allowAll(ticket)).toEqual({ ok: true });
    expect(worker.data[CONSENT_KEY]).toEqual(consentRecord(true));
    expect(worker.data.settings).toEqual({ ...before.settings, density: 'light', newSitesEnabled: true });
    expect(await worker.allowAll(ticket)).toEqual(STALE);
  }));

  test('cannot be claimed by any other shape of the message', () => isolated(async () => {
    for (const start of [profile({ consentShown: true }), agreedProfile()]) {
      const worker = await boot(start);
      const before = structuredClone(worker.data);
      const ticket = await worker.pressAll();
      const at = Date.now() + 1000; // the welcome page dated its answers before it used tickets
      for (const rest of [{}, { at }, { ticket }, { at, ticket }, { prompt: 'allowed' }, { prompt: 'allowed', at },
        { prompt: 'allowed', ticket: null }, { prompt: 'allowed', ticket: 'unknown' }, { prompt: 'allowed', ticket: [ticket] },
        ...[null, true, '', 'Allowed', 'granted', ['allowed']].map((prompt) => ({ prompt, ticket }))])
        expect([rest, await worker.send({ ...yesTo(true), ...rest }, welcome)]).toEqual([rest, STALE]);
      expect(worker.data).toEqual(before); // neither agreed nor widened to all sites
      expect(worker.sent).toEqual([]);
      expect(await worker.allowAll(ticket)).toEqual({ ok: true }); // none of those was an answer, so the press still counts
    }
  }));

  test('loses to any answer that arrives meanwhile', () => isolated(async () => {
    const worker = await boot(profile());
    const beforeNo = await worker.pressAll();
    expect(await worker.stop()).toEqual({ ok: true }); // in this tab or another
    const refused = structuredClone(worker.data);
    expect(await worker.allowAll(beforeNo)).toEqual(STALE);
    expect(worker.data).toEqual(refused);
    expect(await worker.read()).toEqual(REFUSED);

    const beforeNarrowerYes = await worker.pressAll();
    expect(await worker.agree()).toEqual({ ok: true });
    expect(await worker.allowAll(beforeNarrowerYes)).toEqual(STALE);
    expect(worker.data.settings.newSitesEnabled).toBe(false);

    const beforeLostNo = await worker.pressAll();
    worker.failNextWrite(CONSENT_KEY);
    expect(await worker.stop()).toEqual({ error: 'Synthetic storage failure' });
    expect(await worker.allowAll(beforeLostNo)).toEqual(STALE);
    expect(await worker.read()).toEqual(REFUSED);
    expect(worker.sent).toEqual([]);

    expect(await worker.agree(true)).toEqual({ ok: true }); // a new press counts
    expect(Object.values((await worker.read()).results)).toEqual(woven);
  }));

  test('a refusal during the generated pack lookup preserves the original site policy', () => isolated(async () => {
    const data = agreedProfile({ languagePacks: baseline().source.languagePacks });
    data.settings.language = 'fr';
    const worker = await boot(data);
    const ticket = await worker.pressAll();
    const packRead = gate();
    const storage = chrome.storage.local;
    const originalGet = storage.get;
    storage.get = async (keys) => {
      if (keys === 'languagePacks') {
        storage.get = originalGet;
        packRead.enter();
        await packRead.open;
      }
      return originalGet(keys);
    };
    const allowing = worker.allowAll(ticket);
    await packRead.entered;
    const refusing = worker.stop();
    await tick();
    packRead.release();
    expect(await allowing).toEqual(STALE);
    expect(await refusing).toEqual({ ok: true });
    expect(worker.data.settings.newSitesEnabled).toBe(false);
    expect(worker.data.settings.language).toBe('fr');
    expect(worker.data[CONSENT_KEY]).toEqual(consentRecord(false));
    expect(worker.sent).toEqual([]);
  }));

  test('counts only in the worker that saw it pressed', () => isolated(async () => {
    const worker = await boot(agreedProfile());
    const ticket = await worker.pressAll();
    worker.failNextWrite(CONSENT_KEY);
    expect(await worker.stop()).toEqual({ error: 'Synthetic storage failure' }); // a no that only this worker knows of
    const restarted = await boot(worker.data);
    expect(await restarted.allowAll(ticket)).toEqual(STALE);
    expect(restarted.data.settings.newSitesEnabled).toBe(false);
    expect(await restarted.agree(true)).toEqual({ ok: true });
  }));

  test('does not cancel an earlier answer that is still being saved', () => isolated(async () => {
    const worker = await boot(profile());
    const lock = worker.holdWrite('epoch');
    const clearing = worker.send({ type: 'clearCache' }, options); // holds the storage lock
    await lock.entered;
    const agreeing = worker.agree();
    const ticket = await worker.pressAll(); // a press is not an answer, and Chrome may yet refuse it
    lock.release();
    await clearing;
    expect(await agreeing).toEqual({ ok: true });
    expect(worker.data[CONSENT_KEY]).toEqual(consentRecord(true));
    expect(await worker.allowAll(ticket)).toEqual({ ok: true });
  }));
});

test('every place that can contact a server is listed, so a new one has to decide how it asks', () => {
  const src = new URL('../src/', import.meta.url);
  const found = {};
  for (const file of readdirSync(src).filter((name) => name.endsWith('.js'))) {
    const code = readFileSync(new URL(file, src), 'utf8').split('\n')
      .filter((line) => !line.trim().startsWith('//')).join('\n');
    const calls = code.match(/(?<![\w$.])fetch\s*\(|\b(?:XMLHttpRequest|sendBeacon|WebSocket|EventSource)\b/g);
    if (calls) found[file] = calls.length;
  }
  // Page text; Test key and Generate vocabulary; this extension's own manifest.json.
  expect(found).toEqual({ 'reading.js': 1, 'settings-handlers.js': 2, 'update.js': 1 });
});

// ---- what the reader sees ----
const NONE = 'No answer yet. Nothing is sent to Gemini.';
const ONLY = 'You agreed. Lang Weave reads only the sites you turn on. Open the popup on a site to turn it on.';
const ALL = 'You agreed. Lang Weave reads the sites you allow in Chrome. Sensitive sites still start off.';
const LOCAL = 'Gemini is off. Samples, paragraph practice, review and My words still work. Your key, site choices and progress are unchanged.';
const DENIED = 'Chrome did not allow all sites, so nothing changed.';
const FAILED = 'Could not save your answer. Try again.';
const NOT_SAVED = "This choice was not saved, because you answered again or Chrome's permission prompt stayed open too long. Choose again if you still want it.";

let pages = 0;
const load = (name) => {
  const window = new Window({ url: `${BASE}src/${name}.html` });
  window.document.write(readFileSync(new URL(`../src/${name}.html`, import.meta.url), 'utf8'));
  windows.add(window);
  globalThis.document = window.document;
  return window;
};
// One welcome tab: the real page, over the worker most recently booted.
async function openWelcome() {
  const window = load('welcome');
  const $ = (id) => window.document.getElementById(id);
  const line = () => $('choiceStatus').textContent;
  await import(`../src/welcome.js?consent-${++pages}`);
  await until(line, 'the welcome page to show an answer');
  await tick(); // a returning reader's focus moves just after the line appears
  return { $, focused: () => window.document.activeElement?.id,
    press(id) { $(id).focus(); $(id).click(); },
    says: (text) => until(() => line() === text, () => `“${text}”, but the page says “${line()}”`) };
}
const asking = (worker) => {
  const prompt = {};
  worker.prompt = () => new Promise((resolve) => { prompt.settle = resolve; });
  return prompt;
};

describe('the welcome page', () => {
  test('starts a new reader at the sample and a returning reader at the explanation', () => isolated(async () => {
    await boot({});
    const fresh = await openWelcome();
    await fresh.says(NONE);
    expect(fresh.$('askAgain').hidden).toBe(true);
    expect(fresh.focused()).not.toBe('askAgain');
    for (const flag of [{ consentShown: true }, {}]) {
      await boot(profile(flag));
      const returning = await openWelcome();
      await returning.says(NONE);
      expect(returning.$('askAgain').hidden).toBe(false);
      expect(returning.focused()).toBe('askAgain');
      returning.press('localOnly');
      await returning.says(LOCAL);
      expect(returning.$('askAgain').hidden).toBe(true); // asked once, answered once
    }
  }));

  test('sends exactly the answer on the button, keeps focus there, and says what was saved', () => isolated(async () => {
    const worker = await boot({});
    const page = await openWelcome();
    page.press('onlySites');
    await page.says(ONLY);
    expect(worker.messages).toEqual([yesTo(false)]);
    expect(worker.permissionCalls).toEqual([]);
    expect(page.focused()).toBe('onlySites');
    page.press('allSites');
    // Both leave inside the press: Chrome still honours the gesture, and the worker hears of the press at once.
    expect(worker.permissionCalls).toEqual([['request', { origins: ['http://*/*', 'https://*/*'] }]]);
    expect(worker.messages.at(-1)).toEqual(pressedAll);
    await page.says(ALL);
    expect(worker.messages.at(-1)).toEqual(allowedAll(expect.any(String)));
    page.press('localOnly');
    await page.says(LOCAL);
    expect(worker.messages.at(-1)).toEqual(no);
    expect(page.focused()).toBe('localOnly');
    for (const id of ['onlySites', 'allSites', 'localOnly']) expect(page.$(id).disabled).toBe(false);
    expect(worker.sent).toEqual([]);
  }));

  test('a refused prompt or a failed save changes nothing, and the page says what still holds', () => isolated(async () => {
    const worker = await boot(agreedProfile());
    const page = await openWelcome();
    await page.says(ONLY);
    const before = structuredClone(worker.data);
    worker.prompt = async () => false;
    page.press('allSites');
    await page.says(`${DENIED} ${ONLY}`);
    worker.prompt = async () => { throw new Error('Synthetic prompt failure'); };
    page.press('allSites');
    await page.says(`${FAILED} ${ONLY}`);
    worker.prompt = async () => true;
    worker.delivery = Promise.reject(new Error('Synthetic lost message')); // allowed by Chrome, but with no ticket
    page.press('allSites');
    worker.delivery = null;
    await page.says(`${FAILED} ${ONLY}`);
    expect(worker.messages).toEqual([pressedAll, pressedAll, pressedAll]); // no answer followed any of these presses
    expect(worker.data).toEqual(before);
    // Chrome said yes but the answer could not be saved: the grant alone does not agree to all sites.
    for (const [button, message] of [['allSites', allowedAll(expect.any(String))], ['localOnly', no]]) {
      worker.failNextWrite(CONSENT_KEY);
      page.press(button);
      await page.says(`${FAILED} ${ONLY}`);
      expect(worker.messages.at(-1)).toEqual(message);
      expect(worker.data).toEqual(before);
    }
    expect(await worker.read()).toEqual(REFUSED); // the unsaved stop still holds in this worker
    page.press('localOnly');
    await page.says(LOCAL);
  }));

  test('honours a no pressed while Chrome is still asking, whichever way the prompt ends', () => isolated(async () => {
    for (const granted of [true, false]) {
      const worker = await boot(profile({ consentShown: true }));
      const prompt = asking(worker);
      const page = await openWelcome();
      page.press('allSites');
      page.press('allSites'); // a repeated yes does nothing until the prompt is settled
      page.press('onlySites');
      expect([worker.permissionCalls.length, worker.messages]).toEqual([1, [pressedAll]]);
      page.press('localOnly');
      await page.says(LOCAL);
      prompt.settle(granted);
      await page.says(`${granted ? NOT_SAVED : DENIED} ${LOCAL}`);
      expect(worker.messages).toEqual([pressedAll, no, ...(granted ? [allowedAll(expect.any(String))] : [])]);
      expect(worker.data[CONSENT_KEY]).toEqual(consentRecord(false));
      expect(worker.data.settings.newSitesEnabled).toBe(false);
      expect(await worker.read()).toEqual(REFUSED);
      expect(worker.sent).toEqual([]);
      page.press('onlySites'); // pressed after the no, so this one counts
      await page.says(ONLY);
    }
  }));

  test('honours an answer given in a second tab while the first is still asking', () => isolated(async () => {
    for (const [button, line, agreed] of [['localOnly', LOCAL, false], ['onlySites', ONLY, true]]) {
      const worker = await boot(profile({ consentShown: true }));
      const prompt = asking(worker);
      const first = await openWelcome();
      const second = await openWelcome();
      first.press('allSites');
      second.press(button);
      await second.says(line);
      await first.says(line); // the first tab already shows it, with its own prompt still open
      prompt.settle(true);
      await first.says(`${NOT_SAVED} ${line}`);
      await second.says(line);
      expect(worker.data[CONSENT_KEY]).toEqual(consentRecord(agreed));
      expect(worker.data.settings.newSitesEnabled).toBe(false); // never widened to all sites
    }
  }));

  test('orders answers as they arrive, even when the clock is set back', () => isolated(async () => {
    const start = Date.now();
    const clock = (ms) => { Date.now = () => start + ms; };
    const worker = await boot(profile({ consentShown: true }));
    const prompt = asking(worker);
    const first = await openWelcome();
    const second = await openWelcome();
    clock(1000);
    first.press('allSites');
    clock(1100);
    second.press('localOnly');
    await second.says(LOCAL);
    clock(1050); // by this clock the no has not happened yet
    prompt.settle(true);
    await first.says(`${NOT_SAVED} ${LOCAL}`);
    expect(worker.data[CONSENT_KEY]).toEqual(consentRecord(false));
    expect(worker.data.settings.newSitesEnabled).toBe(false);
    expect(await worker.read()).toEqual(REFUSED);
    expect(worker.sent).toEqual([]);
    clock(500); // nor does a clock set further back lock the reader out of a new answer
    first.press('onlySites');
    await first.says(ONLY);
  }));

  test('lets a no that is slow to arrive stop a yes, whatever lands before it', () => isolated(async () => {
    for (const order of [['late no', 'prompt'], ['newer no', 'late no', 'prompt'], ['prompt', 'late no']]) {
      const worker = await boot(profile({ consentShown: true }));
      const prompt = asking(worker);
      const first = await openWelcome();
      const second = await openWelcome();
      const slow = gate();
      worker.delivery = slow.open;
      second.press('localOnly'); // pressed before the yes, and still on its way
      worker.delivery = null;
      first.press('allSites');
      await tick(); // the yes now holds its ticket
      const land = {
        'newer no': () => worker.stop(),
        'late no': async () => {
          const { epoch } = worker.data;
          slow.release();
          await until(() => worker.data.epoch !== epoch, 'the late no to be saved');
        },
        prompt: async () => {
          prompt.settle(true);
          await first.says(order[0] === 'prompt' ? ALL : `${NOT_SAVED} ${LOCAL}`);
        },
      };
      for (const step of order) await land[step]();
      expect([order, worker.data[CONSENT_KEY]]).toEqual([order, consentRecord(false)]);
      expect(await worker.read()).toEqual(REFUSED);
      expect(worker.sent).toEqual([]);
      await second.says(LOCAL);
    }
  }));

  test('asks for a new press when Chrome restarted the worker while its prompt was open', () => isolated(async () => {
    const worker = await boot(profile({ consentShown: true }));
    const prompt = asking(worker);
    const page = await openWelcome();
    page.press('allSites');
    await tick(); // the yes now holds its ticket
    const restarted = await boot(worker.data); // Chrome stops a worker after about 30 idle seconds
    prompt.settle(true);
    await page.says(`${NOT_SAVED} ${NONE}`);
    expect(restarted.messages).toEqual([allowedAll(expect.any(String))]);
    expect(restarted.data[CONSENT_KEY]).toBeUndefined();
    expect(restarted.data.settings.newSitesEnabled).toBe(false);
    expect(await restarted.read()).toEqual(REFUSED);
    expect([...worker.sent, ...restarted.sent]).toEqual([]);
    page.press('allSites');
    await page.says(ALL);
  }));

  test('follows an answer given elsewhere, or a site policy changed in Settings', () => isolated(async () => {
    const worker = await boot(profile({ consentShown: true }));
    const page = await openWelcome();
    await worker.agree(true);
    await page.says(ALL);
    await worker.send({ type: 'save', settings: { newSitesEnabled: false } }, options);
    await page.says(ONLY);
    await worker.stop();
    await page.says(LOCAL);
    expect(worker.messages).toEqual([]);
  }));

  test('names everything a request carries before it offers a way to agree', () => {
    const window = new Window();
    window.document.write(readFileSync(new URL('../src/welcome.html', import.meta.url), 'utf8'));
    const section = window.document.querySelector('[aria-labelledby="privacyHeading"]');
    const explanation = section.textContent.slice(0, section.textContent.indexOf('Agree and use only sites I turn on'));
    for (const said of ['readable text', 'after you scroll past it or switch tabs', 'language, reading level and density', 'the words Gemini may use',
      'how well you know each word', 'seen today', 'words you saved', 'Reply OK.', "language's code and name",
      'Every request carries your key', 'IP address', 'free key', 'human reviewers', 'billed key', 'logs', '18 or older',
      'not the same as agreeing', 'stored only here']) expect([said, explanation.includes(said)]).toEqual([said, true]);
    expect([...section.querySelectorAll('.choices button')].map((button) => [button.id, button.textContent])).toEqual([
      ['onlySites', 'Agree and use only sites I turn on · recommended'],
      ['allSites', 'Agree and use all sites except sensitive ones'],
      ['localOnly', "Don't agree · use local features only"],
    ]);
    window.close();
  });
});

describe('the popup, badge and Settings', () => {
  test('treat no answer as a question and a no as settled', () => {
    const config = { settings: { enabled: true, newSitesEnabled: true, siteOverrides: {} }, hasKey: true, origins: ['<all_urls>'] };
    const state = (consent) => readingState({ ...config, consent }, article);
    expect([state('undecided'), state('declined'), state('agreed'), state(undefined)])
      .toEqual(['needs_setup', 'local_only', 'working', 'needs_setup']);
    expect(readingState({ ...config, consent: 'declined', settings: { ...config.settings, enabled: false } }, article)).toBe('paused');
    expect(badgeAppearance('needs_setup')).toEqual({ text: '!', color: BADGE_ATTENTION,
      title: 'Reading is paused until you choose whether to use Gemini' });
    expect(badgeAppearance('local_only')).toEqual({ text: '–', color: BADGE_MUTED,
      title: 'Gemini is off; practice and review still work' });
  });

  test('the popup says why reading is off, and what turning a site on sends', async () => {
    for (const [consent, line] of [
      ['undecided', 'Reading is paused until you choose whether to use Gemini.'],
      ['declined', 'Gemini is off. Practice and review still work.'],
      ['agreed', 'This site needs your OK. Turning it on sends its readable text to Gemini.'],
    ]) await isolated(async () => {
      const window = load('popup');
      globalThis.chrome = {
        runtime: { getURL: (path) => BASE + path, sendMessage: async ({ type }) => {
          if (type !== 'status') throw new Error('Progress is not part of this test');
          return { config: { consent, settings: cleanSettings({ newSitesEnabled: true }), hasKey: true, origins: [], language: 'es' },
            review: { due: 0, new: 0 }, budgetWarning: '', modelStatus: null };
        } },
        tabs: { query: async () => [{ id: 7, url: article }] },
      };
      await import(`../src/popup.js?consent-${++pages}`);
      const $ = (id) => window.document.getElementById(id);
      await until(() => $('operation').textContent === line, line);
      expect($('openWelcome').textContent).toBe('Read a sample');
      expect($('openPrivacy').textContent).toBe('Review privacy choices');
      expect($('siteEnabled').disabled).toBe(false); // the site choice also serves Add to Lang Weave, which is local
      expect($('primary').textContent).toBe('Practice');
    });
  });

  test('Settings disables what would contact Gemini, says why beside it, and links to the explanation', async () => {
    for (const [consent, note] of [
      ['undecided', 'Nothing goes to Gemini until you agree on the welcome page.'],
      ['declined', 'Gemini is off. Samples, paragraph practice, review and My words still work.'],
      ['agreed', 'You agreed to Gemini use. You can stop at any time on the welcome page.'],
    ]) await isolated(async () => {
      const window = load('options');
      window.setInterval = () => 1;
      const agreed = consent === 'agreed';
      globalThis.chrome = {
        runtime: { id: ID, getManifest: () => ({ version: '0.17.0' }), sendMessage: async ({ type }) => {
          if (type !== 'status') throw new Error('Progress is not part of this test');
          return { config: { consent, settings: cleanSettings({ newSitesEnabled: true }), language: 'es', hasKey: true, origins: [] },
            update: '', languages: [{ code: 'es', name: 'Spanish' }], words: 142, review: { due: 0, new: 142 },
            pastedKey: true, modelStatus: null };
        } },
        storage: { onChanged: event() },
        permissions: { contains: async () => false, onAdded: event(), onRemoved: event() },
        tabs: { create: async () => ({ id: 9 }) },
      };
      await import(`../src/options.js?consent-${++pages}`);
      const $ = (id) => window.document.getElementById(id);
      await until(() => $('wordInfo').textContent === '142 Spanish words', 'Settings');
      expect($('consentNote').textContent).toBe(note);
      for (const id of ['testKey', 'addLanguage', 'newSitesEnabled']) expect([id, $(id).disabled]).toEqual([id, !agreed]);
      expect([$('saveKey').disabled, $('removeKey').disabled]).toEqual([false, false]); // both are local
      const reasons = [...window.document.querySelectorAll('[data-needs-agreement]')];
      expect(reasons.map(({ hidden }) => hidden)).toEqual([agreed, agreed]);
      for (const reason of reasons) {
        expect(reason.textContent).toBe('Available after you agree on the welcome page.');
        expect(reason.querySelector('a').getAttribute('href')).toBe('welcome.html#privacyHeading');
      }
      expect($('welcomeLink').querySelector('a').getAttribute('href')).toBe('welcome.html#privacyHeading');
      expect($('accessNote').textContent).toBe(agreed ? 'Chrome needs your OK before it can run on other sites.' : '');
    });
  });
});
