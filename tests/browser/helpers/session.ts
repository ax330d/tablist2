/**
 * One real Chrome per test file: launch, install the built extension, seed tabs/groups/windows through the real
 * `chrome.*` APIs, open TabList pages with their console/request log, reset between tests, tear down. After every test
 * (see `afterEachTest.ts`) the log of every page the test opened must be clean: no console error, uncaught exception,
 * failed request or request to anything but this extension and `data:`.
 * Does not know what any test expects (see the test files) and fakes no Chrome API.
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { envNumber } from './env';
import { holdFromStart, type HoldMode } from './hold';
import { registerBrowser, unregisterBrowser } from './interrupt';
import { profilePrefix } from './profiles';
import { waitForElement, waitUntil } from './wait';
import puppeteer, { type Browser, type Page } from 'puppeteer';

/** The extension as `npm run check:build` writes it. Never `dist/` or `dist_dev/`. */
const DEFAULT_EXTENSION_PATH = resolve(import.meta.dirname, '../../../check-build/dist');

/**
 * `TABLIST_CHROME_MAJOR=132` runs on that Chrome for Testing (installed by `npm run browsers:132`, or for another
 * version `npx puppeteer browsers install chrome@<major>`, into the repository's .cache/puppeteer) and loads the extension with `--load-extension` at start instead of `browser.installExtension`,
 * which needs the CDP method `Extensions.loadUnpacked`: Chrome 132, the minimum version, answers "Method not available".
 * Puppeteer's own launch-time list (`enableExtensions: [path]`) installs through the same CDP method, so the Chrome flag is used.
 * https://developer.chrome.com/docs/extensions/how-to/test/end-to-end-testing (`--load-extension`)
 */
export const CHROME_MAJOR = process.env['TABLIST_CHROME_MAJOR'];
const LOAD_AT_LAUNCH = CHROME_MAJOR !== undefined;

