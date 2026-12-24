# Spanish reading coverage in 0.17.0

The update adds 94 Beginner noun entries and another 124 in Expanded. Expanded includes Beginner. The new vocabulary covers everyday contexts such as meals, travel, weather, music and work. Article forms, pronunciation hints and additional English glosses do not earn extra credit.

| Level | Listed entries before → after | Reachable in gradual reading | Conservative word families |
| --- | ---: | ---: | ---: |
| Beginner | 48 → 142 | 48 → 142 | 48 → 140 |
| Expanded | 233 → 451 | 230 → 448 | 225 → 441 |

The inventory check tried each anchor separately with fresh history, using gradual selection and source validation. Three older entries cannot be selected that way because of ambiguous anchors (*solamente* for “only”, *libre* and *gratis* for “free”). For counting families we also group *hija/hijo*, *tía/tío*, *hermana/hermano*, *abuela/abuelo*, *todo/todos*, *bueno/mejor* and *malo/peor*. Their review identities stay separate. The conservative gain is **92 Beginner and 216 total**.

## What a reader could encounter

We compared the earlier and expanded lists on the same 240 held-out English paragraphs. Each cell shows earlier → expanded. A choice means a local candidate passed the checks for that mode. Count each target at most once per paragraph.

| Reading mode | Paragraphs with a choice | Paragraph and target pairs | Distinct targets |
| --- | ---: | ---: | ---: |
| Beginner offline | 237 → 239 | 864 → 1,044 | 37 → 91 |
| Beginner ordinary | 144 → 146 | 473 → 609 | 30 → 80 |
| Beginner gradual | 141 → 143 | 395 → 425 | 30 → 76 |
| Expanded offline | 240 → 240 | 2,561 → 2,820 | 166 → 261 |
| Expanded ordinary | 153 → 154 | 1,391 → 1,570 | 142 → 222 |
| Expanded gradual | 145 → 145 | 480 → 482 | 71 → 74 |

The largest change is variety where a match was already possible. Gradual learning limits fresh candidates to four and explicit Expanded placement puts the introductory band last. A larger list therefore has little effect on the number of paragraphs reached in that mode.

The panel used 40 paragraphs each from Project Gutenberg editions of *Alice’s Adventures in Wonderland*, *The Time Machine*, *The Secret Garden*, *Walden*, *Pride and Prejudice* and *The Adventures of Sherlock Holmes*. After normalizing whitespace, deduplicating and filtering sensitive passages, we ranked eligible 40–120 word paragraphs within each book by SHA-256. Ranks 1–40 served as a diagnostic sample. Ranks 41–80 were held back for the final comparison. No vocabulary hit was required.

Offline practice uses the paragraph matcher, which permits dialogue. Website estimates use ordinary prompt selection or the gradual working set with fresh history per paragraph, followed by swap validation in context. Literary prose is only one reading domain. These numbers measure opportunities before model choice and density limits. They do not establish translation accuracy or learning outcomes. Page-derived suggestions are excluded from the counts.
