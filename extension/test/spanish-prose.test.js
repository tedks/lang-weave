import { expect, test } from 'bun:test';
import { selectWorkingSet } from '../src/adaptive.js';
import { entryId } from '../src/catalog.js';
import { requestSwaps } from '../src/engine.js';
import { GUARANI_STARTER } from '../src/language-name.js';
import { possibleSpanishPromptWords, validateSwaps } from '../src/levels.js';
import { paragraphMatches } from '../src/paragraph-matches.js';
import { createBackup, learningPatch, parseBackup } from '../src/portability.js';
import { cleanReview, nextReview, revealReview, rateReview } from '../src/review.js';
import { acknowledgeIntroduction, commitLearning } from '../src/learning.js';
import { DEFAULT_SETTINGS, FRESH_INSTALL_SETTINGS } from '../src/settings.js';
import { EXPANDED_PLACEMENT_WORDS, L1_WORDS, L2_WORDS } from '../src/vocabulary.js';

const formerBeginnerSize = 44;
const promoted = ['el jardín', 'el cielo', 'la puerta', 'la luna'];
const now = Date.parse('2026-11-23T12:00:00Z');
const day = '2026-11-23';
const examples = [
  ['The door scraped against the worn stone step.', 'The door', 'la puerta', 'La puerta'],
  ['An open hatch faced a garden beside the old mill.', 'garden', 'el jardín', 'jardín'],
  ['A narrow beam crossed the sky just past dusk.', 'the sky', 'el cielo', 'el cielo'],
  ['Their telescope followed the moon over the harbor.', 'the moon', 'la luna', 'la luna'],
];

const gradualWords = (text, words, saved) => selectWorkingSet({ batch: [{ id: 'paragraph', text }], words,
  scope: 'es', state: cleanReview(saved, words, now), settings: FRESH_INSTALL_SETTINGS, now, day, level: 1, language: 'es' });

test('original prose offers the four new forms in fresh Beginner ordinary, gradual and paragraph practice', () => {
  const before = L1_WORDS.slice(0, formerBeginnerSize);
  for (const [text, o, word, f] of examples) {
    const probe = [{ o, f: word }];
    expect(validateSwaps(1, probe, before, 'es', { text })).toEqual([]);
    const ordinary = possibleSpanishPromptWords(1, L1_WORDS, [{ id: 'paragraph', text }]);
    const gradual = gradualWords(text, L1_WORDS);
    expect(validateSwaps(1, probe, ordinary, 'es', { text })).toMatchObject([{ o, word, f }]);
    expect(validateSwaps(1, probe, gradual, 'es', { text })).toMatchObject([{ o, word, f, status: 'new' }]);
    expect(paragraphMatches(text, 'es', 1).flatMap(({ senses }) => senses))
      .toContainEqual(expect.objectContaining({ o, word, f }));
  }
});

test('Beginner keeps whole compounds, quotes, names and plural or indefinite phrases intact', () => {
  const cases = [
    ['The door handle dropped into the deep gravel.', 'The door', 'la puerta'],
    ['The garden paths were lined with terracotta pots.', 'The garden', 'el jardín'],
    ['The caretaker counted the doors in the old station.', 'the doors', 'la puerta'],
    ['An open hatch faced a garden beside the old mill.', 'a garden', 'el jardín'],
    ['Mina whispered, “The moon is rising behind you.”', 'The moon', 'la luna'],
    ['Mina introduced Sky to her new hiking group.', 'Sky', 'el cielo'],
    ['THE DOOR scraped against the worn stone step.', 'THE DOOR', 'la puerta'],
    ['The chair wobbled on the broken kitchen tiles.', 'The chair', 'la silla'],
    ['A sky-blue flag hung above the open rafters.', 'sky', 'el cielo'],
    ['A sky\u2010blue flag hung above the open rafters.', 'sky', 'el cielo'],
    ['The handmade\u2011door scraped against the worn floor.', 'door', 'la puerta'],
  ];
  for (const [text, o, f] of cases) expect(validateSwaps(1, [{ o, f }], L1_WORDS, 'es', { text })).toEqual([]);
});

