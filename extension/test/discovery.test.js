import { test, expect } from 'bun:test';
import { requestSwaps } from '../src/engine.js';
import { MAX_REQUEST_CHARS } from '../src/adaptive.js';
import { validateDiscovery, novelDiscovery } from '../src/discovery.js';
import { wordsForLevel } from '../src/levels.js';

const text = 'We put a thimble beside the blue ribbon and started another quilt.';
const batch = [{ id: 'p1', text }];
const raw = { id: 'p1', o: 'thimble', f: 'dedal', g: 'finger guard for sewing', ctx: 'a thimble beside' };
const valid = { id: 'p1', source: 'thimble', target: 'dedal', sense: raw.g, context: raw.ctx };

test('only one short grounded lexical suggestion, with exact passage and context', () => {
  expect(validateDiscovery(raw, batch, 1)).toEqual(valid);
  for (const patch of [{ id: 'p2' }, { o: 'him' }, { o: 'Needle' }, { o: 'the' }, { f: 'thimble' },
    { f: 'el dedal' }, { f: 'dedal\u202e' }, { f: 'dedal.' }, { f: 'constructor' }, { g: 'sewing' }, { g: raw.ctx },
    { g: ['finger', 'guard'] }, { g: 'a '.repeat(50) }, { g: 'go to http://example.com' },
    { g: 'a <button>' }, { g: 'hospital equipment' }, { ctx: 'a thimble behind' }, { ctx: 'a thimble be' },
    { ctx: 'the blue ribbon' }, { ctx: 'thimble' }, { ctx: 'put a thimble beside the' }, { url: 'extra' }])
    expect(validateDiscovery({ ...raw, ...patch }, batch, 1)).toBeNull();
  for (const passage of [text + ' Another thimble.', text + ' Thimble.', text + ' Medication advice.',
    'He said “a thimble beside the ribbon” and left.', 'We placed a thimble@example.org beside another item.',
    'We like a thimble-maker who sews every day.'])
    expect(validateDiscovery({ ...raw, ctx: 'a thimble' }, [{ id: raw.id, text: passage }], 1)).toBeNull();
  for (const bad of [null, [], [raw], true, 'thimble', { ...raw, f: {} }])
    expect(validateDiscovery(bad, batch, 1)).toBeNull();
});

test('above-level, alternate gloss, article, accent, archived, other sense and retired card aliases stay excluded', () => {
  const ctx = { legacyAllWords: wordsForLevel(2), personal: { entries: [
    { language: 'es', archived: true, source: 'The pin', target: 'el alfiler' },
    { language: 'es', source: 'catch', target: 'atrapar' },
    { language: 'fr', source: 'thimble', target: 'dé' },
  ] } };
  const novel = (patch) => novelDiscovery({ ...valid, ...patch }, ctx, { 'la brújula': { familiar: true } });
  expect(novel({})).toBe(true);
  for (const target of ['lapiz', 'lápiz', 'pregunta', 'alfiler', 'brújula', 'atrapar']) expect(novel({ target })).toBe(false);
  for (const source of ['pencil', 'pin', 'catch', 'however', 'difficult']) expect(novel({ source })).toBe(false);
});

test('discovery changes only the optional schema and instructions, never retries bad suggestions or crowds out swaps', async () => {
  const requests = [];
  const passages = [{ id: raw.id, swaps: [{ o: 'and', f: 'y', ctx: 'ribbon and started' }] }];
  let response = { passages, discovery: raw };
  const request = (options = {}) => requestSwaps({ apiKey: 'synthetic', model: 'gemini-3.8-flash',
    level: 1, batch, words: [{ fr: 'y', en: 'and', status: 'new' }], language: 'es', unknownLimit: true,
    discovery: true, ...options, fetchImpl: async (_, init) => {
      requests.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(response) }] } }] }) };
    } });
  const result = await request();
  expect(result.discovery).toEqual(valid);
  expect(result.results.p1[0].word).toBe('y');
  expect(requests[0].generationConfig.responseSchema.properties.discovery.required).toContain('ctx');
  expect(requests[0].systemInstruction.parts[0].text).toContain('unlisted word');
  for (const mode of [{ discovery: false }, { unknownLimit: false }, { language: 'fr' }]) {
    expect((await request(mode)).discovery).toBeUndefined();
    expect(requests.at(-1).generationConfig.responseSchema.properties.discovery).toBeUndefined();
    expect(requests.at(-1).contents).toEqual(requests[0].contents);
  }
  // Near the wire limit, the original request fits and keeps its vocabulary intact.
  const room = MAX_REQUEST_CHARS - JSON.stringify(requests[1]).length;
  const large = [{ id: raw.id, text: text + '"'.repeat(Math.floor(room / 4)) }];
  expect((await request({ batch: large })).discovery).toBeUndefined();
  expect(JSON.stringify(requests.at(-1)).length).toBeLessThanOrEqual(MAX_REQUEST_CHARS);
  expect(requests.at(-1).generationConfig.responseSchema.properties.discovery).toBeUndefined();
  for (const bad of [{ discovery: { ...raw, ctx: 'invented' } }, { discovery: [raw, raw] },
    { passages: [...passages, ...passages] }, { discoveries: [] }]) {
    response = { passages, discovery: raw, ...bad };
    const count = requests.length;
    const received = await request();
    expect(received.discovery).toBeUndefined();
    expect(received.results).toEqual(result.results);
    expect(requests.length).toBe(count + 1);
  }
});
