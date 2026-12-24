// One batch, one model call (fallback model once on failure), validated swaps out.
import { buildSystemPrompt, buildUserContent, RESPONSE_SCHEMA, unknownBudget } from './prompt.js';
import { discoverySchema, discoveryPrompt, validateDiscovery } from './discovery.js';
import { MAX_REQUEST_CHARS } from './adaptive.js';
import { buildRequest, callGemini, FALLBACK_MODEL } from './gemini.js';
import { validateSwaps, capSwaps, possibleSpanishPromptWords } from './levels.js';

// cooldown: Map<model, until ms>. Rate-limited or overloaded models are skipped until then, so the
// free tier's per-minute limit does not cost every batch a failed request before the fallback.
export const COOLDOWN_MS = { 429: 60000, 503: 30000, timeout: 30000 };
// A model with a fallback gets a short wait, so an overloaded model costs seconds before the fallback, not 20.
export const PRIMARY_TIMEOUT_MS = 8000;
export const timeoutFor = (m, models, timeoutMs) =>
  models.length > 1 && m === models[0] ? Math.min(timeoutMs || 20000, PRIMARY_TIMEOUT_MS) : timeoutMs;

export async function requestSwaps({ apiKey, model, level, batch, words, language, density = 'normal', unknownLimit = false, discovery = false, shownToday, fetchImpl, timeoutMs, cooldown = new Map(), cooldownKinds = new Map(), now = Date.now, onFailure }) {
  // The worker supplies unknownLimit for every gradual request and all-active rows for ordinary reading.
  const ordinarySpanish = !unknownLimit && (language === undefined || language === 'es') &&
    words?.every((word) => word.status === 'active');
  const promptWords = ordinarySpanish ? possibleSpanishPromptWords(level, words, batch) : words;
  const system = buildSystemPrompt(level, promptWords, shownToday, language, density,
    unknownLimit ? unknownBudget(batch) : null);
  const user = buildUserContent(batch);
  let body = buildRequest({ system, user, schema: RESPONSE_SCHEMA });
  // Never displace a ranked candidate or exceed the existing wire limit for an optional offer.
  if (discovery && unknownLimit && language === 'es') {
    const extended = buildRequest({ system: system + discoveryPrompt, user,
      schema: { ...RESPONSE_SCHEMA, properties: { ...RESPONSE_SCHEMA.properties, discovery: discoverySchema } } });
    if (JSON.stringify(extended).length <= MAX_REQUEST_CHARS) body = extended;
  }
  const candidates = [model];
  if (FALLBACK_MODEL[model]) candidates.push(FALLBACK_MODEL[model]);
  const models = candidates.filter((m) => !(cooldown.get(m) > now()));
  const errors = [];
  if (!models.length) {
    const error = new Error('Model cooling down; retry later');
    error.category = candidates.some((m) => cooldownKinds.get(m) === 'daily') ? 'daily_quota'
      : candidates.some((m) => cooldownKinds.get(m) === 'overloaded') ? 'overloaded'
      : candidates.some((m) => cooldownKinds.get(m) === 'short') ? 'rate_limit' : 'request_failed';
    error.retryAfterMs = Math.max(1000, Math.min(...candidates.map((m) => cooldown.get(m))) - now());
    error.coolingDown = true;
    throw error;
  }
  for (const m of models) {
    try {
      let proposal;
      const onDiscovery = body.generationConfig.responseSchema.properties.discovery
        ? (raw) => { proposal = raw; } : undefined;
      const byId = await callGemini({ fetchImpl, apiKey, model: m, body, onDiscovery, timeoutMs: timeoutFor(m, models, timeoutMs) });
      const results = {};
      for (const { id, text } of batch) {
        if (!byId.has(id)) throw new Error('Incomplete model response');
        results[id] = capSwaps(level, validateSwaps(level, byId.get(id), words, language, { text }), text, words, density);
      }
      const offer = proposal && byId.size === batch.length && validateDiscovery(proposal, batch, level);
      return { results, model: m, errors, ...(offer ? { discovery: offer } : {}) };
    } catch (e) {
      if (e?.stale) throw e;
      if (e?.category === 'storage_failed') throw e; // no fallback after failed local call accounting
      if (e?.category === 'key_rejected') throw e; // another model cannot repair a rejected key
      const timeout = e?.name === 'TimeoutError';
      const category = e?.category || (timeout ? 'request_failed' : e?.status === 429 ? 'rate_limit' : e?.status === 503 ? 'overloaded' : 'request_failed');
      const wait = e?.retryAfterMs || COOLDOWN_MS[timeout ? 'timeout' : e?.status];
      const startedAt = now();
      if (wait) cooldown.set(m, startedAt + wait);
      cooldownKinds.set(m, category === 'daily_quota' ? 'daily' : category === 'overloaded' ? 'overloaded'
        : category === 'rate_limit' ? 'short' : 'transient');
      errors.push({ model: m, category, retryAt: e?.retryGuidanceMs ? startedAt + e.retryGuidanceMs : undefined });
      if (onFailure) await onFailure(m, category, wait, startedAt);
    }
  }
  const categories = errors.map((e) => e.category);
  const category = categories.includes('daily_quota') ? 'daily_quota' : categories.includes('rate_limit') ? 'rate_limit'
    : categories.includes('overloaded') ? 'overloaded' : 'request_failed';
  const error = new Error(category === 'daily_quota' ? 'Daily model quota reached' : category === 'rate_limit'
    ? 'Model rate limit reached' : category === 'overloaded' ? 'Model service is busy' : 'Model request failed');
  error.category = category;
  const until = candidates.map((m) => cooldown.get(m) || 0).filter((t) => t > now());
  if (until.length === candidates.length) {
    const earliest = Math.min(...until);
    error.retryAfterMs = Math.max(1000, earliest - now());
    // A retry time is useful only when its model is the next one available.
    error.retryAt = errors.find((e) => e.category === category && e.retryAt &&
      Math.abs(e.retryAt - earliest) <= 1000)?.retryAt;
  }
  throw error;
}
