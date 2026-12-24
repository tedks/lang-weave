// Standalone Spanish service worker: site access, one model call at a time and local reading events.
// Keys stay here; pages only get a config without them.
// This file is the composition root. It owns the per-worker state, creates the feature
// modules in dependency order and registers every Chrome listener synchronously at top level.
// Message authorization is the surface table in router.js. Feature modules are factories so
// that each evaluation of this file (one per worker start) gets its own state.
import { createCache, chromeStorage } from './cache.js';
import { cleanSettings, FRESH_INSTALL_SETTINGS } from './settings.js';
import { validateStorageSettings } from './portability.js';
import { senderSurfaces, surfaceAllows } from './router.js';
import { createCommands } from './commands.js';
import { createContext, publicContext } from './worker-context.js';
import { createReviewState } from './review-state.js';
import { createGradualBudgets } from './gradual-budgets.js';
import { createDiscovery } from './discovery-handlers.js';
import { createReading } from './reading.js';
import { createReviewHandlers } from './review-handlers.js';
import { createReviewTabs } from './review-tabs.js';
import { createInlineRecall } from './inline-recall.js';
import { createUpdate, openWelcome, ALARM } from './update.js';
import { createSettingsHandlers } from './settings-handlers.js';
import { createCaptureHandlers } from './capture-handlers.js';
import { createBackupHandlers } from './backup-handlers.js';
import { createProgressHandlers } from './progress-handlers.js';
import { createSites } from './sites.js';
import { createBadge } from './badge.js';
import { STATUS_KEY, QUOTA_STATE_KEY } from './quota-status.js';
import { CONSENT_KEY, consentState } from './consent.js';
export { RELOADED_KEY } from './update.js';

const store = chrome.storage.local;
const cache = createCache(chromeStorage);
const cooldown = new Map(); // hot copy; quotaState is the bounded restart-safe source
const cooldownKinds = new Map();
// Mutable per-worker scalars live on one object so every module reads them live, synchronously,
// after each await. Never copy one into a local except as a deliberate start-of-work snapshot.
const worker = {
  permissionGeneration: 0, // permission events can arrive while the storage lock is held
  settingsGeneration: 0, // a popup change also invalidates a held dispatch before its write gets the lock
  importBlocked: false, // a failed journal commit needs startup recovery before any other mutation
  startupUnsupportedSettings: false,
  keyIsolationUnavailable: true, // cleared only after Chrome accepts trusted-context storage
  keyRejectedEpoch: '', // an unsaved diagnostic must still stop this worker's rejected key
  withdrawal: null, // set while a "stop using Gemini" is not yet stored; nothing may be sent meanwhile
};
const captureDrafts = new Map(); // worker memory only; a restart invalidates every nonce
const completedCaptures = new Map(); // short-lived idempotent receipts; no draft/page metadata
const backupPages = new Map(); // live extension-page ports; a worker restart loses preview authority
const contentDocuments = new Map(); // tab -> top-frame document identity, never persisted

const serial = () => {
  let chain = Promise.resolve();
  return (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };
};
const modelCall = serial(); // one model call at a time
const locked = serial(); // storage read-modify-writes one at a time, or concurrent ones drop data
// When both queues are needed, enter modelCall before locked; reversing them can deadlock update reload.

const { connectBackupPage, recoverLearningImport, learningExport, learningPreview, learningImport } =
  createBackupHandlers({ store, locked, worker, backupPages });

const ready = (async () => {
  // Content scripts run on every enabled site, so stored keys are kept out of their reach.
  if (typeof store.setAccessLevel === 'function') {
    try {
      await store.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
      worker.keyIsolationUnavailable = false;
    } catch { /* A rejected isolation request is as unsafe as a missing API. */ }
  }
  const { settings, consentShown, [CONSENT_KEY]: answer } = await store.get(['settings', 'consentShown', CONSENT_KEY]);
  // Install defaults need storage that nothing has written yet: an absent settings object beside a key or
  // progress is not a new install. Read everything only in that rare case, never on an ordinary wake.
  // Any early write (a permission event's epoch) can only make this false: a missed default, never an opt-in.
  const fresh = settings === undefined && !Object.keys(await store.get(null)).length;
  try { validateStorageSettings(settings || {}); }
  catch { worker.startupUnsupportedSettings = true; }
  if (!worker.keyIsolationUnavailable && settings?.apiKey)
    await store.set({ apiKey: settings.apiKey }); // 0.1 kept a pasted key in settings
  // 0.12.9–0.16.1 allow requests unless consentShown is explicitly false. Close that
  // path before the welcome question, even for missing flags or an obsolete disclosure.
  // Only a reader action can set the flag true. Leave unsupported settings untouched.
  const startup = consentState(answer) === 'agreed' ? {} : { consentShown: false };
  // Older readers check the flag after their cache lookup. Invalidate those hits once,
  // in the same write, without disturbing learning history or rotating on every wake.
  if (startup.consentShown === false && !fresh && consentShown !== false) startup.epoch = crypto.randomUUID();
  if (!worker.startupUnsupportedSettings && !(worker.keyIsolationUnavailable && settings?.apiKey))
    startup.settings = cleanSettings(fresh ? FRESH_INSTALL_SETTINGS : settings);
  if (Object.keys(startup).length) await store.set(startup);
  const { keyEpoch } = await store.get('keyEpoch');
  if (typeof keyEpoch !== 'string' || !keyEpoch) await store.set({ keyEpoch: crypto.randomUUID() });
  await recoverLearningImport();
})();

