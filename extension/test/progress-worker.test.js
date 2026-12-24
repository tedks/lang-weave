import { consentRecord } from '../src/consent.js';
import { test, expect } from 'bun:test';
import { DAY_MS, REVIEW_KEY } from '../src/review.js';
import { RETRIEVALS_KEY } from '../src/learning-log.js';
import { PERSONAL_KEY } from '../src/personal.js';
import { PENDING_KEY, READING_DAYS_KEY, SENT_KEY, localDay } from '../src/events.js';
import { GUARANI_PACK } from '../src/guarani.js';
import { GUARANI_STARTER } from '../src/language-name.js';
import { baseline } from './backup-fixture.js';

const ID = 'fw-progress';
const BASE = `chrome-extension://${ID}/`;
const sender = (page) => ({ id: ID, url: `${BASE}src/${page}.html` });
const UUID = '0b5e7e4c-1d2a-4c3b-9f8e-1a2b3c4d5e6f';

// Boots the real worker with an in-memory storage and a controllable clock.
async function boot(name, data, origins = [], beforePermissions = () => {}) {
  const RealDate = Date;
  const clock = { now: Date.parse('2026-10-20T15:00:00Z') };
  class Clock extends RealDate {
    constructor(...args) { super(...(args.length ? args : [clock.now])); }
    static now() { return clock.now; }
  }
  globalThis.Date = Clock;
  const handlers = [];
  const on = (arr = []) => ({ addListener: (fn) => arr.push(fn) });
  globalThis.chrome = {
    storage: { local: {
      async setAccessLevel() {},
      async get(keys) {
        const pick = keys == null ? Object.keys(data) : typeof keys === 'string' ? [keys] : keys;
        return structuredClone(Object.fromEntries(pick.filter((k) => k in data).map((k) => [k, data[k]])));
      },
      async set(values) { Object.assign(data, structuredClone(values)); },
      async remove(keys) { for (const k of [keys].flat()) delete data[k]; },
    } },
    runtime: { id: ID, getURL: (path) => `${BASE}${path}`, getManifest: () => ({ version: '0.12.9' }),
      getContexts: async () => [{ tabId: 1, windowId: 1, documentId: 'review' }],
      onMessage: on(handlers), onInstalled: on(), onStartup: on(), onConnect: on() },
    tabs: { query: async () => [], get: async () => ({ id: 1, windowId: 1, status: 'complete', active: true }),
      sendMessage: async () => ({ ok: true }) },
    windows: { getLastFocused: async () => ({ id: 1 }), update: async () => {} },
    action: { setBadgeText: async () => {} },
    alarms: { create: async () => {}, onAlarm: on() },
    permissions: { async getAll() { await beforePermissions(); return { origins }; }, onAdded: on(), onRemoved: on() },
    scripting: { getRegisteredContentScripts: async () => [], registerContentScripts: async () => {},
      updateContentScripts: async () => {}, unregisterContentScripts: async () => {} },
  };
  globalThis.fetch = async () => { throw new Error('progress made a network request'); };
  await import(`../src/background.js?${name}`);
  const dispatch = (msg, from) => new Promise((resolve) => {
    if (!handlers.some((fn) => fn(msg, from, resolve))) resolve(undefined);
  });
  return { clock, dispatch, restore: () => { globalThis.Date = RealDate; } };
}

