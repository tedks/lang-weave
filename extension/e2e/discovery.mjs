// Installed beta, real Chrome action and extension UI, synthetic reading and model replies only.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, chromiumBinary, extensionRoot, grantReadingSite, waitForExtensionWorker } from './browser.mjs';

const shipped = (name) => import(pathToFileURL(join(extensionRoot, 'src', name + '.js')).href);
const { L2_WORDS } = await shipped('vocabulary');
const { catalogEntries, matchingEntries } = await shipped('catalog');
const bundled = catalogEntries(L2_WORDS, 'es');
const sewing = 'Mira tucked her thimble beside embroidered linen scraps. Nimble fingers stitched tiny violet blossoms across silken cushions.';
const mending = 'Pia fetched her thimble from its pouch. She unwound a spool holding cotton thread while mending torn velvet sleeves.';
const thimble = { o: 'thimble', f: 'dedal', g: 'finger guard for sewing', ctx: 'her thimble beside' };
const spool = { o: 'spool', f: 'carrete', g: 'reel for thread', ctx: 'a spool holding' };
assert.deepEqual(matchingEntries([{ text: sewing }], bundled), [], 'control must have no bundled matches');
assert.deepEqual(matchingEntries([{ text: mending }], bundled), [], 'reuse must depend solely on the kept word');
for (const { o, f } of [thimble, spool]) {
  assert.deepEqual(matchingEntries([{ text: o }], bundled), []);
  assert.ok(!L2_WORDS.some(({ fr }) => fr.replace(/^(el|la) /, '') === f), f + ' must be outside the ZIP catalog');
}