chrome.runtime.onConnect?.addListener(connectBackupPage);

const { context, broadcast } = createContext({ store, ready, worker });
const { reviewState } = createReviewState({ context });
const { introduction, recoverBudget, adaptiveReviewState, commitAdaptive } =
  createGradualBudgets({ store, locked, context, broadcast, reviewState });
const discovery = createDiscovery({ store, locked, worker, context, adaptiveReviewState,
  refresh: (tabId) => void badge.refresh(tabId).catch(() => {}) });
const { swaps, record, guess } = createReading({ store, cache, locked, modelCall, worker, cooldown, cooldownKinds,
  context, adaptiveReviewState, commitAdaptive, discovery });
const { reviewStatus, reviewIntroduce, reviewNext, reviewReveal, reviewRate, reviewKnown, learningStats } =
  createReviewHandlers({ store, locked, context, reviewState });
const { progress, wordsList, wordPractice, wordKnown, wordReset } =
  createProgressHandlers({ store, locked, context, reviewState });
const { inlineAction } = createInlineRecall({ store, locked, context, reviewState });
let refreshBadges = () => {};
const { checkUpdate, arm, updatePending } = createUpdate({ store, locked, modelCall,
  onBadgeChange: () => refreshBadges() });
const badge = createBadge({ store, context, updatePending, discovery });
refreshBadges = badge.refreshAll;
const { clearCache, addLanguage, removeLanguage, save, geminiConsent, removeKey, testKey, status, placement } = createSettingsHandlers({ store, cache, locked,
  modelCall, worker, cooldown, cooldownKinds, context, broadcast, reviewState, reviewStatus, checkUpdate });
const openReview = createReviewTabs({ tabs: chrome.tabs, windows: chrome.windows, runtime: chrome.runtime });
const commands = createCommands({ tabs: chrome.tabs, context, save, openReview });
const { rememberDocument, captureDraft, captureKeepAlive, captureSave, personalList, personalArchive,
  personalIntroduce, personalExportResult, registerCaptureMenu, captureMenuListener } =
  createCaptureHandlers({ store, locked, worker, captureDrafts, completedCaptures, contentDocuments,
    context, broadcast, reviewState });
const { registerSites, recoverOpenTabs, permissionsChanged, setReadingSite } =
  createSites({ store, locked, worker, broadcast, context });
// The first routed reply must not run ahead of restoring a granted site's
// content script after an MV3 worker wake. Restore already-open pages separately
// so a page loaded before any routed reply does not wait for a user reload.
const sitesReady = ready.then(async () => {
  try { await registerSites(); void recoverOpenTabs().catch((e) => console.warn('Site recovery failed:', e)); }
  catch (e) { console.warn('Site registration failed:', e); }
});
// Registration failures do not block settings and permission recovery. Startup
// storage recovery failures still reject sitesReady and block routed handlers.