test('a delayed sighting keeps its local date without replacing the next day’s seen counts', async () => {
  const saved = { chrome: globalThis.chrome, fetch: globalThis.fetch };
  const data = { geminiConsent: consentRecord(true), apiKey: 'synthetic-test-key', settings: { enabled: true, newSitesEnabled: true, gradual: false } };
  const before = new Date(2026, 9, 20, 23, 59).getTime(), after = new Date(2026, 9, 21, 0, 1).getTime();
  let crossMidnight = false;
  let waitForMidnight;
  const { clock, dispatch, restore } = await boot('activity-midnight', data, ['https://example.com/*'], async () => {
    if (waitForMidnight) {
      const hold = waitForMidnight;
      waitForMidnight = null;
      await hold();
    }
    if (crossMidnight) clock.now = after;
  });
  const page = { id: ID, tab: { id: 1 }, url: 'https://example.com/article', frameId: 0, documentLifecycle: 'active' };
  try {
    clock.now = before;
    const { revision } = await dispatch({ type: 'config' }, page);
    const event = (word, day) => dispatch({ type: 'event', event: 'seen', word, day, revision }, page);
    crossMidnight = true;
    expect(await event('y', '2026-10-20')).toEqual({ ok: true });
    expect(clock.now).toBe(after);
    expect(data[READING_DAYS_KEY]).toEqual(['2026-10-20']);
    expect(data[PENDING_KEY].at(-1)).toEqual({ word: 'y', kind: 'seen', day: '2026-10-20' });
    expect(data.learningExposures.words.y.slice(-2)).toEqual(['2026-10-20', '2026-10-20']);

    expect(await event('pero', '2026-10-21')).toEqual({ ok: true });
    expect(await event('con', '2026-10-20')).toEqual({ ok: true });
    expect(await event('con', '2026-10-20')).toEqual({ ok: true });
    for (const invalid of [null, '2026-10-19', '2026-10-22', '2026-10-21T00:00:00Z']) {
      expect(await event('con', invalid)).toEqual({ ok: false });
    }
    expect(data[PENDING_KEY].filter((entry) => entry.word === 'con')).toEqual([{ word: 'con', kind: 'seen', day: '2026-10-20' }]);
    expect(data[SENT_KEY]).toEqual({ day: '2026-10-21', words: ['pero'] });
    const activity = await dispatch({ type: 'progress' }, sender('popup'));
    expect(activity.today.seen).toBe(1);
    expect(activity.practisedThisWeek).toBe(2);

    // A peek holds the lock before midnight and writes the next day's bucket before a
    // sighting that already dispatched on the previous day can enter the lock.
    crossMidnight = false;
    clock.now = before;
    const { promise: entered, resolve: enter } = Promise.withResolvers();
    const { promise: midnight, resolve: release } = Promise.withResolvers();
    waitForMidnight = () => { enter(); return midnight; };
    const peek = dispatch({ type: 'event', event: 'peek', word: 'y', revision }, page);
    await entered;
    const sighting = event('muy', '2026-10-20');
    await Promise.resolve(); // Let the settled runtime gate dispatch record before moving the clock.
    clock.now = after;
    release();
    expect(await peek).toEqual({ ok: true });
    expect(await sighting).toEqual({ ok: true });
    expect(data[PENDING_KEY].at(-1)).toEqual({ word: 'muy', kind: 'seen', day: '2026-10-20' });
    expect(data[SENT_KEY]).toEqual({ day: '2026-10-21', words: ['pero', 'peek:y'] });
    expect((await dispatch({ type: 'progress' }, sender('popup'))).today).toMatchObject({ seen: 1, peeked: 1 });
  } finally { restore(); Object.assign(globalThis, saved); }
});

