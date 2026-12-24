// One unconfirmed suggestion per active tab. No draft, URL, context or token in storage.
// An idle worker restart discards drafts. Expire before Chrome's usual idle shutdown.
import { localDay } from './events.js';
import { isZeroFrench } from './levels.js';
import { activeOn } from './worker-context.js';
import { offByDefault } from './settings.js';
import { captureUrlSafe } from './capture-handlers.js';
import { BACKLOG_THROTTLE, reviewBacklog } from './adaptive.js';
import { remaining } from './learning.js';
import { spentElsewhere } from './gradual-budgets.js';
import { introduce } from './review.js';
import { PERSONAL_KEY, MAX_PERSONAL, addPersonal } from './personal.js';
import { novelDiscovery } from './discovery.js';

const LIFETIME = 25000;
const enabled = (ctx, url) => ctx.language === 'es' && ctx.settings.gradual && ctx.settings.pageDiscovery === true &&
  !ctx.personal.unsupported && ctx.personal.entries.length < MAX_PERSONAL && activeOn(ctx, url) &&
  captureUrlSafe(url) && !offByDefault(new URL(url).hostname);

export function createDiscovery({ store, worker, locked, context, adaptiveReviewState, refresh }) {
  const offers = new Map();
  let activation = 0;
  function clear(tabId, removed = false) {
    const draft = offers.get(tabId);
    if (!draft) return;
    clearTimeout(draft.timer);
    offers.delete(tabId);
    if (!removed) refresh(tabId);
  }
  function clearAll() {
    for (const id of offers.keys()) clear(id);
  }
  function activated({ tabId, windowId }) {
    activation++;
    for (const [id, draft] of offers)
      if (id !== tabId && draft.windowId === windowId) clear(id);
  }
  function gone(msg, sender) {
    const draft = offers.get(sender.tab.id);
    if (draft && sender.frameId === 0 && sender.documentId === draft.documentId && msg.token === draft.token)
      clear(sender.tab.id);
    return { ok: true };
  }
  const current = (draft) => offers.get(draft.tabId) === draft && !worker.withdrawal &&
    draft.permission === worker.permissionGeneration && draft.settings === worker.settingsGeneration &&
    draft.day === localDay() && Date.now() >= draft.created && Date.now() < draft.created + LIFETIME;
  const visible = (tab, ctx) => {
    const draft = offers.get(tab.id);
    return !!draft?.ready && current(draft) && draft.revision === ctx.revision &&
      tab.active && tab.url === draft.url && typeof tab.title === 'string' && !isZeroFrench(tab.title) &&
      enabled(ctx, tab.url);
  };

  // Run under the storage lock on admission, popup read and Keep. Check both ledgers
  // after the current batch's reservations. Never charge a slot for a pending suggestion.
  async function verify(draft) {
    if (!current(draft)) return null;
    const ctx = await context();
    if (!enabled(ctx, draft.url) || ctx.revision !== draft.revision) return null;
    const { legacy, personal, state } = await adaptiveReviewState(ctx);
    if (!novelDiscovery(draft.word, ctx, legacy.state.cards)) return null;
    const { id, source } = draft.word;
    const response = await chrome.tabs.sendMessage(draft.tabId, {
      type: 'discoveryAlive', token: draft.token, key: id, source, url: draft.url, initial: !draft.ready,
      expiresAt: draft.created + LIFETIME,
    }, { documentId: draft.documentId, frameId: 0 });
    if (response?.ok !== true) return null;
    const tab = await chrome.tabs.get(draft.tabId);
    const now = Date.now();
    if (!tab?.active || tab.url !== draft.url || tab.pendingUrl || typeof tab.title !== 'string' ||
        isZeroFrench(tab.title) || !current(draft) ||
        reviewBacklog(state, ctx.words, now) >= BACKLOG_THROTTLE ||
        spentElsewhere(legacy.state, draft.day, ctx.revision, now) +
        spentElsewhere(personal.state, draft.day, ctx.revision, now) >= ctx.settings.newWordsPerDay) return null;
    return { ctx, own: personal.state };
  }

  function begin(ctx, sender, state, day, now) {
    if (!enabled(ctx, sender.url) || sender.frameId !== 0 || !sender.documentId ||
        reviewBacklog(state, ctx.words, now) >= BACKLOG_THROTTLE ||
        !remaining(state.learning, day, ctx.settings.newWordsPerDay, now, ctx.revision)) return null;
    return { tabId: sender.tab.id, windowId: sender.tab.windowId, documentId: sender.documentId, url: sender.url,
      revision: ctx.revision, day, activation, settings: worker.settingsGeneration, permission: worker.permissionGeneration };
  }

  // Admission is optional. Never turn a failed tab check into a retry of a successful reading call.
  async function propose(start, word) {
    if (!start || !word || activation !== start.activation || offers.has(start.tabId)) return;
    const { tabId } = start;
    const draft = { ...start, word, created: Date.now(), token: crypto.randomUUID() };
    offers.set(tabId, draft);
    draft.timer = setTimeout(() => { if (offers.get(tabId) === draft) clear(tabId); }, LIFETIME);
    await access({ tabId });
  }

  async function access({ type, tabId, token }) {
    const keep = type === 'keepDiscovery';
    const failed = keep ? { ok: false } : { offer: null };
    return locked(async () => {
      const draft = offers.get(tabId);
      if (!draft || keep && (!draft.ready || token !== draft.token)) return failed;
      const live = await verify(draft).catch(() => null);
      // A permission event or a stop can arrive with the lock held. No further
      // yield before disclosing the offer or starting the single personal write.
      if (!live || !current(draft)) {
        if (offers.get(tabId) === draft) clear(tabId);
        return failed;
      }
      const { source, target, sense, context: evidence } = draft.word;
      if (!keep) {
        if (!draft.ready) { draft.ready = true; refresh(tabId); }
        return { offer: { token: draft.token, source, target, sense, context: evidence, expiresAt: draft.created + LIFETIME } };
      }
      const { ctx, own } = live;
      const now = Date.now();
      const { entry, duplicate } = addPersonal(ctx.personal, { source, target, sense, direction: 'en-to-target' }, 'es', now);
      if (duplicate || !introduce(own, [{ fr: entry.id }], now, 1)) return failed;
      own.learning.count = (own.learning.day === draft.day ? own.learning.count : 0) + 1;
      own.learning.day = draft.day;
      await store.set({ [PERSONAL_KEY]: ctx.personal });
      // The personal catalog changes the reading revision. Let the next normal
      // page request pick it up, without replaying every open tab on Keep.
      clearAll();
      return { ok: true, id: entry.id };
    });
  }
  function recheck() {
    for (const tabId of offers.keys()) void access({ tabId });
  }
  return { begin, propose, access, visible, clear, clearAll, activated, gone, recheck };
}
