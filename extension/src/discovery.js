// Discovery is a side result of an existing request. It is never a swap or a cache entry.
import { englishAnchors, anchorCollisionKey } from './catalog.js';
import { isZeroFrench, legacyGlossForms, normalizeFr } from './levels.js';
import { targetAliases } from './personal.js';
import { sourceIssue } from './semantic.js';
import { locate } from './text.js';

const fields = ['id', 'o', 'f', 'g', 'ctx'];
export const discoverySchema = {
  type: 'object', properties: Object.fromEntries(fields.map((name) => [name, { type: 'string' }])),
  required: fields,
};
export const discoveryPrompt = `

Optional, separate from swaps: suggest ONE useful unlisted word from these passages for the reader to consider. Return a top-level discovery object with id (passage id), o (one lowercase English word appearing exactly once), f (one lowercase Spanish word in the correct form for this context, with accents, no article), g (its specific meaning here in 2–8 plain English words), ctx (2–4 consecutive words copied exactly including o). Use letters and spaces only. All safety exclusions apply. Skip names, compounds, ambiguous or uncertain senses. Omit discovery if unsure. Never add unlisted words to swaps.`;

// Evidence must stand on its own. The swap locator normally falls back from invented
// context to a unique match. Here require both, including whole words at both edges.
export function validateDiscovery(raw, batch, level) {
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length !== fields.length ||
      !fields.every((key) => typeof raw[key] === 'string' && raw[key].length <= 80)) return null;
  const { id, o, f, g, ctx } = raw;
  const text = batch.find((item) => item.id === id)?.text;
  if (!text || !/^[a-z]{3,32}$/.test(o) || !/^[a-záéíóúüñ]{2,32}$/.test(f) ||
      !/^[a-zA-Z]+(?: [a-zA-Z]+){1,7}$/.test(g) || !/^[a-zA-Z]+(?: [a-zA-Z]+){1,3}$/.test(ctx) ||
      !ctx.split(' ').includes(o) || normalizeFr(f) === o || o in Object.prototype || f in Object.prototype ||
      text.toLowerCase().includes(g.toLowerCase()) || isZeroFrench(text) || isZeroFrench(g)) return null;
  const at = locate({ text }, o);
  const evidence = locate({ text }, ctx);
  if (!at || !evidence || at.start < evidence.start || at.end > evidence.end ||
      !locate({ text: text.toLowerCase() }, o) ||
      !/(?:^|\s)$/.test(text.slice(0, at.start)) || !/^(?:$|\s|[,.!?;:](?:\s|$))/.test(text.slice(at.end)) ||
      sourceIssue(text, at.start, at.end, o, { language: 'es', level, target: f })) return null;
  return { id, source: o, target: f, sense: g, context: ctx };
}

// Compare against the full catalog, including above-level, blocked, archived and
// review-only entries. A retained legacy card may outlive its vocabulary row.
export function novelDiscovery({ source, target }, ctx, legacyCards) {
  const folded = normalizeFr(target);
  const collides = (form) => targetAliases(form, 'es').some((alias) => normalizeFr(alias) === folded);
  const overlaps = (word) => collides(word.fr) ||
    englishAnchors(word).some((anchor) => anchorCollisionKey(anchor) === source) ||
    legacyGlossForms(word.en).has(source);
  return !ctx.legacyAllWords.some(overlaps) &&
    !ctx.personal.entries.some((entry) => entry.language === 'es' && overlaps({ fr: entry.target, en: entry.source })) &&
    !Object.keys(legacyCards).some(collides);
}
