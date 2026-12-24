import { localize, t } from './i18n.js';
import { statusLabel } from './quota-status.js';
import { siteOn, hasSiteAccess } from './settings.js';
import { readingState } from './state.js';
import { todayLine, weekLine, headline, primaryAction } from './progress-text.js';

const $ = (id) => document.getElementById(id);
localize();
let status;
let tab;
let host = '';
let primary = { page: 'review.html' };
let discoveryToken;
let keptId;
let discoveryGeneration = 0;

const send = async (msg) => {
  const res = await chrome.runtime.sendMessage(msg);
  if (res?.error && !('ok' in res)) throw new Error(res.error);
  return res;
};

async function refresh() {
  let progress;
  // Progress is informational: if it fails, the site controls still work and the button falls
  // back to the status reply's review counts.
  [status, progress] = await Promise.all([send({ type: 'status' }), send({ type: 'progress' }).catch(() => null)]);
  const c = status.config;
  const s = c.settings;
  const access = !!host && hasSiteAccess(tab.url, c.origins);
  $('enabled').checked = s.enabled;
  $('enabledLabel').textContent = s.enabled ? t('popup_switch_on') : t('popup_switch_off');
  $('siteEnabled').checked = !!host && siteOn(s, host) && access;
  $('siteEnabled').disabled = !host;
  $('siteName').textContent = !host ? t('popup_not_a_website')
    : !access || !siteOn(s, host) ? t('popup_turn_on_site') : t('popup_on_for_site', host);
  $('siteEnabled').setAttribute('aria-label', $('siteName').textContent);
  $('budgetRecovery').hidden = !status.budgetWarning;
  $('budgetWarning').textContent = status.budgetWarning
    ? t('popup_budget_warning', status.budgetWarning) : '';
  $('today').textContent = progress ? todayLine(progress.today) : '';
  $('week').textContent = progress ? `${weekLine(progress.practisedThisWeek)} · ${headline(progress.verifiedKnown)}` : '';
  primary = primaryAction(progress || status.review);
  $('primary').textContent = primary.label;
  const state = readingState(c, tab?.url, status.modelStatus);
  $('operation').textContent = status.modelStatus?.category === 'key_isolation_unavailable'
    ? statusLabel(status.modelStatus)
    : state === 'paused' ? t('popup_state_off')
    : state === 'needs_setup' ? t('popup_state_needs_setup')
    : state === 'local_only' ? t('popup_state_local_only')
    : state === 'needs_key' ? t('popup_state_needs_key')
    : ['site_off', 'sensitive'].includes(state) ? t('popup_state_site_off')
    : state === 'needs_site' ? t('popup_state_needs_site')
    : statusLabel(status.modelStatus) || t('popup_state_on');
  await refreshDiscovery(c, access);
  $('readingReload').hidden = !(access && state !== 'paused' && siteOn(s, host) &&
    await chrome.tabs.sendMessage(tab.id, { type: 'readingReloadHint' }, { frameId: 0 })
      .then((reply) => reply?.ambiguous === true, () => status.readingUpdated === true));
}

async function refreshDiscovery(config, access) {
  const generation = ++discoveryGeneration;
  const settings = config.settings;
  const panel = $('discoveryPanel');
  panel.hidden = config.language !== 'es' || !config.hasKey || config.consent !== 'agreed';
  $('pageDiscovery').checked = settings.pageDiscovery === true;
  $('pageDiscovery').disabled = !settings.gradual && !settings.pageDiscovery;
  $('discoveryHint').textContent = settings.gradual ? t('discovery_hint') : t('discovery_gradual');
  $('discoverySuggestion').hidden = true;
  $('reviewDiscovery').hidden = true;
  $('discoveryStatus').textContent = '';
  discoveryToken = null;
  if (panel.hidden || !access || !settings.enabled || !settings.gradual || !settings.pageDiscovery) return;
  const { offer } = await send({ type: 'getDiscovery', tabId: tab.id });
  if (!offer || generation !== discoveryGeneration) return;
  discoveryToken = offer.token;
  $('discoveryPair').textContent = `${offer.source} → ${offer.target}`;
  $('discoverySense').textContent = offer.sense;
  $('discoveryContext').textContent = `“…${offer.context}…”`;
  $('keepDiscovery').disabled = false;
  $('discoverySuggestion').hidden = false;
  window.setTimeout(() => {
    if (discoveryToken !== offer.token) return;
    discoveryToken = null;
    $('discoverySuggestion').hidden = true;
    $('discoveryStatus').textContent = t('discovery_stale');
  }, Math.max(0, offer.expiresAt - Date.now()));
}