// Each sender surface may send only the messages router.js lists for it.
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || sender.id !== chrome.runtime.id) return false;
  if (worker.importBlocked) { reply({ error: 'Learning import is incomplete. Reload Lang Weave to recover it.' }); return true; }
  const surfaces = senderSurfaces(sender);
  const page = surfaces.has('page');
  if (page && ['config', 'captureReady'].includes(msg.type)) rememberDocument(sender);
  const handlers = {
    config: async () => publicContext(await context()),
    captureReady: async () => ({ ok: true }),
    swaps: () => swaps(msg, sender),
    discoveryGone: () => discovery.gone(msg, sender),
    getDiscovery: () => discovery.access(msg),
    keepDiscovery: () => discovery.access(msg),
    event: () => record(msg, sender),
    status, clearCache, removeKey, testKey,
    recoverBudget: () => recoverBudget(msg),
    save: () => save(msg, { fromWelcome: surfaces.has('welcome') }),
    geminiConsent: async () => {
      const reply = await geminiConsent(msg);
      // A new site policy may enable tabs that were off during startup recovery.
      if (msg.agreed) void recoverOpenTabs().catch(() => {});
      return reply;
    },
    setReadingSite: () => setReadingSite(msg, (choice) => sitesReady.then(() => save(choice))),
    placement: () => placement(msg),
    addLanguage: () => addLanguage(msg),
    removeLanguage: () => removeLanguage(msg),
    reviewStatus: () => reviewStatus(), reviewIntroduce, reviewNext,
    reviewReveal: () => reviewReveal(msg),
    reviewRate: () => reviewRate(msg),
    reviewKnown: () => reviewKnown(msg),
    learningStats: () => learningStats(),
    progress: () => progress(), wordsList: () => wordsList(),
    openReview: () => openReview(sender.tab?.windowId ?? msg.windowId, msg.discoveryId
      ? () => wordPractice({ id: msg.discoveryId, scope: 'es' }, { discovery: true }) : undefined),
    wordPractice: () => openReview(sender.tab?.windowId, () => wordPractice(msg)),
    wordKnown: () => wordKnown(msg), wordReset: () => wordReset(msg),
    inlineBegin: () => inlineAction(msg, sender),
    inlineReveal: () => inlineAction(msg, sender),
    inlineRate: () => inlineAction(msg, sender),
    guessBegin: () => guess(msg, sender),
    guessAnswer: () => guess(msg, sender),
    introAck: () => introduction(msg, sender),
    introRelease: () => introduction(msg, sender),
    introRenew: () => introduction(msg, sender),
    captureDraft: () => captureDraft(msg), captureKeepAlive: () => captureKeepAlive(msg),
    captureSave: () => captureSave(msg),
    captureCancel: () => ({ ok: captureDrafts.delete(msg.nonce) }),
    personalList, personalArchive: () => personalArchive(msg),
    personalIntroduce: () => personalIntroduce(msg), personalExport: personalExportResult,
    learningExport, learningPreview: () => learningPreview(msg, sender),
    learningImport: () => learningImport(msg, sender),
  };
  if (!handlers[msg.type] || !surfaceAllows(surfaces, msg.type)) return false;
  const handler = handlers[msg.type];
  // The popup's gesture reaches the service worker's synchronous message listener.
  const result = msg.type === 'setReadingSite' ? handler() : sitesReady.then(handler);
  result.then(reply, (e) => reply({ error: String(e?.message || e) }));
  return true;
});

function invalidatePermissions() {
  const result = permissionsChanged();
  discovery.clearAll();
  return result;
}
chrome.permissions.onAdded.addListener(invalidatePermissions);
chrome.permissions.onRemoved.addListener(invalidatePermissions);
chrome.permissions.onAdded.addListener(() => void badge.refreshAll().catch(() => {}));
chrome.permissions.onRemoved.addListener(() => void badge.refreshAll().catch(() => {}));
chrome.tabs.onActivated?.addListener(discovery.activated);
chrome.tabs.onActivated?.addListener(({ tabId }) => void badge.refresh(tabId).catch(() => {}));
chrome.tabs.onUpdated?.addListener((tabId, change) => {
  if (change.url || change.status === 'loading') discovery.clear(tabId);
  else if (change.title !== undefined) discovery.recheck();
  // Chrome omits change.url on a tab whose host is not granted, but still reports loading.
  if (change.url || change.status === 'loading' || change.status === 'complete')
    void badge.refresh(tabId).catch(() => {});
});
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area !== 'local') return;
  if (['settings', 'epoch', 'apiKey', 'keyEpoch', CONSENT_KEY].some((key) => Object.hasOwn(changes, key)))
    discovery.clearAll();
  else if (changes.recallReview || changes.personalVocabularyV1) discovery.recheck();
  if (['settings', 'apiKey', 'keyEpoch', CONSENT_KEY, STATUS_KEY, QUOTA_STATE_KEY]
    .some((key) => Object.hasOwn(changes, key))) void badge.refreshAll().catch(() => {});
});

chrome.runtime.onInstalled.addListener(arm);
chrome.commands?.onCommand?.addListener((command, tab) => {
  void ready.then(() => commands.handle(command, tab)).catch(() => {});
});
// After an update, a reader who saved a key but has not answered the current explanation finds reading stopped.
chrome.runtime.onInstalled.addListener((details) => openWelcome(details, async () => {
  await ready;
  const data = await store.get(['apiKey', CONSENT_KEY]);
  return !!data.apiKey && consentState(data[CONSENT_KEY]) === 'undecided';
}));
chrome.runtime.onStartup.addListener(arm);
chrome.alarms?.onAlarm?.addListener((a) => {
  if (a.name !== ALARM) return;
  void checkUpdate();
});
chrome.contextMenus?.onClicked?.addListener(captureMenuListener);
chrome.tabs.onRemoved?.addListener((tabId) => {
  discovery.clear(tabId, true);
  badge.removed(tabId);
  contentDocuments.delete(tabId);
  for (const [nonce, draft] of captureDrafts) if (draft.tabId === tabId) captureDrafts.delete(nonce);
});
chrome.runtime.onInstalled.addListener(registerCaptureMenu);
chrome.runtime.onStartup.addListener(registerCaptureMenu);
void sitesReady.catch(() => {});
// On an MV3 wake, Chrome can retain the previous action badge. Resolve the
// unpacked update first so a pending NEW is never replaced by reading state.
void ready.then(async () => { await checkUpdate({ allowReload: false }); await badge.refreshAll(); }).catch(() => {});
