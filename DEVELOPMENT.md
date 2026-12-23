# TabList Development Guide

This document contains technical information for developers who want to contribute to TabList or understand its architecture.

## 🛠️ Development Setup

### Prerequisites

- **Node.js** 24.23 or newer in the 24 line (`^24.23.0`); `.nvmrc` pins the version used in CI and by the owner (`nvm use` picks it up). `engines` in `package.json` states the range, and `engine-strict=true` in `.npmrc` makes `npm install` and `npm ci` fail on another version (without it npm only warns: https://docs.npmjs.com/cli/v11/using-npm/config#engine-strict). 24.23 is the version CI and the owner use; its bundled npm (11.21.3) reads `allowScripts` and `strict-allow-scripts` (below). Which older npm versions do was not checked, which is why the range starts here.
- **npm** (comes with Node.js)
- **Chrome/Chromium browser** for testing

### Getting Started

1. **Clone the repository:**
   ```bash
   git clone git@github.com:ax330d/tablist2.git
   cd TabList2_ts
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Start development mode:**
   ```bash
   npm start
   ```
   This command uses Parcel to watch for file changes and builds the extension into the `dist_dev` directory.

### Manual Installation (Development/Testing)

1. **Load the unpacked extension in Chrome:**
   - Open Chrome and navigate to `chrome://extensions`
   - Enable "Developer mode" (toggle in the top-right corner)
   - Click "Load unpacked"
   - Select the `dist_dev` folder from the project directory

2. **Development workflow:**
   - The extension will automatically rebuild when you make changes
   - Refresh the extension in `chrome://extensions` if needed
   - Open a new tab to see your changes

### Building for Production

```bash
npm run build
```

This deletes `dist/` and builds the extension there with Parcel's web-extension setup (`.parcelrc` extends `@parcel/config-webextension`; the entries are `src/manifest.json` and `src/options.html`). Parcel follows the manifest, so the new tab page, the icons and everything they use end up in `dist/`, with hashed file names except three fixed ones (`newtab.html`, `options.html` and `assets/fonts/Ubuntu/UFL-LICENSE.txt`), and the built `manifest.json` points at them. Two names are fixed by `docs/design.md` §4: `newtab.html` (users may have it as a bookmark) and `options.html`. `options.html` keeps its name because it is a second entry (Parcel does not follow the manifest's `options_page`), and the local Parcel namer plugin `scripts/parcel-namer-stable.cjs` (listed in `.parcelrc`) does the same for `newtab.html`. The build has:
- Minified JavaScript and CSS
- No source maps
- Only files the extension uses (fonts, icons, images, the font licence)
- Ready for packaging and distribution

