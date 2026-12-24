# First-run welcome page

## 0.17.0 agreement to use Gemini

This section replaces the 0.12.9 decision below that a profile with no `consentShown` flag stays allowed.

**What changed for a reader.** Step 2 of the page lists what each Gemini request carries, what Google may do with it on free and billed keys, and what is stored in the browser. It then offers two ways to agree, each with a site policy, and one equal way to refuse. Nothing goes to Gemini without a current agreement: not page text, the key test or a generated vocabulary request. The line under the buttons is read back from storage, so it states what was saved and not what was pressed.

**Decisions.**

- A versioned record, `geminiConsent`, replaces the boolean. Every profile from an earlier build is asked again, because 0.12.9 to 0.16.1 never named the word list or the learning signals. A Chrome grant, a key or the old flag does not answer for anyone.
- On startup, a missing or outdated agreement sets the old consentShown flag to false. A rollback to 0.16.1 then stays paused even before an answer.
- A refusal is an answer. It gets a muted badge and its own popup line, and later versions do not ask again.
- The last answer to reach the worker wins, across tabs. No clock decides it, because a clock can be set back. Agreeing to all sites can wait minutes on Chrome's prompt, so that press takes a ticket from the worker, and the answer counts only if it brings the current one back. Every answer replaces the ticket. A refusal never needs one, so even a late refusal stops Gemini.
- The ticket lives only in the worker's memory, because a refusal that could not be saved does too. Chrome stops an idle worker after about 30 seconds, so a reader who leaves Chrome's prompt open for longer is asked to choose again. Chrome has granted access by then, so the second press shows no prompt.
- A refusal stops requests as it arrives, before it is stored. If storing it fails, the running worker still stops, and the page reports the failure. A worker that restarts after that reads the older stored answer.
- After an update, the page opens in a background tab for a reader who has a saved key and no current answer. This is the one exception to opening on install only. Without it, reading would stop with only a badge and a popup line to say why. It repeats on each update until the reader answers.
- The buttons are never disabled, because that drops keyboard focus.
- No answer changes a key, site exception, Chrome grant, card or log.

**Out of scope.** Billing attestation (DECISIONS D3a), the Store's region and audience rulings, the default site policy, and the hosted privacy policy.

**Not verified here.** No live Gemini request, real profile, Store install or screen reader was used. `docs/store-assets/01-welcome.png` shows the earlier page.

## 0.12.22 consent navigation follow-up

PR #45 makes pending consent visible in the popup with a route back to welcome after that tab is closed. Settings leaves the first site-policy choice on welcome by disabling its site-default select and all-sites grant while consent is pending; a late `consent_required` key-test result points back to welcome. The disclosure now names generated vocabulary as a Gemini request. Worker consent rechecks are unchanged. The Chromium welcome gate closes the first tab and follows the popup route before choosing a policy.

State: council fixpoint CLEAN and all local gates passed for PR #29. The PR records the exact final gate SHA and merge state. Issue: `welcome-page`. The earlier export failure was closed as `welcome-portability-export-timeout`. Initial source commit: `31eb1b6`.

## Decisions

- Only a fresh install with no saved settings receives `consentShown: false`. An existing profile whose flag is absent remains allowed, including after the upgrade normalizes its settings.
- The demo selects a fixed set of entries by English gloss from the bundled Spanish Beginner list. `text.js` creates the same span markup and flip behavior as a reading page; a small page-local handler recreates the content script's delayed gloss without starting its scanner or worker requests.
- The all-sites choice requests optional host access from its click and records consent only after Chrome grants it. The recommended only-sites choice saves `newSitesEnabled: false` with no permission request. Neither choice is automatic.
- The worker checks consent before reading model dispatch, using the same storage read as the key and quota state. The flag changes only from false to true through the UI, so a request that began without consent cannot dispatch when consent is later given. Key tests and generated language requests are gated too. The `gradual:true` install hook remains pending Ted's ruling; the page recommends five words per day without changing defaults.
- **Export repair.** `consentShown` is local site policy, outside the learning backup. `portability.js` excludes that key from the strict learning-key scan. A new test first failed with `Learning backup: unknown storage format`, then passed after the exclusion; it also checks that the marker is absent from the exported file and is not imported into a fresh target.

## Verification so far

- `nix shell nixpkgs#bun --command bun install --frozen-lockfile`: 11 development packages installed.
- `nix shell nixpkgs#bun --command bun test`: 297 passed, 0 failed (47,785 assertions).
- `python3 -m unittest discover -s tests`: 91 passed.
- `python3 tests/check_version_bump.py --base origin/main`: 0.12.8 → 0.12.9, passed.
- `git diff --check`: passed.
- `node extension/scripts/package.mjs` and `--store`: verified; each archive has 67 entries, including `welcome.html` and `welcome.js`.
- Real Chromium, synthetic fixtures: all eleven scripts passed: `smoke`, `again`, `adaptive`, `highlights`, `personal`, `portability`, `gradual`, `gloss`, `quota-status`, `store`, and `welcome`. The welcome test found the install tab, delayed gloss, flip and only-sites consent, and observed no Gemini request.
- The prior `portability` timeout was diagnosed: the backup tab was the clicked page; no page received a download; its port was connected and ready; its notice said `Learning backup: unknown storage format`. The new `consentShown` top-level key caused strict export validation to reject storage. After the repair, the download fired on the backup tab, its notice reported success, and the complete portability script passed after both deliberate MV3 idle waits. Temporary diagnostic instrumentation was removed from the harness.

## Not verified

No live Gemini request, real user profile, Chrome Web Store installation, or Store upload was used. The browser gates used synthetic model responses and isolated profiles.

## Council

- Round 1 at `816ae08`: OpenAI native Codex `gpt-6-sol` CLEAN with one copy nit; Anthropic Claude Opus found one plausible Important migration concern and nits; Google agy EMPTY (quota exhausted, no substitute).
- The migration concern was checked against `targetFresh` and pinned with an explicit import target after either welcome choice. The copy now distinguishes page text from Settings' key-test probe. Other in-scope nits fixed: local consent refusal no longer writes model diagnostics; Test key reports consent refusal accurately inside the lock; the welcome tab creation promise is caught; the gesture test checks synchronous permission-request order; router near-miss coverage was restored; key-test and pack-generation consent gates have tests.
- Convergence on `816ae08..2e9d3c4`: both OpenAI and Anthropic seats returned CLEAN, with no new Critical or Important findings. Anthropic's remaining nits were filed. Follow-ups: `welcome-consent-navigation`, `welcome-model-gate-centralization`, `welcome-upgrade-consent-test`, `welcome-e2e-ready-helper`, and `welcome-tab-sync-error`. The first issue also covers the Settings site-choice inconsistency explicitly.