test('accepted reading days and reviews are unioned within the active pack and personal language', async () => {
  const saved = { chrome: globalThis.chrome, fetch: globalThis.fetch };
  const personalId = `personal:es:${UUID}`;
  const { source, version } = baseline();
  const data = { geminiConsent: consentRecord(true), apiKey: 'synthetic-test-key', settings: { enabled: true, newSitesEnabled: true, gradual: true },
    languagePacks: source.languagePacks,
    [PENDING_KEY]: [{ word: 'y', kind: 'seen', day: '2026-10-17' }, { word: 'y', kind: 'peek', day: '2026-10-16' },
      { word: 'unknown', kind: 'seen', day: '2026-10-18' }, { word: 'y', kind: 'seen', day: '2026-10-00' }],
    [READING_DAYS_KEY]: ['2026-10-33'],
    learningExposures: { version: 1, words: { y: [5, 0, 4, '2026-10-15', '2026-10-19'] } },
    [PERSONAL_KEY]: { version: 1, revision: 1, history: {}, entries: [{ uuid: UUID, id: personalId,
      language: 'es', source: 'shimmer', target: 'brillar', sense: 'a faint shine', direction: 'en-to-target',
      archived: false, provenance: 'manual', createdAt: 1 }] } };
  const { clock, dispatch, restore } = await boot('activity-days', data, ['https://example.com/*']);
  const page = { id: ID, tab: { id: 1 }, url: 'https://example.com/article', frameId: 0, documentLifecycle: 'active' };
  const popup = sender('popup'), options = sender('options');
  const progress = () => dispatch({ type: 'progress' }, popup);
  const cfg = () => dispatch({ type: 'config' }, page);
  const seen = (word, revision, from = page) => dispatch({ type: 'event', event: 'seen', word, revision }, from);
  const packDates = (language, packVersion) => `lang:${language}:${packVersion}:${READING_DAYS_KEY}`;
  try {
    clock.now = new Date(2026, 9, 20, 12).getTime();
    const today = localDay(new Date(clock.now));
    data[RETRIEVALS_KEY] = { version: 1, retrievals: [['y', clock.now - 1000, 'standalone', 'productive', 'medium', 0, 4000, 1, 2, 0.9]] };
    const start = await progress();
    expect(start.practisedThisWeek).toBe(2);
    expect(start.activity.filter((d) => d.reading).map((d) => d.day)).toEqual(['2026-10-17']);
    expect(start.today.reviewed).toBe(1);
    const es = await cfg();
    expect(await seen('y', es.revision, { ...page, documentLifecycle: 'prerender' })).toEqual({ ok: false });
    expect(await seen('y', es.revision, { ...page, url: 'https://ungranted.example.com/article' })).toEqual({ ok: false });
    expect(data[READING_DAYS_KEY]).toEqual(['2026-10-33']);
    expect(await seen('y', es.revision)).toEqual({ ok: true });
    expect(await seen('brillar', es.revision)).toEqual({ ok: true });
    expect(data[READING_DAYS_KEY]).toEqual(['2026-10-17', today]);
    expect(data[`lang:personal:es:${READING_DAYS_KEY}`]).toEqual([today]);
    const mixed = await progress();
    expect(mixed.practisedThisWeek).toBe(2);
    expect(mixed.activity.at(-1)).toEqual({ day: today, retrievals: 1, reading: true });
    expect(mixed.today.reviewed).toBe(1);
    expect(mixed.measurements.graded).toBe(start.measurements.graded);
    expect(mixed.verifiedKnown).toBe(start.verifiedKnown);

    await dispatch({ type: 'save', settings: { language: GUARANI_STARTER, gradual: false } }, popup);
    const guarani = await cfg();
    expect((await progress()).practisedThisWeek).toBe(0);
    expect(await seen('y', es.revision)).toEqual({ ok: false });
    expect(await seen('y', guarani.revision)).toEqual({ ok: true });
    expect((await progress()).activity.at(-1)).toEqual({ day: today, retrievals: 0, reading: true });
    expect(data[packDates(GUARANI_STARTER, GUARANI_PACK.version)]).toEqual([today]);

    await dispatch({ type: 'save', settings: { language: 'fr' } }, popup);
    const generated = await cfg();
    expect((await progress()).practisedThisWeek).toBe(0);
    expect(await seen('mot0', generated.revision)).toEqual({ ok: true });
    expect(data[packDates('fr', version)]).toEqual([today]);
    expect((await progress()).practisedThisWeek).toBe(1);
    expect(await dispatch({ type: 'removeLanguage', code: 'fr' }, options)).toEqual({ ok: true });
    expect(data[packDates('fr', version)]).toBeUndefined();
    await dispatch({ type: 'clearCache' }, options);
    expect((await progress()).practisedThisWeek).toBe(2);
    expect(data[READING_DAYS_KEY]).toEqual(['2026-10-17', today]);
  } finally { restore(); Object.assign(globalThis, saved); }
});