`npm start` (`parcel watch ... --no-hmr`) builds into `dist_dev` and rebuilds on changes; reload the extension in `chrome://extensions`. `--no-hmr` keeps the dev manifest identical to the real one (Parcel's hot reload adds permissions and loosens the CSP).

## 🏗️ Project Architecture

### Directory Structure

```
src/
├── manifest.json          # Extension manifest (Manifest V3)
├── newtab.html            # Main new tab page
├── options.html           # Options/settings page
├── assets/                # Static assets
│   ├── icons/            # Extension icons
│   ├── images/           # UI images
│   └── fonts/            # Material Symbols, Ubuntu and Ubuntu Mono (woff2) with the Ubuntu Font Licence
├── css/                   # Stylesheets
│   ├── fonts.css         # @font-face rules for the bundled Ubuntu fonts
│   ├── common.css        # Shared styles
│   ├── newtab.css        # New tab page styles
│   └── options.css       # Options page styles
├── html/                  # HTML templates and components
│   ├── about.html        # About dialog
│   ├── newtab-*.html     # New tab page components
│   └── options-*.html    # Options page components
└── js/                    # TypeScript source code
    ├── newTabPage.ts     # Main new tab page logic
    ├── optionsPage.ts    # Options page logic
    ├── theme-preload.ts  # Theme initialization
    └── lib/              # Core modules
        ├── TabManager.ts     # Tab operations and state
        ├── GroupManager.ts   # Tab group management
        ├── UIManager.ts      # UI rendering and updates
        ├── DragDropManager.ts # Drag and drop functionality
        ├── DialogManager.ts  # Modal dialogs and popups
        ├── EventListenerManager.ts # Event handling
        ├── Favicons.ts       # Favicon loading and caching
        ├── colors.ts         # Color utilities and themes
        ├── constants.ts      # Configuration and types
        ├── logging.ts        # Debug logging utilities
        ├── popup.ts          # Popup/modal utilities
        └── utils.ts          # General utility functions
```

### Key Modules

#### **TabManager.ts**
- Interfaces with Chrome's tabs API
- Manages tab state and operations (close, discard, reload)
- Handles tab selection and bulk operations
- Provides tab filtering and sorting

#### **GroupManager.ts**
- Manages Chrome tab groups
- Handles group creation, modification, and deletion
- Syncs group states between browser and extension
- Manages group folding/expanding

#### **UIManager.ts**
- Renders the tab list interface
- Updates UI in response to tab/group changes
- Manages visual states (selection, focus, hover)
- Handles theme application and transitions

#### **DragDropManager.ts**
- Implements drag-and-drop functionality
- Supports both mouse and keyboard-driven dragging
- Handles tab reordering within and between groups
- Provides visual feedback during drag operations

#### **EventListenerManager.ts**
- Centralizes event handling across the application
- Manages keyboard shortcuts and navigation
- Handles Chrome extension events (tab updates, group changes)
- Provides event cleanup and memory management

## 🔧 Technology Stack

### Core Technologies
- **Manifest V3** - Latest Chrome Extension platform
- **TypeScript** - Type-safe JavaScript with modern features
- **HTML5 & CSS3** - Modern web standards
- **Chrome Extensions API** - tabs, tabGroups, storage, favicon permissions

### Build Tools
- **Parcel** - Zero-config module bundler and development server
- **PostHTML** - HTML processing with includes and templating
- **TypeScript Compiler** - Type checking only (`tsc --noEmit`); Parcel compiles each file
- **@parcel/config-webextension** - Reads `src/manifest.json` and bundles everything it points to

### Development Tools
- **ESLint** with typescript-eslint - Bug-finding rules (unhandled promises, unused variables); no style rules
- **Stylelint** with `stylelint-config-recommended` - Bug-finding rules for CSS, no style rules
- **Prettier** - Formatting of TypeScript, JavaScript, JSON and CSS (not HTML: the HTML partials are joined by posthtml-include, and reflowed whitespace could change rendering)
- **Knip** - Unused code detection
- **Jest** - Unit tests

### Key Dependencies
- **@types/chrome** - TypeScript definitions for Chrome APIs (dev only; the shipped extension has no runtime dependencies)
- **Material Symbols** - Google's icon font for UI elements
- **Ubuntu Font Family** - Typography for consistent appearance, bundled (Ubuntu Font Licence 1.0); no request leaves the browser for fonts

## 📝 Code Style & Standards

### TypeScript Guidelines
- Use strict type checking
- Prefer interfaces over types for object shapes
- Use meaningful variable and function names
- Document public APIs with JSDoc comments
- Avoid `any` type - use proper typing

### CSS Guidelines
- Use CSS custom properties for theming
- Follow BEM-like naming conventions
- Organize styles by component/page
- Use semantic HTML elements with proper ARIA labels

### File Organization
- One class/major function per file
- Group related functionality in modules
- Use barrel exports from lib/ directory
- Keep HTML templates separate from logic

## 🧪 Testing

### Manual Testing Checklist
- [ ] Extension loads without errors
- [ ] New tab page displays all open tabs
- [ ] Tab groups show correctly with proper colors
- [ ] Keyboard navigation works for all features
- [ ] Drag and drop functions properly
- [ ] Theme switching works in both pages
- [ ] Options save and apply correctly
- [ ] Incognito mode works properly

### Browser Compatibility
- **Primary**: Chrome (latest stable)
- **Secondary**: Chrome Beta, Chrome Dev
- **Tested**: Chromium-based browsers (Edge, Brave)

### Testing Different Scenarios
- Test with 1, 10, 100+ tabs open
- Test with multiple tab groups
- Test with pinned tabs and audio tabs
- Test in incognito mode
- Test with different screen sizes
- Test keyboard-only navigation

## 🤝 Contributing

### License Agreement
TabList is licensed under GPL v3.0 or later. By contributing to this project, you agree that your contributions will be licensed under the same terms. This ensures that all improvements remain open source and benefit the entire community.

### Development Workflow
1. Fork the repository
2. Create a feature branch: `git checkout -b feature/your-feature`
3. Make your changes with proper TypeScript types
4. Test thoroughly with the manual testing checklist
5. Run `npm run check` and make sure it passes (see below)
6. Commit with descriptive messages
7. Push and create a pull request

### The check (the gate for every change)

```bash
npm run check
```

It runs, in this order, and stops at the first failure: type check (`tsc --noEmit`), ESLint (0 errors and 0 warnings, type-aware rules on `src/` and `tests/`), Stylelint (`src/**/*.css`), Prettier (`prettier --check .`; `npm run format` fixes), knip (unused files, dependencies and exports), Jest, a check that `DEBUG` in `src/js/lib/logging.ts` is `false`, a check (`check:version`, `scripts/check-version.mjs`) that `package.json` and `src/manifest.json` have the same version and that `targets.default.engines.browsers` in `package.json` (`chrome >= N`) equals `minimum_chrome_version` in `src/manifest.json`, and a build into the git-ignored `check-build/dist` folder (never `dist/` or `dist_dev/`). `check:remote` (`scripts/check-remote.mjs`) then fails if that built output loads anything from `http:`, `https:` or `//`: in HTML, any attribute of any element (so `poster`, `<input type="image" src>` and SVG `<image href>` too), except the navigation attributes `a[href]`, `area[href]` and `form[action]`; in CSS, `url()` and `@import`; it also fails on an automatic refresh (`<meta http-equiv="refresh">`), and its success line says what it scanned (it does not read JavaScript). `check:remote` also reads the text of every `<style>` element and every `style` attribute in built HTML for CSS `url()` and `@import`. `check:version` also fails if `package.json` has `browserslist` or `engines.browsers`, a target other than `default`, another key under `default` or its `engines`, or a `.browserslistrc` exists, because Parcel would take build targets from them. `check:dist` (`scripts/check-dist.mjs`) then fails if the built manifest does not name the pages `newtab.html` and `options.html` or points to a missing file, if built JavaScript contains a string that names a file the build does not have, if an element with an `id` in a page's source (the entry page and the partials it includes; HTML comments ignored) is missing from the built page or lost an attribute (e.g. `type`), if a built page has an inline `<script>` (the default extension CSP blocks it), or if the Ubuntu Font Licence text is not in the build exactly once and linked from About on both pages (two copies mean the pages were built in different Parcel environments). It also fails if a local `href`, `src` or `srcset` in a built page or a `url()` in a built stylesheet names a file that is not in the build, if any selector of a rule that sets `appearance: none` targets the slider thumb or track, if the built manifest has a top-level key that `scripts/approved-manifest.mjs` does not list, or if its permissions, host and optional permissions, `web_accessible_resources`, `externally_connectable`, content scripts, `incognito` or CSP differ from `scripts/approved-manifest.mjs`: editing that file records the owner's approval of such a change (`docs/design.md` §4). It prints how many source elements and local references it checked. The tests of these build scripts are in `tests/scripts/` (Node, with their own `tsconfig.json`). For that reason code must not hard-code paths to packaged files: import small files with Parcel's `data-url:` scheme (`import iconUrl from 'data-url:../../assets/icons/x.png'`, typed in `src/url-modules.d.ts`; https://parceljs.org/features/bundle-inlining/) or read names from `chrome.runtime.getManifest()`, because Parcel hashes file names. Do not use `url:` in a page's code: it makes Parcel add an inline import map to the HTML. `.htmlnanorc.json` turns off `removeRedundantAttributes` so Parcel's HTML minifier keeps `type="text"` on inputs (the CSS and `optionsPage.ts` select `input[type='text']`). You can load `check-build/dist` as an unpacked extension for a manual test. GitHub Actions (`.github/workflows/check.yml`) runs `npm ci` and `npm run check` on every push and pull request, with the Node version from `.nvmrc`.

npm skips the install scripts of dependencies unless `allowScripts` in `package.json` covers them, and `.npmrc` (`strict-allow-scripts=true`) makes an uncovered one fail `npm install` and `npm ci`. If `npm install <pkg>` fails for that reason, run `npm install-scripts ls`, check what the script does, then `npm install-scripts deny <pkg>` (the default here: the four current ones are prebuilt binaries the build does not need to compile) or `approve <pkg>` if the build needs it; commit `package.json` and the lock file. https://docs.npmjs.com/cli/v11/commands/npm-install-scripts

`targets.default.engines.browsers` in `package.json` (a target-level `engines`, not `browserslist`: without it `options.html` keeps `engines.node`, gets a different Parcel environment from `newtab.html`, and shared files are built twice) must equal `minimum_chrome_version` in `src/manifest.json` (now 132, because `Tab.frozen` is Chrome 132+); `check:version` enforces it.

`typescript` is 6.x on purpose: typescript-eslint and ts-jest do not accept TypeScript 7 yet (7.0 has no compiler API). `package.json` `overrides` pin `glob` and `minimatch` because Jest 30.5 depends on versions with known advisories.

### Browser tests (real Chrome)

`tests/browser/` drives the built extension in Chrome for Testing with Puppeteer (https://pptr.dev/guides/chrome-extensions): real key presses and clicks on the new tab and options pages, tabs, groups and windows made through the real `chrome.*` APIs, a fresh temporary profile per test file.

```bash
npm run browsers        # once after npm ci: Chrome for Testing into .cache/puppeteer (git-ignored), nothing in your home folder
npm run test:browser    # builds check-build/ and runs the browser tests (four files at once, about 1 minute; the summary at the end has the counts)
npm run browsers:132 && npm run test:browser:132   # the behaviour tests on Chrome 132, the minimum (screenshots skipped)
```

- Puppeteer's own install script stays denied (`allowScripts`), so `npm ci` downloads no browser; `.puppeteerrc.cjs` puts every browser in `.cache/puppeteer`.
- The browser tests have their own `tests/browser/tsconfig.json` (Node types); the root `tsconfig.json` excludes them so Node globals never type-check in `src/`. `npm run typecheck` checks both.
- Chrome 132: Puppeteer 26 cannot install an extension there (`Extensions.loadUnpacked: Method not available`), so that run loads it with `--load-extension` and computes the id.
- **Screenshots:** nine views (new tab page in both themes and styles, Help, About, Shortcuts, an action dialog, the options page) are taken on every run, but compared only in CI (`TABLIST_COMPARE_SCREENSHOTS=1`, Linux), because font smoothing differs between systems. A shot fails when more than `MAX_DIFFERING_PIXELS` (50) pixels differ by more than `CHANNEL_TOLERANCE` (8 of 255), both in `tests/browser/helpers/screenshots.ts`. 50 comes from measured noise (0 pixels between Mac runs; 0.000 % on CI run 47872791852), recorded there; group names turned red or hidden differ by about 1,000 pixels. When comparison is on, a missing reference fails the run.
- **Accepting new reference screenshots** (the first time, or after an approved visual change): open the CI run, download the `browser-test-output` artifact, look at `actual/*.png`; if they are right, copy them into `tests/browser/screenshots/`, commit and push. Never commit images made on a Mac.
- CI (`browser` job) switches off Ubuntu's AppArmor restriction on unprivileged user namespaces so Chrome's sandbox can start (https://pptr.dev/troubleshooting). If a run still says "No usable sandbox": use the AppArmor profile route from https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md, or pin `runs-on: ubuntu-24.04`; `--no-sandbox` only as the last resort.
- Each run names its temporary profile folders `tablist-browser-test-<run id>-<random>` in your temporary folder (`$TMPDIR`). A run that leaves one of its own fails in the global teardown, which also removes it; folders of other runs are never touched, so two runs on one machine do not disturb each other. A run that is killed hard can still leave one; delete it.
- **Every test checks its pages:** after each test (`helpers/afterEachTest.ts`), a console error, an uncaught exception, a failed request, or a request outside the extension and `data:` on any page `openPage` opened fails the test (other pages, such as the override new tab page and the cover tab, are not checked, nor anything logged after the test's last wait). A test that expects an error names it: `s.expectConsoleError(/…/)` (no test needs it today).
- **Files outside the project on macOS:** Chrome for Testing also writes `~/Library/Application Support/Google/Chrome for Testing/Crashpad/` (a small settings file) and `~/Library/Preferences/com.google.chrome.for.testing.plist` (one preference key). They are harmless; Puppeteer already passes `--disable-crash-reporter` and `--disable-breakpad`, and `--crash-dumps-dir` does not stop it (M3b review, accepted by Arthur 2026-12-07). `~/.cache/puppeteer` is never created.
- **How the tests wait:** the test process asks the page every 15 ms until a condition holds, with a deadline (30 s). That is `tests/browser/helpers/wait.ts`; two places have a bounded loop of their own because they do something at each turn: `waitForPlaceholder` (`helpers/drag.ts`) nudges the pointer, and the reset between tests (`helpers/session.ts`) closes tabs and windows until one of each is left. ESLint forbids `waitForFunction`, `waitForSelector` and `locator` everywhere under `tests/browser/` except `helpers/wait.ts`: `waitForFunction` polls on animation frames by default, `waitForSelector` does for pseudo-class, `aria` and `visible`/`hidden` selectors, and locators wait for two frames; a page that is not in front gets no frames, so such a wait can hang on a slower machine (two tests did on the first CI run). Sources are in `wait.ts`. `waitUntilWithin(page, timeoutMs, …)` is the same wait with its own deadline, for a test that provokes the failure itself. A wait for the page's animation frames is `waitForFrames(page, n)` (`helpers/drag.ts`): the page counts its frames and the test process reads the count, so on a page that is not in front the wait fails at its deadline and names the page's visibility, where a promise on `requestAnimationFrame` evaluated in the page ends only at Puppeteer's 20 s protocol timeout (M6 review, finding 21). `openPage` brings the page to front and waits for `document.visibilityState === 'visible'`.
- **Seeding tabs:** `seedTabs` creates the tabs in the driver page and waits for them from the test process (`waitForValue`), never with an in-page `tabs.onUpdated` wait: Chrome may not send the final update to a tabs listener registered after a file navigation has committed (proven in Chrome 158 by Astra, 2026-12-08; `tests/browser/seed.test.ts` holds a page's load to reproduce it). A tab not loaded at the deadline is reported with its state; a rejected `tabs.get` fails at once with the tab id.
- **Held calls:** `holdNextCall` (in `helpers/hold.ts`) holds a page's next call of one `chrome.*` function; `holdFromStart`, or `openPage(file, { path, mode })`, holds the page's first call from before its scripts run, and `openPage` then returns once the page is shown, not ready. Otherwise `openPage` waits for readiness: the new tab page's list, or the `preload` class gone from the options page.
- **"The list was not drawn again":** `watchEventHandlers` and `watchGroupRemoval`, then `startsWithin100ms` (`helpers/events.ts`), count the page's handler and render starts and its `tabs.query` calls while a 100 ms timer runs that is set after the event's handler has finished. The page's redraw is a 100 ms debounce timer set by that handler, and HTML runs a timer only after the earlier ones of the same page with the same or a shorter delay (https://html.spec.whatwg.org/multipage/timers-and-user-prompts.html#run-steps-after-a-timeout, step 4.2), so a redraw on its way has started before the count ends (M6 round 7).
- **Stress modes** for a suspected timing problem (not in CI): `TABLIST_SLOW=6 npm run test:browser` throttles every page's CPU 6 times; `TABLIST_SHOW_DELAY=300 npm run test:browser` shows each new page 300 ms late, behind a cover tab. Both pass, alone and together (together about 6 minutes on the owner's Mac). `TABLIST_SLOW` must be a number of at least 1 and `TABLIST_SHOW_DELAY` a number of at least 0 (spaces trimmed); any other value stops the run before Chrome starts, naming the variable.
- **Mouse drag and drop** inside the list is tested with the real mouse (`dragDrop.test.ts`): to another place, to the top, into a group and out of it; each checks the exact order and groups in Chrome. Dragging across windows stays a manual release step.
- **Screenshot text:** each tab line's URL and last-used time are set to fixed text before the picture (`showFixedLineText` in `screenshots.ts`: realistic `example.com` URLs, one long enough to be cut off, and the time in TabList's own format), so the line's place, font, colour and truncation are in the picture. A change to how TabList formats those values does not show there; unit tests cover the format.

### Benchmark (real Chrome, by hand)

`tests/bench/` measures the hot paths in Chrome for Testing with hundreds of tabs: opening a TabList page, an idle page, a burst of tab events (100 loaded tabs reloading; 50 tabs created, then closed), mouse drags (over the list, with the pointer held at the window's bottom edge, while tabs close, and across one open group of 300 tabs), and favicon changes. It is run by hand on one machine to compare builds; it is not part of `npm run check` or CI, and its numbers are not a promise about a user's computer.

```bash
npm run bench    # builds check-build/, then 500 tabs, all cases, the current build
BENCH_TABS=1000 BENCH_BUILDS="2.0.3=/path/to/2.0.3/dist;current=check-build/dist" npm run bench
```

- **Settings** (environment), all checked before Chrome starts: `BENCH_TABS` (a whole number of at least 200; default 500), `BENCH_RUNS` (at least 2; default 15 per case and build), `BENCH_WARMUP` (default 2 uncounted runs per session), `BENCH_CASES` (`open,idle,reload,createClose,drag,dragHeld,dragClose,dragBigGroup,favicon`), `BENCH_BUILDS` (`label=folder;…`, unpacked builds; the first is the reference; labels of 1 to 40 characters from `A-Za-z0-9 ._()+-`, all different ignoring case, including the generated `<reference> (repeat)`), `BENCH_PROFILE` (`1` for extra, untimed runs with a CPU profile of each measured stretch and its 20 most expensive functions, saved in the results folder as `<build id>-<stretch>.cpuprofile` and `.top20.txt`, for example `b0-drag` and `repeat-dragBigGroup`; a profiled case that adds no new file fails the run, because its profile replaced another's; `0` or unset for none), `BENCH_REPORT_FROM=<results folder>` (prints the report again from saved results). Numbers have at most 15 digits.
- **The seeded window:** titles of 20 to 90 characters, `data:` favicons, exactly 100 tabs loaded and the rest discarded, 2 pinned, groups of 20 to 40 tabs covering about 30 % of the tabs with two folded. The favicon case serves its pages from a local server on 127.0.0.1.
- **Nothing leaves the machine:** the benchmark's Chrome sends every request through a proxy that does not exist (`--proxy-server=http://127.0.0.1:1`) except the local favicon server (`--proxy-bypass-list=<-loopback>;127.0.0.1:<port>`; `<-loopback>` first, because it removes Chrome's built-in direct route for localhost and the rules are read left to right: https://chromium.googlesource.com/chromium/src/+/main/net/docs/proxy.md). A blocked request fails at once with `net::ERR_PROXY_CONNECTION_FAILED`. In addition, a run fails on any request other than the extension's own, `data:`, the `file:` fixtures and the local server on the pages it watches.
- **How it times:** a script injected before the page loads (`evaluateOnNewDocument`) records the first commit of the correct list, long tasks and long animation frames, the synchronous part of each tab event listener and each drag event; Chrome's own counters (`Performance.getMetrics` over CDP) give the page's main-thread busy time (`busy.taskMs`) and the time in layout and style (`busy.layoutMs`, `busy.styleMs`). There is no script-time number: Chrome's `ScriptDuration` does not count code after an `await`, where TabList does its work, and does count the benchmark's own probe (`tests/bench/lib/cdp.ts`); `BENCH_PROFILE=1` attributes time to functions. Each measured stretch has one start and end in the page's clock: long tasks and frames that start inside count (a frame that starts inside counts in full), later ones are reported separately as `after.*`. The tab events are sent from the test process over CDP, because extension pages share one renderer process: work in the driver page would be counted (measured: a 120 ms loop there added 120 ms, in the test process 0.1 ms). Nothing is added to the extension.
- **Each case checks its end state** and fails instead of recording a number: open, every row in the list has a whole-number id and the full sequence equals Chrome's tabs in order, folded groups included, at the timed commit and at the end; reload, every row shows exactly the title Chrome completed for its tab, with a new load token, and all rows match a fresh read from Chrome; create and close, the exact list after each; drag, every drag event reaches the end of its path (otherwise the run is invalid), the placeholder moves out across known rows and back, and the tab's final place and group match; dragHeld (the pointer held 8 px above the window's bottom edge for 2,000 ms, so Chrome scrolls the page; Chrome for Testing 159 scrolled about 1,400 px and sent no drag event while the pointer rested), the page scrolled at least 500 px, the drop placeholder is within one row of the pointer by the rows' boxes, a release leaves Chrome's tabs where the placeholder said, and the window is put back as it was; dragClose (4 tabs before the dragged one closed from the test process while the pointer rests), all 4 rows are gone, the page did not scroll, and the placeholder, the drop and the restore are checked as in dragHeld; dragBigGroup (each run makes one open group of 300 discarded tabs before the seeded groups, runs the drag case's drag across it, then closes the 300 tabs in calls of 25, because one call for 300 ran past the 20 s protocol timeout on a loaded machine; at 1,000 tabs a run took 23 to 26 s with that setup and teardown in Astra's review of M6), the group is 300 tabs together in a box 300 rows tall, the drag case's checks, and the window afterwards equals the one before, so the other cases see the same window. These three report the page's busy time (`busy.taskMs`) as their main number: since M6 the place is chosen once per frame, not in the drag event, so the drag event time no longer holds the work. The code of `8d7c864` (before M6 Drag) fails the placeholder check of dragHeld (about 1,450 px from the pointer) and of dragClose (284 px); to time it, a scratch copy returns early from `assertPlaceUnderPointer` in `tests/bench/lib/dragChecks.ts` when a placeholder is shown; favicon, the centre pixel of every row's icon shows the version the local server served, over two versions and after a title-only change, and five tabs then go to another site. The favicon case also reports, per icon: `srcChangesPerIcon` (assignments of the row's `src`), `loadsPerIcon` (row image loads), `requestsStartedPerIcon`, `requestsFinishedPerIcon` and `requestsCancelledPerIcon` (the page's requests to the extension's `_favicon` endpoint) and `serverFetchesPerIcon` (icon files Chrome fetched from the local server); since M5 step 3 they are 1, 1, 1, 1, 0 and 1. It fails if any request is cancelled while the 50 icons change; only the navigation check may see a plain request replaced by the one with `&t=`. On 2.0.3 it fails: all 50 rows show the previous icon. `tests/browser/favicon.test.ts` checks the same in CI with three sites; the local icon server and its icons are in `tests/browser/helpers/` and shared with the benchmark.
- **Spread, not proof:** the reference build also runs under a second label, and the builds run in order, then reversed (for example 2.0.3, current, repeat, repeat, current, 2.0.3). A difference is reported as "over this run's spread" when it is larger than the reference against its repeat and either session's middle half; this is not a significance test. Long tasks and long frames are reported as runs affected out of runs, with the longest, beside the median. At 1,000 tabs Chrome itself delivers some reload bursts about a second late after earlier activity in the same browser (M5 report); the reload table counts the runs over 1,500 ms (`slowGroup`) and has no budget.
- **Proving it can fail:** build a scratch copy of the source with a deliberate change into a scratch folder and compare it with `BENCH_BUILDS`. Added work must raise the right numbers (5 ms in each `onUpdated` listener, 20 ms in `renderTabs`); less work must fail the case (a placeholder that never moves, a duplicated row, a favicon never updated, reloads that never finish; for the M6 drag cases: a follower that never places, a drop one place too far, a `dragover` that stops propagating, no scroll listener, a follower that ignores list changes).
- **Interrupting** (Ctrl-C or `kill`): each launched Chrome is registered with its process id and exact profile folder; the clean-up closes only those processes and then removes only those folders. This also holds for `npm run test:browser`.
- Results: `report.md` and the raw results in `tests/bench/__output__/<time>/` (git-ignored). Close other heavy programs while it runs.
- `npm run check:globals` (part of `npm run check`) fails if Node globals would type-check in `src/` or if `tests/bench` is part of the root `tsconfig.json`.

### Code Review Guidelines
- `npm run check` passes (TypeScript, lint, Stylelint, Prettier, knip, tests, build)
- Test functionality in development mode
- Check accessibility with keyboard navigation
- Verify theme switching works properly

### Bug Reports
When reporting bugs, include:
- Chrome version and OS
- Steps to reproduce
- Expected vs actual behavior
- Console errors (if any)
- Number of tabs/groups when issue occurred

## 🚀 Release Process

### Version Management
- Follow semantic versioning (MAJOR.MINOR.PATCH)
- Update version in both `package.json` and `manifest.json`
- Tag releases in git: `git tag v2.0.1`

### Build Process
1. Run production build: `npm run build` (it deletes and recreates `dist/`; `--no-cache` stops Parcel reading its cache, so a stale cache cannot leak old code into a release: [Parcel CLI](https://parceljs.org/features/cli/))
2. Test the `dist` folder thoroughly (load it unpacked)
3. Package for Chrome Web Store submission
4. Update release notes with new features and fixes

### Distribution
- **Chrome Web Store** - Primary distribution channel
- **GitHub Releases** - Source code and development builds
- **Manual Installation** - For development and testing

## 🐛 Debugging

### Common Issues
- **Tabs not updating**: Check Chrome extension permissions
- **Keyboard shortcuts not working**: Verify focus states and event listeners
- **Theme not applying**: Check CSS custom property inheritance
- **Drag and drop issues**: Verify event propagation and state management

### Debug Tools
- Chrome DevTools for the extension pages
- `chrome://extensions` for extension management
- Console logging via `logging.ts` utilities
- Chrome's extension error reporting

### Performance Considerations
- Tab list rendering with hundreds of tabs
- Memory usage with favicon caching
- Event listener cleanup to prevent memory leaks
- Efficient DOM updates for real-time tab changes

---

*For questions about development, check the main README or open an issue on GitHub.*