/** The executable of the Chrome for Testing `major` in the repository's browser cache (see .puppeteerrc.cjs). */
async function cachedChrome(major: string): Promise<string> {
  const cache = join(import.meta.dirname, '../../../.cache/puppeteer/chrome');
  const dir = (await readdir(cache).catch(() => [] as string[])).find((d) => d.includes(`-${major}.`));
  if (!dir) {
    throw new Error(
      `Chrome ${major} is not installed in .cache/puppeteer: run npx puppeteer browsers install chrome@${major}`,
    );
  }
  const build = join(cache, dir);
  if (process.platform === 'linux') return join(build, 'chrome-linux64', 'chrome');
  const [folder] = (await readdir(build)).filter((d) => d.startsWith('chrome-mac'));
  return join(build, folder as string, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
}

/**
 * The id of an unpacked extension without a `key`, derived from its absolute path: the first 16 bytes of the SHA-256 of
 * the path, each hex digit written as a letter `a`-`p`. Used where Chrome does not report the id (a launch-time load).
 * This is observed behaviour: no page on developer.chrome.com states the algorithm (the `key` page of the manifest
 * reference does not). The Chrome 132 run (`npm run test:browser:132`) proves it: it loads the extension at launch, and every page it
 * opens at this id would fail to load if the id were wrong.
 */
function extensionIdFromPath(path: string): string {
  return [...createHash('sha256').update(path).digest('hex').slice(0, 32)]
    .map((digit) => String.fromCharCode('a'.charCodeAt(0) + parseInt(digit, 16)))
    .join('');
}

/**
 * `TABLIST_SLOW=6` slows the CPU of every page 6 times, to show the races a slower machine (a CI runner) has and a
 * fast one hides. https://chromedevtools.github.io/devtools-protocol/tot/Emulation/#method-setCPUThrottlingRate
 */
const SLOW_RATE = envNumber('TABLIST_SLOW', 1, { min: 1 });

async function slowDown(page: Page): Promise<void> {
  if (SLOW_RATE <= 1) return;
  await (await page.createCDPSession()).send('Emulation.setCPUThrottlingRate', { rate: SLOW_RATE });
}

/**
 * `TABLIST_SHOW_DELAY=300` opens every page behind another one and brings it to the front only after 300 ms, as a
 * window that is slow to show a new tab does (it happened on a CI runner). Such a page gets no animation frames and
 * is not visible yet.
 */
const SHOW_DELAY_MS = envNumber('TABLIST_SHOW_DELAY', 0, { min: 0 });

async function installExtension(browser: Browser, path: string): Promise<string> {
  if (LOAD_AT_LAUNCH) return extensionIdFromPath(await realpath(path));
  return (await browser.installExtension(path)).id;
}

/** Fixed window and device scale: the screenshots and the layout do not depend on the machine. */
const VIEWPORT = { width: 1280, height: 900, deviceScaleFactor: 1 } as const;

/** What a page said and asked for since it was opened. */
interface PageLog {
  consoleErrors: string[];
  pageErrors: string[];
  requests: string[];
  /** Requests that failed (blocked, not found, cancelled), with Chrome's error text. */
  failedRequests: { url: string; reason: string }[];
}

/** A TabList page together with its log. */
interface LoggedPage {
  page: Page;
  log: PageLog;
}

/** What a session may be asked besides the extension to load. */
export interface SessionOptions {
  /**
   * Chrome itself refuses, before sending anything, every request to a web address except those to `127.0.0.1` on this
   * port (see `onlyLoopbackPort`). For the benchmark, whose pages must not reach anything else, not even by mistake.
   */
  onlyLoopbackPort?: number;
}

/**
 * Chrome switches that send every proxied request to a proxy that is not there, and exempt one address from the proxy:
 * - `--proxy-server=http://127.0.0.1:1` makes every request that uses the proxy fail at once, as the page of Chromium's
 *   proxy documentation says for an unreachable proxy ("all requests would fail with `ERR_PROXY_CONNECTION_FAILED`"):
 *   no name is resolved on this machine (a HTTP proxy resolves names) and nothing leaves it.
 * - `--proxy-bypass-list=<-loopback>;127.0.0.1:<port>`: `<-loopback>` removes the implicit rules that would let every
 *   loopback, link-local and unspecified address bypass the proxy; the second rule, read after it (the rules are read left to
 *   right), lets that one server through. IP literals are matched by their address, names are not resolved to match.
 * `chrome-extension:`, `file:` and `data:` pages never use a proxy.
 * https://chromium.googlesource.com/chromium/src/+/main/net/docs/proxy.md (proxy bypass rules, `<-loopback>`)
 * https://www.chromium.org/developers/design-documents/network-settings/ (the two switches)
 */
function onlyLoopbackPort(port: number): string[] {
  return ['--proxy-server=http://127.0.0.1:1', `--proxy-bypass-list=<-loopback>;127.0.0.1:${port}`];
}

/** A browser with the extension installed. */
export interface Session {
  browser: Browser;
  extensionId: string;
  /** An options page kept open: the place the tests call `chrome.*` from. */
  driver: Page;
  extensionUrl(path: string): string;
  /** A folder inside the temporary profile folder, for test pages (`file:` URLs); removed with the profile. */
  fixtureDir: string;
  /**
   * Opens a TabList page (default `newtab.html`) in the first window and waits until its list is rendered (the options
   * page: until it has read its settings). With `holdLoad` the page's first call of that `chrome.*` function is held
   * from the start (see `holdFromStart`) and `openPage` returns as soon as the page is shown, not ready: the test
   * releases the hold and waits for readiness itself. `beforeLoad` runs on the new page before it loads the address
   * (the benchmark injects its probe there).
   */
  openPage(
    file?: string,
    holdLoad?: { path: string; mode: HoldMode },
    beforeLoad?: (page: Page) => Promise<void>,
  ): Promise<LoggedPage>;
  /** Runs `fn` in the driver page, where `chrome.*` is available. */
  run<A extends unknown[], R>(fn: (...args: A) => Promise<R>, ...args: A): Promise<R>;
  /** Closes every page but the driver, removes other windows and tab groups, clears storage. */
  reset(): Promise<void>;
  /**
   * A test that expects TabList to log a console error says so here, naming it. Every other console error, uncaught
   * exception, failed request or foreign request of a page the test opened fails the test (`assertPagesClean`).
   */
  expectConsoleError(pattern: RegExp): void;
  /**
   * A test that makes an image's `src` change while its request is still running says so here: a request for an address
   * that matches may end `net::ERR_ABORTED` (the browser cancels the old request). Any other cancelled or failed request
   * still fails the test.
   */
  expectCancelledRequest(pattern: RegExp): void;
  /**
   * Throws if a page opened by `openPage` since the last `reset` logged an error, an uncaught exception, a failed
   * request, or a request that is neither this extension's own nor `data:` (nothing may leave the browser).
   * A request for which `cancellable(url)` is true may end `net::ERR_ABORTED` (an image whose `src` changed before it
   * loaded); any other failure fails the check. Run after every test by `afterEachTest.ts`.
   */
  assertPagesClean(allowedRequests?: string[], cancellable?: (url: string) => boolean): void;
  /**
   * The same check for the driver page, whose log `assertPagesClean` does not read. The benchmark calls it; the browser
   * tests do not (the driver's console is not part of what they assert).
   */
  assertDriverClean(allowedRequests?: string[], cancellable?: (url: string) => boolean): void;
  close(): Promise<void>;
}

/** The session of the test file that is running (one per file: `startSession` in `beforeAll`, `close` in `afterAll`). */
let active: Session | undefined;

/** The running file's session, for `afterEachTest.ts`. */
export function activeSession(): Session | undefined {
  return active;
}

/**
 * Chrome started by Puppeteer uses `--user-data-dir` under `os.tmpdir()`, removed in `close`. `extensionPath` is the
 * unpacked extension to load: the check build for the browser tests, which never pass it (no environment variable can
 * redirect them to another build); the benchmark passes the builds it compares.
 * https://pptr.dev/api/puppeteer.launchoptions (`userDataDir`)
 */
export async function startSession(
  extensionPath: string = DEFAULT_EXTENSION_PATH,
  options: SessionOptions = {},
): Promise<Session> {
  const profile = await mkdtemp(join(tmpdir(), profilePrefix()));
  const path = resolve(extensionPath);
  let browser: Browser | undefined;
  // Registered before the launch (no process id yet) and again with the id: an interrupt at either moment finds its owner.
  await registerBrowser({ profile, pid: null });
  try {
    // `enableExtensions: true` allows `browser.installExtension()` (the extension is installed at runtime, which
    // gives its id). https://pptr.dev/guides/chrome-extensions
    // `headless: true` is Chrome's new headless mode in Puppeteer 26: https://pptr.dev/guides/headless-modes
    const executablePath = CHROME_MAJOR === undefined ? undefined : await cachedChrome(CHROME_MAJOR);
    browser = await puppeteer.launch({
      headless: true,
      // Only leaves out `--disable-extensions`; the extension is added below, at runtime or with --load-extension.
      enableExtensions: true,
      userDataDir: profile,
      // One Chrome DevTools call that never returns fails after 20 s, naming the call, instead of being cut off without
      // a cause by Jest's 60 s test timeout (Puppeteer's default is 180 s). No call of these tests waits that long.
      // https://pptr.dev/api/puppeteer.connectoptions (`protocolTimeout`)
      protocolTimeout: 20_000,
      defaultViewport: { ...VIEWPORT },
      ...(executablePath ? { executablePath } : {}),
      // Puppeteer 26 already passes the flags that keep pages at full speed without a visible window and that stop
      // sync and the first-run dialogs (`--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding`,
      // `--disable-background-timer-throttling`, `--disable-sync`, `--no-first-run`, `--disable-background-networking`):
      // puppeteer-core/lib/puppeteer/node/ChromeLauncher.js, `defaultArgs`. Only what it does not pass is added here.
      args: [
        ...(LOAD_AT_LAUNCH ? [`--load-extension=${path}`] : []),
        // Kept because the reference screenshots from CI were made with it. Not needed for the viewport (`defaultViewport`
        // sets it): on a Mac a run without the flag matched all nine Mac pictures; on Linux that was not tried. The
        // switch is not in Chrome's documentation: https://www.chromium.org/developers/how-tos/run-chromium-with-flags/
        `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
        ...(options.onlyLoopbackPort === undefined ? [] : onlyLoopbackPort(options.onlyLoopbackPort)),
      ],
    });
    await registerBrowser({ profile, pid: browser.process()?.pid ?? null });
    active = await makeSession(browser, await installExtension(browser, path), profile);
    return active;
  } catch (err) {
    await browser?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true });
    await unregisterBrowser(profile);
    throw err;
  }
}

async function makeSession(browser: Browser, extensionId: string, profile: string): Promise<Session> {
  const extensionUrl = (path: string) => `chrome-extension://${extensionId}/${path}`;
  await mkdir(join(profile, 'fixtures'));
  const [driver] = await browser.pages();
  if (!driver) throw new Error('Chrome opened no first page');
  await slowDown(driver);
  const driverLog = attachLog(driver);
  await driver.goto(extensionUrl('options.html'));

  // Pages this session opened. `browser.pages()` is not used to find them: it attaches to every tab, also the seeded
  // ones, and on Chrome 132 that hung on a discarded tab.
  const opened: LoggedPage[] = [];
  /** Console errors a test says it expects (`expectConsoleError`); cleared by `reset`. */
  let expectedErrors: RegExp[] = [];
  let expectedCancelled: RegExp[] = [];
  const session: Session = {
    browser,
    extensionId,
    driver,
    extensionUrl,
    fixtureDir: join(profile, 'fixtures'),
    async openPage(file = 'newtab.html', holdLoad, beforeLoad) {
      const page = await browser.newPage();
      await slowDown(page);
      const log = attachLog(page);
      opened.push({ page, log });
      if (holdLoad) await holdFromStart(page, holdLoad.path, holdLoad.mode);
      if (beforeLoad) await beforeLoad(page);
      await page.goto(extensionUrl(file));
      if (SHOW_DELAY_MS > 0) {
        // A tab in front of the page. It is created with its URL by the driver: `browser.newPage()` opens `about:blank`
        // first, which TabList's list shows. `reset` closes it with the other tabs.
        // https://developer.chrome.com/docs/extensions/reference/api/tabs#method-create
        await driver.evaluate(async (url) => {
          await chrome.tabs.create({ url, active: true });
        }, extensionUrl('options.html'));
        setTimeout(() => void page.bringToFront().catch(() => undefined), SHOW_DELAY_MS);
      } else {
        await page.bringToFront();
      }
      // A page is used (keys, clicks, frames) only once it is really shown: `bringToFront` returns before the window
      // has made the page visible.
      // https://developer.mozilla.org/en-US/docs/Web/API/Document/visibilityState
      await waitUntil(page, () => document.visibilityState === 'visible');
      if (holdLoad) return { page, log };
      if (file === 'newtab.html') await waitForElement(page, '#tabs-container .data-container');
      // The options page removes `preload` when it has read the settings and wired its controls: only then does a
      // click on a control reach its handler.
      else await waitUntil(page, () => !document.body.classList.contains('preload'));
      return { page, log };
    },
    run: (fn, ...args) => driver.evaluate(fn as (...a: unknown[]) => unknown, ...args) as never,
    expectConsoleError(pattern) {
      expectedErrors.push(pattern);
    },
    expectCancelledRequest(pattern) {
      expectedCancelled.push(pattern);
    },
    assertPagesClean(allowedRequests = [], cancellable = (url) => expectedCancelled.some((p) => p.test(url))) {
      const problems = opened.flatMap(({ page, log }) =>
        pageProblems(log, extensionId, expectedErrors, allowedRequests, cancellable).map((p) => `${page.url()}: ${p}`),
      );
      if (problems.length) throw new Error(`A page logged what a clean page does not:\n${problems.join('\n')}`);
    },
    assertDriverClean(allowedRequests = [], cancellable = () => false) {
      const problems = pageProblems(driverLog, extensionId, expectedErrors, allowedRequests, cancellable);
      if (problems.length)
        throw new Error(`The driver page logged what a clean page does not:\n${problems.join('\n')}`);
    },
    async reset() {
      expectedErrors = [];
      expectedCancelled = [];
      for (const { page } of opened.splice(0)) if (!page.isClosed()) await page.close();
      await driver.evaluate(async () => {
        // The driver's own window is found by id, not by position in `getAll()`. Every other window is removed, and
        // `getAll()` is asked until it lists only the driver's: a window removal and the tabs of a window that was just
        // created or just received a moved tab settle in Chrome after `remove` returns.
        // https://developer.chrome.com/docs/extensions/reference/api/windows#method-remove
        const driverWindow = (await chrome.windows.getCurrent()).id;
        const driverTab = await chrome.tabs.getCurrent();
        const pause = () => new Promise((resolve) => setTimeout(resolve, 50));
        const deadline = Date.now() + 10_000;
        let lastError = '';
        for (;;) {
          const others = (await chrome.windows.getAll()).filter((w) => w.id !== driverWindow);
          if (others.length === 0) break;
          if (Date.now() > deadline) throw new Error(`reset: ${others.length} window(s) did not close`);
          for (const w of others) {
            try {
              await chrome.windows.remove(w.id as number);
            } catch (err) {
              // Closed by Chrome since `getAll()`: the next round finds it gone. Anything else is not tolerated.
              const still = (await chrome.windows.getAll()).some((x) => x.id === w.id);
              if (still) throw err;
            }
          }
          await pause();
        }
        for (;;) {
          const extra = (await chrome.tabs.query({ windowId: driverWindow })).flatMap((t) =>
            t.id !== undefined && t.id !== driverTab?.id ? [t.id] : [],
          );
          if (extra.length === 0) break;
          if (Date.now() > deadline)
            throw new Error(`reset: ${extra.length} tab(s) did not close; last error: ${lastError}`);
          try {
            await chrome.tabs.remove(extra);
          } catch (err) {
            // A tab that closed by itself since the query makes the batch fail with "No tab with id": ask again. A
            // failure that leaves the tabs alive is thrown by the deadline above, with this error.
            lastError = String(err);
          }
          await pause();
        }
        await chrome.storage.sync.clear();
        await chrome.storage.session.clear();
        localStorage.clear();
      });
    },
    async close() {
      active = undefined;
      try {
        await browser.close();
      } finally {
        await rm(profile, { recursive: true, force: true });
        await unregisterBrowser(profile);
      }
    },
  };
  return session;
}

/**
 * Records console errors, uncaught exceptions and every request of a page.
 * https://pptr.dev/api/puppeteer.pageevents
 */
function attachLog(page: Page): PageLog {
  const log: PageLog = { consoleErrors: [], pageErrors: [], requests: [], failedRequests: [] };
  page.on('console', (msg) => {
    if (msg.type() === 'error') log.consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => log.pageErrors.push(String(err)));
  page.on('request', (req) => log.requests.push(req.url()));
  page.on('requestfailed', (req) =>
    log.failedRequests.push({ url: req.url(), reason: req.failure()?.errorText ?? 'unknown' }),
  );
  return log;
}

/** What a page logged that a clean page does not, one sentence each. */
function pageProblems(
  log: PageLog,
  extensionId: string,
  expected: RegExp[],
  allowedRequests: string[],
  cancellable: (url: string) => boolean,
): string[] {
  const own = `chrome-extension://${extensionId}/`;
  return [
    ...log.consoleErrors.filter((m) => !expected.some((e) => e.test(m))).map((m) => `console error: ${m}`),
    ...log.pageErrors.map((m) => `uncaught exception: ${m}`),
    ...log.failedRequests
      .filter((f) => !(f.reason === 'net::ERR_ABORTED' && cancellable(f.url)))
      .map((f) => `failed request: ${f.url} (${f.reason})`),
    ...log.requests
      .filter((u) => !u.startsWith(own) && !u.startsWith('data:') && !allowedRequests.some((a) => u.startsWith(a)))
      .map((u) => `foreign request: ${u}`),
  ];
}
