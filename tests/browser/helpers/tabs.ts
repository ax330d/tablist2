/**
 * Reading and waiting on real tab state from the test side, and the one ordering barrier the "nothing happens" tests
 * use. Does not create state (see seed.ts) and does not press keys (see keys.ts).
 */
import type { Page } from 'puppeteer';
import type { Session } from './session';

/** CSS selector of the list line of a tab. */
export const rowSelector = (tabId: number): string => `.data-container[data-tab-id="${tabId}"]`;

/** The tab ids of the lines on the page, in page order. */
export function rowIds(page: Page): Promise<number[]> {
  return page.$$eval('.data-container[data-tab-id]', (rows) =>
    rows.map((r) => Number((r as HTMLElement).dataset['tabId'])),
  );
}

/** The state of a tab, or `null` when it no longer exists. https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab */
export interface TabState {
  windowId: number;
  groupId: number;
  pinned: boolean;
  muted: boolean;
  discarded: boolean;
  active: boolean;
  index: number;
}

export function tabState(s: Session, tabId: number): Promise<TabState | null> {
  return s.run(async (id) => {
    try {
      const t = await chrome.tabs.get(id);
      return {
        windowId: t.windowId,
        groupId: t.groupId,
        pinned: t.pinned,
        muted: t.mutedInfo?.muted ?? false,
        discarded: t.discarded,
        active: t.active,
        index: t.index,
      };
    } catch {
      return null;
    }
  }, tabId);
}

/** Resolves when `test` holds for the tab state (`null` = gone). Polls inside the driver page, no fixed wait. */
export async function waitForTab(
  s: Session,
  tabId: number,
  test: 'gone' | 'pinned' | 'unpinned' | 'muted' | 'unmuted' | 'discarded',
): Promise<void> {
  await s.driver.waitForFunction(
    async (id: number, what: string) => {
      let t: chrome.tabs.Tab | undefined;
      try {
        t = await chrome.tabs.get(id);
      } catch {
        return what === 'gone';
      }
      switch (what) {
        case 'pinned':
          return t.pinned;
        case 'unpinned':
          return !t.pinned;
        case 'muted':
          return t.mutedInfo?.muted === true;
        case 'unmuted':
          return t.mutedInfo?.muted !== true;
        case 'discarded':
          return t.discarded;
        default:
          return false;
      }
    },
    { polling: 50 },
    tabId,
    test,
  );
}

/**
 * A "nothing happened" assertion needs proof that the page had time to act. The page runs a tab action as a chain of
 * Chrome calls issued in key order, so closing a canary tab with a later key, and seeing it gone, means every earlier
 * action has already reached Chrome. Pass the canary's line selector; the canary must be focusable and not folded.
 */
export async function barrierByClosing(s: Session, page: Page, canaryId: number): Promise<void> {
  await page.focus(rowSelector(canaryId));
  await page.keyboard.press('x');
  await waitForTab(s, canaryId, 'gone');
}

/** Ids of all tabs in a window, in order. */
export function windowTabIds(s: Session, windowId: number): Promise<number[]> {
  return s.run(async (w) => (await chrome.tabs.query({ windowId: w })).map((t) => t.id as number), windowId);
}

/** The window of the driver page (the one the new tab page is opened in). */
export function driverWindow(s: Session): Promise<number> {
  return s.run(async () => (await chrome.windows.getCurrent()).id as number);
}
