# Lessons from mistakes already made

Read this before you plan a milestone, write a review prompt or review a change. Each item gives the rule first, then the case that taught it.

When a review, a test or the owner finds a new kind of mistake, add one line here in the same form: **the rule**, then what happened, where and when. A mistake already listed needs no new line.

Lessons marked "(cds2)" come from another project of the owner's and apply here too; replace their cases with TabList's own as they happen.

## TabList

- **A shortcut handler and the action it calls must agree on the key, and a test presses the documented key.** The README and in-app help document `x` to close a tab; the keydown handler passes `x` to `close()`, which accepts only `Enter` or `c`, so `x` has never worked (found 2026-12-03, `TabManager.ts`, present since the first commit).
- **Never register a listener inside a function that runs on every render.** `renderTabs()` calls `setupKeyboardNavigation()`, which adds a container `keydown` and a document `focusin` listener each time; a "Duplicate event" workaround hid the symptom instead of fixing it (found 2026-12-03).
- **A flag computed for a decision must be used by that decision.** `handleStorageChanged` computes `render` from `requiresRender` and then re-renders unconditionally (found 2026-12-03).
- **Cross-references between documents are checked when written, and name the milestone as well as its number.** `AGENTS.md` and `docs/design.md` said performance budgets come "in M2" while the plan had performance as M4; inserting a milestone later would have broken them again (coordinator, found 2026-12-03).
- **Before rewriting unpushed history to drop a file, list every commit that contains it** (`git log --oneline -- <file>`). The coordinator's squash command covered only the last 2 commits, so `docs/release-checklist.md` from `e89f3fb` went public anyway (2026-12-03; harmless content, not rewritten).
- **A commit command for the owner names only tracked or new files, and is checked with `git check-ignore` first.** The coordinator's R2 command included the git-ignored `HANDOFF.md`, so `git add` failed halfway. `src` and `tests` stayed staged, including Arthur's own untracked popup file, and the step meant to leave that file out never ran (2026-12-05; nothing was committed).
- **A folder the owner must open by hand never starts with a dot.** macOS hides dot-folders in the folder picker; for the M1 smoke test Arthur could not see `.check-build/` and loaded `src/` instead, which failed with a MIME-type error (coordinator chose the name, 2026-12-03).
- **After every sub-agent run, the coordinator checks `git status --short` and `shasum package-lock.json`, and ties every change to a command.** On 2026-12-03 `package-lock.json` changed 13 s after the M1 commit (`caniuse-lite` and `picomatch` updated); neither Arthur, the running Haiku sub-agent (its commands were all read-only), nor a reproduction of `npm audit` / `npm ls` explains it. Effect harmless, kept in `657a055`; cause unknown.
- **A build check never overwrites `dist/`.** `dist/` may be the folder the owner tests before a Store upload; check builds go to a scratch folder with their own `--cache-dir`.
- **A deliberate break counts only after a grep shows it landed.** Show the lines around it too (`grep -n -B3`): an edit that matched the first of two identical lines lands in the wrong function. The coordinator's first Esc-collision break in M3 R3 went into the keydown handler and "survived" (2026-12-05). The coordinator's first break of `check:remote` (2026-12-03) inserted a remote `<script>` before `</head>`, but Parcel's minified HTML has no `</head>`, so nothing changed and the check "passed"; grepping for the inserted text first would have shown it.
- **Every rule needs a check that fails when it is broken, or a named manual step.** AGENTS.md said "no remote resources", but `npm run check` passed with a Google Fonts `<link>` put back; found by the M2 coder, fixed with `check:remote` (2026-12-03).
- **A build change is verified on what the code and markup use at run time, not only on what HTML, CSS and the manifest reference.** M2's Parcel web-extension build dropped `src/assets/icons/` (paths hard-coded in `Favicons.ts`), hashed `newtab.html` (compared by name in `utils.ts`) and stripped `type="text"` (used by a CSS rule and a `querySelectorAll`); the coder's and coordinator's checks read only page references, and Arthur's smoke test found it (2026-12-03). Now `check:dist`; still run the built extension in Chrome.
- **When a build changes a name that `docs/design.md` sets, report the contradiction; don't adapt the code to it.** In M2, Parcel renamed `newtab.html` to `newtab.<hash>.html`, which changes the page's URL for users. The coder changed `isOwnUrl` to follow the new name, the coordinator accepted that, and §4 was never raised. The second-model review found it on 2026-12-04.
- **Commit a move-only step before any fix lands on top of it.** Otherwise its move check can't be rerun. In M3 Correctness session 1 (2026-12-04), the four file splits and the B1–B3 fixes shared one uncommitted tree, so the coordinator could only read the coder's saved move-check output and couldn't rerun it against `HEAD`. The coordinator planned the session without a commit stop.
- **A types reference in one test file changes the whole type-check program.** The M2 review fixes added `/// <reference types="node" />` to `TabManager.test.ts` to read a file. That made `process`, `Buffer` and `__dirname` type-check in `src/` too, so `tsc` no longer rejects Node-only code in the extension. Found by the reviewer's re-check on 2026-12-04.
- **A "no visible change" CSS claim is checked on the built CSS, with screenshots, not only on the source cascade.** The minifier had dropped the slider-thumb part of a grouped rule, so users saw Chrome's native slider handle. M3 part 3 merged two `input[type='range']` blocks in the source, which looked neutral on paper. The rule then survived the build, and the handle disappeared. The computed-style diff didn't cover pseudo-elements. Found by Arthur in the R2 smoke test on 2026-12-05 (regression from `e2feaae`).
- **When an element changes tag (`<div>` to `<dialog>`), grep the CSS for every rule on the new tag and compare computed styles of the element's contents before and after.** R2 made the Help, About and Shortcuts popups `<dialog>`s, and `dialog p`, written for the action dialogs, made About's text 22.4px/200 instead of 16px/400. The R2 check measured the popup boxes and the backdrop, not the text inside. Found by Arthur on 2026-12-05.
- **A check that skips what it cannot find must fail, or say what it skipped.** `check:dist` used `continue` on source ids that were missing from the build, so deleting an element still "matched". Its success line also counted built ids, not checked ones. Found by the second-model review on 2026-12-04.

