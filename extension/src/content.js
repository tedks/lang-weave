// Content script: watch readable text (tweets on X, prose elsewhere), ask the background for swaps, paint them,
// handle the delayed gloss, click/Enter flip and seen/peek/flip events. Every async reply belongs to one config generation.
import { flatten, locate, toNode, applySwaps, revert, toggle, isSwap, isPractice, isPracticeCue, swapWord,
  finishPractice, setPracticeCue, introductionTicket, replaceIntroductionTicket, dropIntroduction,
  finishIntroduction, pruneDescriptions, restoreDescriptions, revealGuessMeaning, isGuessPending, hasUnownedSwaps,
  decorateSwap, isIntactSwap, retireSwaps, SWAP_CLASS } from './text.js';
import { hashKey } from './hash.js';
import { siteEnabled, hasSiteAccess } from './settings.js';
import { selector, readable } from './page.js';
import { isZeroFrench } from './levels.js';
import { localDay } from './events.js';
import { languageName } from './language-name.js';
import { t } from './i18n.js';
import { capturePageAllowed, verifyCaptureSelection, forbiddenAncestor, HIGH_STAKES } from './personal-capture.js';
import { panelStyle } from './panel-style.js';

let config = null;
let observer = null;
let near = null;
let visible = null;
let timer = null;
let generation = 0;
let titleSensitive = isZeroFrench(document.title);
const memo = new Map();
const keys = new WeakMap(); // element -> revision:text hash, kept off the DOM so pages can't read it
const pending = new Map();
const inflight = new Set();
const tracked = new Set();
const visibleWords = new Set();
const deferredSightings = new Set(); // intersecting swaps still hidden by CSS
const introInflight = new Set();
const displaced = new Map(); // introduction tickets awaiting a check for surviving copies
let introRetries = new WeakMap(); // an expired visible reservation gets a bounded fresh attempt
const introErrors = new Map();
let seen = { day: '', events: new Set() };
const failures = new Map(); // text key -> failed model attempts; retried with backoff
const MAX_RETRIES = 3;
// Live text (countdowns, tickers, "updated 5s ago") would cost a model call per change, and a page that undoes
// swaps would be repainted forever. Such an element stays English until the next page view.
const CHURN = { asks: 3, paints: 6 }; // new texts needing a model call / repaints, per element per window
const CHURN_WINDOW_MS = 60000;
let churn = new WeakMap(); // element -> { text, asks: [ms], paints: [ms], live }
const TIP_DELAY_MS = 700; // a beat to recall the word before the meaning appears
let tipTimer = null;
let tipTarget = null;
let tipBox = null;
let tipHovered = false;
let tipFocused = false;
let focusedTip = null;
let focusedAt = 0;
let focusScrollUntil = 0;
const TIP_GAP = 8;
const FOCUS_SCROLL_MS = 250; // focus() may scroll its word just after focusin
let cue = null;
let cueHost = null;
let cueWord = null;
let cueFrame = null;
// Guess first (opt-in, gradual): docs/INFERENCE-MISSION.md. At most one panel per page.
let guess = null; // { panel, span, ticket, buttons, status, answered, gen, revision }
let guessHostCount = 0;
let guessQuiet = null; // a word just dismissed: no tip or panel until the pointer or focus leaves it
const plainToday = new Set(); // revision:day:word that the worker answered with the plain gloss
const GUESS_EDITABLE = 'form, input, textarea, select, button, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
// Chrome gives an upgraded extension a new isolated world. This world alone
// can restore its unchanged swaps, even if Chrome invalidated it without notice.
let orphaned = false;
let reloadHold = null;
const alive = () => { try { return !orphaned && !!chrome.runtime?.id; } catch { return false; } };
function orphan() {
  if (orphaned) return;
  orphaned = true;
  clearTimeout(reloadHold);
  clearInterval(navTimer);
  stop({ retiring: true });
}
const send = (msg) => {
  if (!alive()) { orphan(); return Promise.reject(new Error('Lang Weave was reloaded')); }
  try {
    return chrome.runtime.sendMessage(msg).catch((e) => { if (!alive()) orphan(); throw e; });
  } catch (e) {
    orphan();
    return Promise.reject(e);
  }
};
const on = () => !orphaned && window.top === window && reloadHold === null && alive() &&
  config?.hasKey && !config.paused && !isZeroFrench(document.title) &&
  siteEnabled(config.settings, location.href) && hasSiteAccess(location.href, config.origins);
const targets = () => selector(location.href);
// Only real user input on spans this extension made; pages can't forge flips, peeks or seen events.
const swapFor = (e) => {
  const span = e.isTrusted && e.target?.closest?.(`span.${SWAP_CLASS}`);
  return span && isSwap(span) ? span : null;
};

