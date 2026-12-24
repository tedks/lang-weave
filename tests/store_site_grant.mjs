// Use Chrome's actual permission store in a disposable profile. The manager supplies
// the test user's approval, so the extension's own permission request can settle headlessly.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { chromium, chromiumBinary, extensionRoot, waitForExtensionWorker } from '../extension/e2e/browser.mjs';

// Await the resolved Chrome API result on every poll. A pending promise is truthy.
async function waitFor(check, description) {
  const deadline = Date.now() + 10000;
  do {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${description}`);
}

const profile = await mkdtemp('/tmp/lang-weave-store-grant-');
const origin = 'https://x.com/*';
let browser;
try {
  browser = await chromium.launchPersistentContext(profile, {
    ...chromiumBinary, headless: true, locale: 'en-US',
    args: [`--disable-extensions-except=${extensionRoot}`, `--load-extension=${extensionRoot}`,
      '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9'],
  });
  const worker = await waitForExtensionWorker(browser);
  const id = new URL(worker.url()).host;
  assert.deepEqual(await worker.evaluate(() => chrome.runtime.getManifest().content_scripts ?? []), [],
    'the Store package has no static content scripts');
  const welcomeUrl = `chrome-extension://${id}/src/welcome.html`;
  const welcome = await browser.newPage();
  await welcome.goto(welcomeUrl);
  // Open Settings through Chrome's manifest entry via the actual Welcome button.
  const settingsUrl = `chrome-extension://${id}/src/options.html`;
  assert.ok(!browser.pages().some((page) => page.url() === settingsUrl));
  await welcome.locator('#openSettings').click();
  const optionsTab = () => browser.pages().find((page) => page.url() === settingsUrl);
  await waitFor(optionsTab, 'Chrome to open the packaged Settings tab');
  const settings = optionsTab();
  await settings.locator('#openBackup').waitFor();
  assert.equal(await worker.evaluate((origin) => chrome.permissions.contains({ origins: [origin] }), origin), false);
  assert.deepEqual(await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts({ ids: ['weave-sites'] })), []);

  // Only the synthetic key test may reach the stand-in. Other HTTPS requests never leave this profile.
  await worker.evaluate(() => {
    const originalFetch = globalThis.fetch;
    globalThis.fixtureGeminiBodies = [];
    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith('chrome-extension:')) return originalFetch(url, init);
      if (new URL(url).origin !== 'https://generativelanguage.googleapis.com') throw new Error('Unexpected destination');
      globalThis.fixtureGeminiBodies.push(JSON.parse(init.body));
      return new Response('{}', { status: 200 });
    };
  });
  await settings.locator('#apiKey').fill('synthetic-store-fixture');
  await settings.locator('#saveKey').click();
  await settings.locator('#removeKey:enabled').waitFor();
  const testKey = settings.locator('#testKey');
  const testWhileBlocked = () => settings.evaluate(() => chrome.runtime.sendMessage({ type: 'testKey' }));
  const sentBodies = () => worker.evaluate(() => globalThis.fixtureGeminiBodies);

  const saveSite = (patch) => settings.evaluate((patch) => chrome.runtime.sendMessage({ type: 'save', ...patch }), patch);
  const suggest = welcome.locator('#suggestX');
  // Chrome can already grant a host while Lang Weave still requires the reader to turn individual sites on.
  assert.deepEqual(await saveSite({ settings: { newSitesEnabled: false } }), { ok: true });
  const manager = await browser.newPage();
  await manager.goto('chrome://extensions/');
  await manager.evaluate(({ id, origin }) => chrome.developerPrivate.addHostPermission(id, origin), { id, origin });
  // Record the call from the button while forwarding to the unmodified Chrome API.
  await welcome.evaluate(() => {
    const request = chrome.permissions.request.bind(chrome.permissions);
    window.fixtureRequests = [];
    chrome.permissions.request = (details) => {
      window.fixtureRequests.push(details);
      return request(details);
    };
  });
  await welcome.locator('#allowX').click();
  await welcome.waitForFunction(() => document.getElementById('xStatus').textContent.includes('x.com allowed'));
  assert.deepEqual(await welcome.evaluate(() => window.fixtureRequests), [{ origins: [origin] }]);
  await waitFor(() => settings.evaluate(async (origin) => {
    const [script] = await chrome.scripting.getRegisteredContentScripts({ ids: ['weave-sites'] });
    return script?.matches.includes(origin);
  }, origin), 'reader registration on X');
  const [registered] = await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts({ ids: ['weave-sites'] }));
  assert.deepEqual(registered.matches, [origin]);
  assert.deepEqual(registered.js, ['src/content-bundle.js']);

  await suggest.waitFor({ state: 'hidden' });
  await welcome.reload();
  await welcome.locator('#xStatus').filter({ hasText: /x.com allowed/ }).waitFor();
  assert.equal(await suggest.isVisible(), false);

  // Chrome granted this host and the key is present; the reader has yet to agree.
  assert.equal(await testKey.isDisabled(), true);
  assert.deepEqual(await testWhileBlocked(), { ok: false, category: 'consent_required' });

  const article = await browser.newPage();
  const fixtureUrl = 'https://x.com/lang-weave-fixture/status/1';
  await article.route(fixtureUrl, (route) => route.fulfill({
    contentType: 'text/html', body: '<title>Reading fixture</title><article>Today we read a book.</article>',
  }));
  await article.goto(fixtureUrl);
  await waitFor(() => settings.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    if (!tab) return false;
    try {
      const reply = await chrome.tabs.sendMessage(tab.id, { type: 'personalCaptureAlive' }, { frameId: 0 });
      return typeof reply?.ok === 'boolean'; // Either policy response proves the packaged listener ran.
    } catch {
      return false; // The content script may still be starting at document_idle.
    }
  }, fixtureUrl), 'the bundled reader to answer from the synthetic page');

  // Compare the native permission query with onRemoved on the same worker clock. Chrome does not
  // expose its internal commit timestamp. Neither the event order nor a time limit is a product guarantee.
  await worker.evaluate(async (origin) => {
    const observed = { before: performance.now(), lastGrantedStart: null, firstMissingEnd: null, event: null };
    if (!(await chrome.permissions.contains({ origins: [origin] }))) throw new Error('X must start granted');
    observed.lastGrantedStart = observed.before;
    const removed = (permissions) => {
      if (!permissions.origins?.includes(origin)) return;
      observed.event = performance.now();
      chrome.permissions.onRemoved.removeListener(removed);
    };
    chrome.permissions.onRemoved.addListener(removed);
    globalThis.fixtureRemoval = observed;
    globalThis.fixturePermissionProbe = (async () => {
      while (performance.now() - observed.before < 10000) {
        const start = performance.now();
        if (!(await chrome.permissions.contains({ origins: [origin] }))) {
          observed.firstMissingEnd = performance.now();
          return;
        }
        observed.lastGrantedStart = start;
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    })();
  }, origin);
  await manager.evaluate(({ id, origin }) => chrome.developerPrivate.removeHostPermission(id, origin), { id, origin });
  await waitFor(() => worker.evaluate(() => globalThis.fixtureRemoval.event !== null), 'worker onRemoved for X');
  const removal = await worker.evaluate(async () => {
    await globalThis.fixturePermissionProbe;
    return globalThis.fixtureRemoval;
  });
  assert.notEqual(removal.firstMissingEnd, null, 'worker observed the grant become absent');
  console.log('X revocation observation (ms since the last granted query started):', {
    onRemoved: removal.event - removal.lastGrantedStart,
    firstMissingQueryCompleted: removal.firstMissingEnd - removal.lastGrantedStart,
  });
  const hasX = () => settings.evaluate((origin) => chrome.permissions.contains({ origins: [origin] }), origin);
  await waitFor(async () => !(await hasX()), 'Chrome to revoke the host permission');
  await waitFor(() => settings.evaluate(async () => {
    const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: ['weave-sites'] });
    return scripts.length === 0;
  }), 'reader registration to disappear after revocation');
  assert.deepEqual(await sentBodies(), []);
  await article.close();
  await welcome.locator('#onlySites').click();
  await settings.locator('#testKey:enabled').waitFor();
  assert.equal(await hasX(), false, 'agreeing to Gemini must not restore a Chrome host grant');
  await testKey.click();
  await settings.waitForFunction(() => document.getElementById('keyFeedback').textContent === 'Key works.');
  const expected = [{ contents: [{ role: 'user', parts: [{ text: 'Reply OK.' }] }], generationConfig: { maxOutputTokens: 1 } }];
  assert.deepEqual(await sentBodies(), expected);
  await welcome.locator('#localOnly').click();
  await settings.locator('#testKey:disabled').waitFor();
  assert.deepEqual(await testWhileBlocked(), { ok: false, category: 'consent_required' });
  assert.deepEqual(await sentBodies(), expected);
  assert.equal(await settings.locator('#removeKey').isEnabled(), true, 'withdrawal preserves the stored key');
  await welcome.locator('#siteSuggestion').waitFor({ state: 'hidden' });
  assert.equal(await suggest.isVisible(), false, 'local practice does not solicit a site grant');
  await welcome.locator('#onlySites').click();
  await settings.locator('#testKey:enabled').waitFor();
  assert.equal(await hasX(), false);
  await suggest.waitFor({ state: 'visible' }); // a revoked host is eligible again after opt-in
  const xOverride = (enabled) => saveSite({ siteOverride: { host: 'x.com', enabled } });
  await xOverride(null);
  const broad = 'https://*/*';
  await manager.evaluate(({ id, broad }) => chrome.developerPrivate.addHostPermission(id, broad), { id, broad });
  assert.equal(await hasX(), true);
  await saveSite({ settings: { newSitesEnabled: true } });
  await suggest.waitFor({ state: 'hidden' });
  await saveSite({ settings: { newSitesEnabled: false } });
  await suggest.waitFor({ state: 'visible' }); // broad Chrome grant, only-sites policy

  // Hold delivery of Chrome's real approval while the reader turns X off in another extension page.
  await welcome.evaluate(() => {
    const request = chrome.permissions.request.bind(chrome.permissions);
    chrome.permissions.request = async (details) => {
      const granted = await request(details);
      return new Promise((done) => { window.finishXGrant = () => done(granted); });
    };
  });
  await welcome.locator('#allowX').click();
  await welcome.waitForFunction(() => typeof window.finishXGrant === 'function');
  await xOverride(false);
  await suggest.waitFor({ state: 'hidden' });
  await welcome.evaluate(() => window.finishXGrant());
  await welcome.locator('#xStatus').getByText(/You switched x.com off/).waitFor();
  assert.equal(await settings.evaluate(async () => (await chrome.storage.local.get('settings')).settings.siteOverrides['x.com']), false);
  // A second Welcome click saves successfully, then its reply arrives after the next off choice.
  await welcome.reload(); // remove the first prompt delay and exercise a new Welcome visit
  await xOverride(null);
  await suggest.waitFor({ state: 'visible' });
  await welcome.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async (message) => {
      const reply = await send(message);
      if (message.type !== 'save') return reply;
      return new Promise((done) => { window.finishXSave = () => done(reply); });
    };
  });
  await welcome.locator('#allowX').click();
  await welcome.waitForFunction(() => typeof window.finishXSave === 'function');
  await xOverride(false);
  await welcome.locator('#xStatus').filter({ hasText: /You switched x.com off/ }).waitFor();
  await welcome.evaluate(() => window.finishXSave());
  await welcome.waitForFunction(() => !document.getElementById('allowX').disabled);
  assert.match(await welcome.locator('#xStatus').textContent(), /You switched x.com off/);
  await manager.evaluate(({ id, broad }) => chrome.developerPrivate.removeHostPermission(id, broad), { id, broad });
  await waitFor(async () => !(await hasX()), 'Chrome to revoke the broad grant');
  await welcome.reload();
  await welcome.locator('#xStatus').filter({ hasText: /You switched x.com off/ }).waitFor();
  assert.equal(await suggest.isVisible(), false);
  assert.deepEqual(await sentBodies(), expected);
  console.log('PASS: Welcome respects an existing X grant, the only-sites policy and a reader switching X off during a permission prompt.');
  console.log('PASS: Store Settings and the X grant/revocation work. Only explicit agreement enabled the synthetic key test; withdrawal blocked it again.');
} finally {
  try { await browser?.close(); } finally { await rm(profile, { recursive: true, force: true }); }
}