test('promoted noun compounds stay whole in Beginner reading and local practice', () => {
  const cases = [
    ['The door frame splintered under the falling beam.', 'The door', 'la puerta'],
    ['The garden gate swung open in the breeze.', 'The garden', 'el jardín'],
    ['The garden door stuck against a fallen branch.', 'The garden', 'el jardín'],
    ['The garden door stuck against a fallen branch.', 'door', 'la puerta'],
    ['The garden books cover several kinds of seed.', 'The garden', 'el jardín'],
    ['They moved next door well before sunrise yesterday.', 'door', 'la puerta'],
    ['The moon rocks arrived in a padded crate.', 'The moon', 'la luna'],
    ['They set a special table only once in a blue moon.', 'moon', 'la luna'],
    ['We were over the moon when the shipment finally arrived.', 'the moon', 'la luna'],
  ];
  for (const [text, o, f] of cases) {
    const offline = paragraphMatches(text, 'es', 1).flatMap(({ senses }) => senses);
    const proposal = [{ o, f }];
    expect(validateSwaps(1, proposal, L1_WORDS, 'es', { text })).toEqual([]);
    expect(offline.some(({ word }) => word === f)).toBe(false);
    expect(validateSwaps(2, proposal, L2_WORDS, 'es', { text })).toMatchObject([{ word: f }]);
  }
});

test.each([1, 2])('Spanish tier %i guards both sides of listed compounds and keeps standalone occurrences', (level) => {
  const cases = [
    ['We bought tulips at the garden center last spring.', 'the garden', 'el jardín', 'We watered the garden before leaving.'],
    ['Those garden centres sell pots made nearby.', 'garden', 'el jardín', 'They worked in a garden beyond the bridge.'],
    ['The door hinges were bright brass.', 'The door', 'la puerta', 'The door hinges on two brass pins.'],
    ['A glazier examined the window pane’s chipped corner.', 'the window', 'la ventana', 'She heard rain against the window.'],
    ['Salmon passed the river mouth at dawn.', 'the river', 'el río', 'We followed the river for a mile.'],
    ['Low clouds filled the river valleys in the morning.', 'the river', 'el río', 'We swam in the river after lunch.'],
    ['She wrote the song titles on a folded card.', 'the song', 'la canción', 'We sang the song on the way home.'],
    ['Thin clouds streaked the night skies last week.', 'the night', 'la noche', 'We stayed awake through the night.'],
    ['We watched the night sky above the field.', 'sky', 'el cielo', 'The sky cleared just past dusk.'],
    ['We packed a stack of life jackets before leaving.', 'life', 'la vida', 'He valued his life away from the city.'],
  ].filter(([, , word]) => level === 2 || !['la noche', 'la vida'].includes(word));
  for (const [compound, o, f, ordinary] of cases) {
    expect(validateSwaps(level, [{ o, f }], undefined, 'es', { text: compound })).toEqual([]);
    expect(paragraphMatches(compound, 'es', level).flatMap(({ senses }) => senses.map(({ word }) => word))).not.toContain(f);
    const good = paragraphMatches(ordinary, 'es', level).flatMap(({ senses }) => senses).find(({ word }) => word === f);
    expect(good).toBeDefined();
    expect(validateSwaps(level, [{ o: good.o, f }], undefined, 'es', { text: ordinary })).toMatchObject([{ o: good.o }]);
  }
  const text = 'We wiped the window panes and opened the window for the breeze.';
  const matches = paragraphMatches(text, 'es', level).filter(({ senses }) => senses.some(({ word }) => word === 'la ventana'));
  expect(matches.map(({ start }) => start)).toEqual([text.lastIndexOf('the window')]);
});

