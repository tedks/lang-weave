// Sender-scoped message router. Each surface (an extension page, or a web page's
// content script) may send only the messages listed for it; everything else is denied.
// A sender may match more than one surface predicate only in theory; a message is allowed
// when any matching surface lists it. A new surface (welcome, options, side panel) is one
// new entry here; never widen an existing entry to reach a new page.

const backupPageUrl = () => chrome.runtime.getURL('src/backup.html');
export const backupSender = (sender) => sender?.id === chrome.runtime.id && sender.url === backupPageUrl();

export function capturePageSender(sender) {
  try {
    const url = new URL(sender.url);
    const own = new URL(chrome.runtime.getURL('src/capture.html'));
    return url.protocol === 'chrome-extension:' && url.host === own.host &&
      url.pathname === own.pathname;
  } catch { return false; }
}

const surface = (name, matches, messages) => Object.freeze({ name, matches, messages: Object.freeze(messages) });
export const SURFACES = Object.freeze([
  surface('popup', (sender) => sender.url === chrome.runtime.getURL('src/popup.html'),
    ['status', 'save', 'recoverBudget', 'progress', 'setReadingSite', 'openReview', 'getDiscovery', 'keepDiscovery']),
  surface('options', (sender) => sender.url === chrome.runtime.getURL('src/options.html'),
    ['status', 'save', 'addLanguage', 'removeLanguage', 'clearCache', 'removeKey', 'testKey', 'progress', 'placement']),
  // Only this page explains what Gemini receives, so only it may record the reader's answer.
  surface('welcome', (sender) => sender.url === chrome.runtime.getURL('src/welcome.html'),
    ['save', 'placement', 'geminiConsent']),
  // My words: read-only progress and the merged list, plus scope-guarded word actions.
  surface('words', (sender) => sender.url === chrome.runtime.getURL('src/words.html'),
    ['progress', 'wordsList', 'wordPractice', 'wordKnown', 'wordReset', 'personalArchive']),
  surface('review', (sender) => sender.url === chrome.runtime.getURL('src/review.html'),
    ['reviewStatus', 'reviewIntroduce', 'reviewNext', 'reviewReveal', 'reviewRate', 'reviewKnown', 'learningStats']),
  surface('capture', capturePageSender,
    ['captureDraft', 'captureKeepAlive', 'captureSave', 'captureCancel', 'personalList',
      'personalArchive', 'personalIntroduce', 'personalExport']),
  surface('backup', backupSender, ['learningExport', 'learningPreview', 'learningImport']),
  surface('page', (sender) => sender.tab && /^https?:\/\//.test(sender.url || ''),
    ['config', 'captureReady', 'discoveryGone', 'swaps', 'event', 'inlineBegin', 'inlineReveal', 'inlineRate',
      'introAck', 'introRelease', 'introRenew', 'guessBegin', 'guessAnswer']),
]);

// The names of every surface this sender matches. Pure: reads only the sender and the extension URL.
export const senderSurfaces = (sender) =>
  new Set(SURFACES.filter(({ matches }) => matches(sender)).map(({ name }) => name));
export const surfaceAllows = (surfaces, type) =>
  SURFACES.some(({ name, messages }) => surfaces.has(name) && messages.includes(type));

// Chrome commands have no page sender. Keep their exact names separate from
// message surfaces so a shortcut never gains a sender-scoped message route.
export const COMMANDS = Object.freeze({
  pauseSite: 'pause-on-this-page',
  openReview: 'open-review',
});