test('words actions: Practice now serves the chosen card first, Reset is guarded and forgets only the card', async () => {
  const saved = { chrome: globalThis.chrome, fetch: globalThis.fetch };
  const data = { settings: { enabled: false, levelOverride: 1 } };
  const { clock, dispatch, restore } = await boot('progress-actions', data);
  const words = sender('words'), review = sender('review'), popup = sender('popup');
  try {
    // Only the words page may act on words; the popup may only read progress.
    expect(await dispatch({ type: 'wordReset', id: 'y', scope: 'es', confirm: true }, popup)).toBeUndefined();
    expect(await dispatch({ type: 'wordsList' }, review)).toBeUndefined();
    const first = await dispatch({ type: 'progress' }, popup);
    expect(first).toMatchObject({ language: 'Spanish', due: 0, new: 142, verifiedKnown: 0, practisedThisWeek: 0,
      today: { introduced: 0, seen: 0, peeked: 0, flipped: 0, reviewed: 0 } });
    expect(first.stages.new).toBeGreaterThanOrEqual(200);
    expect(first.activity).toHaveLength(30);

    const list = await dispatch({ type: 'wordsList' }, words);
    expect(list.scope).toBe('es');
    expect(list.rows.length).toBe(first.stages.new);
    expect(JSON.stringify(list)).not.toMatch(/https?:|example\.com/);
    expect(list.rows.find((row) => row.id === 'pero')).toMatchObject({ kind: 'pack', gloss: 'but', stage: 'new',
      due: null, version: null, practise: true });
    const above = list.rows.find((row) => !row.practise);
    expect(above.reason).toBe('Above your current reading level');
    expect((await dispatch({ type: 'wordPractice', id: above.id, scope: 'es' }, words)).error).toMatch(/level/);

    // Two cards due now; Practice now on a new word still puts that word first.
    expect((await dispatch({ type: 'reviewIntroduce' }, review)).added).toBe(5);
    // A word at the current level that the five additions did not include.
    const chosen = list.rows.find((row) => row.practise && !data[REVIEW_KEY].cards[row.id]);
    const W = chosen.id, G = chosen.gloss;
    expect(await dispatch({ type: 'wordPractice', id: W, scope: 'es' }, words)).toEqual({ ok: true, introduced: true });
    clock.now += 1000;
    let next = await dispatch({ type: 'reviewNext' }, review);
    expect(next.card.en).toBe(G);
    clock.now += 4000;
    await dispatch({ type: 'reviewReveal', ticket: next.card.ticket }, review);
    expect((await dispatch({ type: 'reviewRate', ticket: next.card.ticket, rating: 'medium' }, review)).interval).toBe(2);
    // A new word chosen with Practice now still measures its latency from when the page showed it.
    expect(data[RETRIEVALS_KEY].retrievals.at(-1).slice(0, 7)).toEqual([W, clock.now, 'standalone', 'productive', 'medium', 0, 4000]);

    // A card not due for two days: Practice now makes it an early review scheduled by FSRS.
    clock.now += DAY_MS;
    expect(data[REVIEW_KEY].cards[W].due).toBeGreaterThan(clock.now);
    expect(await dispatch({ type: 'wordPractice', id: W, scope: 'es' }, words)).toEqual({ ok: true, introduced: false });
    expect(data[REVIEW_KEY].current).toMatchObject({ word: W, practice: data[REVIEW_KEY].cards[W].due, revealed: false });
    expect(data[REVIEW_KEY].current.shownAt).toBeUndefined();
    clock.now += 2000;
    next = await dispatch({ type: 'reviewNext' }, review);
    expect(next.card.en).toBe(G);
    expect(data[REVIEW_KEY].current.shownAt).toBe(clock.now); // latency starts when the page shows it
    clock.now += 3000;
    expect((await dispatch({ type: 'reviewReveal', ticket: next.card.ticket }, review)).answer.fr).toBe(W);
    const early = await dispatch({ type: 'reviewRate', ticket: next.card.ticket, rating: 'easy' }, review);
    expect(early.ok).toBe(true);
    expect(data[REVIEW_KEY].cards[W].reviews).toBe(2);
    const logged = data[RETRIEVALS_KEY].retrievals.at(-1);
    expect(logged.slice(0, 8)).toEqual([W, clock.now, 'standalone', 'productive', 'easy', 1, 3000, 1]);
    expect(logged[9]).toBeGreaterThan(0.9); // an early review: high predicted recall, as FSRS computes it
    expect(data[REVIEW_KEY].current).toBeNull();
    // Without a practice ticket a not-due card is never served.
    expect((await dispatch({ type: 'reviewNext' }, review)).card.en).not.toBe(G);

    // Reset guard: confirm, scope, word and the card version the page showed are all required.
    const shown = (await dispatch({ type: 'wordsList' }, words)).rows.find((row) => row.id === W);
    expect(shown).toMatchObject({ stage: 'learning', reviews: 2 });
    const before = structuredClone(data[REVIEW_KEY].cards[W]);
    const refused = [
      { type: 'wordReset', id: W, scope: 'es', version: shown.version },
      { type: 'wordReset', id: W, scope: 'es', confirm: 'yes', version: shown.version },
      { type: 'wordReset', id: W, scope: 'fr:1', confirm: true, version: shown.version },
      { type: 'wordReset', id: W, confirm: true, version: shown.version },
      { type: 'wordReset', id: W, scope: 'es', confirm: true },
      { type: 'wordReset', id: W, scope: 'es', confirm: true, version: { ...shown.version, reviews: 1 } },
      { type: 'wordReset', id: 'nada-x', scope: 'es', confirm: true, version: shown.version },
      { type: 'wordReset', id: 'constructor', scope: 'es', confirm: true, version: shown.version },
    ];
    for (const msg of refused) expect((await dispatch(msg, words)).error).toBeTruthy();
    expect(data[REVIEW_KEY].cards[W]).toEqual(before);
    // A rating between listing and confirming makes the reset stale.
    expect(await dispatch({ type: 'wordPractice', id: W, scope: 'es' }, words)).toMatchObject({ ok: true });
    next = await dispatch({ type: 'reviewNext' }, review);
    await dispatch({ type: 'reviewReveal', ticket: next.card.ticket }, review);
    await dispatch({ type: 'reviewRate', ticket: next.card.ticket, rating: 'hard' }, review);
    expect((await dispatch({ type: 'wordReset', id: W, scope: 'es', confirm: true, version: shown.version }, words)))
      .toMatchObject({ stale: true });
    // With the current version it resets: the card and any open ticket for it are gone; the log stays.
    const fresh = (await dispatch({ type: 'wordsList' }, words)).rows.find((row) => row.id === W);
    await dispatch({ type: 'wordPractice', id: W, scope: 'es' }, words);
    const ticket = data[REVIEW_KEY].current.ticket;
    const logLength = data[RETRIEVALS_KEY].retrievals.length;
    const reset = await dispatch({ type: 'wordReset', id: W, scope: 'es', confirm: true,
      version: (await dispatch({ type: 'wordsList' }, words)).rows.find((row) => row.id === W).version }, words);
    expect(fresh.version.reviews).toBe(3);
    expect(reset).toEqual({ ok: true });
    expect(data[REVIEW_KEY].cards[W]).toBeUndefined();
    expect(data[REVIEW_KEY].current).toBeNull();
    expect((await dispatch({ type: 'reviewReveal', ticket }, review)).error).toBeTruthy();
    expect(data[RETRIEVALS_KEY].retrievals).toHaveLength(logLength);
    expect((await dispatch({ type: 'wordsList' }, words)).rows.find((row) => row.id === W).stage).toBe('new');
    expect((await dispatch({ type: 'wordReset', id: W, scope: 'es', confirm: true, version: fresh.version }, words)).error)
      .toMatch(/no progress/);

    // Already know: a claim on a new word creates a familiar card; Practice now then refuses it.
    expect(await dispatch({ type: 'wordKnown', id: W, scope: 'es' }, words)).toEqual({ ok: true });
    expect(data[REVIEW_KEY].cards[W]).toMatchObject({ familiar: true, reviews: 0 });
    expect((await dispatch({ type: 'wordPractice', id: W, scope: 'es' }, words)).error).toMatch(/known/);
    const progress = await dispatch({ type: 'progress' }, sender('options'));
    expect(progress.stages.known).toBe(1);
    // The five were added yesterday; the word marked known today is a card added today.
    expect(progress.today.introduced).toBe(1);
    expect(progress.today.reviewed).toBe(2);
    expect(progress.practisedThisWeek).toBe(2);
    expect(progress.activity.filter((d) => d.retrievals).map((d) => d.retrievals)).toEqual([1, 2]);
    expect(await dispatch({ type: 'wordKnown', id: above.id, scope: 'es' }, words)).toEqual({ ok: true });
    expect((await dispatch({ type: 'wordsList' }, words)).rows.find((row) => row.id === above.id).reason)
      .toBe('Marked known. Reset it to practise again.');
  } finally {
    restore();
    globalThis.chrome = saved.chrome;
    globalThis.fetch = saved.fetch;
  }
});

