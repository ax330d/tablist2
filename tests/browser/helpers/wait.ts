/**
 * The one way the tests wait for something in a page: the test process asks the page, over and over, until the answer
 * is truthy or the time is up. Puppeteer's `waitForFunction` and `waitForSelector` ask from inside the page, with
 * `requestAnimationFrame` by default, and a page that is not shown (another tab in front, a window that is slow to
 * show it) gets no animation frames and slow timers, so such a wait does not end there. A question asked from outside
 * ends when the condition holds, whichever tab is in front. ESLint forbids `waitForFunction` and `waitForSelector` in
 * the test files, so a new wait cannot forget this.
 * https://pptr.dev/api/puppeteer.waitforfunctionoptions (`polling: 'raf'` is the default)
 * https://developer.chrome.com/blog/timer-throttling-in-chrome-88 (timers of hidden pages)
 * Does not know any TabList selector or state.
 */
import type { Page } from 'puppeteer';

/** Pause between two questions. It paces the polling; it is not a wait for anything to happen. */
const POLLING_MS = 50;
/** A condition that has not come true after this long is a failure. */
const TIMEOUT_MS = 30_000;

/** The page navigated while the question was asked: ask again. */
const isNavigation = (err: unknown): boolean =>
  /Execution context was destroyed|Cannot find context with specified id|Inspected target navigated/.test(String(err));

/** Resolves when `fn(...args)`, run in the page (it may be async), returns something truthy. */
export async function waitUntil<A extends unknown[]>(
  page: Page,
  fn: (...args: A) => unknown,
  ...args: A
): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    try {
      if (await page.evaluate(fn as (...a: unknown[]) => unknown, ...args)) return;
    } catch (err) {
      if (!isNavigation(err)) throw err;
    }
    if (Date.now() > deadline) throw new Error(`Timed out after ${TIMEOUT_MS} ms waiting for: ${fn.toString()}`);
    await new Promise((resolve) => setTimeout(resolve, POLLING_MS));
  }
}

/** Resolves when an element matching `selector` is in the document. */
export function waitForElement(page: Page, selector: string): Promise<void> {
  return waitUntil(page, (s: string) => document.querySelector(s) !== null, selector);
}

/** Resolves when no element matches `selector`. */
export function waitForGone(page: Page, selector: string): Promise<void> {
  return waitUntil(page, (s: string) => document.querySelector(s) === null, selector);
}

/** Resolves when an element matching `selector` takes space in the layout (is not `display: none`). */
export function waitForRendered(page: Page, selector: string): Promise<void> {
  return waitUntil(page, (s: string) => (document.querySelector(s)?.getClientRects().length ?? 0) > 0, selector);
}