$('pageDiscovery').addEventListener('change', (e) => run(async () => {
  e.target.disabled = true;
  try { await send({ type: 'save', settings: { pageDiscovery: e.target.checked } }); }
  finally { await refresh(); }
}));
$('keepDiscovery').addEventListener('click', () => run(async () => {
  if (!discoveryToken) return;
  $('keepDiscovery').disabled = true;
  let result;
  try { result = await send({ type: 'keepDiscovery', tabId: tab.id, token: discoveryToken }); }
  finally { $('keepDiscovery').disabled = false; }
  discoveryToken = null;
  $('discoverySuggestion').hidden = true;
  $('discoveryStatus').textContent = result.ok ? t('discovery_saved') : t('discovery_stale');
  if (result.ok) {
    keptId = result.id;
    $('reviewDiscovery').hidden = false;
    $('reviewDiscovery').focus();
  }
}));
$('reviewDiscovery').addEventListener('click', () => run(async () => {
  const { id: windowId } = await chrome.windows.getCurrent();
  await send({ type: 'openReview', windowId, discoveryId: keptId });
}));

async function run(fn) {
  $('notice').textContent = '';
  try { await fn(); } catch (e) { $('notice').textContent = e.message || t('popup_error_generic'); }
}

$('enabled').addEventListener('change', (e) => run(async () => {
  $('enabledLabel').textContent = e.target.checked ? t('popup_switch_on') : t('popup_switch_off');
  try { await send({ type: 'save', settings: { enabled: e.target.checked } }); }
  finally { await refresh(); }
}));
$('siteEnabled').addEventListener('change', (e) => run(async () => {
  if (!host || !tab?.url || !status) return;
  e.target.disabled = true;
  try {
    // Send directly from the click so the worker can request access in this gesture.
    const result = await send({ type: 'setReadingSite', tabId: tab.id, url: tab.url,
      enabled: e.target.checked, requestAccess: !hasSiteAccess(tab.url, status.config.origins) });
    if (!result?.ok) $('notice').textContent = t('popup_site_unchanged');
    else if (result.reload) $('notice').textContent = t('popup_error_reload');
  } finally {
    await refresh();
  }
}));
$('cancelBudget').addEventListener('click', () => { $('budgetRecovery').hidden = true; });
$('recoverBudget').addEventListener('click', () => run(async () => {
  const res = await send({ type: 'recoverBudget', confirm: true, day: status.budgetWarning, scope: status.config.scope });
  if (!res.ok) throw new Error(t('popup_error_budget_changed'));
  await refresh();
}));
$('primary').addEventListener('click', () => run(async () => {
  if (primary.page === 'review.html') {
    const { id: windowId } = await chrome.windows.getCurrent();
    await send({ type: 'openReview', windowId });
    return;
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL(`src/${primary.page}`) });
}));
$('openSettings').addEventListener('click', (e) => {
  e.preventDefault();
  void run(() => chrome.runtime.openOptionsPage());
});
$('openWords').addEventListener('click', (e) => {
  e.preventDefault();
  void run(() => chrome.tabs.create({ url: chrome.runtime.getURL('src/words.html') }));
});

void run(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try { const u = new URL(tab?.url); if (/^https?:$/.test(u.protocol)) host = u.hostname.replace(/\.$/, ''); } catch { /* internal tab */ }
  await refresh();
});