function record(span, event) {
  if (event === 'seen') deferredSightings.delete(span);
  const word = swapWord(span);
  if (!word || !on() || !isIntactSwap(span)) return;
  const revision = config.revision;
  const today = localDay();
  if (seen.day !== today) seen = { day: today, events: new Set() };
  const events = seen.events;
  const id = revision + ':' + event + ':' + word;
  const daily = event === 'seen' || event === 'peek';
  if (daily && events.has(id)) return;
  if (event === 'seen') {
    if (document.visibilityState === 'hidden' || !span.isConnected || !visibleWords.has(span) ||
        span.classList.contains('fw-en')) return;
    if (span.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) {
      deferredSightings.add(span);
      return;
    }
  }
  if (daily) events.add(id);
  void send({ type: 'event', word, event, revision, ...(event === 'seen' ? { day: today } : {}) }).then((r) => {
    if (!r?.ok && daily) events.delete(id);
  }).catch(() => { if (daily) events.delete(id); });
}
// Keep the box outside readable passages and clipping ancestors. It contains only validated swap display text.
function showTip(span) {
  const gloss = span.getAttribute('data-tip');
  const word = span.getAttribute('data-fr');
  if (!word || !gloss) return false;
  const box = document.createElement('div');
  box.className = 'fw-gloss fw-gloss-on';
  box.setAttribute('aria-hidden', 'true'); // the word's own description already gives screen readers its meaning
  box.textContent = `${word} · ${gloss}`;
  document.documentElement.append(box);
  tipBox = box;
  placeTip(span, box);
  return true;
}
export function placeTip(span, box) {
  const rect = span.getBoundingClientRect();
  const size = box.getBoundingClientRect();
  const width = document.documentElement.clientWidth || window.innerWidth;
  const height = document.documentElement.clientHeight || window.innerHeight;
  const left = Math.max(TIP_GAP, Math.min(rect.left, width - size.width - TIP_GAP));
  const above = rect.top - size.height - TIP_GAP;
  const below = rect.bottom + TIP_GAP;
  const top = above >= TIP_GAP ? above : Math.min(below, height - size.height - TIP_GAP);
  box.style.setProperty('left', `${left}px`, 'important');
  box.style.setProperty('top', `${Math.max(TIP_GAP, top)}px`, 'important');
}
// The gloss appears only after a short dwell; reaching it counts as a peek (the reader needed the meaning).
function hideTip(keepFocus = false) {
  clearTimeout(tipTimer); tipTimer = null;
  if (tipTarget) decorateSwap(tipTarget, () => tipTarget.classList.remove('fw-tip'));
  tipTarget = null;
  tipHovered = false;
  tipFocused = false;
  tipBox?.remove(); tipBox = null;
  if (!keepFocus) { focusedTip = null; focusedAt = 0; focusScrollUntil = 0; }
}
function closeCue(focusWord = null) {
  cueHost?.remove(); cueHost = null; cue = null; cueWord = null;
  if (focusWord?.isConnected) focusWord.focus();
  updatePracticeCues();
}

function panelHost(kind, label) {
  const host = document.createElement('div');
  host.className = `fw-${kind}-host`;
  host.setAttribute('role', 'group');
  host.setAttribute('aria-label', label);
  // Inline important styles protect the host; the closed root protects its controls.
  for (const [name, value] of Object.entries({ all: 'initial', display: 'block', position: 'fixed',
    width: 'min(292px, calc(100vw - 16px))', 'max-height': 'calc(100vh - 16px)',
    'box-sizing': 'border-box', 'z-index': '2147483647', 'pointer-events': 'auto' }))
    host.style.setProperty(name, value, 'important');
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `${panelStyle}\n.fw-guess, .fw-recall { position: relative; z-index: auto; }`;
  root.append(style);
  return { host, root };
}

// The worker has already selected due words. This only chooses which two visible
// English words show an invitation; waiting words keep their existing card state.
function updatePracticeCues() {
  if (!on()) return;
  const height = document.documentElement.clientHeight || window.innerHeight;
  const width = document.documentElement.clientWidth || window.innerWidth;
  const spans = [...document.querySelectorAll(`span.${SWAP_CLASS}.fw-practice`)].filter(isPractice);
  const visible = spans.filter((span) => {
    const rect = span.getBoundingClientRect();
    return span.isConnected && rect.width > 0 && rect.height > 0 &&
      rect.bottom > 0 && rect.top < height && rect.right > 0 && rect.left < width;
  });
  const pinned = [cueWord, document.activeElement].filter((span) =>
    span?.isConnected && isPractice(span));
  const chosen = new Set(pinned.filter((span) => visible.includes(span)).slice(0, 2));
  for (const span of visible) { if (chosen.size >= 2) break; chosen.add(span); }
  for (const span of pinned) if (!visible.includes(span)) chosen.add(span);
  for (const span of spans) setPracticeCue(span, chosen.has(span));
  observer?.takeRecords();
}
function queuePracticeCues() {
  if (cueFrame != null) return;
  cueFrame = window.requestAnimationFrame(() => {
    cueFrame = null;
    updatePracticeCues();
    if (cueHost && cueWord?.isConnected) placeTip(cueWord, cueHost);
    placeGuess();
  });
}