test('a whole-phrase translation stays valid and the new compound rules apply only to Spanish', () => {
  const text = 'We cleaned the window pane after the rain.';
  const f = 'el cristal';
  const whole = [{ o: 'the window pane', f }];
  const words = [{ en: 'the window pane', fr: f, hint: '' }];
  for (const level of [1, 2]) {
    expect(validateSwaps(level, whole, words, 'es', { text })).toMatchObject(whole);
  }
  const door = 'We wiped the door hinge this morning.';
  for (const [language, word] of [[GUARANI_STARTER, 'okẽ'], ['fr', 'porte']]) {
    const proposed = [{ o: 'door', f: word }];
    expect(validateSwaps(1, proposed, [{ en: 'door', fr: word, hint: '' }], language, { text: door })).toMatchObject(proposed);
  }
  expect(paragraphMatches(door, GUARANI_STARTER, 1).flatMap(({ senses }) => senses))
    .toContainEqual(expect.objectContaining({ o: 'door', word: 'okẽ' }));
  expect(paragraphMatches(door, 'fr', 1)).toEqual([]);
});

test.each([1, 2])('Spanish tier %i validates provider placements after ordinary or gradual selection', async (level) => {
  const text = 'We wiped the window panes and opened the window for the breeze.';
  const batch = [{ id: 'passage', text }];
  const words = level === 1 ? L1_WORDS : EXPANDED_PLACEMENT_WORDS;
  const chosen = { o: 'the window', f: 'la ventana', ctx: 'opened the window' };
  const cut = { ...chosen, ctx: 'wiped the window panes' };
  for (const gradual of [false, true]) {
    const candidates = gradual ? selectWorkingSet({ batch, words, scope: 'es', state: cleanReview(null, words, now),
      settings: { ...FRESH_INSTALL_SETTINGS, spanishPlacement: level }, now, day, level, language: 'es' }) :
      words.map((word) => ({ ...word, status: 'active' }));
    const result = await requestSwaps({ model: DEFAULT_SETTINGS.model, apiKey: 'synthetic', batch, level,
      words: candidates, language: 'es', unknownLimit: gradual, fetchImpl: async (_url, { body }) => {
        expect(JSON.parse(body).systemInstruction.parts[0].text).toContain('la ventana = the window');
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
          passages: [{ id: 'passage', swaps: [cut, chosen] }],
        }) }] } }] });
      } });
    expect(result.results.passage).toHaveLength(1);
    expect(result.results.passage).toMatchObject([chosen]);
  }
});

test('joined English words do not supply short anchors for the promoted nouns', () => {
  const cases = [
    ['A thin envelope lay on the doorstep this morning.', 'door', 'la puerta'],
    ['The gardener picked a handful of ripe tomatoes.', 'garden', 'el jardín'],
    ['The skyline faded behind several layers of cloud.', 'sky', 'el cielo'],
    ['She crossed the narrow courtyard alone in moonlight.', 'moon', 'la luna'],
  ];
  for (const [text, o, f] of cases) {
    expect(validateSwaps(1, [{ o, f }], L1_WORDS, 'es', { text })).toEqual([]);
    expect(paragraphMatches(text, 'es', 1).flatMap(({ senses }) => senses).some(({ word }) => word === f)).toBe(false);
  }
});