test('gradual My words exposes maintenance due and gates a claim; stale Reset cannot erase the claim', async () => {
  const saved = { chrome: globalThis.chrome, fetch: globalThis.fetch };
  const now = Date.parse('2026-10-20T15:00:00Z');
  const data = { settings: { enabled: false, levelOverride: 1, gradual: true },
    [REVIEW_KEY]: { version: 1, cards: { pero: { due: now + 8 * DAY_MS,
      interval: 8, reviews: 1, introducedDay: '2026-10-19' },
    y: { due: now - DAY_MS, interval: 30, reviews: 3, familiar: true } } } };
  const { clock, dispatch, restore } = await boot('progress-maintenance', data);
  const words = sender('words');
  try {
    const before = (await dispatch({ type: 'wordsList' }, words)).rows.find((row) => row.id === 'pero');
    expect(before).toMatchObject({ stage: 'learning', due: now + 8 * DAY_MS, practise: true });
    expect((await dispatch({ type: 'progress' }, sender('options'))).returned).toBe(1);
    expect((await dispatch({ type: 'wordsList' }, words)).rows.find((row) => row.id === 'y'))
      .toMatchObject({ stage: 'maintenance', due: now - DAY_MS, practise: true, maintenance: true });
    expect(await dispatch({ type: 'wordKnown', id: 'pero', scope: 'es' }, words)).toEqual({ ok: true });
    const claimed = (await dispatch({ type: 'wordsList' }, words)).rows.find((row) => row.id === 'pero');
    expect(claimed).toMatchObject({ stage: 'known', due: now + 21 * DAY_MS,
      maintenance: true, practise: false, reason: expect.stringContaining('Claim pending') });
    expect((await dispatch({ type: 'wordReset', id: 'pero', scope: 'es', confirm: true,
      version: before.version }, words)).stale).toBe(true);
    expect((await dispatch({ type: 'wordPractice', id: 'pero', scope: 'es' }, words)).error).toMatch(/verification due/);
    clock.now = now + 21 * DAY_MS;
    const due = (await dispatch({ type: 'wordsList' }, words)).rows.find((row) => row.id === 'pero');
    expect(due).toMatchObject({ stage: 'known', due: now + 21 * DAY_MS,
      maintenance: true, practise: true, reason: '' });
    expect(await dispatch({ type: 'wordPractice', id: 'pero', scope: 'es' }, words))
      .toEqual({ ok: true, introduced: false });
    const review = sender('review');
    const offered = await dispatch({ type: 'reviewNext' }, review);
    expect(offered.card.en).toBe('but');
    expect((await dispatch({ type: 'reviewReveal', ticket: offered.card.ticket }, review)).answer.fr).toBe('pero');
    expect(await dispatch({ type: 'reviewRate', ticket: offered.card.ticket, rating: 'easy' }, review))
      .toMatchObject({ ok: true, familiar: true, returnable: true });
  } finally {
    restore();
    globalThis.chrome = saved.chrome;
    globalThis.fetch = saved.fetch;
  }
});