async function openCue(span) {
  closeCue(); hideTip();
  cueWord = span;
  const gen = generation;
  const revision = config.revision;
  const shell = panelHost('recall', t('recall_label'));
  const panel = document.createElement('div');
  panel.className = 'fw-recall';
  const prompt = document.createElement('div');
  prompt.textContent = t('recall_prompt');
  const status = document.createElement('div');
  status.className = 'fw-recall-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const actions = document.createElement('div');
  actions.className = 'fw-recall-actions';
  const button = (parent, label, fn) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    b.addEventListener('click', (e) => { e.stopPropagation(); if (e.isTrusted) void fn(); });
    parent.append(b); return b;
  };
  panel.append(prompt, status, actions);
  panel.addEventListener('keydown', (e) => {
    if (e.isTrusted && e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); closeCue(span);
    }
  });
  shell.root.append(panel);
  document.documentElement.append(shell.host); cue = panel; cueHost = shell.host;
  button(actions, t('recall_dismiss'), () => closeCue(span));
  placeTip(span, shell.host);
  const liveCue = () => gen === generation && cue === panel && on() &&
    span.isConnected && isPractice(span) && isIntactSwap(span);
  let ticket;
  let answer;
  try {
    const started = await send({ type: 'inlineBegin', word: swapWord(span), revision });
    if (!started?.ticket) throw new Error(started?.error || 'Cue unavailable');
    if (!liveCue()) { closeCue(); return; }
    ticket = started.ticket;
  } catch {
    if (!liveCue()) closeCue();
    else status.textContent = t('recall_cue_unavailable');
    return;
  }
  const revealButton = button(actions, t('recall_reveal'), async () => {
    if (!liveCue()) { closeCue(); return; }
    revealButton.disabled = true;
    try {
      const r = await send({ type: 'inlineReveal', ticket, revision });
      if (!r?.answer) throw new Error(r?.error || 'Cue expired');
      if (!liveCue()) { closeCue(); return; }
      answer = r.answer;
      status.textContent = `${r.answer.fr}${r.answer.hint ? ` · ${r.answer.hint}` : ''}`;
      revealButton.remove();
      const ratings = document.createElement('div');
      ratings.className = 'fw-recall-ratings';
      const secondary = document.createElement('div');
      secondary.className = 'fw-recall-secondary';
      panel.append(ratings, secondary);
      let firstRating;
      for (const [label, rating] of [[t('rating_again'), 'again'], [t('rating_hard'), 'hard'], [t('rating_medium'), 'medium'],
        [t('rating_easy'), 'easy'], [t('rating_known'), 'known']]) {
        const rated = button(rating === 'known' ? secondary : ratings, label, async () => {
          if (!liveCue()) { closeCue(); return; }
          for (const b of panel.querySelectorAll('button')) b.disabled = true;
          try {
            const result = await send({ type: 'inlineRate', ticket, rating, revision });
            if (!result?.ok) throw new Error(result?.error || 'Cue expired');
            const ownCue = cue === panel;
            if (ownCue) closeCue();
            if (gen === generation && on()) {
              const word = swapWord(span);
              let changed = false;
              for (const related of document.querySelectorAll(`.${SWAP_CLASS}.fw-practice`)) {
                if (isPractice(related) && swapWord(related) === word)
                  changed = finishPractice(related, answer, result.familiar) || changed;
              }
              if (changed) observer?.takeRecords();
              updatePracticeCues();
              if (ownCue && span.isConnected && !isPractice(span)) span.focus();
            }
          } catch {
            if (!liveCue()) { closeCue(); return; }
            for (const b of panel.querySelectorAll('button')) b.disabled = false;
            status.textContent = t('recall_rating_failed');
          }
        });
        if (rating === 'hard') firstRating = rated; // preserve the prior keyboard focus
      }
      placeTip(span, shell.host);
      firstRating?.focus();
    } catch {
      if (!liveCue()) { closeCue(); return; }
      revealButton.disabled = false;
      status.textContent = t('recall_answer_failed');
    }
  });
  actions.prepend(revealButton);
  placeTip(span, shell.host);
  revealButton.focus();
}
function tipEligible(span) {
  return span?.isConnected && isIntactSwap(span) && on() && !isPractice(span) &&
    !introductionTicket(span) && !span.classList.contains('fw-en') && !!span.getAttribute('data-tip');
}
function startTip(span, peek, delay = TIP_DELAY_MS) {
  const gen = generation;
  tipTimer = setTimeout(() => {
    tipTimer = null;
    if (tipTarget !== span || gen !== generation || !tipEligible(span)) {
      hideTip(); return;
    }
    if (guess && guess.span !== span) closeGuess(); // a full dwell on another word replaces the panel
    if (wantsGuess(span)) { void beginGuess(span, peek, gen); return; }
    showPlainTip(span, peek);
  }, delay);
}
function showPlainTip(span, peek) {
  revealGuessMeaning(span);
  if (!showTip(span)) { hideTip(); return; }
  decorateSwap(span, () => span.classList.add('fw-tip'));
  if (peek && tipHovered) record(span, 'peek'); // focus alone never counts
}

