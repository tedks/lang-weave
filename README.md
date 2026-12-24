# Lang Weave

Learn a language through the English you already read. This Chrome extension replaces a few words in web pages with your target language. Hover or focus a word to see its meaning. Some entries also include a pronunciation hint. Click it, or press Enter or Space while it is focused, to flip it back to English. Spanish is the bundled default.

> The build passed **ahora**, **pero** the old cache still needs work.
> ahora = now; pero = but

A browser-focused fork of [French Weave](https://github.com/jackieoliver/french-weave) by Jackie Oliver. Lang Weave is free software under the [GNU AGPL v3 or later](LICENSE). The upstream history and its [MIT license](LICENSE-MIT) are preserved (see [NOTICE](NOTICE)). No terminal plugin, Python setup or native messaging host is required.

To check which version Chrome has loaded, open Lang Weave’s **Settings → About**.

## Install in Chrome

Chrome 140 or newer is required. This is an unpacked beta from GitHub Releases. You can try a sample, practice your own English paragraph, and review words in Spanish or Paraguayan Guaraní without a Gemini key.

**Before adding a key.** Weaving sends readable text from enabled sites and candidate vocabulary to Google's Gemini API with your own key. Google may use unpaid requests to improve its products and have people review them. Paid requests have different data terms and can incur charges on your Google project. The extension's daily request cap does not cap spending. Google's terms require API users to be 18 or older, describe Gemini API as a developer service for professional or business use, restrict access to supported regions, and require Paid Services when making API clients available to users in the EEA, Switzerland or the UK. Check the terms, region and pricing for your account and use before adding a key. Lang Weave sends nothing until you agree on its welcome page, which lists what each request carries. [Gemini API terms](https://ai.google.dev/gemini-api/terms) · [Supported regions](https://ai.google.dev/gemini-api/docs/available-regions) · [Pricing](https://ai.google.dev/gemini-api/docs/pricing)

1. From [Lang Weave releases](https://github.com/tedks/lang-weave/releases), download the `lang-weave-<version>.zip` asset and extract it into a permanent folder. GitHub's **Source code (zip)** on the same release page provides the source for that version.
2. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the extracted folder that contains `manifest.json`. Keep that folder in place. For a source checkout, select the repository's `extension` folder instead.
3. In the welcome tab, choose Spanish or Paraguayan Guaraní under **Sample language**, then pick one of three readings under **Passage**. Hover or focus an underlined word for its meaning. Click it or press Enter or Space to flip it. Open **Practice a paragraph** to try your own text in the sample language you selected. Both exercises work without Gemini. Settings controls the language you read on websites. Under **Choose whether to use Gemini**, read what is sent, then pick one of three answers. **Agree and use only sites I turn on** gives you per-site access. **Agree and use all sites except sensitive ones** asks Chrome for access to all websites. **Don't agree · use local features only** keeps Gemini off. The sensitive-site blocklist is heuristic.
4. If you agreed to use Gemini, open **Settings** from the popup, paste your own API key, then click **Save key** and **Test key**. Testing sends one short prompt to Google.
5. For per-site access, open a page you want to weave, check the site's box in the popup and accept Chrome's permission prompt. The unpacked manifest already declares x.com and twitter.com, so they need no new Chrome grant. Reload an already-open page if needed.

**Update or roll back a 0.12.0+ install.** In **Settings → Your data → Learning backup**, export before changing versions. Keep your previous ZIP or a copy of the loaded folder. In `chrome://extensions`, temporarily switch Lang Weave off. Replace the contents of the loaded folder with the complete newly extracted version, keeping the path the same and removing old files from that folder. Switch the same extension entry back on and use its **Reload** button. Verify the version in `chrome://extensions`. Updates are manual downloads. To roll back, use the same steps with a previous 0.12.0 or newer ZIP. Older code may not understand newer progress or languages. Versions before 0.17.0 refuse to export or import a backup once 0.17.0 has saved your answer about Gemini, so export before rolling back. After 0.17.0 starts successfully, versions 0.12.9 to 0.16.1 stay paused for an unanswered question or a refusal. If startup failed or a choice could not be saved, remove the key before downgrading. Older ones do not know about it, so remove your key before rolling back further. Keep the backup from before the update, and see [Learning backup](#controls-and-privacy) before importing. Removing the extension deletes its browser storage.

**One ID.** Since 0.12.0 the manifest carries a public key, so Chrome gives Lang Weave the ID `lkbkmlgogcpcacjmdmoecgacdbfddbnh` from any folder on any machine. Chrome will not run two copies with that ID in one profile, so use a separate profile for a development checkout. Lang Weave and the inherited French companion do not share browser storage.

**Fleet installs.** The dotfiles updater checks the approved version hourly and installs it in `${XDG_DATA_HOME:-$HOME/.local/share}/lang-weave/extension`. While Chrome is running, the unpacked extension checks that folder for updates on a 30-minute timer. Open Lang Weave’s **Settings → About** to see the version running in your profile.

If you still see an older version, open `chrome://extensions`, enable **Developer mode**, and check Lang Weave’s ID and unpacked folder under **Details**. If the ID above and the fleet folder match, click **Reload** to pick up the installed files immediately. For a pre-0.12.0 entry, follow the migration steps below to carry your progress across.

**Reading during a fleet update.** Lang Weave can resume on fresh passages in an open reading tab. Words left by 0.15.2 or earlier may stop responding after an update. If that happens, save any edits and refresh that page. Starting with 0.15.3, the outgoing version restores its unchanged woven words before its automatic reload so the new version can weave them again under your existing site settings.

**Updating to 0.17.0.** Reading on websites pauses on every profile until you answer the welcome page's question about Gemini. The earlier welcome page did not say that a request can show which words you are learning, so a choice you made there does not carry over. If you have saved a key, the page opens in a background tab. Your key, site choices, words, reviews and Chrome permissions stay as they were, and samples, paragraph practice, review and My words keep working meanwhile.

### Upgrading from before 0.12.0

Every install loaded before 0.12.0 has an ID derived from its folder. Version 0.12.0 arrives as a new extension with empty storage, and your progress moves across once, through a Learning backup. Skip this if you never loaded an earlier version.

**Do not update the old folder to 0.12.0 or later.** Version 0.11 reloads itself when its files change. If the old folder receives a keyed version, Chrome switches it to the new ID and turns the old entry off, with its progress still stored under the old ID. To recover, put the 0.11 files back in that folder and turn the old entry on again. Never remove that turned-off entry, because removing it deletes its progress. If you load Lang Weave from a git checkout, export before you pull. [The stable ID mission record](docs/STABLE-ID-MISSION.md) has the evidence and what remains untested.

1. Check the old install's version in `chrome://extensions`. Export needs 0.11.0 or later. If it is older, first update the old folder to 0.11.1, the last release without the key, for example with `git checkout ac71cb7`. A keyless update keeps the old ID and its progress.
2. Turn off the **On** switch in the old install's popup, not its `chrome://extensions` toggle, so the two installs do not both weave pages. Then open **Learning backup** from that popup and download the JSON file. The switch is not part of the backup.
3. Open `chrome://extensions`, choose **Load unpacked**, and select the new unpacked folder, such as the managed folder on a fleet machine. It appears as a second Lang Weave entry with ID `lkbkmlgogcpcacjmdmoecgacdbfddbnh`.
4. Do not enter a Gemini key in the new install yet. Import only accepts a target with no key and no progress of its own. Answering the question about Gemini on the welcome page does not block import. If you already entered a key or read with the new entry, remove that new entry and load the folder again. That resets only the new entry.
5. In the new install, open **Settings**, then **Your data**, then **Learning backup**. Choose the file, review the counts and preferences, and confirm the import.
6. Check the restored review queue. Then enter your key and choose your sites again, because a backup excludes keys and site permissions.
7. Only now remove the old entry. Removing it deletes its browser storage.

## Controls and privacy

**Popup.** The **On** switch pauses weaving and restores the original text in open pages. The site checkbox controls the current hostname. Below them are today's counts, practice days in the last seven, and your verified-known count. Reading a visible woven word or doing a review can make the day count. The button reads **Review N due words**, **Add words** or **Practice**. Links open **Settings**, **My words** and this section. If a saved introduction date is more than seven days ahead of your clock, the popup offers to reset only that day's introduction budget.

**Toolbar badge.** The icon says why Lang Weave is or is not working on the current tab, with fixed text and no page or host data. A **!** means your answer about Gemini, a key, or a rejected key needs attention. A **•** means this site needs your OK. A **–** means Lang Weave is not reading here: it is paused, you chose local features only, the site is off or sensitive, the model is cooling down, or the daily call limit is reached. Reviews still work then. No mark means it is working. Hover the icon for the reason in words. Where Chrome withholds a tab's address, the tooltip says to open Lang Weave to check the page.

**Keyboard.** Alt+Shift+W pauses or resumes Lang Weave on the current site, but only when the tab is active and the site already has access. It toggles a site that is on, or one you turned off yourself. A site that starts off needs the popup. The Open Lang Weave review shortcut resumes an existing review tab. If Chrome reserves the suggested Alt+Shift+R for Reading mode, assign a shortcut at `chrome://extensions/shortcuts`.

**Settings.** The options page holds:
- **Learning:** language, reading level, gradual learning, new words per day, translation density and inline recall.
- **Sites and privacy:** your answer about Gemini with a link to change it, the site policy under **Other sites**, an **Allow all websites** button, and per-site exceptions you can reset one by one.
- **Gemini:** model, key, and the Save, Test and Remove buttons.
- **Your data:** Learning backup, My words, Personal entries, and **Clear cache**.
- **About:** version, license and credits.

**Your agreement.** Nothing goes to Gemini until you agree on the welcome page: no page text, key test or vocabulary request. A saved key, a Chrome site permission or a choice made before 0.17.0 is not an agreement. You can change your answer there at any time, from **Settings** or the popup. When you choose local features only and the welcome page confirms “Gemini is off,” new requests stop and open pages return to English. If the page says your answer could not be saved, choose again. Reading may resume until the stop is saved. A request that has reached Google cannot be recalled. After you stop, an earlier request cannot change the words on your pages or install a vocabulary pack, even if you later agree again. Your key, site choices, Chrome permissions and progress stay. If a later version changes what is sent, it asks everyone who agreed again.

**What is sent.** Lang Weave queues passages of readable text as they approach the visible part of an enabled page. A passage can be sent after you scroll past it. With gradual learning off, it can also be sent after you switch tabs. Google receives the passages, target language and vocabulary choices. Your reading level and density shape the choices or instructions. With gradual learning on, your progress shapes the list and it can include words you saved. When no candidate word is new or due, Guaraní and generated-language requests list target words shown today. For Spanish, words shown today affect the order of the choices. **Test key** sends “Reply OK.” and a generated vocabulary request sends the language's code and name; neither includes page text. Every request carries your key. Links and inline code may be included as sentence context but are never changed. Forms, editable text and code blocks are skipped. Sensitive sites start off under either site policy: webmail, messaging, AI chat, password managers, banking, health, government and local addresses. The blocklist is a heuristic and cannot recognize every private page, so use **Only sites I turn on** for tighter control. Pages whose title or text obviously concerns health, law, money, emergencies, crime or driving are also skipped. Those checks are finite word lists, and ambiguous text stays English.

**Which Gemini terms apply.** Lang Weave has no server, account or telemetry, so no Lang Weave server sees your reading. Google does. With a free key, Google may use requests to improve its products, and human reviewers may read them. A billed key avoids that use, though provider quotas and charges still apply. Lang Weave cannot tell whether your key is billed. See [the terms and pricing links under Install in Chrome](#install-in-chrome). The extension limits itself to 1,000 model calls per local day, which is a request cap and not a spending limit. The default model is Gemini 3.5 Flash-Lite. Gemini 3.8 Flash is available in Settings and falls back to Flash-Lite on failure. A QA pass on 2026-10-15 found that on free keys 3.8 Flash mostly answered 503 or timed out.

**What stays in your browser.**
- Settings and cached replacement choices. Cached choices contain short English fragments, and about 5,000 are kept. **Clear cache** forgets them without touching learning progress.
- Review cards and their schedule.
- Up to 500 word events per target, each a word, a kind (seen, peek or flip) and a date.
- Up to 30 local dates per pack or personal language when you saw a woven word. These records contain only dates.
- A learning log. Each review adds a word ID, a time, an outcome and some numbers: response time, days since the last review, the scheduled interval and predicted recall. Each word also keeps counts of sightings and peeks with first and last day. It never holds pages, URLs or text.
- Coarse per-word encounter counts that guide gradual learning.
- Up to five generated vocabulary packs and your personal entries.

Apart from the key, which authenticates your requests to Google, none of this stored history is sent anywhere. What a request does draw from it is listed under **What is sent** above. Removing the extension clears the stored data. A Learning backup copies the learning part of it into a file that you control. It leaves out the key, site choices and caches, and it may drop log entries that do not fit its size limit, which the import preview counts. There is no Duolingo login, account sync or tab takeover.

### Discover Spanish words while reading

1. Pin Lang Weave to Chrome’s toolbar. With Spanish and **Gradual learning** on, enable **Suggest new Spanish words** in Settings or the popup. It starts off. Website reading needs a key, agreement and site access.
2. Read an English page normally. A **+** and a toolbar title announce a suggestion. Open Lang Weave on that tab within 25 seconds. For example, “her thimble beside” might offer *thimble → dedal*, a finger guard for sewing. Check the meaning against the passage. Gemini can make mistakes.
3. **Keep** saves the pair and meaning in your personal vocabulary and uses one new-word slot for today. Choose **Review this word**, reveal the answer and rate it. Find it later in **My words**. A new passage containing “thimble” can now show *dedal* and suggest another word. You don’t need a vocabulary update.

Ignore the **+** to let it expire. Switching tabs, changing the passage, pausing, withdrawing permission or restarting the worker can also dismiss it. Turn off **Suggest new Spanish words** to stop offers. To stop reusing a saved entry, archive it in **Personal entries**. Its history stays on your device.

**When to expect a suggestion.** One eligible reading request can include one suggestion for a single English word outside your vocabulary. A passage with no bundled word can still qualify through a saved personal word. If nothing in the batch matches an eligible bundled or saved word, Lang Weave makes no request. Cached results don’t replay suggestions. Sensitive sites, excluded passages, duplicate or ambiguous matches, a full personal list, a review backlog and the daily budget can all prevent an offer. Offline samples, paragraph practice, Guaraní and generated languages do not use this feature.

**Cost and privacy.** The suggestion uses the same passage and request as ordinary reading. It adds instructions and may add response tokens, so a metered account can cost more. There is no separate lookup. Normal request caps and fallback rules still apply. The pending suggestion and its short context live in memory. Keep saves the word, target form and meaning without the page address or surrounding sentence. Saved pairs may appear in later reading requests. The normal reading cache still applies.

**Your own words.** Select a word or short phrase in readable text on an enabled, permitted site and choose **Add to Lang Weave** from Chrome's selection menu. Say whether the selection is English or the target language. Check any local suggestion or enter both forms yourself, then press **Save personal entry**. The menu and Save do not call Gemini or an online dictionary. **Personal entries** lets you find entries, add one to manual review, archive or unarchive it without losing history, and export your entries and history as local JSON. Saving through the selection menu does not spend a daily introduction or count as practice. With gradual learning on, an unambiguous single-word entry may enter the normal budgeted reading flow when it appears in a passage. Phrases and unresolved collisions stay available for manual review only. The bundled suggestions have not been checked against a dictionary.

**Learning backup.** **Settings**, then **Your data**, then **Learning backup** downloads one JSON file of your learning progress, personal entries, generated packs and learning preferences. Export only reads local state. The file excludes keys, host grants, site choices, consent, caches, quotas, page text and one-use tickets. Import goes into a separate, keyless install whose target has only initialized defaults. It refuses conflicts instead of merging or replacing, and it previews counts and preferences before you confirm. An unverified card from an old removed pack blocks the whole export rather than risk page text in the file. This build reads formats 1, 2 and 3. Exports use format 2 by default. A backup with reading-day dates uses format 3 and needs 0.13.3 or later to restore. Use 0.13.3 or later to export from an installation that already holds these dates. Build 0.12.5 was the first to import format 2. To restore a backup containing the original Paraguayan Guaraní starter selection or progress, use 0.12.26 or later. Progress on the home and school words requires 0.14.2 or later. Progress on the six [everyday prose words](docs/guarani-starter.md#restoring-a-backup) requires 0.15.2 or later for a complete restore. Use 0.12.27 or later to restore progress on the seven Beginner Spanish clothing and packing nouns. Once 0.12.6 has logged anything, 0.12.4 and earlier can no longer export. [The backup contract](docs/STORE-PORTABILITY-MISSION.md) lists the supported keys and exclusions.

Starting with 0.16.0, the backup carries Guess first answers and measurements for generated forms such as `il/elle`, `z.B.` and `EU:n`. A format 2 backup with guesses requires 0.12.21 or later. A format 2 backup containing measurements for those generated forms requires 0.12.22 or later. Format 3 with reading dates requires 0.13.3 or later. Use 0.17.0 or later to restore progress on the new Spanish words. The bundled language and vocabulary requirements above can raise these minimums.

## Learning

**Practice a paragraph** opens from Welcome or the toolbar popup. Choose a practice language and paste up to 2,000 characters of English, or choose **Use example**. Select **Find words**, pick the occurrence you want, and check that the listed meaning fits. Then select **Practice this word**. In the Guaraní example, you can pick “door” and read *okẽ* in the same sentence. Click the word or press Space or Enter to flip it. The paragraph stays in that tab. Practicing here leaves your review schedule and reading-day count unchanged.

**Reading.** **Reading level** chooses how much vocabulary is available. Spanish has 142 Beginner entries and 451 in Expanded, including Beginner. Paraguayan Guaraní has 23 Beginner words and 28 in Expanded. **Translation density** (Light, Normal or Heavy) limits how many words are woven into a passage. A model picks the target word that fits the context. Deterministic validation rejects unlisted words and mismatched glosses, but a model can still make a contextual or grammatical mistake. This is mixed-language reading, not full-sentence translation.

**Starting Spanish from Duolingo.** With Spanish selected, open **Try Spanish placement (optional)** on the Welcome page or in Settings. Enter the Score beside your Spanish course flag in Duolingo (0–160) and choose **Preview examples**. The Score stays on your device and suggests which word list to look at first. You can also skip the Score and compare the examples yourself. Choose **Beginner**, **Expanded** or **Use my reading level setting**, then **Save starting point**. Your choice applies to future introductions and preserves your existing cards. [Duolingo API and export findings](docs/research/duolingo-placement.md)

The gloss appears after a 700 ms pause, so you have a beat to recall the word first. Seeing it counts as a peek, which is weak evidence that you needed the meaning.

**Gradual learning** starts on, at 5 new words a day, for a new install; the welcome page says so and Settings changes it. Only storage that is still completely empty gets this default. An update or a reload keeps the current choice, a profile from before 0.12.24 that never turned it on stays off, and restoring a backup restores the backup's choice. With it on:
- Only a bounded number of new words are introduced per local day, 1 to 10 in Settings. A woven word counts when it becomes visible. Choosing **Keep** on a suggestion also uses one slot.
- Due words come first, then weak ones, then learning words met on fewer than eight days in their first three weeks, then other learning words, then new words. Among new words, lower frequency bands come first by default. Choosing an Expanded Spanish starting point prioritizes Expanded-only words among fresh matches. Spanish cognates break ties.
- A learning word seen three times in one local day is left out of requests for the rest of that day. Two same-day peeks on a learning word you have already rated bring its review forward to within 24 hours.
- Across one request, new, due and learning swaps are capped near 2% of the words read, with a minimum of one, whatever the density.
- A pile of five or more due or weak words pauses new introductions.

**Guess first** needs gradual learning. Turn both on in **Settings** to try picking a word’s English meaning while you read. Hover or focus a learning word and pause for the choices. Click a meaning, or press **Tab** to enter the choices, use the arrow keys to pick a meaning, and press **Enter** to answer. **Escape** or **Dismiss** closes the choices without recording a guess. To see the English directly, click the word or press **Enter** while the word has focus.

Each word allows one recorded guess per day, up to three in total. When there are too few suitable choices or you’ve reached a limit, you get the usual gloss. You can see first-guess accuracy in **My words → Is this working?** A wrong guess counts as a peek. Your scheduled reviews keep their own ratings.

**Inline recall** is off by default and needs gradual learning. A due word then shows as English with a dashed underline and a small ?, at most two at a time. Activating one lets you reveal the target word and rate your recall without leaving the page.

**Reviews** need no key and no network. The popup's main button opens the recall page when words are due or available. It shows the English meaning, you say the target word, reveal it, and rate **Again**, **Hard**, **Medium** or **Easy**. Space or Enter reveals, and 1 to 4 rate. With gradual learning on, **Already know** is a claim that counts as verified only after one later check. **Add 5 new words** brings in up to five bundled words from your reading level. Sightings, hints and flips while reading never count as recall.

Reviews are scheduled with FSRS-6 on the actual time since each review, aiming for 90% recall. The code accepts a target of 85% to 90%, but Settings has no control for it yet. A lapse keeps a word's history. Again returns in 10 minutes, and a new word rated Hard, Medium or Easy returns in 1, 2 or 8 days. Intervals are capped at 365 days. An old card keeps its due date and moves to FSRS at its next rating. With gradual learning on, a word rated Easy three times in a row moves to occasional maintenance reviews. Maintenance cards stay in the schedule.

**My words** lists every word's stage and next review, with search and a stage filter. Stages are new, learning, maintenance (long-interval reviews: stability of 21 days or more, or a card flagged for maintenance), marked known (your claim), and verified known (recalled after a gap of 21 days or more, within the card's current life). You can practise a word early, mark it known, reset it after a confirmation, or archive a personal entry. **Is this working?** shows measurements from your own reviews on this device, each marked "not enough data yet" until it has enough: next-day recall, retention after three weeks against your target, predicted against actual recall, hard words, meetings while reading, and workload.

**Spanish vocabulary.** See the [coverage measurements and limits](docs/spanish-coverage.md). Coarse frequency bands order new words. The first Expanded addition selects 79 everyday nouns from an upstream AI-drafted list. [Selection, credits and limits](docs/UPSTREAM-CURRICULUM-MISSION.md) are documented. The selection and approximate sound hints lean Latin American. Spanish accents and ñ are preserved, and generated target forms are matched exactly.

**Paraguayan Guaraní.** Select the included starter in Settings to use it for reading and see its sample when you return to Welcome. Once you have agreed to use Gemini, **Read a sample** in the popup returns to the three passages. Until then the same link reads **Review privacy choices**. The sample, **Practice a paragraph**, My words and Review work without a key. The paragraph exercise has a built-in example with home, school and everyday reading words. Weaving words into web pages uses your Gemini key and site access settings. [Starter vocabulary and sources](docs/guarani-starter.md)

**Other languages.** In Settings, **Add a language**, enter a code such as `fr` or `ja`, and generate a local experimental pack with Gemini. It needs your key and your agreement to use Gemini, and it counts toward the daily call cap. Quality is not certified. Each pack has its own progress and reviews. **Remove this generated language** frees a slot and deletes that pack's reading and review progress. Personal entries and their history stay under the target language.

**Accessibility.** A swapped word carries its language code, and its accessible name is the word alone. The gloss and action are an `aria-describedby` description. The interface text is English only. Worker-sent text and the selection-menu title stay English as well.

## Development

The extension has no runtime dependencies. From the repository root on x86-64 Linux, run the extension and inherited Python suites with the pinned tools in the Nix development environment.

```sh
nix develop --command bazel test --spawn_strategy=linux-sandbox \
  //:extension_test //:extension_release_test //:inherited_python_test \
  //:fsrs_test //:package_boundary_test //:version_classifier_test
```

On a feature branch, compare the committed candidate with `origin/main`. For release acceptance, use the previous release tag as the base. Changes to shipped files require a version bump, and the extension, plugin and Bazel module versions must agree.

```sh
nix develop --command bazel run //:release_version_check -- --base origin/main
```

Build the beta ZIP for Chrome's **Load unpacked** install from the committed `HEAD`. The packager takes an absolute output directory that it creates itself.

```sh
release_dir=$(mktemp -d)
nix develop --command bazel run //:beta_zip -- "$release_dir/beta"
```

For an install test in a disposable profile, pass the absolute path to the generated `beta/lang-weave-<version>.zip` as `LANG_WEAVE_BETA_ZIP` and the path to a Chromium or Chrome for Testing executable as `LANG_WEAVE_CHROMIUM` through Bazel's `--test_env` flags on `//:beta_install_test`. The browser checks use synthetic responses and run without an API key. The [Bazel guide](docs/bazel-fsrs.md) gives the commands for installation, updates and the supplementary Chromium scenarios in `//:supplementary_browser_test`. The [curriculum build guide](docs/CURRICULUM-PIPELINE.md) documents the offline candidate-vocabulary pipeline.

The Chrome Web Store variant uses the `--store` flag in [extension/scripts/package.mjs](extension/scripts/package.mjs). It disables the extension's self-update check, drops the x.com content script, web-accessible resources and the `alarms` permission, and bundles the content script into one file. See the [Store engineering notes](docs/STORE-ENGINEERING-MISSION.md) and [listing screenshots](docs/store-assets/README.md).

![Hovering a woven word shows its meaning](docs/store-assets/02-hover.png)

See [AGENTS.md](AGENTS.md), [design boundaries](docs/DESIGN.md), [mission evidence](docs/MISSION.md), the [changelog](docs/CHANGELOG.md) and the [roadmap](docs/ROADMAP.md).

## Next

Planned, and not built yet, in [the roadmap](docs/ROADMAP.md): a Chrome Web Store listing, Firefox support, a larger and reviewed vocabulary, typed or multiple-choice answers in scheduled reviews, and optional audio. A site takeover screen and Duolingo level import remain follow-up ideas. Duolingo integration needs a supported method or an export. It must not collect a password or browser session token.

The original CLI hooks, slash commands, ready-made French blocks and native-host scripts are retained for upstream comparison. They remain French-oriented and are outside this fork's browser product. See the [upstream reference](docs/UPSTREAM.md).
