# Current plan (Arthur)

Only what is current. What was done and why lives in the milestone reports (`docs/milestones/`) and `git log`; the contract lives in `docs/design.md`.

Environment: one Mac, project in `/Users/arthur/Projects/TabList2_ts`, shell zsh. No servers. Releases go to the Chrome Web Store, uploaded by Arthur. Times are UTC; local is UTC+2. When a step fails: stop, paste the output, don't improvise.

## Where we are (2026-12-03)

- Live on the Chrome Web Store: **2.0.1** (owner, 2026-12-03). `main` is at 2.0.3 (unreleased), last commit `6dea7e2`, pushed to `origin/main` (2026-12-03).
- Agent setup committed and pushed 2026-12-03 (`e89f3fb`, `6dea7e2`); plan, M1 Gates and `docs/design.md` approved by the owner 2026-12-03. `AGENTS.md` "Sub-agents" approved 2026-12-03, waiting for the owner's commit.
- Baseline 2026-12-03: tests 56 passed / 0 failed; type check 0 errors; build passes; lint crashes on config (45 problems when forced: 42 errors, 3 warnings); knip 12 findings; line coverage 5.3 %; `npm outdated`: 13 of 15 dev packages behind, 8 by a major version (TypeScript 5.8 → 7.0, ESLint 9 → 10, Jest 29 → 30, knip 5 → 6, `@types/chrome` 0.0.306 → 0.3.9).
- Analysis of performance and API compatibility done: `notes/2026-12-03-analysis-performance-api.md` (private, git-ignored). It feeds M3 Correctness and M5 Performance.

## Milestones