// ---- Guess first ----
// The worker decides eligibility (a learning word under its guess cap) and which option is right;
// this page only shows the choices it was given and sends back the chosen index. No peek is
// recorded for a panel: the meaning is not shown until a choice. Dismissing records nothing.
const guessMode = () => !!(config?.settings?.gradual && config.settings.guessFirst === true);
const plainKey = (span) => `${config?.revision}:${localDay()}:${swapWord(span)}`;
const guessPlace = (span) => !span.closest(GUESS_EDITABLE) && !span.parentElement?.isContentEditable;
function wantsGuess(span) {
  return guessMode() && isGuessPending(span) && guessPlace(span) && !plainToday.has(plainKey(span));
}
function guessChoicesFrom(reply) {
  const choices = reply?.choices;
  if (typeof reply?.ticket !== 'string' || !reply.ticket || !Array.isArray(choices) ||
      choices.length < 3 || choices.length > 4 ||
      !choices.every((c) => typeof c === 'string' && c.trim() && c.length <= 120)) return null;
  return [...choices];
}
async function beginGuess(span, peek, gen) {
  const key = plainKey(span);
  let reply = null;
  try { reply = await send({ type: 'guessBegin', word: swapWord(span), revision: config.revision }); } catch { reply = null; }
  if (gen !== generation || tipTarget !== span || !tipEligible(span) || !isGuessPending(span)) return;
  const choices = guessChoicesFrom(reply);
  if (choices && guessMode() && guessPlace(span)) { openGuess(span, reply.ticket, choices); return; }
  if (reply?.plain && !reply.stale) plainToday.add(key);
  showPlainTip(span, peek);
}
function guessAlive(state) {
  const { span } = state;
  return state.gen === generation && state.host?.isConnected !== false && span.isConnected && on() && isIntactSwap(span) && !isPractice(span) &&
    !introductionTicket(span) && !span.classList.contains('fw-en') && guessMode() && guessPlace(span);
}
function closeGuess(focusWord = false) {
  if (!guess) return;
  const { host, root, span } = guess;
  const returnFocus = focusWord && (root.activeElement || document.activeElement === span);
  guess = null;
  decorateSwap(span, () => {
    span.removeAttribute('aria-controls');
    span.removeAttribute('aria-expanded');
  });
  host.remove();
  if (returnFocus && span.isConnected) { guessQuiet = span; span.focus(); }
}
function openGuess(span, ticket, choices) {
  hideTip(true);
  closeGuess();
  const state = { span, ticket, answered: false, gen: generation, revision: config.revision };
  const shell = panelHost('guess', t('guess_label'));
  const panel = document.createElement('div');
  panel.className = 'fw-guess';
  const prompt = document.createElement('div');
  prompt.className = 'fw-guess-prompt';
  const word = document.createElement('span');
  word.className = 'fw-guess-word';
  word.textContent = span.getAttribute('data-fr') || '';
  try {
    const lang = Intl.getCanonicalLocales(config.language || '')[0];
    if (lang) word.setAttribute('lang', lang);
  } catch { /* an unparseable code leaves lang off, as text.js does */ }
  prompt.append(`${t('guess_prompt')} `, word);
  const list = document.createElement('div');
  list.className = 'fw-guess-choices';
  state.buttons = choices.map((choice, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    const key = document.createElement('span');
    key.className = 'fw-guess-key';
    key.setAttribute('aria-hidden', 'true');
    key.textContent = String(index + 1);
    const label = document.createElement('span');
    label.textContent = choice;
    button.append(key, label);
    // A keyboard-activated click has detail 0: only then does focus go back to the word.
    button.addEventListener('click', (e) => { e.stopPropagation(); if (e.isTrusted) void answerGuess(state, index, e.detail === 0); });
    list.append(button);
    return button;
  });
  const status = document.createElement('div');
  status.className = 'fw-guess-status fw-guess-status-opening';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  state.status = status;
  const actions = document.createElement('div');
  actions.className = 'fw-guess-actions';
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.textContent = t('guess_dismiss');
  dismiss.addEventListener('click', (e) => { e.stopPropagation(); if (e.isTrusted && guess === state) closeGuess(e.detail === 0); });
  actions.append(dismiss);
  panel.append(prompt, list, status, actions);
  state.panel = panel;
  state.host = shell.host;
  state.root = shell.root;
  shell.root.append(panel);
  shell.root.addEventListener('keydown', guessKey, true);
  shell.root.addEventListener('focusout', guessFocusOut, true);
  shell.root.addEventListener('focusin', cancelGuessFocusReturn, true);
  shell.host.id = `fw-guess-${crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}-${++guessHostCount}`;
  if (!decorateSwap(span, () => {
    span.setAttribute('aria-controls', shell.host.id);
    span.setAttribute('aria-expanded', 'true');
  })) return;
  document.documentElement.append(shell.host);
  guess = state;
  placeTip(span, shell.host);
  window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
    if (guess === state && !state.answered) status.textContent = t('guess_opened');
  }));
}
async function answerGuess(state, index, keyboard) {
  if (guess !== state || state.answered || !guessAlive(state)) return;
  const choice = state.buttons[index];
  // Disabling the focused choice can synchronously move focus to the body.
  state.returnFocus = keyboard && state.root.activeElement === choice;
  state.answered = true;
  for (const button of state.buttons) button.disabled = true;
  choice.classList.add('fw-guess-chosen');
  plainToday.add(plainKey(state.span)); // one guess a word a day; the worker enforces it too
  let reply = null;
  try { reply = await send({ type: 'guessAnswer', ticket: state.ticket, choice: index, revision: state.revision }); }
  catch { reply = null; }
  if (guess !== state || !guessAlive(state)) return;
  const meaning = `${state.span.getAttribute('data-fr') || ''} · ${state.span.getAttribute('data-tip') || ''}`;
  const right = reply?.ok === true && Number.isSafeInteger(reply.answer) && reply.answer >= 0 &&
    reply.answer < state.buttons.length ? reply.answer : -1;
  if (right >= 0) {
    state.buttons[right].classList.add('fw-guess-right');
    if (right !== index) state.buttons[index].classList.add('fw-guess-wrong');
    state.status.textContent = `${right === index ? t('guess_correct') : t('guess_incorrect')} ${meaning}`;
  } else state.status.textContent = meaning; // not recorded; the meaning is still shown
  state.status.classList.remove('fw-guess-status-opening');
  revealGuessMeaning(state.span);
  placeTip(state.span, state.host);
  if (state.returnFocus && state.span.isConnected && document.hasFocus() &&
      (state.root.activeElement === choice || document.activeElement === document.body)) {
    guessQuiet = state.span;
    state.span.focus();
  }
}
// Keyboard: with focus on the panel or its word, arrows and 1-4 move to a choice, Enter (the
// focused button's own click) confirms, Tab returns to the word, Escape closes. Escape elsewhere
// still closes the panel but is left to the page.
function guessKey(e) {
  if (!guess || !e.isTrusted) return;
  const state = guess;
  // Closed-shadow events are retargeted to the host at document capture. Handle
  // them here, before the page's own capture listeners see a guess shortcut.
  const inPanel = state.root.contains(e.target) || e.target === state.host;
  const onWord = e.target === state.span;
  const consume = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  if (e.key === 'Escape') {
    if (inPanel || onWord) consume();
    closeGuess(inPanel || onWord);
    return;
  }
  if (!inPanel && !onWord) return;
  if (onWord && e.key === 'Tab' && !e.shiftKey && !state.answered) {
    consume(); state.buttons[0].focus(); return;
  }
  if (inPanel && e.key === 'Tab' && e.shiftKey &&
      (e.target === state.buttons[0] || state.root.activeElement === state.buttons[0])) {
    consume(); guessQuiet = state.span; state.span.focus(); return;
  }
  if (inPanel && e.key === 'Tab' && !e.shiftKey &&
      state.root.activeElement === state.panel.querySelector('.fw-guess-actions button:last-child')) {
    consume(); guessQuiet = state.span; state.span.focus(); return;
  }
  if (state.answered || e.altKey || e.ctrlKey || e.metaKey) return;
  const count = state.buttons.length;
  const at = state.buttons.indexOf(state.root.activeElement || document.activeElement);
  let next = -1;
  if (/^[1-9]$/.test(e.key)) next = Number(e.key) - 1 < count ? Number(e.key) - 1 : -1;
  else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = at < 0 ? 0 : (at + 1) % count;
  else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = at < 0 ? count - 1 : (at - 1 + count) % count;
  if (next < 0) return;
  consume();
  state.buttons[next].focus();
}
function guessPointer(e) {
  if (guess && e.isTrusted && e.target !== guess.host) closeGuess();
}
function cancelGuessFocusReturn(e) {
  // A native blur from disabling a choice can leave BODY as the active element.
  // A later focus move still relinquishes the return, even if it ends at BODY.
  if (guess?.returnFocus && e.isTrusted && e.target !== document.body) guess.returnFocus = false;
}
// Focus leaving the panel and its word for another element closes it; a window blur does not.
function guessFocusOut(e) {
  if (!guess || !e.isTrusted || !e.relatedTarget) return;
  const { host, root, span } = guess;
  if ((root.contains(e.target) || e.target === host || e.target === span) &&
      !root.contains(e.relatedTarget) && e.relatedTarget !== host && e.relatedTarget !== span)
    closeGuess();
}
// A panel whose word has scrolled out of view closes rather than sticking to the viewport edge.
function placeGuess() {
  if (!guess) return;
  const rect = guess.span.getBoundingClientRect();
  const height = document.documentElement.clientHeight || window.innerHeight;
  if (!guess.span.isConnected || rect.bottom < 0 || rect.top > height) { closeGuess(); return; }
  placeTip(guess.span, guess.host);
}
function restoreFocusedTip() {
  const span = focusedTip;
  if (!tipEligible(span)) { hideTip(); return; }
  hideTip(true);
  tipTarget = span;
  tipFocused = true;
  startTip(span, false, Math.max(0, TIP_DELAY_MS - (Date.now() - focusedAt)));
}
function armTip(e) {
  const span = swapFor(e);
  if (!tipEligible(span)) return;
  if (guess && guess.span === span) return; // its panel is already open
  if (span === guessQuiet) return;
  if (e.type === 'focusin' && guess) closeGuess(); // keyboard moved on: a deliberate change
  if (e.type === 'focusin') {
    focusedTip = span;
    focusedAt = Date.now();
    focusScrollUntil = focusedAt + FOCUS_SCROLL_MS;
    if (span === tipTarget) { tipFocused = true; return; } // preserve an active hover dwell and its peek
  } else if (span === tipTarget) {
    if (tipHovered) return;
    if (tipFocused && tipBox) {
      tipHovered = true;
      // A visible focus gloss stays put; hovering still needs its own full dwell before a peek.
      tipTimer = setTimeout(() => {
        tipTimer = null;
        if (tipTarget === span && tipHovered && tipEligible(span)) record(span, 'peek');
      }, TIP_DELAY_MS);
      return;
    }
  }
  hideTip(true);
  tipTarget = span;
  tipHovered = e.type === 'mouseover';
  tipFocused = focusedTip === span;
  startTip(span, e.type === 'mouseover');
}
// Exported for a direct happy-dom regression: that DOM swallows listener exceptions.
export function disarmTip(e) {
  const span = swapFor(e);
  if (!span || span.contains(e.relatedTarget)) return;
  if (span === guessQuiet) guessQuiet = null;
  if (e.type === 'focusout' && span === focusedTip) { focusedTip = null; focusedAt = 0; focusScrollUntil = 0; }
  if (span !== tipTarget) return;
  if (e.type === 'mouseout') {
    tipHovered = false;
    // The pending reveal also serves focus; only a pending hover peek ends here.
    if (tipBox || !tipFocused) { clearTimeout(tipTimer); tipTimer = null; }
  }
  else tipFocused = false;
  if (!tipHovered && !tipFocused) {
    if (e.type === 'mouseout' && focusedTip && focusedTip !== span) restoreFocusedTip();
    else hideTip();
  }
}
function introSpans(ticket) {
  return [...document.querySelectorAll(`span.${SWAP_CLASS}`)]
    .filter((span) => introductionTicket(span) === ticket && isIntactSwap(span));
}
function abandonIntro(ticket, word, revision) {
  for (const span of introSpans(ticket)) {
    visibleWords.delete(span);
    visible?.unobserve(span);
    dropIntroduction(span);
  }
  introErrors.delete(ticket);
  observer?.takeRecords();
  void send({ type: 'introRelease', ticket, word, revision }).catch(() => {});
}
function retryIntro(ticket, word, revision, gen) {
  if (!introSpans(ticket).length) { introErrors.delete(ticket); return; }
  const attempts = (introErrors.get(ticket) || 0) + 1;
  introErrors.set(ticket, attempts);
  if (attempts > 3) { abandonIntro(ticket, word, revision); return; }
  setTimeout(() => { if (gen === generation && alive()) seenVisible(); }, attempts * 1000);
}
function seenVisible({ acknowledge = true } = {}) {
  if (document.visibilityState === 'hidden') return;
  for (const span of visibleWords) {
    if (!span.isConnected || isPractice(span) || !isIntactSwap(span)) continue;
    const ticket = introductionTicket(span);
    if (ticket) {
      if (!acknowledge) continue;
      if (!introInflight.has(ticket) && on()) {
        introInflight.add(ticket);
        const gen = generation, revision = config.revision, word = swapWord(span);
        void send({ type: 'introAck', ticket, word, revision }).then(async (result) => {
          if (gen !== generation || !on()) return;
          if (result?.ok) {
            introErrors.delete(ticket);
            for (const related of introSpans(ticket)) {
              if (finishIntroduction(related) && visibleWords.has(related)) record(related, 'seen');
            }
            observer?.takeRecords();
          } else if (result?.error || !result?.stale) {
            retryIntro(ticket, word, revision, gen);
          } else {
            const related = introSpans(ticket);
            const roots = new Set(related.map((s) => s.closest(targets())).filter(Boolean));
            if (!related.length || [...roots].some((root) => (introRetries.get(root) || 0) >= 2)) {
              abandonIntro(ticket, word, revision);
              return;
            }
            try {
              const renewed = await send({ type: 'introRenew', ticket, word, revision });
              if (gen !== generation || !on()) return;
              if (renewed?.ticket) {
                for (const root of roots) introRetries.set(root, (introRetries.get(root) || 0) + 1);
                const moved = related.filter((item) => replaceIntroductionTicket(item, ticket, renewed.ticket));
                if (!moved.length) {
                  void send({ type: 'introRelease', ticket: renewed.ticket, word, revision }).catch(() => {});
                  return;
                }
                introErrors.delete(ticket);
                seenVisible();
              } else if (renewed?.error) retryIntro(ticket, word, revision, gen);
              else abandonIntro(ticket, word, revision);
            } catch { if (gen === generation && alive()) retryIntro(ticket, word, revision, gen); }
          }
        }).catch(() => { if (gen === generation && alive()) retryIntro(ticket, word, revision, gen); })
          .finally(() => { introInflight.delete(ticket); });
      }
    } else record(span, 'seen');
  }
}
function paint(el, key, placedTickets = new Set()) {
  if (!on() || keys.get(el) !== key || !readable(el, location.href)) return;
  const swaps = memo.get(key);
  if (!swaps?.length || busy(el, 'paints')) return;
  applySwaps(el, swaps, (_span, swap) => { if (swap.introTicket) placedTickets.add(swap.introTicket); },
    config.language, config.level);
  for (const span of el.querySelectorAll(`.${SWAP_CLASS}`)) if (isSwap(span)) visible.observe(span);
  updatePracticeCues();
  observer?.takeRecords();
}
// True when this element churns; same-text retries never count as a new ask.
function busy(el, kind, text = '') {
  const c = churn.get(el) || { text: '', asks: [], paints: [], live: false };
  churn.set(el, c);
  if (c.live || (kind === 'asks' && c.text === text)) return c.live;
  const now = Date.now();
  c[kind] = c[kind].filter((at) => now - at < CHURN_WINDOW_MS);
  if (c[kind].length >= CHURN[kind]) return (c.live = true);
  c[kind].push(now);
  if (kind === 'asks') c.text = text;
  return false;
}
function consider(el) {
  if (!on() || !el.isConnected) return;
  if (el.querySelector(`.${SWAP_CLASS}`)) revert(el);
  observer?.takeRecords();
  if (!readable(el, location.href)) { keys.delete(el); return; }
  const text = flatten(el).text;
  const key = `${config.revision}:${hashKey(text)}`;
  keys.set(el, key);
  // Gradual choices depend on a changing daily allowance and review cards.
  // Revisit the worker on a same-text rerender; its policy-keyed cache avoids
  // another model call when those inputs have not changed.
  if (!config.settings.gradual && memo.has(key)) { paint(el, key); return; }
  if (busy(el, 'asks', text)) return;
  let p = pending.get(key);
  if (!p) { p = { text, els: new Set() }; pending.set(key, p); }
  p.els.add(el);
  if (!timer) timer = setTimeout(flush, 250);
}
function releaseDisplaced() {
  // A pending swaps reply may already have reused a ticket from this document.
  // Wait for those paragraphs to paint before deciding which holds are orphaned.
  if (inflight.size) return;
  for (const [ticket, word] of displaced) {
    if (introSpans(ticket).length) continue;
    introErrors.delete(ticket);
    void send({ type: 'introRelease', ticket, word, revision: config.revision }).catch(() => {});
  }
  displaced.clear();
}
async function flush() {
  timer = null;
  if (!on()) return;
  if (config.settings.gradual && document.visibilityState === 'hidden') return;
  const gen = generation;
  const items = [...pending].filter(([key]) => !inflight.has(key)).slice(0, 8).map(([key, p]) => ({ key, text: p.text }));
  if (!items.length) return;
  for (const i of items) inflight.add(i.key);
  let result;
  try { result = await send({ type: 'swaps', revision: config.revision, items, title: document.title }); }
  catch { result = { error: 'Extension unavailable' }; }
  if (gen !== generation || !on()) return;
  if (config.settings.gradual && document.visibilityState === 'hidden') {
    for (const i of items) inflight.delete(i.key);
    for (const swaps of Object.values(result?.results || {})) for (const swap of Array.isArray(swaps) ? swaps : [])
      if (swap.introTicket) displaced.set(swap.introTicket, swap.word);
    releaseDisplaced();
    return; // pending text is reconsidered when this document becomes visible
  }
  const deliveredTickets = new Map(), placedTickets = new Set();
  for (const i of items) {
    inflight.delete(i.key);
    const p = pending.get(i.key);
    pending.delete(i.key);
    const swaps = result?.results?.[i.key];
    if (!Array.isArray(swaps)) {
      // A failed model call (usually the free tier's rate limit) is retried instead of leaving the passage English.
      const tries = (failures.get(i.key) || 0) + 1;
      failures.set(i.key, tries);
      if (p && tries <= MAX_RETRIES) {
        const wait = Math.max(result?.retryAfterMs || 0, 5000 * tries);
        setTimeout(() => { if (gen === generation) for (const el of p.els) if (keys.get(el) === i.key) { keys.delete(el); consider(el); } }, wait);
      }
      continue;
    }
    failures.delete(i.key);
    memo.set(i.key, swaps);
    if (p) for (const el of p.els) paint(el, i.key, placedTickets);
    for (const swap of swaps) if (swap.introTicket) deliveredTickets.set(swap.introTicket, swap.word);
    if (config.settings.gradual) memo.delete(i.key);
  }
  for (const [ticket, word] of deliveredTickets) if (!placedTickets.has(ticket)) displaced.set(ticket, word);
  releaseDisplaced();
  if (result?.stale) { try { update(await send({ type: 'config' })); } catch { /* reloaded or gone */ } return; }
  if ([...pending.keys()].some((k) => !inflight.has(k))) timer = setTimeout(flush, 50);
}
function track(root) {
  if (root.nodeType !== 1) return;
  const elements = root.matches(targets()) ? [root, ...root.querySelectorAll(targets())] : root.querySelectorAll(targets());
  for (const el of elements) {
    if (tracked.has(el) || !readable(el, location.href)) continue;
    tracked.add(el);
    near.observe(el);
  }
}
// One introduction may have several placeholders. Collect their private tickets
// before reverting a changed paragraph, then check the final DOM after the batch.
function collectIntroductions(root, tickets) {
  if (root.nodeType !== 1) return;
  const remember = (span) => {
    const ticket = introductionTicket(span);
    if (ticket) tickets.set(ticket, swapWord(span));
  };
  remember(root);
  for (const span of root.querySelectorAll(`span.${SWAP_CLASS}`)) remember(span);
}
// Only the worker can request a live source check. Never render the candidate
// into page DOM. Bind its token to the original element, even across SPA redraws.
let discovery = null;
function discoverySource(el, msg) {
  if (keys.get(el) !== msg.key || !readable(el, location.href)) return false;
  const flat = flatten(el);
  if (msg.key !== `${config.revision}:${hashKey(flat.text)}` || HIGH_STAKES.test(flat.text)) return false;
  const at = locate(flat, msg.source);
  const place = at && toNode(flat, at, msg.source);
  return !!place && !forbiddenAncestor(place.node);
}
function discoveryAlive(msg) {
  if (!on() || !config.settings.gradual || location.href !== msg.url || document.visibilityState !== 'visible' ||
      !capturePageAllowed({ url: location.href, title: document.title, settings: config.settings, origins: config.origins }))
    return false;
  if (!msg.initial) return discovery?.token === msg.token && discoverySource(discovery.el, msg);
  for (const el of tracked) {
    if (!discoverySource(el, msg)) continue;
    discovery = { el, token: msg.token, key: msg.key, source: msg.source, expiresAt: msg.expiresAt };
    return true;
  }
  return false;
}
function dismissDiscovery() {
  if (!discovery) return;
  const { token } = discovery;
  discovery = null;
  void send({ type: 'discoveryGone', token }).catch(() => {});
}

