/**
 * The one way the tests wait for something in a page: the test process asks the page, over and over, until the answer
 * is truthy or the time is up. Puppeteer's waits ask from inside the page and, in these cases, with
 * `requestAnimationFrame`, and a page that is not shown (another tab in front, a window that is slow to show it) gets
 * no animation frames and slow timers, so such a wait does not end there:
 * - `waitForFunction` polls with `raf` unless told otherwise (puppeteer-core 26.0.0 `api/Realm.js:45`;
 *   https://pptr.dev/api/puppeteer.waitforfunctionoptions);
 * - `waitForSelector` polls with a `MutationObserver` for a plain CSS selector, but with `raf` for a selector with a
 *   pseudo-class or an `aria/` part, and for `visible` or `hidden` (`common/GetQueryHandler.js:38-67`,
 *   `common/QueryHandler.js:171`);
 * - a locator (`page.locator(...)`) waits for two animation frames before it acts (`api/locators/locators.js:236-250`);
 * - `ElementHandle.click` and `hover` (so `page.click` and `page.hover`) first check `isIntersectingViewport`, which waits
 *   for an `IntersectionObserver` callback (`api/ElementHandle.js:1454`) that a page without frames delivers late; that
 *   is safe only because `openPage` waits for the page to be visible.
 * A question asked from outside ends when the condition holds, whichever tab is in front. ESLint forbids
 * `waitForFunction`, `waitForSelector` and `locator` in every browser test file but this one, so a new wait cannot
 * forget this. https://developer.chrome.com/blog/timer-throttling-in-chrome-88 (timers of hidden pages)
 * Does not know any TabList selector or state.
 */
import { isDeepStrictEqual } from 'node:util';
import type { Page } from 'puppeteer';

/** Pause between two questions. It paces the polling; it is not a wait for anything to happen. */
export const POLLING_MS = 15;
/** A condition that has not come true after this long is a failure. */
export const TIMEOUT_MS = 30_000;

/** The page navigated while the question was asked: ask again. */
const isNavigation = (err: unknown): boolean =>
  /Execution context was destroyed|Cannot find context with specified id|Inspected target navigated/.test(String(err));

/** Resolves when `fn(...args)`, run in the page (it may be async), returns something truthy. */
export function waitUntil<A extends unknown[]>(page: Page, fn: (...args: A) => unknown, ...args: A): Promise<void> {
  return waitUntilWithin(page, TIMEOUT_MS, fn, ...args);
}

/** `waitUntil` with its own deadline: for a wait whose failure a test itself provokes, and must not wait `TIMEOUT_MS` for. */
export async function waitUntilWithin<A extends unknown[]>(
  page: Page,
  timeoutMs: number,
  fn: (...args: A) => unknown,
  ...args: A
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await page.evaluate(fn as (...a: unknown[]) => unknown, ...args)) return;
    } catch (err) {
      if (!isNavigation(err)) throw err;
    }
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for: ${fn.toString()}`);
    await new Promise((resolve) => setTimeout(resolve, POLLING_MS));
  }
}

/**
 * Resolves when `read()` returns a value deeply equal to `expected`. After the time is up it fails with the expected and
 * the last value read, which a bare "timed out" would not tell. For results that Chrome reaches a moment after the
 * action (an order of tabs after a drop).
 */
export async function waitForValue<T>(read: () => Promise<T>, expected: T): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    const actual = await read();
    if (isDeepStrictEqual(actual, expected)) return;
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out after ${TIMEOUT_MS} ms.\nExpected: ${JSON.stringify(expected)}\nLast seen: ${JSON.stringify(actual)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, POLLING_MS));
  }
}

/** Resolves when an element matching `selector` is in the document. */
export function waitForElement(page: Page, selector: string): Promise<void> {
  return waitUntil(page, (s: string) => document.querySelector(s) !== null, selector);
}

/** Resolves when an element matching `selector` takes space in the layout (is not `display: none`). */
export function waitForRendered(page: Page, selector: string): Promise<void> {
  return waitUntil(page, (s: string) => (document.querySelector(s)?.getClientRects().length ?? 0) > 0, selector);
}
