/**
 * One real Chrome per test file: launch, install the built extension, seed tabs/groups/windows through the real
 * `chrome.*` APIs, open TabList pages with their console/request log, reset between tests, tear down.
 * Does not know what any test expects (see the test files) and fakes no Chrome API.
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { holdFromStart, type HoldMode } from './hold';
import { waitForElement, waitUntil } from './wait';
import puppeteer, { type Browser, type Page } from 'puppeteer';

/** The extension as `npm run check:build` writes it. Never `dist/` or `dist_dev/`. */
const EXTENSION_PATH = resolve(import.meta.dirname, '../../../check-build/dist');

/**
 * `TABLIST_CHROME_MAJOR=132` runs on that Chrome for Testing (installed by `npm run browsers:132` into the repository's
 * .cache/puppeteer) and loads the extension with `--load-extension` at start instead of `browser.installExtension`,
 * which needs the CDP method `Extensions.loadUnpacked`: Chrome 132, the minimum version, answers "Method not available".
 * Puppeteer's own launch-time list (`enableExtensions: [path]`) installs through the same CDP method, so the Chrome flag is used.
 * https://developer.chrome.com/docs/extensions/how-to/test/end-to-end-testing (`--load-extension`)
 */
export const CHROME_MAJOR = process.env['TABLIST_CHROME_MAJOR'];
const LOAD_AT_LAUNCH = CHROME_MAJOR !== undefined;