test('promotions append in catalog order and preserve due and active cards and backup IDs', () => {
  const before = L1_WORDS.slice(0, formerBeginnerSize);
  const formerPromotions = ['el río', 'la ventana', 'el árbol', 'el desayuno', 'la película', 'la canción', 'la sopa'];
  expect(before.slice(-formerPromotions.length).map(({ fr }) => fr)).toEqual(formerPromotions);
  const expandedBefore = L2_WORDS.slice(30, 226).filter(({ fr }) => !formerPromotions.includes(fr));
  expect(EXPANDED_PLACEMENT_WORDS.slice(0, 233)).toEqual([...expandedBefore, ...before]);
  expect(L1_WORDS.slice(formerBeginnerSize, 48)).toEqual(promoted.map((fr) =>
    ({ ...expandedBefore.find((word) => word.fr === fr), band: 0 })));

  const door = 'la puerta', sky = 'el cielo';
  const id = 'es:legacy:la%20puerta';
  const saved = { version: 1, learning: { day, count: 2 }, cards: {
    [door]: { due: now - 1000, interval: 2, reviews: 2 },
    [sky]: { due: now + 86400000, interval: 7, reviews: 2 },
  } };
  const backup = parseBackup(createBackup({
    settings: { language: 'es', gradual: true },
    recallReview: saved, vocabularyEncounters: { version: 1, day, bucket: 2960,
      counts: { [id]: 3 }, touched: [id] },
  }, '0.15.2'));
  const restored = learningPatch(backup, {});
  expect(restored.recallReview.cards).toEqual(saved.cards);
  expect(restored.vocabularyEncounters.counts[id]).toBe(3);
  expect(entryId('es', L1_WORDS.find(({ fr }) => fr === door))).toBe(id);
  expect(gradualWords('From the door we saw the sky brighten above the garden.', L1_WORDS, restored.recallReview)
    .map(({ fr, status }) => [fr, status])).toEqual([[door, 'due'], [sky, 'active'], ['el jardín', 'new']]);
});

test.each([1, 2])('new Spanish nouns in level %i keep articles, accents and context', (level) => {
  const examples = [
    ['I could see the train from my seat.', 'the train', 'el tren', 'el tren'],
    ['A lamp lit the narrow steps at dusk.', 'lamp', 'la lámpara', 'lámpara'],
    ['We still have access to water nearby.', 'water', 'el agua', 'agua'],
    ['He rested his hand in his lap.', 'hand', 'la mano', 'mano'],
    ['The table stood beside a narrow bench.', 'The table', 'la mesa', 'La mesa'],
    ['They left the umbrella beside my coat.', 'the umbrella', 'el paraguas', 'el paraguas'],
  ];
  const rejected = [
    ['The train station closed early this morning.', 'The train', 'el tren'],
    ['The train station closed early this morning.', 'station', 'la estación'],
    ['We train together on the indoor track.', 'train', 'el tren'],
    ['We plan to train together this afternoon.', 'to train', 'el tren'],
    ['We should water the seedlings before leaving.', 'water', 'el agua'],
    ['Water the seedlings before the sun rises.', 'Water', 'el agua'],
    ['A water\u2011resistant jacket kept her dry.', 'water', 'el agua'],
    ['They arrived to water our garden early.', 'water', 'el agua'],
    ['They began to smile at the camera.', 'smile', 'la sonrisa'],
    ['Please hand me the spare towel.', 'hand', 'la mano'],
    ['The coffee tables were made by hand.', 'The coffee', 'el café'],
    ['The bus stops were crowded this morning.', 'The bus', 'el autobús'],
    ['Two umbrellas rested against the counter.', 'umbrellas', 'el paraguas'],
    ['We shared a cupful before heading out.', 'cup', 'la taza'],
  ];
  if (level === 2) {
    examples.push(['Science helps us understand distant galaxies.', 'Science', 'la ciencia', 'Ciencia'],
      ['They visited the museum on a rainy afternoon.', 'the museum', 'el museo', 'el museo'],
      ['My cousin just tuned her guitar backstage.', 'guitar', 'la guitarra', 'guitarra'],
      ['The swimming pool opens early on weekends.', 'The swimming pool', 'la piscina', 'La piscina']);
    rejected.push(['Science fiction often explores distant galaxies.', 'Science', 'la ciencia'],
      ['The novel approach worked well for us.', 'The novel', 'la novela'],
      ['I hope we get another chance soon.', 'hope', 'la esperanza']);
  }
  for (const [text, o, f, rendered] of [...examples, ...rejected]) {
    const swaps = validateSwaps(level, [{ o, f }], undefined, 'es', { text });
    const local = paragraphMatches(text, 'es', level).flatMap(({ senses }) => senses).filter((s) => s.word === f);
    if (rendered) {
      expect(swaps, text).toMatchObject([{ o, f: rendered }]);
      expect(local, text).toMatchObject([{ o, f: rendered }]);
    } else {
      expect(swaps, text).toEqual([]);
      expect(local, text).toEqual([]);
    }
  }
  const verb = { fr: 'entrenar', en: 'to train', hint: '' };
  expect(validateSwaps(level, [{ o: 'train', f: verb.fr }], [verb], 'es',
    { text: 'We train together on the indoor track.' })).toMatchObject([{ f: verb.fr }]);
});