test('personal words: practice, archive refusal, and linked entries share the bundled row', async () => {
  const saved = { chrome: globalThis.chrome, fetch: globalThis.fetch };
  const LINKED = '7d1c2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f';
  const data = {
    settings: { enabled: false, levelOverride: 1 },
    [PERSONAL_KEY]: { version: 1, revision: 1, entries: [
      { uuid: UUID, id: `personal:es:${UUID}`, language: 'es', source: 'shimmer', target: 'brillar', sense: 'shimmer',
        direction: 'en-to-target', archived: false, provenance: 'manual', createdAt: 1 },
      { uuid: LINKED, id: `personal:es:${LINKED}`, language: 'es', source: 'but', target: 'pero', sense: 'but',
        direction: 'en-to-target', archived: false, provenance: 'bundled-suggestion', createdAt: 2,
        linkedLegacy: 'es:legacy:pero' },
    ], history: {} },
  };
  const { dispatch, restore } = await boot('progress-personal', data);
  const words = sender('words'), review = sender('review');
  const id = `personal:es:${UUID}`;
  try {
    expect((await dispatch({ type: 'reviewIntroduce' }, review)).added).toBe(5); // pack cards due first
    const list = await dispatch({ type: 'wordsList' }, words);
    expect(list.rows.filter((row) => row.kind === 'personal').map((row) => row.id)).toEqual([id]);
    expect(list.rows.find((row) => row.id === 'pero').saved).toEqual({ id: `personal:es:${LINKED}`, archived: false });
    expect((await dispatch({ type: 'wordKnown', id: `personal:es:${LINKED}`, scope: 'es' }, words)).error).toMatch(/bundled/);
    // A personal word chosen with Practice now beats earlier-due pack cards.
    expect(await dispatch({ type: 'wordPractice', id, scope: 'es' }, words)).toEqual({ ok: true, introduced: true });
    const next = await dispatch({ type: 'reviewNext' }, review);
    expect(next.card.en).toBe('shimmer');
    expect((await dispatch({ type: 'reviewReveal', ticket: next.card.ticket }, review)).answer.fr).toBe('brillar');
    expect((await dispatch({ type: 'reviewRate', ticket: next.card.ticket, rating: 'medium' }, review)).ok).toBe(true);
    expect(data[PERSONAL_KEY].history.es.cards[id].reviews).toBe(1);
    expect(data[`lang:personal:es:${RETRIEVALS_KEY}`].retrievals).toHaveLength(1);
    // Archived: listed with Unarchive, but no practice and no claim.
    expect(await dispatch({ type: 'personalArchive', id, archived: true }, words)).toEqual({ ok: true });
    const archived = (await dispatch({ type: 'wordsList' }, words)).rows.find((row) => row.id === id);
    expect(archived).toMatchObject({ archived: true, practise: false, reason: 'Archived', stage: 'learning' });
    expect((await dispatch({ type: 'wordPractice', id, scope: 'es' }, words)).error).toMatch(/Unarchive/);
    expect((await dispatch({ type: 'wordKnown', id, scope: 'es' }, words)).error).toMatch(/Unarchive/);
    // Reset still clears an archived word's card.
    expect(await dispatch({ type: 'wordReset', id, scope: 'es', confirm: true, version: archived.version }, words)).toEqual({ ok: true });
    expect(data[PERSONAL_KEY].history.es.cards[id]).toBeUndefined();
    const progress = await dispatch({ type: 'progress' }, words);
    expect(progress.today.reviewed).toBe(1);
  } finally {
    restore();
    globalThis.chrome = saved.chrome;
    globalThis.fetch = saved.fetch;
  }
});