/** The executable of the Chrome for Testing `major` in the repository's browser cache (see .puppeteerrc.cjs). */
async function cachedChrome(major: string): Promise<string> {
  const cache = join(import.meta.dirname, '../../../.cache/puppeteer/chrome');
  const dir = (await readdir(cache)).find((d) => d.includes(`-${major}.`));
  if (!dir) throw new Error(`Chrome ${major} is not installed: run npm run browsers:132`);
  const build = join(cache, dir);
  if (process.platform === 'linux') return join(build, 'chrome-linux64', 'chrome');
  const [folder] = (await readdir(build)).filter((d) => d.startsWith('chrome-mac'));
  return join(build, folder as string, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
}

/**
 * The id of an unpacked extension is derived from its absolute path: the first 16 bytes of the SHA-256 of the path,
 * each hex digit written as a letter `a`-`p`. Used where Chrome does not report the id (a launch-time load).
 * https://developer.chrome.com/docs/extensions/reference/manifest/key (an unpacked extension without a `key`)
 */
export function extensionIdFromPath(path: string): string {
  return [...createHash('sha256').update(path).digest('hex').slice(0, 32)]
    .map((digit) => String.fromCharCode('a'.charCodeAt(0) + parseInt(digit, 16)))
    .join('');
}

/**
 * `TABLIST_SLOW=6` slows the CPU of every page 6 times, to show the races a slower machine (a CI runner) has and a
 * fast one hides. https://chromedevtools.github.io/devtools-protocol/tot/Emulation/#method-setCPUThrottlingRate
 */
const SLOW_RATE = Number(process.env['TABLIST_SLOW'] ?? 1);

async function slowDown(page: Page): Promise<void> {
  if (SLOW_RATE <= 1) return;
  await (await page.createCDPSession()).send('Emulation.setCPUThrottlingRate', { rate: SLOW_RATE });
}

/**
 * `TABLIST_SHOW_DELAY=300` opens every page behind another one and brings it to the front only after 300 ms, as a
 * window that is slow to show a new tab does (it happened on a CI runner). Such a page gets no animation frames and
 * is not visible yet.
 */
const SHOW_DELAY_MS = Number(process.env['TABLIST_SHOW_DELAY'] ?? 0);

async function installExtension(browser: Browser): Promise<string> {
  if (LOAD_AT_LAUNCH) return extensionIdFromPath(await realpath(EXTENSION_PATH));
  return (await browser.installExtension(EXTENSION_PATH)).id;
}

/** Fixed window and device scale: the screenshots and the layout do not depend on the machine. */
export const VIEWPORT = { width: 1280, height: 900, deviceScaleFactor: 1 } as const;

/** What a page said and asked for since it was opened. */
export interface PageLog {
  consoleErrors: string[];
  pageErrors: string[];
  requests: string[];
  /** Requests that failed (blocked, not found). */
  failedRequests: string[];
}

/** A TabList page together with its log. */
export interface LoggedPage {
  page: Page;
  log: PageLog;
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
   * releases the hold and waits for readiness itself.
   */
  openPage(file?: string, holdLoad?: { path: string; mode: HoldMode }): Promise<LoggedPage>;
  /** Runs `fn` in the driver page, where `chrome.*` is available. */
  run<A extends unknown[], R>(fn: (...args: A) => Promise<R>, ...args: A): Promise<R>;
  /** Closes every page but the driver, removes other windows and tab groups, clears storage. */
  reset(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Chrome started by Puppeteer uses `--user-data-dir` under `os.tmpdir()`, removed in `close`.
 * https://pptr.dev/api/puppeteer.launchoptions (`userDataDir`)
 */
export async function startSession(): Promise<Session> {
  const profile = await mkdtemp(join(tmpdir(), 'tablist-browser-test-'));
  let browser: Browser | undefined;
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
      defaultViewport: { ...VIEWPORT },
      ...(executablePath ? { executablePath } : {}),
      args: [
        ...(LOAD_AT_LAUNCH ? [`--load-extension=${EXTENSION_PATH}`] : []),
        // Pages must run at full speed without a visible window.
        // https://peter.sh/experiments/chromium-command-line-switches/
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--disable-background-timer-throttling',
        '--disable-sync',
        '--disable-component-update',
        '--no-default-browser-check',
        '--no-first-run',
        `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
      ],
    });
    return await makeSession(browser, await installExtension(browser), profile);
  } catch (err) {
    await browser?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true });
    throw err;
  }
}

async function makeSession(browser: Browser, extensionId: string, profile: string): Promise<Session> {
  const extensionUrl = (path: string) => `chrome-extension://${extensionId}/${path}`;
  await mkdir(join(profile, 'fixtures'));
  const [driver] = await browser.pages();
  if (!driver) throw new Error('Chrome opened no first page');
  await slowDown(driver);
  await driver.goto(extensionUrl('options.html'));

  // Pages this session opened. `browser.pages()` is not used to find them: it attaches to every tab, also the seeded
  // ones, and on Chrome 132 that hung on a discarded tab.
  const opened: Page[] = [];
  const session: Session = {
    browser,
    extensionId,
    driver,
    extensionUrl,
    fixtureDir: join(profile, 'fixtures'),
    async openPage(file = 'newtab.html', holdLoad) {
      const page = await browser.newPage();
      opened.push(page);
      await slowDown(page);
      const log = attachLog(page);
      if (holdLoad) await holdFromStart(page, holdLoad.path, holdLoad.mode);
      await page.goto(extensionUrl(file));
      if (SHOW_DELAY_MS > 0) {
        const cover = await browser.newPage();
        opened.push(cover);
        await cover.goto(extensionUrl('options.html')); // not about:blank: TabList logs an error for it (bug B1)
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
    async reset() {
      for (const page of opened.splice(0)) if (!page.isClosed()) await page.close();
      await driver.evaluate(async () => {
        const [first, ...others] = await chrome.windows.getAll();
        for (const w of others) if (w.id !== undefined) await chrome.windows.remove(w.id);
        const here = (await chrome.windows.getCurrent()).id ?? first?.id;
        const tabs = await chrome.tabs.query({});
        const driverTab = await chrome.tabs.getCurrent();
        const extra = tabs.flatMap((t) => (t.id !== undefined && t.id !== driverTab?.id ? [t.id] : []));
        if (extra.length) await chrome.tabs.remove(extra);
        await chrome.storage.sync.clear();
        await chrome.storage.session.clear();
        localStorage.clear();
        return here;
      });
    },
    async close() {
      try {
        await browser.close();
      } finally {
        await rm(profile, { recursive: true, force: true });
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
  page.on('requestfailed', (req) => log.failedRequests.push(req.url()));
  return log;
}