## Order of work and scope

- **No release before the agreed reviews, their fixes and the re-checks.** (cds2) A deploy was listed as the next step while the whole-system review was still pending.
- **A fix is done only when its reviewer has re-checked it.** (cds2) In one re-check, 4 fixes turned out to be only partly done, although each had a passing regression test.
- **Push back on plans that grow machinery.** (cds2) Plans keep adding budgets, detectors and options that the goal does not need.
- **Edit shared documents in place; never rewrite them from scratch.** (cds2) Two rewrites of the handoff dropped valid sections without anyone noticing.
- **Scratch files inside the repository join the build.** (cds2) A test program in a git-ignored notes folder was picked up by the test and lint commands. Here: `tsconfig.json` once included a file from the git-ignored `archive/`.

## Reviews

- **A reviewer is not the author's verification step.** (cds2) Five review rounds on one design; most late findings were checkable by the author in minutes.
- **Build the review checklist from every heading of `AGENTS.md` and the milestone's exit criteria, not from memory.** (cds2) The first review prompts left out performance and test quality.
- **Review what is actually shipped, not only the source.** Check the built `dist/manifest.json` and `DEBUG` in the built bundle before an upload.
- **Say exactly where a reviewer works:** which folder, which commit, read-only or not. (cds2)
- **Rerun every reproduction, then rate the finding by its consequence for the user.** (cds2) Severity is often inflated.
- **When reviewers disagree, the failing test decides.** (cds2)
- **Facts a reviewer or sub-agent gives from memory are checked against the docs too.** (cds2) A reviewer "remembered" a limit eight times larger than the documented one. Here: an analysis report described a list as unused when it was used and only the flag derived from it was ignored (2026-12-03).

## Facts, numbers and claims