function mutations(records) {
  const sensitive = isZeroFrench(document.title);
  if (titleSensitive !== sensitive) {
    titleSensitive = sensitive;
    if (config) update(config, true);
    return;
  }
  if (tipTarget && (!tipTarget.isConnected || !on() || isPractice(tipTarget) ||
      introductionTicket(tipTarget) || tipTarget.classList.contains('fw-en'))) hideTip();
  if (guess && !guessAlive(guess)) closeGuess();
  const changed = new Set();
  for (const r of records) {
    if (config.settings.gradual)
      for (const node of r.removedNodes || []) collectIntroductions(node, displaced);
    for (const n of r.addedNodes || []) if (n.nodeType === 1) { track(n); restoreDescriptions(n); }
    const base = r.target.nodeType === 1 ? r.target : r.target.parentElement;
    const el = base?.closest(targets());
    if (el && tracked.has(el)) changed.add(el);
    else if (el) track(el);
  }
  if (discovery && (!discovery.el.isConnected || changed.has(discovery.el))) dismissDiscovery();
  for (const el of changed) {
    if (tipTarget && el.contains(tipTarget)) hideTip();
    if (guess && el.contains(guess.span)) closeGuess();
    if (el.querySelector(`.${SWAP_CLASS}`)) {
      if (config.settings.gradual) collectIntroductions(el, displaced);
      revert(el);
    }
    keys.delete(el);
    if (readable(el, location.href)) { near.unobserve(el); near.observe(el); }
  }
  releaseDisplaced();
  observer?.takeRecords();
  for (const el of tracked) if (!el.isConnected) { tracked.delete(el); near.unobserve(el); }
  for (const span of visibleWords) if (!span.isConnected) {
    visibleWords.delete(span); deferredSightings.delete(span); visible.unobserve(span);
  }
  pruneDescriptions();
  observer?.takeRecords();
  queuePracticeCues();
}
function start() {
  if (observer || !on()) return;
  visible = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting && e.intersectionRatio >= 0.5) visibleWords.add(e.target);
      else { visibleWords.delete(e.target); deferredSightings.delete(e.target); }
    }
    seenVisible();
  }, { threshold: [0, 0.5] });
  near = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting && !keys.has(e.target)) consider(e.target);
  }, { rootMargin: '600px' });
  observer = new MutationObserver(mutations);
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  track(document.documentElement);
}
function stop({ retiring = false } = {}) {
  dismissDiscovery();
  // The update handshake runs under the worker's write lock. An unacknowledged
  // reservation never consumes a saved introduction and expires on its own.
  if (!retiring && config?.settings.gradual && alive()) {
    const tickets = new Map(displaced);
    for (const root of tracked) collectIntroductions(root, tickets);
    for (const [ticket, word] of tickets)
      void send({ type: 'introRelease', ticket, word, revision: config.revision }).catch(() => {});
  }
  generation++;
  observer?.disconnect(); observer = null;
  near?.disconnect(); visible?.disconnect();
  clearTimeout(timer); timer = null;
  if (cueFrame != null) window.cancelAnimationFrame(cueFrame);
  cueFrame = null;
  pending.clear(); inflight.clear(); memo.clear(); failures.clear(); hideTip();
  closeGuess(); plainToday.clear(); guessQuiet = null;
  displaced.clear();
  introInflight.clear();
  introErrors.clear();
  closeCue();
  churn = new WeakMap();
  introRetries = new WeakMap();
  if (retiring) retireSwaps(document);
  for (const el of tracked) {
    if (!retiring) revert(el);
    keys.delete(el);
  }
  tracked.clear(); visibleWords.clear(); deferredSightings.clear();
}
function update(next, retry = false) {
  if (reloadHold !== null || !next?.settings || !next.revision) return;
  if (!retry && next.revision === config?.revision) {
    // Guess first is outside the revision (it changes no swap): take it without repainting.
    if (config && (next.settings.guessFirst === true) !== (config.settings.guessFirst === true)) {
      config = next;
      if (!guessMode()) {
        closeGuess();
        for (const span of document.querySelectorAll(`span.${SWAP_CLASS}`)) revealGuessMeaning(span);
      }
    }
    return;
  }
  stop(); config = next; start();
}
function reveal(e) {
  if (!e.isTrusted) return;
  const span = swapFor(e);
  if (!span || !on() || !isIntactSwap(span) || introductionTicket(span)) return;
  if (e.type === 'keydown' && !['Enter', ' '].includes(e.key)) return;
  if (isPractice(span) && !isPracticeCue(span)) return;
  e.preventDefault(); e.stopPropagation();
  hideTip(); closeGuess();
  if (isPractice(span)) { void openCue(span); return; }
  const english = toggle(span, languageName(config.language));
  if (english !== null) record(span, english ? 'flip' : 'seen');
  observer?.takeRecords();
}
chrome.runtime.onMessage.addListener((msg) => {
  if (['config', 'retry'].includes(msg?.type)) update(msg.config, msg.type === 'retry');
});
// A context-menu gesture wakes an idle MV3 worker and re-announces this exact
// document through Chrome's sender metadata before the native menu is chosen.
document.addEventListener('contextmenu', () => {
  if (capturePageAllowed({ url: location.href, title: document.title,
    settings: config?.settings, origins: config?.origins }))
    void send({ type: 'captureReady' }).catch(() => {});
}, true);
// The worker targets the exact top-frame document. Recheck consent/title and the live selection here;
// menu selectionText alone is stale, untrusted input and is never sufficient to authorize capture.
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type === 'prepareReadingReload') {
    if (sender.id !== chrome.runtime.id || sender.url !== `chrome-extension://${chrome.runtime.id}/src/background.js`) return false;
    if (reloadHold === null) {
      // A bounded hold also lets this world resume if Chrome declines to reload.
      reloadHold = setTimeout(() => {
        reloadHold = null;
        void send({ type: 'config' }).then((next) => update(next, true)).catch(() => {});
      }, 5000);
      stop({ retiring: true });
    }
    reply({ ok: true });
    return false;
  }
  if (msg?.type === 'readingReloadHint') {
    if (sender.id === chrome.runtime.id && sender.url === `chrome-extension://${chrome.runtime.id}/src/popup.html`)
      // An ambiguous old shape warrants a hint only. The page supplies no source or ownership.
      reply({ ambiguous: hasUnownedSwaps(document, `span.${SWAP_CLASS}[data-fw-split="1"][data-en]`) });
    return false;
  }
  if (msg?.type === 'discoveryAlive') {
    if (sender.id === chrome.runtime.id && sender.url === `chrome-extension://${chrome.runtime.id}/src/background.js`)
      reply({ ok: discoveryAlive(msg) });
    return false;
  }
  if (msg?.type === 'personalCaptureAlive') {
    const ok = sender.id === chrome.runtime.id && capturePageAllowed({
      url: location.href, title: document.title, settings: config?.settings, origins: config?.origins,
    });
    reply(ok ? { ok: true } : { ok: false });
    return false;
  }
  if (msg?.type !== 'personalCaptureChallenge') return false;
  const result = sender.id === chrome.runtime.id && typeof msg.nonce === 'string' && msg.nonce.length >= 16 &&
    verifyCaptureSelection(window.getSelection(), msg.text, {
      url: location.href, title: document.title, settings: config?.settings, origins: config?.origins,
    });
  reply(result?.ok ? { ok: true, text: result.text } : { ok: false });
  return false;
});
document.addEventListener('pointerdown', guessPointer, true);
document.addEventListener('focusout', guessFocusOut, true);
document.addEventListener('focusin', cancelGuessFocusReturn, true);
window.addEventListener('blur', cancelGuessFocusReturn);
document.addEventListener('keydown', guessKey, true); // before reveal: a handled key stops there
document.addEventListener('click', reveal, true);
document.addEventListener('keydown', reveal, true);
document.addEventListener('mouseover', armTip, true);
document.addEventListener('focusin', armTip, true);
document.addEventListener('mouseout', disarmTip, true);
document.addEventListener('focusout', disarmTip, true);
window.addEventListener('scroll', () => {
  queuePracticeCues();
  if (focusedTip && document.activeElement === focusedTip && Date.now() <= focusScrollUntil && tipEligible(focusedTip)) {
    if (tipTarget === focusedTip && tipBox) placeTip(focusedTip, tipBox);
    else if (tipTarget !== focusedTip) restoreFocusedTip();
    return;
  }
  hideTip();
}, { passive: true, capture: true });
window.addEventListener('resize', () => { hideTip(); queuePracticeCues(); }, { passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { hideTip(); dismissDiscovery(); }
  if (document.visibilityState !== 'hidden' && pending.size && !timer) timer = setTimeout(flush, 0);
  seenVisible();
});
window.addEventListener('online', () => { void send({ type: 'config' }).then((c) => update(c, true)).catch(() => {}); });
// SPA navigation can reuse DOM nodes without changing their text.
let page = location.href;
let day = localDay();
const navTimer = setInterval(() => {
  if (!alive()) { orphan(); return; }
  // CSS, lang and other attribute changes can hide a word without a text mutation.
  if (discovery && (Date.now() >= discovery.expiresAt || !discoverySource(discovery.el, discovery))) dismissDiscovery();
  const today = localDay();
  const sensitive = isZeroFrench(document.title);
  if (page !== location.href || titleSensitive !== sensitive || config?.settings.gradual && day !== today) {
    page = location.href;
    titleSensitive = sensitive;
    if (config) update(config, true);
  } else if (day !== today) {
    seenVisible({ acknowledge: false });
  } else if (document.visibilityState !== 'hidden') {
    // Geometry can stay fixed while a word fades in. Recheck only CSS-hidden swaps, so
    // a rejected worker message cannot start a timer-driven retry loop.
    for (const span of [...deferredSightings]) record(span, 'seen');
  }
  day = today;
}, 1000);
void send({ type: 'config' }).then(update).catch(() => {});