async function until(read, what) {
  for (let i = 0; i < 160; i++) {
    const value = await read();
    if (value) return value;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('Timed out waiting for ' + what);
}

const scratch = await mkdtemp(join(tmpdir(), 'lang-weave-discovery-'));
const site = 'https://reading.example';
let browser;
try {
  const launch = () => chromium.launchPersistentContext(join(scratch, 'profile'), {
    ...chromiumBinary, headless: true, locale: 'en-US',
    args: [`--disable-extensions-except=${extensionRoot}`, `--load-extension=${extensionRoot}`,
      '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=127.0.0.1:9'],
  });
  browser = await launch();
  browser.setDefaultTimeout(8000);
  let worker = await waitForExtensionWorker(browser);
  const extensionPage = (name) => `chrome-extension://${new URL(worker.url()).host}/src/${name}.html`;
  const stored = (key) => worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key], key);
  const welcome = await until(() => browser.pages().find((p) => p.url() === extensionPage('welcome')), 'welcome');
  await welcome.locator('#choiceStatus').getByText(/No answer yet/).waitFor();
  await until(() => stored('settings'), 'startup settings');
  await worker.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    const later = Date.now() + 7 * 86400000;
    await chrome.storage.local.set({
      settings: { ...settings, gradual: true, newSitesEnabled: false, newWordsPerDay: 2,
        siteOverrides: { 'reading.example': true } },
      apiKey: 'synthetic-discovery-key',
      recallReview: { version: 1, cards: {
        'la idea': { due: later, interval: 7, reviews: 4, familiar: true, maintenance: true },
        y: { due: later, interval: 21, reviews: 5, familiar: true, maintenance: true },
      }, learning: { day: '', count: 0, pending: [] } },
      personalVocabularyV1: { version: 1, revision: 1, entries: [{
        uuid: crypto.randomUUID(), language: 'es', source: 'loom', target: 'telar',
        sense: 'frame for weaving', direction: 'en-to-target', archived: true, createdAt: Date.now(),
      }] },
    });
    globalThis.calls = [];
    globalThis.batches = [];
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg.type === 'swaps') batches.push(msg.items.map(({ text }) => text));
    });
    const original = fetch;
    globalThis.fetch = async (url, init) => {
      if (!String(url).startsWith('https://generativelanguage.googleapis.com/')) return original(url, init);
      calls.push(init.body);
      if (init.headers['x-goog-api-key'] !== 'synthetic-discovery-key') throw new Error('Unexpected key');
      const text = await new Promise((resolve) => { globalThis.reply = resolve; });
      return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
    };
  });
  const oldCard = (await stored('recallReview')).cards['la idea'];
  await grantReadingSite(browser, worker);
  const pages = new Map();
  await browser.route('https://*.example/**', (route) => route.fulfill({
    contentType: 'text/html', body: `<!doctype html><html lang="en"><title>Needlework journal</title><main>
      <p id="story">${pages.get(route.request().url()) || ''}</p>
      <form><p>Private form with a secret and another question today.</p></form>
      <p hidden>Hidden notebook with a secret and another question today.</p>
      <p>The doctor explained my medication and my symptoms today.</p></main></html>`,
  }));
  const reading = await browser.newPage();
  async function visit(name, text = '', origin = site) {
    const url = origin + '/' + name;
    pages.set(url, text);
    await reading.bringToFront();
    await reading.goto(url);
    assert.equal(await reading.locator('#story').textContent(), text);
  }
  await visit('undecided', sewing + ' We always sew with friends today.');
  const tabId = await worker.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, reading.url());
  async function badge(text, title) {
    let last;
    await until(async () => {
      last = await worker.evaluate(async (tabId) => [await chrome.action.getBadgeText({ tabId }),
        await chrome.action.getTitle({ tabId })], tabId);
      return last[0] === text && (!title || last[1] === title);
    }, 'action ' + JSON.stringify([text, title])).catch((error) => {
      throw new Error(error.message + ', saw ' + JSON.stringify(last));
    });
  }
  let expected = 0;
  async function checkCount() {
    assert.equal(await worker.evaluate(() => calls.length), expected, reading.url());
    assert.equal((await stored('modelCalls'))?.count ?? 0, expected, 'persisted daily request count');
  }
  async function quiet() {
    await reading.waitForTimeout(800); // beyond the visible reader's 250 ms batch delay
    await checkCount();
    assert.equal(await reading.locator('.fw-word').count(), 0);
  }
  await badge('!', 'Reading is paused until you choose whether to use Gemini');
  await quiet();
  await visit('empty');
  await welcome.bringToFront();
  await welcome.locator('#onlySites').click();
  await welcome.locator('#choiceStatus').getByText(/^You agreed/).waitFor();
  await reading.bringToFront();
  await badge('', 'Lang Weave is on here');

  // Chrome's actual toolbar popup isn't a Playwright tab. Use a same-extension
  // view to operate its visible DOM without taking focus from the reading tab.
  const popup = (id, click = false) => welcome.evaluate(({ id, click }) => {
    const [view] = chrome.extension.getViews({ type: 'popup' });
    const el = view?.document.getElementById(id);
    if (!el?.checkVisibility()) return null;
    const result = { text: el.innerText, checked: el.checked };
    if (click) {
      if (el.disabled) throw new Error('Disabled popup control ' + id);
      el.scrollIntoView({ block: 'center' });
      el.click();
    }
    return result;
  }, { id, click });
  async function openPopup() {
    await worker.evaluate(() => chrome.action.openPopup());
    await until(async () => (await popup('siteName'))?.text.includes('reading.example'), 'reading site in popup');
  }
  async function closePopup() {
    await welcome.evaluate(() => chrome.extension.getViews({ type: 'popup' })[0]?.close());
    await until(() => welcome.evaluate(() => !chrome.extension.getViews({ type: 'popup' }).length), 'popup close');
  }
  async function toggleDiscovery(on) {
    await openPopup();
    assert.equal((await popup('pageDiscovery'))?.checked, !on, 'previous discovery setting');
    await popup('pageDiscovery', true);
    await until(async () => !!(await stored('settings')).pageDiscovery === on, 'save discovery setting');
    await closePopup();
    await checkCount();
  }
  async function request(name, text, discovery = true) {
    await visit(name, text);
    const body = await until(() => worker.evaluate(() => globalThis.reply && calls.at(-1)), name + ' request');
    expected++;
    await checkCount();
    assert.doesNotMatch(body, /reading\.example|Needlework journal|Private form|Hidden notebook|my medication/);
    const { contents, generationConfig, systemInstruction } = JSON.parse(body);
    assert.equal(!!generationConfig.responseSchema.properties.discovery, discovery, name + ' schema');
    const passages = JSON.parse(contents[0].parts[0].text.replace(/^Passages:\n/, ''));
    assert.deepEqual(passages.map((p) => p.text), [text]);
    return { id: passages[0].id, prompt: systemInstruction.parts[0].text };
  }
  const reply = (text) => worker.evaluate((text) => {
    globalThis.reply(text);
    delete globalThis.reply;
  }, text);
  const respond = ({ id }, offer, swaps = []) =>
    reply(JSON.stringify({ passages: [{ id, swaps }], discovery: { id, ...offer } }));
  async function noOffer() {
    await openPopup();
    assert.equal(await popup('keepDiscovery'), null, reading.url());
    await closePopup();
    await badge('', 'Lang Weave is on here');
    await checkCount();
  }
  const filler = { o: 'and', f: 'y', g: 'and', h: 'ee', ctx: '' };
  async function rejected(name, text, offer, discovery = true) {
    await respond(await request(name, text, discovery), offer, [filler]);
    // A valid swap in the same response proves the worker finished the request.
    await reading.locator('#story .fw-word[data-fr="y"]').waitFor();
    await noOffer();
  }
  await rejected('default', 'We borrowed a spool holding thread and mended the curtains today.', spool, false);
  await visit('setup');
  await toggleDiscovery(true);
  await visit('unmatched', sewing);
  await until(() => worker.evaluate((text) => batches.some((batch) => batch.includes(text)), sewing), 'zero-match batch');
  await quiet();
  await badge('');
  console.log('PASS: no consent and no bundled matches each made zero requests. Default off used one normal request.');

  const personal = () => stored('personalVocabularyV1');
  const entries = async () => (await personal()).entries;
  const active = async () => (await entries()).filter((entry) => !entry.archived);
  const offered = async (word) => {
    await badge('+', 'New Spanish word from this page. Open Lang Weave to review it.');
    await openPopup();
    await until(() => popup('keepDiscovery'), 'visible Keep button');
    const { text } = await popup('discoverySuggestion');
    for (const field of [word.o, word.f, word.g, word.ctx]) assert.ok(text.includes(field), text);
    await checkCount();
  };
  const first = await request('embroidery', sewing + ' We always sew with friends.');
  assert.match(first.prompt, /siempre = always/);
  await respond(first, thimble);
  await offered(thimble);
  assert.deepEqual(await active(), []);
  assert.equal((await entries()).length, 1, 'only the archived entry before Keep');
  assert.equal(await reading.locator('.fw-word').count(), 0);
  assert.ok(await popup('keepDiscovery', true));
  await until(() => popup('reviewDiscovery'), 'Review after Keep');
  await badge('', 'Lang Weave is on here');
  const saved = await personal();
  assert.equal(saved.entries.length, 2);
  const [{ id, language, source, target, sense }] = await active();
  assert.deepEqual([language, source, target, sense], ['es', thimble.o, thimble.f, thimble.g]);
  assert.equal(saved.history.es.learning.count, 1);
  assert.equal(saved.history.es.cards[id].reviews, 0);
  assert.doesNotMatch(JSON.stringify(saved), /reading\.example|embroidered linen|her thimble beside/);
  await quiet(); // Keeping must not immediately re-submit this same passage.

  const reviewOpened = browser.waitForEvent('page');
  await popup('reviewDiscovery', true);
  const review = await reviewOpened;
  await review.waitForURL(extensionPage('review'));
  await review.locator('#prompt').getByText('thimble').waitFor();
  await review.locator('#reveal').click();
  await review.locator('#answer').getByText('dedal').waitFor();
  await review.locator('[data-rating="medium"]').click();
  const card = async () => (await personal()).history.es.cards[id];
  await until(async () => (await card()).reviews === 1, 'one rating');
  const schedule = ({ reviews, interval, due, fsrs }) => ({ reviews, interval, due, fsrs });
  const rated = schedule(await card());
  assert.ok(rated.interval > 0 && rated.due > Date.now() && rated.fsrs);
  await review.reload();
  await review.locator('#empty').waitFor();
  await checkCount();
  console.log('PASS: one normal request, real action + and popup Keep, cue cleared, review and Medium rating without typing.');

  const second = await request('mending', mending);
  assert.match(second.prompt, /LEARNING words[^\n]*\ndedal = thimble\nKNOWN words[^\n]*\nnone\n/);
  assert.doesNotMatch(second.prompt, /embroidered linen|finger guard for sewing|her thimble beside/);
  await respond(second, spool, [{ o: 'thimble', f: 'dedal', g: 'thimble', h: '', ctx: 'her thimble from' }]);
  const reused = reading.locator('#story .fw-word[data-fr="dedal"]');
  await reused.waitFor();
  assert.equal(await reused.innerText(), 'dedal');
  await offered(spool);
  await closePopup();
  await review.bringToFront();
  await badge('', 'Lang Weave is on here');
  await reading.bringToFront();
  await noOffer();
  await reading.reload();
  await reused.waitFor();
  await noOffer(); // cached swap, no replay of the offer
  assert.deepEqual(schedule(await card()), rated);
  assert.equal((await personal()).history.es.learning.count, 1);
  assert.deepEqual(await entries(), saved.entries);
  console.log('PASS: only dedal = thimble in prompt, one request for reuse plus spool → carrete. Switch cleared +. Reload reused the cached swap and preserved the schedule.');

  await rejected('duplicate', 'She packed her thimble beside green silk and thread today.', thimble);
  await rejected('alias', 'We found a spool holding cotton and ribbon today.', { ...spool, f: 'idea' });
  await rejected('archived', 'She built a loom for weaving scarves and blankets today.',
    { o: 'loom', f: 'telar', g: 'frame for weaving', ctx: 'a loom for' });
  await rejected('ambiguous', 'We saw a crane lift timber and a crane fly over the lake today.',
    { o: 'crane', f: 'grúa', g: 'machine lifting timber', ctx: 'a crane lift' });
  await rejected('wrong-context', 'They bought a spool holding thread and ribbon today.', { ...spool, ctx: 'a spool beside' });
  await rejected('malformed', 'We saved a spool holding yarn and scraps today.', { ...spool, g: '<b>thread reel</b>' });
  await request('broken-json', 'We chose a spool holding red thread and ribbon today.');
  await reply('{"passages":[');
  await badge('–', 'Model request failed; review still works');
  await quiet();
  assert.deepEqual(await entries(), saved.entries);
  console.log('PASS: duplicate, known alias, archived word, two senses, fabricated evidence, malformed fields and broken JSON rejected.');

  await respond(await request('redraw', 'We used a spool holding long strands of yarn today.'), spool);
  await offered(spool);
  await reading.locator('#story').evaluate((el) => el.remove());
  await badge('', 'Lang Weave is on here');
  assert.ok(await popup('keepDiscovery', true));
  await until(async () => (await popup('discoveryStatus'))?.text.includes('expired'), 'stale Keep refused');
  await closePopup();
  assert.deepEqual(await entries(), saved.entries);

  await respond(await request('expire', 'She packed a spool holding copper wire today.'), spool);
  await offered(spool);
  await closePopup();
  await reading.waitForTimeout(21000);
  await checkCount();
  await badge('', 'Lang Weave is on here'); // wait through the end of the 25 second lifetime
  await noOffer();
  assert.deepEqual(await entries(), saved.entries);
  console.log('PASS: unattended offer expired on the active page without a request or saved word.');

  const late = await request('late', 'I chose a spool holding thread with my friends today.');
  await visit('replaced');
  await respond(late, spool);
  await quiet();
  await noOffer();

  await grantReadingSite(browser, worker, 'https://bank.example/*');
  await visit('excluded', 'We found a spool holding yarn and needles today.', 'https://bank.example');
  await badge('–', 'Off on sensitive sites; click to turn on here');
  await quiet();
  await respond(await request('withdraw', 'They shared a spool holding ribbon with friends today.'), spool);
  await offered(spool);
  await closePopup();
  await welcome.locator('#localOnly').click();
  await badge('–', 'Gemini is off; practice and review still work');
  await visit('refused', 'We shared a spool holding green cotton with friends today.');
  await quiet();
  await visit('resume');
  await welcome.bringToFront();
  await welcome.locator('#onlySites').click();
  await welcome.locator('#choiceStatus').getByText(/^You agreed/).waitFor();
  await reading.bringToFront();
  await noOffer();

  await toggleDiscovery(false);
  await rejected('disabled', 'She chose a spool holding silk and cotton today.', spool, false);
  await visit('permission');
  await toggleDiscovery(true);
  const revoked = await request('revoked', 'We unwound a spool holding cotton with friends today.');
  assert.equal(await worker.evaluate(() => chrome.permissions.remove({ origins: ['https://reading.example/*'] })), true);
  await respond(revoked, spool);
  await badge('–');
  await quiet();
  await visit('no-grant', 'We chose a spool holding cotton with friends today.');
  await quiet();
  console.log('PASS: stale Keep, late response, sensitive site, consent withdrawal, opt-out and revoked host grant.');

  // Keep spent the first of two slots. A normal introduction gets the last
  // slot even when a valid suggestion comes back in that very same response.
  await visit('restore');
  await grantReadingSite(browser, worker);
  const last = await request('last-slot', 'She fetched a spool holding silver thread today.');
  assert.match(last.prompt, /hoy = today/);
  await respond(last, spool, [{ o: 'today', f: 'hoy', g: 'today', h: 'oy', ctx: 'thread today' }]);
  await reading.locator('#story .fw-word[data-fr="hoy"]').waitFor();
  await until(async () => (await stored('recallReview')).cards.hoy, 'visible bundled introduction');
  await noOffer();
  await rejected('full', 'I borrowed a spool holding silk and yarn today.', spool, false);
  assert.equal((await stored('recallReview')).learning.count, 1);
  assert.equal((await personal()).history.es.learning.count, 1);
  assert.deepEqual(await entries(), saved.entries);
  assert.deepEqual(schedule(await card()), rated);
  assert.deepEqual((await stored('recallReview')).cards['la idea'], oldCard);
  console.log(`PASS: navigation, sensitive site, withdrawal, opt-out, revoked grant and existing progress. ${expected} intercepted requests, no live provider.`);

  assert.equal(await worker.evaluate(() => chrome.permissions.remove({ origins: ['https://reading.example/*'] })), true);
  // Reopen the same profile with no provider shim, no reading tab and the host grant
  // still withdrawn. Verify durable identity and scheduling, not just a warm worker.
  const previousId = new URL(worker.url()).host;
  await browser.close();
  browser = await launch();
  worker = await waitForExtensionWorker(browser);
  assert.equal(new URL(worker.url()).host, previousId);
  assert.equal(await worker.evaluate(() => chrome.permissions.contains({ origins: ['https://reading.example/*'] })), false);
  assert.deepEqual(await entries(), saved.entries);
  assert.deepEqual(schedule(await card()), rated);
  assert.deepEqual((await stored('recallReview')).cards['la idea'], oldCard);
  const reopened = await browser.newPage();
  await reopened.goto(extensionPage('review'));
  await reopened.locator('#introduce').waitFor({ state: 'visible' });
  await reopened.locator('#prompt').getByText('thimble').waitFor({ state: 'hidden' });
  console.log('PASS: cold browser restart preserved the personal ID, rating, due date, FSRS state, existing review and revoked access.');
} finally {
  if (browser) await browser.close();
  await rm(scratch, { recursive: true, force: true });
}