- **Check the released state before writing it down.** The repository said 2.0.1 while `dist/` said 2.0.3; only the owner knew 2.0.1 was live (2026-12-03). Read the live version from the Store listing.
- **Recount from the source before a number goes into approved wording,** and put the unit with every number. (cds2) Here: the settings keys were first counted as 22; there are 21 (2026-12-03).
- **Set a threshold from measured normal behaviour, never by feel.** (cds2)
- **Call an explanation a hypothesis until a log line, a test or the code confirms it.** (cds2)
- **A feature works when it works in a real browser, not when its unit tests pass.**
- **"Nothing found" and "the query failed" are two different answers.** (cds2)
- **A check that passes must say what it tested.** (cds2)

## Tests

- **Every fix gets a mutation check:** revert the fix, and watch its test fail. Do the mutation in a scratch copy, never in place. (cds2)
- **Pick test inputs that separate the right rule from the near miss.** (cds2) Here: test `x`, `c` and `Enter`, not only `Enter`.
- **A test that only asserts "it failed" passes for any failure.** Assert the reason. (cds2)
- **A flaky test is a finding, not noise.** Find the state; don't raise the timeout. (cds2)
- **No wall-clock waits in tests.** Use fake timers. (cds2)
- **Test every order of concurrent events, not the one that happens to run.** (cds2) Here: a tab closed while its action runs; `onUpdated` arriving before `onCreated` is handled.
- **A fake of an external system must behave like the real one,** in timing, formats and errors. (cds2) Chrome API fakes reject with the real error messages ("No tab with id: N").

## Code patterns that caused real bugs

