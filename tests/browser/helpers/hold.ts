/**
 * Holds one Chrome API call of a page so a test can change the browser while the page waits, which is how the races
 * of the real world (a tab moves while the list renders, two pages fold at once) are made repeatable. The page code
 * is not changed: the `chrome.*` function is replaced in that page, once, and puts itself back on the first call.
 * Does not create tabs (see seed.ts).
 */
import type { Page } from 'puppeteer';
import { waitUntil } from './wait';

/** Where in the call the page is held: before Chrome is asked, or after Chrome answered (the answer is then stale). */
export type HoldMode = 'before' | 'after';

interface Gate {
  reached: boolean;
  release: () => void;
}

/**
 * Replaces `chrome.<path>` in the page it runs in by a gated version for its next call. Runs in the page (as the
 * argument of `evaluate` or `evaluateOnNewDocument`), so it uses nothing from outside.
 */
function installGate(path: string, mode: HoldMode): void {
  const parts = path.split('.');
  const method = parts.pop() as string;
  const api = parts.reduce((o: any, k) => o[k], chrome as any);
  const base = api[method].bind(api);
  let release!: () => void;
  const opened = new Promise<void>((resolve) => (release = resolve));
  const gate: Gate = { reached: false, release };
  (window as any).__gate = gate;
  api[method] = async (...args: unknown[]) => {
    api[method] = base; // one call only
    gate.reached = true;
    if (mode === 'before') await opened;
    const result = await base(...args);
    if (mode === 'after') await opened;
    return result;
  };
}

/** Installs the hold for the next call of `chrome.<namespace>.<method>`, or `chrome.storage.session.get` ("storage.session"). */
export async function holdNextCall(page: Page, path: string, mode: HoldMode): Promise<void> {
  await page.evaluate(installGate, path, mode);
}

/**
 * Installs the hold in every document `page` loads from now on, before any script of the page runs, so the page's own
 * first call of `chrome.<path>` is the held one (the page code cannot be ahead of the hold, which `holdNextCall` cannot
 * promise). https://pptr.dev/api/puppeteer.page.evaluateonnewdocument
 */
export async function holdFromStart(page: Page, path: string, mode: HoldMode): Promise<void> {
  await page.evaluateOnNewDocument(installGate, path, mode);
}

/** Resolves when the page has made the held call. */
export async function waitHeld(page: Page): Promise<void> {
  await waitUntil(page, () => (window as any).__gate?.reached === true);
}

/** Lets the held call go on. */
export async function releaseHold(page: Page): Promise<void> {
  await page.evaluate(() => (window as any).__gate.release());
}
