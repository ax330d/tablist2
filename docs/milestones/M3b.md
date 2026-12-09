# M3b: Browser smoke tests

Status: approved by Arthur 2026-12-07 ("M3b ok": all four recommended decisions under "Decisions for Arthur"). Coder: Sonnet, brief `notes/2026-12-07-M3b-coder-prompt.md`. **Done 2026-12-08.** Committed `3c355f3`, fix rounds `fc30d54`, `e7e4767`, `89a7f3e`, diagnosis `b3f820f`, reference screenshots `f43b207`; Opus xhigh review (2026-12-07) and re-check (2026-12-08): every finding fixed, M3b can be closed; the re-check's new P3s are listed under "Re-check" and go to M4 or later.

## Goal

Arthur's manual smoke test before each commit and release becomes an automated test in a real Chrome. It loads the built extension, presses real keys and clicks on the new tab and options pages, and fails when TabList closes the wrong tab, loses a setting, breaks a shortcut, logs an error or loads anything remote. It also compares screenshots of the main views with reference images Arthur approves once. It runs on Arthur's Mac and in GitHub Actions.

## Starting point (2026-12-07, commit `29effe5`)

- M3 Correctness is done: 653 Jest tests in jsdom, with fakes for Chrome. What jsdom cannot show (focus with `inert` and `<dialog>`, real event orders, CSS, rendering, Chrome's own API behaviour) was checked by hand, by Arthur and by the reviewers' throwaway headless-Chrome scripts.
- The reviewers' scripts (`/private/tmp/tablist-M3-recheck.DuMlVA/*.mjs`, outside the repository) show the method works in headless Chrome 158.
- No browser-test tooling in the repository. Install scripts of dependencies are denied (`.npmrc` `strict-allow-scripts=true`, `allowScripts` in `package.json`).

## In scope

1. **Tooling.**
   - Dev dependency `puppeteer` (26.0.0, the latest; it drives Chrome for Testing 158.0.8127.91: https://pptr.dev/supported-browsers). Justification in the commit message, as AGENTS.md requires.
   - Its automatic browser download stays blocked (`"puppeteer": false` in `allowScripts`). A script, `npm run browsers`, installs Chrome for Testing explicitly (`npx puppeteer browsers install`: https://pptr.dev/guides/installation) into `.cache/puppeteer` inside the repository, set by `.puppeteerrc.cjs` (`cacheDirectory`: https://pptr.dev/guides/configuration). That folder is git-ignored, so nothing is written to Arthur's home folder.
   - The extension is loaded with `puppeteer.launch({ enableExtensions: true })` and `browser.installExtension(path)`, whose result gives the extension id (https://pptr.dev/guides/chrome-extensions). New headless mode (https://developer.chrome.com/docs/extensions/how-to/test/end-to-end-testing). The tests use a fresh temporary profile every run.
   - Tests in `tests/browser/`, run by Jest with a separate config (`jest.browser.config.js`, Node environment), against a fresh build in `check-build/`.
2. **Behaviour tests** (one file per subject; each opens the new tab page with a known set of tabs, groups and windows created through the real `chrome.tabs` / `chrome.tabGroups` APIs):
   - Page opens: the list matches the window's tabs and groups; no console error or uncaught exception; no request to `http:`, `https:` or another extension; favicons load.
   - Tab actions by key and by button: `x`, `m`, `r`, `p`, `a`; with `Ctrl`/`Cmd`/`Alt` held nothing happens; a held key does not repeat a close.
   - The two M3 wrong-tab cases: a tab moved into a folded group is not reachable by `Tab`/`Shift`+arrows and `x` closes nothing; a tab moved to another window while the page renders is never closed from this page.
   - Keyboard navigation, folding, keyboard drag (including from a theme radio), selection mode (`s`, `Shift`+click), the action dialogs with page text containing markup, Help/About/Shortcuts as modal dialogs (`x` behind Help closes nothing), a tab switch with `Ctrl`+`Shift`+`Tab` and back.
   - Two new tab pages folding at once keep both folds.
   - Options page: each control saves only its key; a value set by a second options page is not rolled back; Restore Defaults after confirmation; the theme reaches the new tab page.
3. **Screenshots:** new tab page (light and dark theme, round and square style, a folded and an open group), Help, About, Shortcuts, an action dialog, the options page. Fixed viewport and device scale, animations off (`prefers-reduced-motion` emulated). Compared with reference PNGs in `tests/browser/screenshots/`; a difference over a small threshold fails and writes the actual and diff images to a git-ignored folder.
4. **Chrome 132, the minimum** (`minimum_chrome_version`): run the behaviour tests once on Chrome for Testing 132 (`npx @puppeteer/browsers install chrome@132`: https://pptr.dev/browsers-api). If Puppeteer 26 cannot drive it (for example the extension-install call is newer than 132), report that and use `--load-extension` launch arguments instead; if neither works, record it as an open issue.
5. **CI:** a second job in `.github/workflows/check.yml` that builds, installs the browser (cached between runs by its version), and runs the browser tests and screenshots on `ubuntu-latest`.
6. **Docs:** `DEVELOPMENT.md` (how to run, how to update reference screenshots), `docs/release-checklist.md` (the manual steps that stay: Chrome's own UI, the Store update, Arthur's real profile), `AGENTS.md` (the new gate).

## Out of scope

- Fixing bugs the tests find: each is reported with its reproduction and goes to M4 or a fix round, as Arthur decides.
- Other browsers (Edge, Brave), and Firefox.
- Performance measuring in a real browser (M5 Performance; these tools may serve it later).
- Changing `src/` other than what a test needs to find an element; any such change is listed.

## Decisions for Arthur

1. **Puppeteer as a dev dependency**, with Chrome for Testing (about 170 MB on macOS) installed by `npm run browsers` into `.cache/puppeteer` in the repository (git-ignored), not by an install script and not in your home folder. Recommended.
2. **Screenshot comparison without another dependency:** the test decodes and compares the two PNGs inside the same headless Chrome (canvas pixel data), so there is no `pixelmatch`/`pngjs`. Recommended. The alternative adds two small dev dependencies.
3. **A separate gate:** `npm run test:browser` (about a minute) is not part of `npm run check`, which stays fast and offline; CI runs both on every push and pull request. AGENTS.md "Tooling and quality gates" says so. Recommended. The alternative puts it in `npm run check`, which then needs the browser installed first.
4. **Reference screenshots come from CI (Linux)** and are compared only there; on the Mac the same tests run without the image comparison, because font smoothing differs between systems. You approve the reference set once, from the CI run's uploaded images. Recommended. The alternative keeps two sets (Linux and macOS) and you approve both.

**Decided after the review (Arthur, 2026-12-07, "all sounds good"):** one fix round for all findings of `notes/2026-12-07-M3b-review-report.md` (5 P2, 10 P3) and the coordinator's missing-reference gap, then a short Opus re-check; the two files Chrome for Testing writes in the macOS home folder (`~/Library/Application Support/Google/Chrome for Testing/Crashpad/`, `~/Library/Preferences/com.google.chrome.for.testing.plist`) are accepted and documented; the options page is shown even if its setup fails after the settings read (the error is logged); mouse drag in the list gets a browser test and, until then, a manual step in the release checklist.

## Contracts touched

- None in `docs/design.md`: no setting, permission, shortcut or manifest change. The tests read the contract (§3, §5) and check it.
- `package.json` (dev dependency, scripts, `allowScripts`), `.gitignore`, CI workflow.

## Exit criteria

| Criterion | How it is verified |
|---|---|
| Each automated smoke step fails on a deliberate break of what it checks | List of breaks in the report (scratch copy), each with the failing test |
| Green locally and in GitHub Actions | Command output and the CI run |
| Nothing written outside the repository except the temporary profile | The browser in `.cache/puppeteer`; `ls ~/.cache/puppeteer` unchanged. On macOS Chrome for Testing also writes two small files in `~/Library` (review #7, accepted by Arthur; listed in `DEVELOPMENT.md`) |
| Arthur approves the reference screenshots | His "ok" on the CI images |
| Chrome 132 result recorded | Report |
| `npm run check` unchanged and green; `npm audit` 0 | Numbers in the report |
| Manual steps that remain are in the release checklist | Coordinator reads it |

## Review plan

New dev dependency and CI change: second-model review by Claude Opus at xhigh (Arthur, 2026-12-07: Astra is kept for hard reviews), as a sub-agent or pasted session, as Arthur prefers.

## Estimate

M: one Sonnet coder session in steps (1 tooling and page-open test; 2 behaviour tests; 3 screenshots; 4 Chrome 132; 5 CI), each checked by the coordinator.

## Report

**Built** (Sonnet coder; plan reviewed and continued by the coordinator):
- `puppeteer` 26.0.0 as the only new dev dependency, install script denied (`allowScripts`); `npm run browsers` installs Chrome for Testing 158.0.8127.91 into `.cache/puppeteer` (`.puppeteerrc.cjs`, git-ignored). `npm run test:browser` builds `check-build/` and runs Jest with `jest.browser.config.js` (ESM, `--experimental-vm-modules`; Puppeteer is ESM-only). The unit Jest config ignores `tests/browser/`.
- `tests/browser/`: 65 tests in 9 files (page open, tab actions, wrong tab, navigation, popups, selection, folding, options, screenshots), helpers for the session (temporary profile under `os.tmpdir()`, removed in `finally`), seeding through real `chrome.*` calls, holding one Chrome call, ordering barriers, the §3.1 key contract, and screenshots. No change to `src/`.
- The new tab page is opened as `chrome-extension://<id>/newtab.html`; one test proves `chrome_url_overrides` (Chrome keeps reporting `chrome://newtab/` as the URL; `location.href` is the extension page).
- Screenshots: nine views, compared in the same headless Chrome (`createImageBitmap`, `OffscreenCanvas`), only in CI; tolerances named in `screenshots.ts`.
- `tests/browser/tsconfig.json` with Node types; the root `tsconfig.json` excludes `tests/browser` and `npm run typecheck` checks both. (The coder first put `node` into the root `types`, repeating agent lesson 25; the coordinator sent it back. Proof: `process.env` in `src/` fails `npm run typecheck` with "Cannot find name 'process'".)
- CI: a `browser` job (sysctl for Chrome's sandbox on Ubuntu, `actions/cache@v6` keyed by the Puppeteer version, `actions/upload-artifact@v7` of `tests/browser/__output__/`). Action majors from GitHub's release pages on 2026-12-07.
- Chrome 132: Puppeteer 26 cannot install an extension there (`Extensions.loadUnpacked: Method not available`); `test:browser:132` loads it with `--load-extension` and computes the id. 56 of 56 behaviour tests pass on 132.0.6834.159.

**Verified by the coordinator:** the patch on a fresh copy of `29effe5`: `npm run check` exit 0 (653 tests, both type-checks, 0 findings), `npm run browsers` then `npm run test:browser` 65 of 65 in 29.9 s; `~/.cache/puppeteer` absent before and after; no `tablist-browser-test-*` folder left. Own breaks: `showModal()` → `show()` failed 4 popup tests; `inert` not set on fold failed 2 tests (wrong tab, folding). Applied to the project: `npm run check` exit 0.

**Coder's numbers:** 10 consecutive full runs green (two flaky tests fixed before that); 14 deliberate breaks, each caught (wrong row for `x`; `inert`; window check; console error; remote image; whole-form save; non-modal popup; visible CSS change at 0.12–0.86 % of pixels; fold lock; key repeat; modifiers; a default value; the tab-switch reset; group name through `innerHTML`). Weak spot: the window check in `confirmTabHere` is caught by one browser test only (the render protection hides the other case).

**Bug found (fixed in M4 step 2):** B1, `Favicons.faviconURL` (`src/js/lib/Favicons.ts:130-139`) prefixes `https://` to a URL without `//`, so a `data:` or `about:blank` tab logs "Invalid URL for favicon" as an error; the fallback icon shows. `pageOpen.test.ts` has a `test.failing` for it: change it to `test` when fixed.

**Not verified:** the CI job has not run on GitHub yet (sandbox, cache, Linux fonts, `ubuntu-latest` now 26.04); the screenshot tolerances are untuned until the first CI runs; only Chrome for Testing 158 and 132, not branded Chrome stable.

**Fix round 1 (2026-12-07, after the first CI run of `3c355f3`):** the `browser` job started Chrome with the sandbox on and took all nine screenshots (`no-reference`), but two tests timed out (the second-options-page save, the folded-group reach test). The coder could not reproduce either with CPU throttling; both reproduce when pages are not in front, because Puppeteer's default waits poll on animation frames. Fix: every wait goes through `tests/browser/helpers/wait.ts` (polls from the test process), ESLint forbids the direct calls, `openPage` waits until the page is visible; opt-in `TABLIST_SLOW` and `TABLIST_SHOW_DELAY` stress modes. Arthur also found the URL and last-used lines blank in every screenshot (the test hid them); they now show fixed text (`showFixedLineText`), and a break that hides the URL line fails five screenshots. Verified by the coordinator on a fresh copy: `npm run check` exit 0 (653), `npm run test:browser` 65 of 65 twice (23–25 s), with `TABLIST_SLOW=6` 65 of 65 (32 s); no direct waits left in the test files. Whether the CI timeouts are gone is known only after the next CI run.

**Fix round 2 (2026-12-07, after the CI run of `fc30d54`):** the folded-group test passed; the second-options-page test failed again (64 of 65). Cause, a product bug: `src/options.html` never had the `preload` class that the new tab page has (`<body class="preload background">`; missing since `b8b7016`, 2025-08-04), so the options page could be clicked before it had read the settings and wired its controls. Such a click flipped the control with nothing listening, nothing was saved, and the late form fill flipped it back; the form also showed the defaults for a moment. `openPage` waited for that class to go, so on CI's slower machines the test clicked too early. The coordinator reproduced it (a 1.5 s delay before the settings read failed all 19 options tests; with the class, all passed). Fix: the class is added; the options page is now hidden and unclickable until its settings are read, like the new tab page. New test: the page's first `chrome.storage.sync.get` is held from the start (`holdFromStart`, `openPage(file, holdLoad)`); while held the page is hidden and a real click changes nothing; after, the click saves its one key. Verified by the coordinator on a fresh copy: `npm run check` exit 0 (653), `npm run test:browser` 66 of 66 (25 s), with `TABLIST_SLOW=6` 66 of 66 (33 s); with the class removed, the new test fails (opacity `1`, expected `0`).

**Review and fix round 3 (2026-12-07):** Opus xhigh review (sub-agent), report `notes/2026-12-07-M3b-review-report.md`: no P1, 5 P2, 10 P3 (its summary line says 6 P2 and 9 P3; the table has 5 and 10). The coordinator confirmed P2 #1, #2, #4, #5 and P3 #7 in the code before reporting. Arthur approved fixing all, with the decisions above. Sonnet coder (brief `notes/2026-12-07-M3b-fix3-coder-prompt.md`):
- Every test now fails on a console error, uncaught exception, failed or foreign request on any page it opened (`afterEach`, `Session.assertPagesClean`, `expectConsoleError` for B1, which now appears in three tests).
- Screenshots fail above 50 differing pixels instead of 0.1 % (measured noise 0; the red and hidden group-name breaks differ by about 1,000 pixels); a missing reference fails when comparison is on.
- The close-button, `x`, held-`x` and modifier tests check every seeded tab and the window's tab set (the `m`, `p` and `a` key tests still check only some tabs: re-check N4); modifier + `r` checks for a reload; keyboard drags assert the exact order.
- Five mouse drag-and-drop tests (`dragDrop.test.ts`); the cover tab of `TABLIST_SHOW_DELAY` no longer passes through `about:blank`; a global teardown fails a run that leaves a profile folder; the wait ban covers all of `tests/browser` and `locator`; knip checks `tests/browser`; dead code, stale comments and two unofficial sources fixed; launch flags Puppeteer already passes removed.
- Product change: the options page removes `preload` in a `finally`, so a setup error leaves it visible with the error logged (unit test).
Verified by the coordinator on a fresh copy: `npm run check` exit 0 (654), `npm run test:browser` 72 of 72 (27 s), with `TABLIST_SHOW_DELAY=300` and `TABLIST_SLOW=6` together 72 of 72 (61 s), no profile folder left, `~/.cache/puppeteer` absent; own breaks caught: Ctrl/Cmd/Alt + `r` reloading (3 of 3 modifier tests fail), a mouse drop that skips Chrome's move (5 of 5 drag tests), an error logged on an options save (18 of 20 options tests). The coder's breaks are listed in its report (all 13 caught).

**Open after fix round 3:** (1) the coder saw one 60 s timeout in a dialog screenshot test once, in its first run of a fresh copy, and never again in about 20 runs; cause unknown. (2) The coder observed, without investigating, that dragging a tab with the mouse out of a group to near or below the last tab can make the drop placeholder flip between two places or stay in the group; the tests avoid those targets. M4 step 2: no flip or oscillation in any run; "stays in the group" reproduced: near a group's bottom the placeholder's place depends on the pointer's path (drop positions taken at drag start mixed with live boxes; `docs/milestones/M4.md`), 2.0.1 behaviour, not fixed in 2.0.3; to be fixed in M5 Performance (Arthur, 2026-12-09). (3) B1 (favicon error for `about:blank` and `data:`), fixed in M4 step 2.

**CI after fix round 3 (2026-12-08, run 48014242038, `89a7f3e`):** `npm run check` and 71 of 72 browser tests green; all nine screenshots 0 pixels different; the folded-group test in `wrongTab.test.ts` hit Jest's 60 s timeout, as in the first CI run (open item 1 is probably the same hang). 20 local runs of that file passed (12 plain, 8 with both stress modes). Puppeteer's per-call limit (`protocolTimeout`) is now 20 s instead of 180 s, so the next hang names the stuck call and the test line (coordinator, done directly; proven with a deliberately hanging `evaluate`: "ProtocolError: Runtime.callFunctionOn timed out" at the test line; full suite 72 of 72).

**After the diagnosis commit (2026-12-08, run 48041090304, `b3f820f`):** green, 72 of 72; the hang did not recur.

**Bug B2 (reported by Arthur 2026-12-08, reproduced by the coordinator):** a drag that does not start on a tab's drag handle or a group header (for example on the favicon `<img>`, which Chrome lets you drag, or on selected text) still reaches the page's drag handlers: `dragenter` and `drag` log "No drag positions available" and "No drop zone found for mouseY" on every move, and `dragend` logs "draggedElement was null in handleDragEnd" (`DragPlaceholder.ts:85,136`, `DragDropManager.ts:217`). One favicon drag across two lines in Chrome for Testing 158 logged 37 errors; nothing else happens (the drop is ignored). Present since the first commit, so in 2.0.1. Reproduction: a browser test that drags a favicon onto another line fails with these errors (scratch `B2-favicon-drag-repro.test.ts`). Smallest fix: the handlers ignore a drag that TabList did not start (no `draggedElement`), without logging. Arthur, 2026-12-08 ("ok" to the recommendation): fixed in M4 Release 2.0.3, together with B1 and the drop-placeholder check. Fixed in M4 step 2 (a flag for drags TabList started, not `draggedElement`).

**Re-check (Opus xhigh sub-agent, 2026-12-08, report `notes/2026-12-08-M3b-recheck-report.md`):** all 15 findings and the missing-reference gap fixed, each of the reviewer's breaks now fails a test; gates green (654; 72 of 72, also with both stress modes). New, all P3:
- N1, a flaky barrier in `popups.test.ts` (4 of 19 full runs on the Mac): the dialog's queued `close` event returned focus to the footer link during the barrier. The coordinator made the test also wait until focus is back on the link (done directly). That removes the order the reviewer logged, but the test still failed once in 30 runs of the file on the Mac, at the same barrier, with focus back on the link first (two full suites: 72 of 72). Closed in M4 step 1 (see `docs/milestones/M4.md`): the focus wait was satisfied by `close()` itself, before the late `close` event moved focus again.
- N2, the per-test page check covers pages opened with `openPage` only, and not what is logged after a test's last wait. AGENTS.md, DEVELOPMENT.md and the lesson now say so (coordinator).
- N3, switching off the group or ungroup call of a mouse drop still passes, because Chrome's own move sets the group at the tested targets. Closed in M4 step 2.
- N4, the `m`, `p` and `a` key tests check only some tabs (a discard that also discards the next tab passes). Closed in M4 step 1.
- N5, the global teardown removes a profile folder that a second, concurrent run created (reproduced). Closed in M4 step 1 (a per-run id in the profile prefix).
- N6, `--disable-component-update` and `--no-default-browser-check` were removed although Puppeteer does not pass them; no test result changed. Record only.

**CI after closing (2026-12-08, run 48055173413, `5984a57`):** two tests failed with "Runtime.callFunctionOn timed out" (the 20 s limit worked), both inside `seedTabs`, which waited in the driver page without a deadline for every seeded tab to load. The two earlier Jest 60 s timeouts (`wrongTab`) gave no line; that they were the same hang is unproven. Why the call does not return is unknown: a tab that never loads, a missed event in the in-page wait, or a paused driver page are all open. The coordinator drafted a `seedTabs` that waits from the test process with a deadline and reports each tab's state, but holds it uncommitted: if the cause is a missed event, it would hide the problem without explaining it. Arthur (2026-12-08) asked for the cause, not a guess: investigation prompt for Astra `notes/2026-12-08-CI-hang-astra-prompt.md`, report `notes/2026-12-08-CI-hang-astra-report.md`.

**Astra's finding and the fix (2026-12-08):** proven in Chrome 158 on the Mac: `seedTabs` waited in the driver page for `tabs.onUpdated`; if the first tabs listener is registered after a tab's file navigation has committed, Chrome may not send the final update, so `tabs.get` says `complete` while the wait hangs until the 20 s protocol limit. A rejected `tabs.get` was also swallowed, and the wait never ended. Whether this is what failed in CI is **probable, not proven**: both CI failures were at the first `seedTabs` of a fresh browser, where the race can happen, but the logs cannot exclude a tab that never loaded or a paused driver page. Arthur chose to fix now rather than run Astra's CI diagnostic first (the diagnostic stays in Astra's report, Appendix A, for a hang after the fix). Sonnet coder (brief `notes/2026-12-08-seed-fix-coder-prompt.md`): `seedTabs` waits from the test process with a deadline, reports a tab's state on timeout, and fails at once on a rejected `tabs.get`; new `tests/browser/seed.test.ts` (a page whose load is held so the first look sees `loading`; a tab that vanishes). No other in-page wait on a Chrome event was found. Verified by the coordinator on a fresh copy: both new tests fail on the old helper (`Runtime.callFunctionOn timed out`) and pass with the fix; Astra's own reproduction failed 3 of 3 on the old helper and passed 4 of 4 with the fix; `npm run check` exit 0 (654); `npm run test:browser` 74 of 74 (30 s). To be settled by CI staying green over the next runs. First CI run with the fix: run 48068099250 (`b8e8115`) green, 74 of 74.

**Proposed spec changes:** none. The manual steps that stay are in `docs/release-checklist.md` (local).
