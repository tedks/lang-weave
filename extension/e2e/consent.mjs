// Installed extension, isolated Chromium, synthetic pages and Gemini. A profile shaped like 0.16.1 sends nothing
// until its reader agrees on the welcome page. The reader can then stop, answer from two tabs, and agree again,
// with local features, learning, site choices and Chrome grants intact throughout.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, chromiumBinary, extensionRoot, grantReadingSite, restartExtensionWorker, waitForExtensionWorker } from './browser.mjs';

const site = 'https://reading.example';
const title = 'Lighthouse keepers at dusk';
const prose = {
  '/left-open': 'We read books and enjoy quiet evenings every week.',
  '/opened-later': 'They paint pictures and talk about the quiet morning.',
};
const added = 'She waters the plants and opens every curtain before breakfast.';
const scratch = await mkdtemp(join(tmpdir(), 'lang-weave-consent-'));
const until = async (read, what) => {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (value) return value;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
};
let browser;
try {
  browser = await chromium.launchPersistentContext(join(scratch, 'profile'), {
    ...chromiumBinary, headless: true, locale: 'en-US',
    args: [`--disable-extensions-except=${extensionRoot}`, `--load-extension=${extensionRoot}`,
      '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=127.0.0.1:9'],
  });
  await browser.route(`${site}/**`, (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <html lang="en"><head><title>${title}</title></head><body><main>
    <p id="reading">${prose[new URL(route.request().url()).pathname]}</p></main></body></html>` }));
  let worker = await waitForExtensionWorker(browser);
  const id = new URL(worker.url()).host;
  const extensionPage = (name) => `chrome-extension://${id}/src/${name}.html`;
  const stored = (keys = null) => worker.evaluate((keys) => chrome.storage.local.get(keys), keys);
  await until(async () => (await stored('settings')).settings, 'the startup settings');
  const firstRun = await until(() => browser.pages().find((page) => page.url() === extensionPage('welcome')), 'the first-run page');
  await firstRun.locator('#choiceStatus').getByText('No answer yet. Nothing is sent to Gemini.', { exact: true }).waitFor();
  await firstRun.close();

  // ---- a profile as 0.16.1 left it, with a page open through the update ----
  await worker.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({
      settings: { ...settings, gradual: false, density: 'heavy', newSitesEnabled: false,
        siteOverrides: { 'reading.example': true } },
      apiKey: 'synthetic-consent-key', consentShown: true,
      recallReview: { version: 1, cards: { y: { due: 1, interval: 3, reviews: 2 } }, learning: { day: '', count: 0 } },
    });
  });
  await grantReadingSite(browser, worker);
  // An update leaves an open page without a live content script. Removing the registration first reproduces that.
  await worker.evaluate(() => chrome.scripting.unregisterContentScripts({ ids: ['weave-sites'] }));
  const open = await browser.newPage();
  await open.goto(`${site}/left-open`);
  worker = await restartExtensionWorker(browser, open, worker);
  await worker.evaluate(() => {
    globalThis.requests = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (!String(url).startsWith('https://generativelanguage.googleapis.com/')) return original(url, init);
      if (init.headers['x-goog-api-key'] !== 'synthetic-consent-key') throw new Error('Unexpected fixture credential');
      const { text } = JSON.parse(init.body).contents[0].parts[0];
      globalThis.requests.push({ text, body: init.body });
      if (globalThis.holdNext) {
        globalThis.holdNext = false;
        await new Promise((done) => { globalThis.releaseHeld = done; });
      }
      if (text === 'Reply OK.') return Response.json({});
      const passages = JSON.parse(text.replace(/^Passages:\n/, '')).map(({ id }) => ({ id,
        swaps: [{ o: 'and', f: 'y', g: 'and', h: '', ctx: '' }] }));
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ passages }) }] } }] });
    };
  });
  const requests = () => worker.evaluate(() => globalThis.requests);
  const grants = await worker.evaluate(() => chrome.permissions.getAll());
  const kept = ['settings', 'apiKey', 'recallReview'];
  const before = await stored(kept);
  assert.deepEqual(await stored(['consentShown', 'geminiConsent']), { consentShown: false });

  const opened = await browser.newPage();
  await opened.goto(`${site}/opened-later`);
  // Both the recovered tab and a newly opened tab support local capture before Gemini agreement.
  for (const page of [open, opened]) {
    await until(() => worker.evaluate(async (url) => {
      const [tab] = await chrome.tabs.query({ url });
      return (await chrome.tabs.sendMessage(tab.id, { type: 'personalCaptureAlive' }, { frameId: 0 }).catch(() => null))?.ok;
    }, page.url()), 'the local capture listener on ' + page.url());
  }
  await opened.waitForTimeout(800); // past the content script's batching delay
  const woven = async () => [await open.locator('.fw-word').count(), await opened.locator('.fw-word').count()];
  assert.deepEqual(await woven(), [0, 0]);

  const options = await browser.newPage();
  await options.goto(extensionPage('options'));
  await options.locator('#consentNote').getByText('Nothing goes to Gemini until you agree on the welcome page.', { exact: true }).waitFor();
  assert.equal(await options.locator('#testKey').isDisabled(), true);
  assert.equal(await options.locator('#addLanguage').isDisabled(), true);
  await options.locator('#geminiHeading ~ [data-needs-agreement]').waitFor(); // the reason, beside Test key
  // Even a page that ignores its own disabled buttons is refused, and the flag 0.16.1 saved cannot be re-sent.
  assert.deepEqual(await options.evaluate(() => chrome.runtime.sendMessage({ type: 'testKey' })),
    { ok: false, category: 'consent_required' });
  assert.deepEqual(await options.evaluate(() => chrome.runtime.sendMessage({ type: 'addLanguage', code: 'fr' })),
    { error: 'Agree to Gemini use on the welcome page first' });
  assert.deepEqual(await options.evaluate(() => chrome.runtime.sendMessage({ type: 'save', consentShown: true })), { ok: true });
  assert.equal((await stored('geminiConsent')).geminiConsent, undefined);
  assert.deepEqual(await requests(), []);
  console.log('PASS: a 0.16.1 profile with a key, a chosen site and a Chrome grant sends nothing. Settings says why, and refuses direct requests too.');

  // ---- the popup leads to the explanation; the keyboard answers it ----
  const popup = await browser.newPage();
  await popup.goto(extensionPage('popup'));
  await popup.locator('#operation').getByText('Reading is paused until you choose whether to use Gemini.', { exact: true }).waitFor();
  const [welcome] = await Promise.all([browser.waitForEvent('page'),
    popup.getByRole('link', { name: 'Review privacy choices', exact: true }).press('Enter')]);
  await welcome.waitForURL(extensionPage('welcome'));
  const focused = (page = welcome) => page.evaluate(() => document.activeElement?.id);
  const says = (text, page = welcome) => page.locator('#choiceStatus').getByText(text).waitFor();
  await until(async () => await focused() === 'askAgain', 'a returning reader to land on the notice');
  assert.equal(await welcome.evaluate(() => {
    const { top } = document.getElementById('privacyHeading').getBoundingClientRect();
    return top > -5 && top < innerHeight / 2;
  }), true, 'the explanation is on screen, not below the sample');
  for (const button of ['onlySites', 'allSites', 'localOnly']) {
    await welcome.keyboard.press('Tab');
    assert.equal(await focused(), button);
  }
  await welcome.keyboard.press('Shift+Tab');
  await welcome.keyboard.press('Shift+Tab');
  assert.equal(await focused(), 'onlySites');
  await welcome.keyboard.press('Enter');
  await says(/^You agreed\. Lang Weave reads only the sites you turn on\./);
  assert.equal(await focused(), 'onlySites', 'answering keeps the keyboard reader in place');
  assert.equal(await welcome.locator('#askAgain').isHidden(), true);

  // Both kinds of open page resume without a reload: one had no content script, the other an idle one.
  await open.locator('#reading .fw-word').waitFor();
  await opened.locator('#reading .fw-word').waitFor();
  assert.deepEqual(await woven(), [1, 1]);
  const sent = await requests();
  for (const text of Object.values(prose)) assert.ok(sent.some((request) => request.text.includes(text)));
  for (const { body } of sent) assert.doesNotMatch(body, /reading\.example|Lighthouse keepers/); // neither address nor title
  assert.deepEqual(await stored(kept), before, 'agreeing with the policy already chosen changes no setting or card');
  assert.deepEqual(await worker.evaluate(() => chrome.permissions.getAll()), grants);
  await options.locator('#testKey:enabled').waitFor(); // Settings was open the whole time
  await options.locator('#testKey').press('Enter');
  await options.locator('#keyFeedback').getByText('Key works.', { exact: true }).waitFor();
  assert.equal((await requests()).at(-1).text, 'Reply OK.');
  console.log('PASS: the popup leads a returning reader to the explanation. Tab and Enter agree with focus kept, and both open pages resume without a reload.');

  // ---- stopping while a request is out ----
  const cacheKeys = async () => Object.keys(await stored()).filter((key) => key.startsWith('c:')).sort();
  const cachedBefore = await cacheKeys();
  await worker.evaluate(() => { globalThis.holdNext = true; });
  await open.evaluate((text) => {
    const paragraph = document.createElement('p');
    paragraph.id = 'added';
    paragraph.textContent = text;
    document.querySelector('main').append(paragraph);
  }, added);
  await until(() => worker.evaluate(() => !!globalThis.releaseHeld), 'a request to be waiting on Gemini');
  const sentBeforeStop = (await requests()).length;
  await welcome.locator('#localOnly').press('Space');
  await says(/^Gemini is off\./);
  assert.equal(await focused(), 'localOnly');
  await until(async () => (await woven()).every((count) => count === 0), 'both pages to return to English');
  await worker.evaluate(() => globalThis.releaseHeld());
  await open.waitForTimeout(800);
  assert.deepEqual(await woven(), [0, 0]);
  assert.equal(await open.locator('#reading').textContent(), prose['/left-open']);
  assert.equal(await open.locator('#added').textContent(), added);
  assert.deepEqual(await cacheKeys(), cachedBefore, 'the late answer is not kept');
  assert.equal((await requests()).length, sentBeforeStop);
  assert.deepEqual(await stored(kept), before, 'stopping keeps the key, site choices and cards');
  assert.deepEqual(await worker.evaluate(() => chrome.permissions.getAll()), grants);
  assert.deepEqual(await options.evaluate(() => chrome.runtime.sendMessage({ type: 'testKey' })),
    { ok: false, category: 'consent_required' });
  await popup.reload();
  await popup.locator('#operation').getByText('Gemini is off. Practice and review still work.', { exact: true }).waitFor();
  const badge = () => worker.evaluate(async (url) => {
    const [{ id: tabId }] = await chrome.tabs.query({ url });
    return { text: await chrome.action.getBadgeText({ tabId }), title: await chrome.action.getTitle({ tabId }) };
  }, `${site}/left-open`);
  await until(async () => (await badge()).title === 'Gemini is off; practice and review still work', 'the settled badge');
  assert.equal((await badge()).text, '–'); // not the attention mark
  const review = await browser.newPage();
  await review.goto(extensionPage('review'));
  await review.locator('#prompt').getByText('and', { exact: true }).waitFor();
  await review.locator('#reveal').click();
  await review.locator('#answer').getByText('y', { exact: true }).waitFor();
  await review.locator('[data-rating="medium"]').press('Enter');
  await review.locator('#counts').getByText(/^0 due/).waitFor();
  const practiced = (await stored('recallReview')).recallReview.cards.y;
  assert.equal(practiced.reviews, 3);
  assert.ok(practiced.due > Date.now());
  assert.equal((await requests()).length, sentBeforeStop);
  await review.close();
  console.log('PASS: stopping restores English at once and drops the request already out. The key, choices, cards and grants stay, and review still works.');

  // ---- a yes held back by Chrome's prompt, answered meanwhile from a second tab ----
  // Headless Chromium leaves the real prompt pending, so only its result is synthetic here.
  const pressAllSites = async () => {
    await welcome.evaluate(() => {
      globalThis.settlePrompt = null;
      chrome.permissions.request = () => new Promise((resolve) => { globalThis.settlePrompt = resolve; });
    });
    await welcome.locator('#allSites').press('Enter');
    await welcome.waitForFunction(() => !!globalThis.settlePrompt);
    // The worker takes messages in order, so once it replies to this later one, the press has its ticket.
    await welcome.evaluate(() => chrome.runtime.sendMessage({ type: 'placement' }));
  };
  const allowAllSites = () => welcome.evaluate(() => globalThis.settlePrompt(true));
  const notSaved = "This choice was not saved, because you answered again or Chrome's permission prompt stayed open too long. " +
    'Choose again if you still want it.';
  const answer = await stored(['settings', 'epoch']);
  const second = await browser.newPage();
  await second.goto(extensionPage('welcome'));
  await says(/^Gemini is off\./, second);
  await pressAllSites();
  await second.locator('#localOnly').press('Enter');
  // The stored answer reads the same after a second no, but every answer starts a new epoch.
  await until(async () => (await stored('epoch')).epoch !== answer.epoch, 'the later no to be saved');
  await allowAllSites();
  await says(`${notSaved} Gemini is off.`);
  const afterPrompt = await stored(['settings', 'geminiConsent']);
  assert.equal(afterPrompt.geminiConsent.agreed, false);
  assert.deepEqual(afterPrompt.settings, answer.settings, 'the refused yes does not widen the site policy either');
  await second.close();

  // ---- refused and failed answers change nothing, and the page says what still holds ----
  await welcome.evaluate(() => { chrome.permissions.request = async () => false; });
  await welcome.locator('#allSites').press('Enter');
  await says(/^Chrome did not allow all sites, so nothing changed\. Gemini is off\./);
  await welcome.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    globalThis.restoreSend = () => { chrome.runtime.sendMessage = send; };
    chrome.runtime.sendMessage = async (message, ...rest) => {
      if (message?.type === 'geminiConsent') throw new Error('Fixture: worker unavailable');
      return send(message, ...rest);
    };
  });
  await welcome.locator('#onlySites').press('Enter');
  await says(/^Could not save your answer\. Try again\. Gemini is off\./);
  assert.equal(await focused(), 'onlySites');
  await welcome.evaluate(() => globalThis.restoreSend());
  assert.deepEqual(await stored(['settings', 'geminiConsent']), afterPrompt);
  assert.equal((await requests()).length, sentBeforeStop);
  console.log('PASS: a no from a second tab beats an earlier yes still waiting on Chrome. A refused prompt and a failed save change nothing.');

  // ---- agreeing again, then a worker restart: the saved answer survives, a yes still waiting on Chrome does not ----
  await welcome.locator('#onlySites').press('Enter');
  await says(/^You agreed\. Lang Weave reads only the sites you turn on\./);
  for (const word of [open.locator('#reading .fw-word'), open.locator('#added .fw-word'), opened.locator('#reading .fw-word')])
    await word.waitFor();
  await pressAllSites();
  worker = await restartExtensionWorker(browser, open, worker);
  assert.equal((await options.evaluate(() => chrome.runtime.sendMessage({ type: 'status' }))).config.consent, 'agreed');
  const restored = (await stored('recallReview')).recallReview.cards.y;
  assert.equal(restored.reviews, practiced.reviews);
  assert.equal(restored.due, practiced.due);
  const reopened = await browser.newPage();
  await reopened.goto(extensionPage('review'));
  await reopened.locator('#counts').getByText(/^0 due/).waitFor();
  assert.equal(await reopened.locator('#question').isHidden(), true);
  await reopened.close();
  console.log('PASS: the local rating made while Gemini was off survived renewed consent and a worker restart.');
  const afterRestart = await stored(['settings', 'geminiConsent', 'epoch']);
  await allowAllSites();
  await says(`${notSaved} You agreed. Lang Weave reads only the sites you turn on.`);
  assert.deepEqual(await stored(['settings', 'geminiConsent', 'epoch']), afterRestart);
  assert.deepEqual(await worker.evaluate(() => chrome.permissions.getAll()), grants);
  console.log('PASS: agreeing again resumes both pages. That answer survives a worker restart, and an all-sites yes pressed before the restart has to be pressed again.');
} finally {
  await browser?.close();
  await rm(scratch, { recursive: true, force: true });
}
