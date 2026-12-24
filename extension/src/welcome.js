import { localize, t } from './i18n.js';
import { CONSENT_KEY, DISCLOSURE, consentState } from './consent.js';
import { newSitesDefault } from './settings.js';
import { declaredMatches } from './sites.js';
import { mountPlacement } from './placement-page.js';
import { mountWelcomeDemo } from './welcome-demo.js';

export function chooseSitePolicy(all, { request, save }) {
  // request() must be the first action on the all-sites click to retain Chrome's user gesture.
  return all ? request().then((granted) => granted ? save(true) : false) : save(false);
}

// The stored answer in words.
function answerText({ [CONSENT_KEY]: record, settings }) {
  const state = consentState(record);
  if (state === 'declined') return t('welcome_answer_local');
  if (state === 'undecided') return t('welcome_answer_none');
  return settings?.newSitesEnabled === true ? t('welcome_answer_all') : t('welcome_answer_only');
}

export const suggestX = () => !declaredMatches().includes('https://x.com/*');

export function allowSuggestedX({ request, save }) {
  // The permission request starts in the click gesture, before any async work.
  return request().then((granted) => granted ? save() : false);
}

function mountWelcome() {
  // Chrome reports the initially loaded URL to the worker even after replaceState.
  // Reload the canonical page once, carrying only the requested focus in this history entry.
  const view = document.defaultView;
  const { hash, pathname, search } = view.location;
  if (hash === '#demoHeading' || hash === '#privacyHeading') {
    view.history.replaceState({ welcomeSection: hash }, '', pathname + search);
    view.location.reload();
    return;
  }
  const section = view.history.state?.welcomeSection;
  if (section) view.history.replaceState(null, '');
  localize();
  const placementPanel = document.getElementById('placement');
  if (placementPanel) mountPlacement(placementPanel);
  if (!document.getElementById('demo')) return;
  const demoHeading = document.getElementById('demoHeading');
  const privacyHeading = document.getElementById('privacyHeading');
  const back = document.getElementById('backToSample');
  const keySetup = document.getElementById('keySetup');
  const siteSuggestion = document.getElementById('siteSuggestion');
  const goTo = (heading) => {
    heading.scrollIntoView();
    heading.focus({ preventScroll: true });
  };
  back.addEventListener('click', () => goTo(demoHeading));
  void mountWelcomeDemo(document.getElementById('demo'), document.getElementById('demoLanguage'));

  const status = document.getElementById('choiceStatus');
  const again = document.getElementById('askAgain');
  let reads = 0;
  // The line under the buttons is read back from storage, so it never claims more than was saved. `news` is why
  // the last press did not change it, if it did not.
  const showAnswer = async (news = '') => {
    const read = ++reads;
    let stored = null;
    let returning = false;
    try {
      stored = await chrome.storage.local.get([CONSENT_KEY, 'settings']);
      // The legacy flag now protects rollback. Detect returning key holders without reading the key.
      if (consentState(stored[CONSENT_KEY]) === 'undecided')
        returning = await chrome.storage.local.getBytesInUse('apiKey') > 0;
    }
    catch { /* report the press alone */ }
    if (read !== reads) return; // a newer answer is being shown
    again.hidden = !returning;
    const state = stored && consentState(stored[CONSENT_KEY]);
    keySetup.hidden = state !== 'agreed';
    back.hidden = state !== 'declined';
    siteSuggestion.hidden = !state || state === 'declined';
    const text = [news, stored ? answerText(stored) : ''].filter(Boolean).join(' ');
    if (status.textContent !== text) status.textContent = text;
  };
  const answer = async (act) => {
    status.textContent = '';
    let news = '';
    try {
      const outcome = await act();
      if (!outcome) news = t('welcome_all_denied');
      else if (outcome.stale) news = t('welcome_answer_stale');
    } catch { news = t('welcome_error_save'); }
    await showAnswer(news);
  };
  const send = async (choice) => {
    const result = await chrome.runtime.sendMessage({ type: 'geminiConsent', disclosure: DISCLOSURE, ...choice });
    if (!result?.ok && !result?.stale) throw new Error(result?.error);
    return result;
  };
  // The buttons are never disabled: that would drop a keyboard reader's focus. A repeated yes while Chrome's
  // prompt is open does nothing. A no is always sent.
  let agreeing = false;
  const agree = async (all) => {
    if (agreeing) return;
    agreeing = true;
    let waited = {};
    try {
      await answer(() => chooseSitePolicy(all, {
        // Chrome's prompt can stay open for minutes. Both calls leave in the press itself, and neither waits for the
        // other. The ticket then shows the worker whether anything was answered meanwhile, here or in another tab.
        request: async () => {
          const [granted, { ticket }] = await Promise.all([
            chrome.permissions.request({ origins: ['http://*/*', 'https://*/*'] }),
            send({ agreed: true, newSitesEnabled: true, prompt: 'open' }),
          ]);
          waited = { prompt: 'allowed', ticket };
          return granted;
        },
        save: (newSitesEnabled) => send({ agreed: true, newSitesEnabled, ...waited }),
      }));
    } finally { agreeing = false; }
  };
  document.getElementById('onlySites').addEventListener('click', () => { void agree(false); });
  document.getElementById('allSites').addEventListener('click', () => { void agree(true); });
  document.getElementById('localOnly').addEventListener('click', () => { void answer(() => send({ agreed: false })); });
  chrome.storage.onChanged.addListener((changes, area) => { // another tab's answer, or a site policy set in Settings
    if (area === 'local' && (Object.hasOwn(changes, CONSENT_KEY) || Object.hasOwn(changes, 'settings'))) void showAnswer();
  });
  void showAnswer().then(() => {
    if (section === '#demoHeading') goTo(demoHeading);
    else if (!again.hidden) {
      privacyHeading.scrollIntoView();
      again.focus({ preventScroll: true });
    } else if (section === '#privacyHeading') goTo(privacyHeading);
  });
  if (suggestX()) {
    const suggestion = document.getElementById('suggestX');
    const allow = document.getElementById('allowX');
    const xStatus = document.getElementById('xStatus');
    let revision = 0;
    let feedback = '';
    const refresh = async () => {
      const current = ++revision;
      try {
        const [{ settings = {} }, granted] = await Promise.all([
          chrome.storage.local.get('settings'), chrome.permissions.contains({ origins: ['https://x.com/*'] }),
        ]);
        if (current !== revision) return;
        const override = settings?.siteOverrides?.['x.com'];
        const enabled = override ?? newSitesDefault(settings ?? {});
        suggestion.hidden = override === false || (granted && enabled);
        // Render the current choice even if a delayed reply describes an earlier save.
        const text = override === false ? t('welcome_x_off') :
          granted && enabled ? t('welcome_x_allowed') : feedback;
        if (xStatus.textContent !== text) xStatus.textContent = text;
      } catch {
        if (current !== revision) return;
        suggestion.hidden = true;
        if (xStatus.textContent !== feedback) xStatus.textContent = feedback;
      }
    };
    void refresh();
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.settings) void refresh();
    });
    chrome.permissions.onAdded.addListener(refresh);
    chrome.permissions.onRemoved.addListener(refresh);
    allow.addEventListener('click', () => {
      allow.disabled = true;
      feedback = '';
      xStatus.textContent = '';
      void allowSuggestedX({
        request: () => chrome.permissions.request({ origins: ['https://x.com/*'] }),
        save: async () => {
          const result = await chrome.runtime.sendMessage({ type: 'save', siteOverride: { host: 'x.com', enabled: true } });
          if (!result?.ok) throw new Error(result?.error || t('welcome_error_x'));
          return true;
        },
      }).then((saved) => { feedback = saved ? '' : t('welcome_x_denied'); })
        .catch((error) => { feedback = error.message || t('welcome_error_x'); })
        .finally(async () => { await refresh(); allow.disabled = false; });
    });
  }
  document.getElementById('openSettings').addEventListener('click', () => { void chrome.runtime.openOptionsPage(); });
}

if (typeof document !== 'undefined') mountWelcome();
