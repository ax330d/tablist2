# Current plan (Arthur)

Only what is current. What was done and why lives in the milestone reports (`docs/milestones/`) and `git log`; the contract lives in `docs/design.md`.

Environment: one Mac, project in `/Users/arthur/Projects/TabList2_ts`, shell zsh. No servers. Releases go to the Chrome Web Store, uploaded by Arthur. Times are UTC; local is UTC+2. When a step fails: stop, paste the output, don't improvise.

## Where we are (2026-12-03)

- Live on the Chrome Web Store: **2.0.1** (owner, 2026-12-03). `main` is at 2.0.3 (unreleased), last commit `515ac77`, 3 commits ahead of `origin/main` (not pushed).
- Agent setup written 2026-12-03 (`AGENTS.md`, `CLAUDE.md`, `docs/`, this file); waiting for the owner's sign-off and commit.
- Baseline 2026-12-03: tests 56 passed / 0 failed; type check 0 errors; build passes; lint crashes on config (45 problems when forced: 42 errors, 3 warnings); knip 12 findings; line coverage 5.3 %.
- Analysis of performance and API compatibility done: `notes/2026-12-03-analysis-performance-api.md` (private, git-ignored). It feeds M2 and M4.

## Milestones

| # | Goal | Exit criteria (checkable) | Size (estimate) | Depends on | Review | Status |
|---|---|---|---|---|---|---|
| M1 | Gates green and repeatable: one `npm run check` | See `docs/milestones/M1.md`: check exits 0 on the tree and on a clean export; 0 lint errors and warnings with no rule weakened; 0 knip findings; `DEBUG = true` makes the check fail; owner's smoke test in Chrome passes | M: 1 coder session, about 150 to 300 changed lines | none | Coordinator | draft, awaiting sign-off |
| M2 | Correctness: tests around tab actions and events, fix confirmed bugs (`x` shortcut, inverted group cleanup, listener leaks, unescaped page text in dialogs, unhandled Chrome errors) | Each fix has a test that fails on the old code; tests for every tab action and every `chrome.tabs` / `tabGroups` handler, including "tab already gone"; no `innerHTML` with page text (grep); owner's smoke test passes | M to L: 1 to 2 coder sessions | M1; design.md question 4 | Coordinator, then Opus xhigh or Astra | not started |
| M3 | Release 2.0.3: finish pin/mute and group header work, settle manifest questions, docs in step, owner uploads | `dist/manifest.json` version = `package.json` = tag; `DEBUG` false in the built bundle; README, help and shortcuts pages match the code; release review closed; owner's release checklist done | M | M2; design.md questions 1 to 3; scope of the group header popup | Opus xhigh or Astra (release review) | not started |
| M4 | Performance with 500 to 1,000 tabs: measure, set budgets, fix what the numbers justify (candidates P1, P3, P4, P5, P6 local fonts, P7) | Baseline and after numbers with the same tab count and method; budgets written into `AGENTS.md` (owner approves); no regression in M2 tests | L | M2; a way to measure in a real browser (open question) | Opus xhigh or Astra | not started |

## Next, in order

1. **Sign off the setup and the plan**: Arthur, 2026-12-03, read `AGENTS.md`, `PLAN.md`, `docs/milestones/M1.md`; reply ok or corrections.
2. **Commit the setup files**: Arthur, after step 1 (command in the coordinator's message).
3. **M1 coder round**: next session, coordinator writes the coder prompt from `<KIT>/templates/prompt-coder.md`, Sonnet sub-agent plans first.
4. **Answer `docs/design.md` open questions 1 to 4** and approve its wording: Arthur, before M2 starts (question 4) and before M3 (1 to 3).

## Waiting or running in the background

| What | When | Who checks it, and how |
|---|---|---|
| Nothing running | | |

## Decided

- Commit the work in progress first, as 3 commits, with `DEBUG = false`: Arthur, 2026-12-03 (done: 868abae, 4b07cd7, 515ac77).
- Milestone order: gates, then correctness and tests, then release 2.0.3; plus a performance and API analysis by a sub-agent: Arthur, 2026-12-03. Performance fixes come after the release (M4) so users get the bug fixes sooner: coordinator default, 2026-12-03.
- The old A–Z checklist moved unchanged to `docs/release-checklist.md`: Arthur, 2026-12-03.
- `docs/design.md` exists as a draft; it binds only after Arthur approves the wording: Arthur, 2026-12-03.
- The GitHub repository is public; `notes/` is git-ignored: Arthur, 2026-12-03.
- Coding by a Sonnet sub-agent; major reviews by Opus at xhigh effort or Astra (GPT on Codex): Arthur, 2026-12-03.