- **Validate the shape of input; don't assume it. Input cannot vouch for itself.** (cds2) Settings read from storage may be missing, old or of the wrong type.
- **A late asynchronous result must prove it is still current.** (cds2) A tab or group may be gone by the time a Chrome call returns.
- **A failure must leave the safe default in place.** (cds2)
- **Match IDs exactly; never by prefix.** (cds2)
- **A settings save writes only the key the user changed.** The options page wrote a snapshot of the whole form on every change. A setting synced from another device while the page was open got reverted, and stored values the controls can't show (an angle of 400) were rewritten as 360. This has been in 2.0.1 all along. The M3 review (Astra) reproduced it in Chrome on 2026-12-05.
- **A modal must make the page behind it inert (native `<dialog>` with `showModal()`), not just cover it.** The Help popup is a `<div>` overlay. Tab moved focus out of it to a tab line, and `x` closed a real tab while Help was still visible. Found by the M3 review on 2026-12-05.
- **A mode a key press starts must also end when the page loses focus.** If a key goes down on the page and comes up after a tab switch, the keyup arrives somewhere else. TabList's Shift-started selection mode stayed on after Ctrl+Shift+Tab, and group headers stopped responding to clicks. Found by Arthur on 2026-12-04, present since the first version.
- **Name what you own, and remove only that.** (cds2)
- **A call repeated at many sites needs a test per site, not one for the pattern.** R6 recorded structural changes in ten event handlers; only two had a test that failed without the call, so deleting any of the other eight left every test green. Found by the Opus re-check of M3 R6 on 2026-12-07. Make it a table-driven test with one row per site, and break each site once.
- **A browser-test wait must not depend on the page being drawn.** Puppeteer's `waitForFunction` polls on animation frames by default, `waitForSelector` does for pseudo-class, `aria` and `visible`/`hidden` selectors, and locators wait for two frames; a page that is not in front gets none. Two M3b tests passed on the Mac and hung on the first CI run (2026-12-07). Wait from the test process (`tests/browser/helpers/wait.ts`), and try a new test with `TABLIST_SHOW_DELAY` before reporting it.
- **Don't hide what a screenshot is meant to check.** The M3b screenshots hid each tab's URL and last-used line because the values change between runs, so a broken line could never show. Arthur found it in the first CI images (2026-12-07). Replace changing text with fixed text of the same kind.
- **A readiness wait must wait for a state the page really goes through.** The M3b browser tests waited for the options page to drop its `preload` class, which its HTML never had, so the wait ended at once and a slower CI machine clicked before the page was wired. Check that the condition is false at the start (a test that holds the page's load shows it).
- **A check that runs in one test is not a check of the suite.** The M3b console, exception and remote-request checks ran only in the new-tab page-open test, so an error logged on `x` or a remote image from the options page passed all 66 tests. Found by the Opus review, 2026-12-07; now an `afterEach` over every page opened with `openPage` (not over other pages, nor over what is logged after the test's last wait: Opus re-check, 2026-12-08).
- **A screenshot threshold in percent hides small elements.** At 0.1 % of the picture, group names turned red or hidden passed all nine shots (about 1,000 pixels each). Count pixels, and set the limit from measured noise (M3b review, 2026-12-07).
- **A test of an action checks every tab, not only the target.** The close-button test checked the target and one neighbour, so a button that also closed the next tab passed; `Ctrl`+`r` was pressed but never checked for a reload; a keyboard drop two places too far passed "it moved" (M3b review, 2026-12-07).
- **A barrier must start after every queued effect of the step before it.** The M3b popup test waited for the dialog to stop being modal, then focused the canary line for the closing barrier; the dialog's queued `close` event then returned focus to the footer link and `x` missed, about 1 run in 5 (Opus re-check, 2026-12-08). Waiting for focus on the link was not enough: `close()` puts focus there at once, and Chrome 158 delivers the `close` event with the next animation frame, about 10 ms later, when the popup code moves focus there again (M4 step 1, logged). A state the browser sets twice is no signal; wait for the event itself (here: the test's own `close` listener, added after the page's).
- **A wait inside a page on a Chrome event needs a deadline, and the event may never come.** The M3b `seedTabs` helper waited in the driver page for `tabs.onUpdated`; Chrome 158 may not send the final update to a tabs listener registered after a navigation commits, so the wait hung while `tabs.get` said `complete` (Astra, 2026-12-08). Poll the state from the test process with a deadline, and let errors through.
- **Say where a failure is proven and what is only assumed.** The coordinator first reported the CI hang's cause as found when only its location was; Arthur asked, and Astra separated proven from hypothesis (2026-12-08).
- **A measurement that says "stable" holds only for the paths it took.** M4 step 2 swept the drop placeholder near a group's bottom and called it stable; a different drag start put it in another place every time, because the code mixes positions taken at drag start with live boxes (2026-12-08). Before calling UI behaviour stable, vary how the state was reached (direction, start, speed), not only where the pointer ends.
- **Observed in Chrome for Testing 158 (macOS, and Linux on CI), not documented: Chrome starts a drag only if the first move past its threshold is still over the dragged element.** A test that pressed, moved 3 px, then jumped 69 px started a drag on macOS (threshold reached at 3 px) and none on Linux (CI, 3 runs). Start test drags with small moves inside the element and wait for the page's dragging state (M4, 2026-12-08).
- **When doing a thing twice gives the same result, test that it ran, not only the result.** In M4 fix step 2, applying the system theme under every theme setting, not only Follow OS, passed the first tests because re-applying a theme looks the same; the tests now count the calls and style writes (2026-12-10).
- **"Gone" is proven by a successful list without the id, and "not done" by recording the call.** The browser helpers took any failed `tabs.get` as "tab gone", and a canary closed first was taken as proof that a held earlier call never ran; the release review showed both false positives (Astra, 2026-12-10). Now `tabState` falls back to `tabs.query({})`, and `recordCalls` records dispatch.
- **In zsh, `$var` is one word.** `env $m` with `m="A=1 B=2"` set `A` to `"1 B=2"`; three test runs failed for that and were first counted as test failures. Use a function or explicit assignments, and make test settings reject values that are not numbers (2026-12-08).
- **A benchmark is proven by breaking correctness, not only by adding delay.** M5 step 1 passed its deliberate-delay checks, but a build that left 100 reloads unfinished, and one whose drop placeholder never moved, passed and scored faster: each case stopped at "events arrived, then quiet" instead of checking the final state. Each timed case checks its end state (exact rows, ids, order, the placeholder's travel), and its proof includes a build that does less work (Astra, 2026-12-11).
- **Medians are not "never".** The M5 step 1 report said "no long task in any burst" from median rows; single runs had stalls up to 306 ms. Report how many runs were affected and the worst one beside the median (2026-12-11).
- **Count what the user sees, not what the code did.** The M5 favicon case counted two `src` writes, one load and one fetch per change and passed, while all 50 rows showed the previous icon; only decoding the pixels showed it (Astra, 2026-12-11). A check of a visible result reads the visible result.