test.each([
  [1, 'She poured some water into a pitcher.', 'water', 'el agua'],
  [2, 'She tuned her guitar beside the stage.', 'guitar', 'la guitarra'],
])('level %i acquires a new concept, schedules retrieval and restores both generations of cards', async (level, text, o, word) => {
  const words = level === 1 ? L1_WORDS : EXPANDED_PLACEMENT_WORDS;
  const settings = level === 1 ? FRESH_INSTALL_SETTINGS : { ...FRESH_INSTALL_SETTINGS, spanishPlacement: 2 };
  const previous = words.slice(0, level === 1 ? 48 : 233);
  const batch = [{ id: 'one', text }];
  const sender = { tab: { id: 7 }, frameId: 0, documentId: 'reading' };
  const saved = { version: 1, learning: { day, count: 1, pending: [] }, cards: {
    'la puerta': { due: now - 1000, interval: 3, reviews: 2, introducedDay: '2026-11-20' },
    'el suéter': { due: now + 86400000, interval: 7, reviews: 4, introducedDay: '2026-11-12' },
  } };
  const state = cleanReview(saved, L2_WORDS, now, true);
  const select = (catalog) => selectWorkingSet({ batch, words: catalog, scope: 'es',
    state, settings, now, day, level, language: 'es' });
  expect(select(previous).some((w) => w.fr === word)).toBe(false);
  if (level === 2) expect(select(L1_WORDS).some((w) => w.fr === word)).toBe(false);
  const candidates = select(words);
  expect(candidates.find((w) => w.fr === word)).toMatchObject({ status: 'new', entryId: entryId('es', { fr: word }) });
  const { results } = await requestSwaps({ model: DEFAULT_SETTINGS.model, apiKey: 'synthetic', batch, level,
    words: candidates, language: 'es', unknownLimit: true, fetchImpl: async (_url, { body }) => {
      expect(JSON.parse(body).systemInstruction.parts[0].text).toContain(`${word} = the ${o}`);
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
        passages: [{ id: 'one', swaps: [{ o, f: word }] }],
      }) }] } }] });
    } });
  const [swap] = commitLearning(state, results, settings, sender, 'rev', now, day).one;
  expect(swap).toMatchObject({ word, o, status: 'new' });
  expect(state.cards[word]).toBeUndefined();
  expect(acknowledgeIntroduction(state, word, swap.introTicket, sender, 'rev', settings.newWordsPerDay, now, day)).toBe(true);
  expect(state.learning.count).toBe(2);
  expect(state.cards).toMatchObject(saved.cards);
  for (const form of ['la puerta', word]) {
    const { ticket } = nextReview(state, words, now);
    expect(revealReview(state, words, ticket, now).fr).toBe(form);
    expect(rateReview(state, ticket, 'medium', now).record.word).toBe(form);
    expect(state.cards[form].due).toBeGreaterThan(now);
  }
  const restored = learningPatch(parseBackup(createBackup({ recallReview: state }, '1.0.0')), {}).recallReview;
  expect(restored.cards['la puerta']).toEqual(state.cards['la puerta']);
  expect(restored.cards['la puerta'].reviews).toBe(3);
  expect(restored.cards['el suéter']).toEqual(saved.cards['el suéter']);
  expect(restored.cards[word]).toMatchObject({ reviews: 1, introducedDay: day, fsrs: state.cards[word].fsrs });
  expect(restored.learning.count).toBe(2);
});
