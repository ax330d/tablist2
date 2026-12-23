# Engineering rules (all milestones)

TabList is a published Chrome extension (Manifest V3) that replaces the new tab page with a list of all open tabs and tab groups. Its users keep hundreds of tabs open and depend on it every time they open a tab; their settings live in `chrome.storage.sync`. When goals conflict: users' settings and tabs come first (never lose or corrupt them), then correctness, then speed on many tabs, then speed of delivery.

## Hard constraints

Only the owner changes this list, or any rule in this file. How an agent writes down a new rule from the owner: `.klm/RULES.md`, "The owner's rules".

- Nothing irreversible or visible to others without the owner's approval: commits, pushes, tags, Chrome Web Store uploads, messages, spending. The owner does every commit, push, tag and upload personally.
- A commit command for the owner names each file by its path (never `git add .` or `git add -A`), has a one-line message and no Co-Authored-By trailer. It never names a git-ignored file or a private note (the repository is public): check each path with `git check-ignore` first.
- An untracked file that no agent created is the owner's: never edit, stage, move or delete it (the current ones are listed in `.klm/facts.md`, under "The owner's untracked files").
- `gh` runs with the owner's account: use it only to read workflow runs and their logs, never to write (no rerun, comment, issue, pull request, release or push).
- Drag and drop is fragile: a drag change gets the smallest diff, a browser test that fails without it first, and the full browser suite in normal and in slow mode (`TABLIST_SLOW=6 TABLIST_SHOW_DELAY=300`) before it is reported done.
- A true review finding is not yet a reason for code (the klm kit's work loop, step 9). For each, ask whether it happens in ordinary use and what it costs the user then, and take the cheapest answer that is enough: a known issue, a line in the release notes or README, a simpler part, and only then new code. After two rounds of fixes on the same part, stop fixing it: propose a simpler design to the owner, with what it leaves out.

## Project knowledge

This project's working notes are in `.klm/`, on this machine only: git ignores the folder. Before any work, read `.klm/RULES.md`: it applies like this file. In a worktree (a second checkout of the repo), `.klm/` is in the main folder, which `git worktree list` names on its first line.

## Sources of truth

- `docs/design.md` is the contract: stored settings, permissions, shortcuts, supported browsers. The coordinator keeps it and records the owner's decisions in it. Anyone else who finds a contradiction, an error or a missing contract stops and reports it, or lists it under "Proposed spec changes" in their report.
- The current milestone document (`docs/milestones/M<N>.md`) defines scope. Implement only that scope.
- `PLAN.md` is the owner's step list; each task's handoff in `.klm/handoffs/` is the state between sessions (see "Project knowledge"). The coordinator owns both.
- **Never invent external behaviour.** Every fact about a Chrome extension API (members, minimum Chrome version, quotas, errors) or a web API comes from official documentation (developer.chrome.com, developer.mozilla.org), linked in a comment next to the code that relies on it. If the docs and a real browser disagree, the browser wins and the discrepancy is reported.

## Language, tools and dependencies

- TypeScript in the strict mode set in `tsconfig.json` (do not loosen it). Node 24 (exact version in `.nvmrc`) and npm, versions as in `package-lock.json`. Browser APIs first.
- **No runtime dependencies.** The shipped extension has none today; adding one needs the owner's approval. Dev tools are fixed:

  | Need | Tool |
  |---|---|
  | Bundling, HTML includes | Parcel 2 with @parcel/config-webextension, posthtml-include |
  | Tests | Jest 30, ts-jest, jsdom, jest-webextension-mock; Puppeteer with Chrome for Testing for the browser tests |
  | Lint | ESLint 10 with typescript-eslint; Stylelint with stylelint-config-recommended |
  | Formatting | Prettier (TS, JS, JSON, CSS; not HTML) |
  | Unused code | knip |

- Any other dev dependency needs a one-line justification in the commit message. Check the latest version with npm; do not rely on memory.
- **Stay current.** Every dev tool is on its latest stable major version. Run `npm outdated` at the start of each milestone; a tool held back gets a one-line reason with a link (e.g. a documented incompatibility) under "Decided" in `PLAN.md`.
- **No remote code or remote resources.** Everything the extension loads (scripts, CSS, fonts, images) is in the package (Chrome Web Store policy for MV3; also privacy: no request leaves the browser when a new tab opens).

## Modern practice (the owner's directive)

Follow modern web practice and the best Chrome extension practice, stay on the latest updates, and keep a proper structure and setup (the owner's words: `.klm/decisions.md`, "modern practice directive"). Concretely, and checkable:

- **Extension:** follow the official MV3 docs and Chrome Web Store policies (link the page when a rule comes from them). Least privilege: only permissions and `web_accessible_resources` the code uses. `minimum_chrome_version` is set and covers the newest API and CSS feature used (doc link for each). The default extension CSP is never loosened. New code uses the promise form of `chrome.*` APIs, not callbacks.
- **Web platform:** ES modules; markup in `<template>`; text with `textContent`; event delegation, with `AbortController` signals for listeners that must be removed; `<dialog>` for modals; CSS custom properties for theming; honour `prefers-reduced-motion` and `prefers-color-scheme`; native elements before ARIA, and every action reachable by keyboard.
- **Repository setup:** `package.json` has `"private": true` and `engines`; the Node version is pinned in `.nvmrc`; formatter and linter configs are committed and run in `npm run check`; GitHub Actions runs `npm run check` on every push and pull request.

## Structure

- Entry points are thin: `src/js/newTabPage.ts`, `src/js/optionsPage.ts`, `src/js/theme-preload.ts`. Logic lives in `src/js/lib/`, one manager per domain (tabs, groups, drag and drop, dialogs, UI).
- HTML pieces live in `src/html/` and are included with `<include src="...">`; repeated markup is a `<template>`, not a string built in code.
- No new `utils`-style grab-bag modules; put a function where its domain is. (`utils.ts` exists; shrink it when you touch it, do not grow it.)
- No speculative abstractions, plugin systems or options "for later". No setting is added to `Options` without UI and a caller.
- State is owned by one manager and passed explicitly. Settings are read once at page load with `DEFAULT_OPTIONS` as fallback.

## Code

- **Errors:** every Chrome API call handles its failure (`await` in `try`, or `.catch`, or `chrome.runtime.lastError` in callbacks) and logs it with `logError(<module>, <what failed>, err)`. Never an empty `catch`. Never a floating promise (enforced by lint).
- **Tabs can vanish at any moment.** An action on a tab or group must tolerate "No tab with id" errors without breaking the page.
- **Text from web pages is untrusted:** tab titles, URLs and group names are set with `textContent` or attributes, never interpolated into `innerHTML`.
- **Listeners and timers have an owner** and are removed when their element or page part is replaced. Prefer one delegated listener on a container over one per tab line.
- **Stored settings are a contract** (`docs/design.md`): a key in `chrome.storage.sync` is never renamed, retyped or removed without a migration and the owner's approval. Mind the documented sync write quotas.
- **Permissions:** any change to `src/manifest.json` permissions or `web_accessible_resources` needs the owner's approval (a new permission makes Chrome disable the extension until each user accepts it).
- **`DEBUG` in `src/js/lib/logging.ts` is `false` in every commit.** Check: `grep -n "DEBUG = true" src/js/lib/logging.ts` prints nothing.
- Version is the same in `package.json` and `src/manifest.json`.

## Performance

- **Hot paths:** rendering the tab list; reacting to `chrome.tabs` / `chrome.tabGroups` events (`onUpdated` fires many times per page load); drag and drop (per `dragover` / `mousemove`).
- **Design for 1,000 tabs from the start:** no per-event full re-render, no DOM reads after writes in a loop, no `await` inside a loop over tabs unless the calls depend on each other.
- **Budget** (set 2026-12-11 from M5 Performance step 1, `npm run bench` on the owner's Mac, Chrome for Testing 159): opening a TabList page, from navigation to the first commit of the correct list (`open rowsMs`, median of 15 runs), stays within **15 %** of the 2.0.3 release measured in the same run at 500 tabs (about 57 ms) and within **20 %** at 1,000 tabs (about 107 ms). A result over the line counts only if a second run confirms it. Tab-event bursts, drag and favicon: no budget yet (`docs/milestones/M5.md`, report).
- **Measure:** a hot-path change reports render time and event-handling time with the same tab count before and after. A change outside the run's spread (`npm run bench` prints it) needs a justification.

## Style and comments

- Follow the TypeScript handbook conventions and the existing code's style. Every module has a top comment: its responsibility and what it does not do. Every exported identifier has a JSDoc comment. Non-obvious logic gets a comment: invariants, ordering, Chrome quirks with a link.
- Don't write: comments that restate the code, commented-out code, a TODO without an entry in `TODO.md` or the milestone document.
- Small single-purpose functions. A module has one responsibility; split a file when it holds more than one, along that line. Line count alone is no reason to split.
- Tests live in `tests/unit/` mirroring `src/js/` (e.g. `tests/unit/lib/TabManager.test.ts`). Shared fakes go in `tests/helpers/`.

## Working rules for agents

- **Refer to a milestone by number and name** (e.g. "M5 Performance"), so a renumbered plan cannot silently point elsewhere.
- **Plan first, ask when unsure.** Before a milestone, and before any important architecture decision or change (one that affects scalability or extensibility, performance, cost, the general design or features), post a short plan: modules, data flow, key decisions, tests. Wait for the owner's sign-off. Other changes inside the agreed plan go ahead.
- **Honest fixes only, no hacks or downgrades.** Fix the type or invariant, not the symptom. If the right fix needs a bigger change, say so and scope it.
- **No slop, no duplication, no dead code.** Shared behaviour lives in one place. Add nothing without a caller.
- **Stay inside the repository.** Don't install system software or change the owner's machine. Don't overwrite `dist/` or `dist_dev/`. `npm run check` builds into the git-ignored `check-build/`; any other check build goes to a scratch folder outside the repository (`--dist-dir <scratch> --cache-dir <scratch>`).
- **Verify, don't trust.** Re-read a file before editing it. Command output outranks editor diagnostics. Docs never claim behaviour the code doesn't have.
- **Gate every change and report the numbers:** tests passed and failed, type errors, lint errors and warnings, knip, Stylelint and Prettier findings, build and remote-resource check. Command: `npm run check`.
- **Keep docs in step.** A behaviour change is done only when the milestone report, `README.md` (features, shortcuts) and the in-app help (`src/html/*help*.html`, `newtab-a11y.html`) match it.
- **Before reporting a finding or fix, look for the evidence that would show it wrong:** a test that fails without the fix, the built output rather than the source, a measured render for a CSS claim. Report what was verified and what was not.
- Think end to end: what the project takes in, puts out and needs. Flag rough edges, even ones no document mentions.
- **Every review and every fix answers these questions:**
  - Edge cases, errors and unexpected circumstances: what happens on each error path, and when things arrive out of order?
  - Data that is too large, malformed or empty: huge repositories, empty files and folders, odd file names, wrong encodings, missing files.
  - Performance: no race conditions, no locks, nothing that could block the screen.
  - Every system the project supports (for example Mac, Linux and Windows): paths, case, symlinks, signals, file locks, line endings.
  - User data: is any of it deleted, moved or damaged?
  - For each question the report says what was checked, with real evidence, and what was not.
- **Read `docs/agent-lessons.md` before planning, writing a review prompt or reviewing.** When a review, a test or the owner finds a new kind of mistake, the coordinator adds one line there.
- **Don't commit, push, tag or upload.** The owner does.
- **Docs are the coordinator's.** The coordinator edits every file. Sub-agents edit code and tests (everything under `src/` and `tests/`, the in-app help included, and the build scripts and configs), never `README.md`, `DEVELOPMENT.md`, `PLAN.md`, this file, anything under `docs/` or anything under `.klm/`; what those need goes in their report. Review agents review: they write only their report.
- **Roles:** the owner decides, commits, pushes, tags and uploads; the coordinator plans, verifies and talks to the owner; sub-agents code and analyse (see "Sub-agents"); review agents only review; major reviews by a second model (see "Sub-agents"). Never Sonnet or Haiku as a reviewer.

## Sub-agents

The owner asks every coordinator session to use sub-agents. This is a standing, explicit request (its source: `.klm/decisions.md`, "standing request: sub-agents"; also in the owner's profile), not something to ask about each time.

- **Coding and fixes** for a signed-off plan go to a coder sub-agent on **Claude Sonnet**, with the whole coder prompt (from the klm kit's `templates/coder.md`; where the kits are: `.klm/facts.md`, "Where the kits are") as its brief. Its first run returns only the plan; after the owner's sign-off, continue the same agent (`SendMessage`) or start a new one with the approved plan in its prompt.
- **Analysis and mechanical work** go to a sub-agent, read-only where the tool allows it: code analysis on **Claude Sonnet**; purely mechanical runs (searches, collecting numbers, long test runs, reproductions, deliberate breaks in a scratch copy) on **Claude Haiku**.
- **Work directly** when the change is already fully specified (the coordinator has written its exact text, such as a sentence of docs or one selector), or when one command checks a claim. A sub-agent starts cold and re-reads the context, which costs more than such an edit. Say in the message to the owner that it was done directly.
- **The coordinator keeps:**
  - the plan and the decisions;
  - severity judgements;
  - the final verification: it reruns the gates and the key reproductions itself, and never passes on a sub-agent's report unchecked;
  - all messages to the owner, including what was delegated, to which model, and what came back.
- **Second-model reviews** of major changes (build or manifest, settings format, permissions, architecture, each release): a prompt file written by the coordinator from the klm kit's `templates/review.md`, saved in `notes/`, that **the owner pastes into a new session** of Claude Opus at xhigh effort or of GPT on Codex ("Astra"). A sub-agent review replaces it only when the owner says so for that change.
- A sub-agent's prompt stands on its own: paths, decisions, scope, what to return. One agent edits files at a time unless each has its own worktree. Long runs go to the background; never guess a result before it arrives.
- **Tool:** Claude Code's `Agent` tool, with `model` (`sonnet`, `haiku`), `run_in_background: true` for long runs, and `isolation: "worktree"` when two agents must edit at once; `SendMessage` continues a finished agent. A coordinator without such a tool writes prompt files for the owner to paste.

## Tests

- Unit tests with Jest; Chrome APIs faked with `jest-webextension-mock` plus explicit per-test fakes. Table-driven where there are several cases.
- Test the failure paths: a tab that no longer exists, an API call that rejects, settings missing or of the wrong type in storage.
- Tests are deterministic: fake timers (`jest.useFakeTimers`), no real waits.
- Tests red first: write the test, see it fail, fix, see it pass. If a test can't fail first, say why.
- **A test must be able to fail.** When fixing a bug, first add a test that reproduces it. Break each safety check on purpose in a scratch copy of the tree (never in place) and confirm a test fails; list those mutations in the report.
- What unit tests can't show (rendering, focus, real event orders, real Chrome behaviour) gets a browser test in `tests/browser/` (`npm run test:browser`: Puppeteer drives Chrome for Testing with the built extension). Browser tests wait for conditions, never fixed sleeps; a "nothing happened" assertion needs an ordering barrier (`barrierByClosing`) or a held call (`hold.ts`). Every browser test fails on a console error, uncaught exception, failed request or request leaving the browser on a page it opened with `openPage`, unless it names the error it expects (pages opened otherwise, and anything logged after the test's last wait, are not checked). Screenshot thresholds are set from measured noise, recorded with the number and the run. What they can't reach either (Chrome's own UI, a real profile) gets a manual check, written in the report as steps and result.

## Tooling and quality gates

- `tsc --noEmit` (strict), ESLint (`eslint.config.js`, committed), knip, Jest; `npm audit` for known vulnerable packages (needs the network).
- One command runs every gate except `npm audit`, which needs the network: `npm run check`. GitHub Actions runs it on every push and pull request (`.github/workflows/check.yml`).
- The real-Chrome tests are a second gate, not part of `npm run check` (it stays fast and offline): `npm run test:browser`, after `npm run browsers` installed Chrome for Testing into the git-ignored `.cache/puppeteer`. CI runs it on every push and pull request, with the screenshot comparison. A change to anything a person sees or presses runs it before it is reported done.
- Small, focused commits with descriptive messages (not "minor upd"). One milestone per branch.

## Releases

- **Order: commit, review, fix, re-check, then deploy.** No deploy while an agreed review or its fixes are open (the owner's words: `.klm/decisions.md`, "No deploy with open reviews").
- The owner builds (`npm run build`), tests the `dist/` folder as an unpacked extension, uploads to the Chrome Web Store and tags `v<version>`. Release builds have `DEBUG = false` and a version not used before.

## Definition of done (every milestone)

1. The milestone's scope is implemented, nothing more.
2. All gates pass, with the numbers reported.
3. Tests cover the contract in `docs/design.md` that the milestone touches, including failure paths.
4. Hot-path timings are recorded where the milestone touches a hot path.
5. The milestone report says what was built, what was verified and how, open issues, and proposed spec changes.
