// Self-update check for unpacked installs.

export const ALARM = 'updates';

// A git update can replace this folder on disk, but Chrome keeps
// running the loaded copy. Compare the manifest on disk with the running one and reload from disk by ourselves,
// once per disk version, after any model call in flight and pending storage writes. If the running copy still
// differs after that (or reload fails), mark the toolbar icon so the user can reload by hand.
export const RELOADED_KEY = 'reloadedFor';

// The first-run page opens on install. An update or an unpacked reload opens it only when the reader has an
// answer to give (askAgain in background.js), and then behind the current tab: reading has stopped, and this says why.
export function openWelcome(details, askAgain = async () => false) {
  const url = chrome.runtime.getURL('src/welcome.html');
  if (details?.reason === 'install') void Promise.resolve(chrome.tabs.create({ url })).catch(() => {});
  if (details?.reason === 'update')
    void askAgain().then((ask) => ask ? chrome.tabs.create({ url, active: false }) : undefined).catch(() => {});
}

// Only an unpacked (development) install runs from files that can change under it. The Chrome Web Store and Edge
// Add-ons write update_url into the manifest they install, and the browser's own updater replaces those copies;
// the source manifest never carries one (test/update-gate.test.js pins that). Read synchronously, with no
// chrome.management call: a missing key means unpacked, so the fleet's unpacked installs keep the self-update.
export const selfUpdating = () => !Object.hasOwn(chrome.runtime.getManifest(), 'update_url');

async function prepareReadingTabs() {
  let timeout;
  try {
    await Promise.race([
      (async () => {
        const tabs = await chrome.tabs.query({});
        await Promise.allSettled(tabs.filter(({ id }) => Number.isSafeInteger(id) && id >= 0)
          .map(({ id }) => chrome.tabs.sendMessage(id, { type: 'prepareReadingReload' }, { frameId: 0 })));
      })().catch(() => {}),
      new Promise((resolve) => { timeout = setTimeout(resolve, 1000); }),
    ]);
  } finally { clearTimeout(timeout); }
}

export function createUpdate({ store, locked, modelCall, onBadgeChange = () => {} }) {
  let waitingVersion = '';
  const updatePending = () => selfUpdating() && !!waitingVersion;
  let checking;
  async function doCheckUpdate(allowReload) {
    if (!selfUpdating()) return ''; // no disk fetch, reload, badge or popup banner for a packaged install
    try {
      const disk = await (await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })).json();
      const waiting = disk.version && disk.version !== chrome.runtime.getManifest().version ? String(disk.version) : '';
      if (allowReload && waiting && (await store.get(RELOADED_KEY))[RELOADED_KEY] !== waiting) {
        await store.set({ [RELOADED_KEY]: waiting });
        try {
          await modelCall(() => locked(async () => {
            await prepareReadingTabs();
            chrome.runtime.reload();
          }));
          return waiting; // normally not reached: the worker is gone
        } catch { /* fall back to the badge */ }
      }
      if (waitingVersion !== waiting) {
        waitingVersion = waiting;
        // The wake path refreshes after this check. Other paths notify tabs without
        // making a popup status reply depend on all of their action writes.
        if (allowReload) void Promise.resolve().then(onBadgeChange).catch(() => {});
      }
      return waiting;
    } catch {
      return '';
    }
  }

  // A worker wake detects an update without interrupting the event that woke it.
  // Popup and the existing alarm retain the reload attempt after queued work.
  function checkUpdate({ allowReload = true } = {}) {
    if (checking) {
      if (allowReload && !checking.allowReload) return checking.promise.then(() => checkUpdate());
      return checking.promise;
    }
    const promise = doCheckUpdate(allowReload).finally(() => { checking = null; });
    checking = { promise, allowReload };
    return promise;
  }

  // create() replaces an alarm of the same name, so calling it on both events is safe. Startup matters
  // because disabling and re-enabling the extension clears alarms without firing onInstalled.
  function arm() {
    if (!selfUpdating()) return;
    chrome.alarms?.create(ALARM, { periodInMinutes: 30 });
    void checkUpdate();
  }
  return { checkUpdate, arm, updatePending };
}
