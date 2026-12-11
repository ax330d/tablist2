/**
 * Makes tab events from the test process, through the DevTools Protocol, so that the page being measured is the only
 * code that runs in its renderer while a stretch is timed: the driver page of the browser tests (an extension page, in
 * the same renderer process as the list) is not used inside a stretch. Does not seed (see seedMany.ts) and does not
 * measure (see scenarios.ts).
 * https://chromedevtools.github.io/devtools-protocol/tot/
 */
import type { Browser, CDPSession } from 'puppeteer';

/** Sessions attached to the tabs that show given addresses, to reload them or run a script in them. */
interface TabSessions {
  sessions: CDPSession[];
  detach(): Promise<void>;
}

/** What the benchmark does to tabs from outside the browser. */
export interface TabDriver {
  /**
   * Attaches to the tab that shows each address (every address must be shown by exactly one tab). Done before a stretch,
   * not inside it. https://pptr.dev/api/puppeteer.target.createcdpsession
   */
  attach(urls: string[]): Promise<TabSessions>;
  /**
   * Reloads every tab of `tabs` at once, by running `location.reload()` in it (https://developer.mozilla.org/en-US/docs/Web/API/Location/reload).
   * The protocol's own `Page.reload` was tried first: in a window just seeded, the first reload of a few tabs did not
   * happen (observed in Chrome 159: 5 and 9 of 100 tabs, in two of three runs; later reloads and `location.reload()` always did).
   */
  reload(tabs: TabSessions): Promise<void>;
  /** Runs `expressions[i]` in tab `i`. https://chromedevtools.github.io/devtools-protocol/tot/Runtime/#method-evaluate */
  evaluate(tabs: TabSessions, expressions: string[]): Promise<void>;
  /**
   * Opens a background tab for each address, all at once, and returns their target ids.
   * https://chromedevtools.github.io/devtools-protocol/tot/Target/#method-createTarget
   */
  create(urls: string[]): Promise<string[]>;
  /** Closes the targets, all at once. https://chromedevtools.github.io/devtools-protocol/tot/Target/#method-closeTarget */
  close(targetIds: string[]): Promise<void>;
  /** Ends the driver's own connection. */
  dispose(): Promise<void>;
}

/** A driver for `browser`, with one protocol session on the browser itself. https://pptr.dev/api/puppeteer.target.createcdpsession */
export async function createTabDriver(browser: Browser): Promise<TabDriver> {
  const root = await browser.target().createCDPSession();
  const driver: TabDriver = {
    async attach(urls) {
      const targets = browser.targets().filter((t) => t.type() === 'page');
      const sessions = await Promise.all(
        urls.map(async (url) => {
          const found = targets.filter((t) => t.url() === url);
          if (found.length !== 1) throw new Error(`attach: ${found.length} tabs show ${url}, expected one`);
          return (found[0] as (typeof targets)[number]).createCDPSession();
        }),
      );
      return { sessions, detach: async () => void (await Promise.all(sessions.map((s) => s.detach()))) };
    },
    async reload(tabs) {
      await driver.evaluate(
        tabs,
        tabs.sessions.map(() => 'location.reload()'),
      );
    },
    async evaluate(tabs, expressions) {
      await Promise.all(
        tabs.sessions.map(async (s, i) => {
          const result = await s.send('Runtime.evaluate', { expression: expressions[i] as string });
          if (result.exceptionDetails) throw new Error(`evaluate: ${result.exceptionDetails.text}`);
        }),
      );
    },
    create: (urls) =>
      Promise.all(
        urls.map(async (url) => (await root.send('Target.createTarget', { url, background: true })).targetId),
      ),
    async close(targetIds) {
      await Promise.all(targetIds.map((targetId) => root.send('Target.closeTarget', { targetId })));
    },
    async dispose() {
      await root.detach();
    },
  };
  return driver;
}