test('gradual My words claim waits for verification and maintenance can be practised later', async () => {
  const saved = { chrome: globalThis.chrome, fetch: globalThis.fetch };
  const data = { settings: { enabled: false, levelOverride: 1, gradual: true } };
  const { clock, dispatch, restore } = await boot('progress-maintenance-claim', data);
  const words = sender('words'), review = sender('review');
  try {
    expect(await dispatch({ type: 'wordKnown', id: 'y', scope: 'es' }, words)).toEqual({ ok: true });
    const claimed = structuredClone(data[REVIEW_KEY].cards.y);
    expect(claimed).toMatchObject({ familiar: true, maintenance: true, claimAt: clock.now,
      claimDue: clock.now + 21 * DAY_MS });
    expect((await dispatch({ type: 'wordPractice', id: 'y', scope: 'es' }, words)).error)
      .toMatch(/later verification/);
    expect((await dispatch({ type: 'progress' }, words)).verifiedKnown).toBe(0);
    expect((await dispatch({ type: 'reviewNext' }, review)).card).toBeNull();
    clock.now = claimed.claimDue;
    const next = await dispatch({ type: 'reviewNext' }, review);
    expect(next.card.en).toBe('and');
    await dispatch({ type: 'reviewReveal', ticket: next.card.ticket }, review);
    expect((await dispatch({ type: 'reviewRate', ticket: next.card.ticket, rating: 'medium' }, review)).ok).toBe(true);
    expect((await dispatch({ type: 'progress' }, words)).verifiedKnown).toBe(1);
    expect((await dispatch({ type: 'wordPractice', id: 'y', scope: 'es' }, words)).ok).toBe(true);
  } finally {
    restore();
    globalThis.chrome = saved.chrome;
    globalThis.fetch = saved.fetch;
  }
});