| # | Goal | Exit criteria (checkable) | Size (estimate) | Depends on | Review | Status |
|---|---|---|---|---|---|---|
| M1 Gates | Gates green and repeatable: one `npm run check` | See `docs/milestones/M1.md`: check exits 0 on the tree and on a clean export; 0 lint errors and warnings with no rule weakened; 0 knip findings; `DEBUG = true` makes the check fail; owner's smoke test in Chrome passes | M: 1 coder session, about 150 to 300 changed lines | none | Coordinator | done 2026-12-03, `5485ad3` |
| M2 Modern setup | Latest tools and a current extension setup (owner's directive 2026-12-03): every dev tool on its latest stable major, one at a time under the gates; bundler-style `tsconfig`; rename `.check-build/` to a folder name without a leading dot (hidden in the macOS folder picker); Parcel's official web-extension build with `manifest.json` as entry instead of `cp`; manifest: remove `_favicon/*` exposure, set `minimum_chrome_version`; fonts bundled locally (no request to Google); `"private": true`, `engines`, `.nvmrc`; formatter (Prettier, one separate formatting commit) and Stylelint in the check; GitHub Actions CI; an audit against the official MV3 and Chrome Web Store guidance, with links, whose gaps go to M3 or M5 | `npm audit` reports 0 vulnerabilities (22 at the end of M1, all fixable without a major upgrade); `npm outdated` shows nothing behind except tools listed with a reason; `npm run check` green locally and in CI; built `dist/manifest.json` has no `_favicon` entry and has `minimum_chrome_version` with doc links in the report; no request to a remote host when a new tab opens (DevTools Network panel, owner); owner's smoke test passes | L: 2 coder sessions (estimate) | M1 | Opus xhigh or Astra (build and manifest change what ships) | implemented and verified by the coordinator 2026-12-03; owner's smoke test passed 2026-12-04; committed (`7496df0`, `be5ce47`), CI green; second-model review 2026-12-04: 0 P1, 5 P2, 7 P3; review fixes verified by the coordinator and committed 2026-12-04 (`66268ec`, CI green); reviewer re-check 2026-12-04: all 12 fixed, 4 new P3 (N1 to N4); N1 to N4 fixed and verified by the coordinator 2026-12-04 (`186d5d0`, CI green). **Done 2026-12-04** |
| M3 Correctness | Tests around tab actions and events; fix confirmed bugs (`x` shortcut, inverted group cleanup, listener leaks, unescaped page text in dialogs, unhandled Chrome errors); Chrome calls moved to the promise form | Each fix has a test that fails on the old code; tests for every tab action and every `chrome.tabs` / `tabGroups` handler, including "tab already gone"; no `innerHTML` with page text (grep); owner's smoke test passes | M to L: 1 to 2 coder sessions | M2 | Coordinator, then Opus xhigh or Astra | scope approved by Arthur 2026-12-04 (`docs/milestones/M3.md`); implemented and verified by the coordinator 2026-12-05 (396 tests, coverage 73 %); waiting for Arthur's final smoke test, the last commit and the second-model review |
| M3b Browser smoke tests | The manual smoke-test steps become an automated browser test: Puppeteer loads the built extension into Chrome for Testing in new headless mode and drives the new tab and options pages with real key presses and clicks (shortcuts and collisions, selection and drag modes, a tab switch, dialogs with page text, options values, favicons, console errors, no remote requests), plus screenshot comparison against reference images Arthur approves once; runs locally and in CI | The test fails on deliberate breaks of each automated smoke step (scratch copy); it runs green locally and in GitHub Actions; Arthur approves the reference screenshots; the remaining manual steps (Chrome's own UI, the Store update, Arthur's real profile) are listed in the release checklist | M (estimate) | M3 | Coordinator; Opus xhigh or Astra (new dev dependency and CI change) | not started; scope after M3 closes |
| M4 Release 2.0.3 | Finish pin/mute and group header (without the popup), docs in step, owner uploads | `dist/manifest.json` version = `package.json` = tag; `DEBUG` false in the built bundle; README, help and shortcuts pages match the code; release review closed; owner's release checklist done | M | M3 | Opus xhigh or Astra (release review) | not started |
| M5 Performance | 500 to 1,000 tabs: measure, set budgets, fix what the numbers justify (candidates P1, P3, P4, P5, P7 from the analysis) | Baseline and after numbers with the same tab count and method; budgets written into `AGENTS.md` (owner approves); no regression in M3 tests | L | M3; a way to measure in a real browser (open question) | Opus xhigh or Astra | not started |

## Next, in order

1. **Commit the approved spec, plan and handoff update**: Arthur, 2026-12-03; command in `HANDOFF.md`, "Next steps".
2. (done 2026-12-03) `docs/design.md` wording approved and applied.
3. (done 2026-12-03) M1 Gates built by a Sonnet sub-agent, verified by the coordinator, smoke-tested by Arthur.
4. (done 2026-12-03) M1 committed (`5485ad3`); `npm audit`: 22 findings, all in dev tools, none shipped; fixed in M2 Modern setup.
5. **M2 Modern setup scope** (`docs/milestones/M2.md`): coordinator, after the M1 commit, with a fresh `npm outdated`; Arthur signs off.

## Waiting or running in the background

| What | When | Who checks it, and how |
|---|---|---|
| Nothing running | | |

## Decided

- Commit the work in progress first, as 3 commits, with `DEBUG = false`: Arthur, 2026-12-03 (done: 868abae, 4b07cd7, 515ac77).
- Milestone order: gates, then correctness and tests, then release 2.0.3; plus a performance and API analysis by a sub-agent: Arthur, 2026-12-03. Performance fixes come after the release (M5) so users get the bug fixes sooner: coordinator default, 2026-12-03.
- Modern setup becomes M2, between M1 Gates and M3 Correctness: upgrading under green gates, and before many new tests are written on the old test stack: Arthur's directive and coordinator's placement, 2026-12-03.
- `docs/design.md` answers, Arthur, 2026-12-03: (1) the 6 settings keys without UI stay reserved; (2) remove the `_favicon/*` web-accessible entry if nothing breaks (it was meant for loading site favicons in the list, which had issues); (3) set `minimum_chrome_version`; (4) keep `x` as the close shortcut and fix the code.
- Group header options popup (`src/html/newtab-group-header-popup.html`, untracked): later, not in 2.0.3. "It was meant to be a tab group popup with controls, but [I] had difficulties implementing it nicely" (Arthur, 2026-12-03).
- The old A–Z checklist moved unchanged to `docs/release-checklist.md`: Arthur, 2026-12-03.
- `docs/design.md` wording approved; it binds from now on and changes only with Arthur's approval: Arthur, 2026-12-03.
- The GitHub repository is public; `notes/` is git-ignored: Arthur, 2026-12-03.
- Coding by a Sonnet sub-agent; major reviews by Opus at xhigh effort or Astra (GPT on Codex): Arthur, 2026-12-03.
- Standing request: the coordinator starts sub-agents itself without asking (coding and fixes: Sonnet; code analysis: Sonnet; mechanical runs: Haiku) and reports what it delegated to which model; second-model reviews stay prompt files Arthur pastes: Arthur, 2026-12-03 (`AGENTS.md`, "Sub-agents").
- TypeScript stays on 6.0.x (7.0.2 is released): typescript-eslint 8.74.0 has peer `typescript >=4.8.4 <6.1.0` and prints "typescript-eslint does not support TS 7.0"; ts-jest 29.4.15 has peer `typescript >=4.3 <7`; TypeScript 7.0 ships no compiler API (https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/). Revisit when typescript-eslint supports TS 7 (https://github.com/typescript-eslint/typescript-eslint/issues/10940): coordinator, 2026-12-03 (M2 Modern setup).
- `@types/node` stays on 24.x to match the Node 24 the project runs on (latest is 26): coordinator, 2026-12-03.
- `package.json` `overrides` force fixed `glob` (^14.0.7) and `minimatch` (^11.0.10) until Jest's own dependencies are fixed (advisory links in `docs/milestones/M2.md`): coordinator, 2026-12-03.
- Node 24.23.0 (`.nvmrc`; `engines` `^24.15.0`, needed by Stylelint 18): Arthur, 2026-12-03. Changed after the M2 review: `engines` `^24.23.0` with `engine-strict=true`, because npm only warns otherwise, and older npm ignores `strict-allow-scripts`: coordinator, 2026-12-04.
- `minimum_chrome_version` 121 (CSS `scrollbar-width`); fonts bundled with all six character sets; Ubuntu Font Licence credit in the About dialog: Arthur, 2026-12-03.
- After the M2 review (Opus xhigh, 2026-12-04): keep `newtab.html` as the page name (a small Parcel namer plugin, as `docs/design.md` §4 requires), and raise `minimum_chrome_version` to 132 (`Tab.frozen`): Arthur, 2026-12-04. Fix the five P2 findings and the P3 items 6, 7, 8, 9, 11 and 12 in M2; CI keeps GitHub's own actions on major tags (trusted creator per GitHub's hardening guide; pinned hashes would go stale without automated updates) and adds `persist-credentials: false`; `src/html/dialog-templates.html` (no page includes it) goes to M3 Correctness: coordinator, 2026-12-04.
- Dependency install scripts: the four Parcel build packages that have them are denied in `allowScripts` (not needed: prebuilt binaries); `.npmrc` `strict-allow-scripts=true` makes any new dependency with an install script fail until it is approved or denied: Arthur, 2026-12-03.
- M2 lands as two commits: formatting only (Prettier), then the M2 changes, so each can be reviewed on its own: coordinator, 2026-12-03.
- Automate the smoke tests as a separate milestone, M3b Browser smoke tests, between M3 Correctness and M4 Release 2.0.3, with screenshot comparison (Arthur, 2026-12-05). The letter avoids renumbering M4 and M5. Source: Chrome's end-to-end testing page (https://developer.chrome.com/docs/extensions/how-to/test/end-to-end-testing: extensions need `--headless=new`; pages are reached at `chrome-extension://<id>/…`) and Puppeteer's extensions guide (https://pptr.dev/guides/chrome-extensions: `browser.installExtension(path)` returns the id). Unverified: whether branded Chrome stable still loads unpacked extensions from automation; Chrome for Testing avoids it. The `puppeteer` dev dependency and its browser download (blocked by `strict-allow-scripts`) need Arthur's approval in the M3b scope: coordinator, 2026-12-05.
