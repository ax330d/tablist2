/**
 * Reading and waiting on real tab state from the test side, recording which tabs Chrome reloaded, and the one ordering
 * barrier the "nothing happens" tests use (it presses one key, `x`, on a canary tab). Does not create state (see seed.ts).
 */
import type { Page } from 'puppeteer';
import type { Session } from './session';
import { waitUntil } from './wait';

/** CSS selector of the list line of a tab. */
export const rowSelector = (tabId: number): string => `.data-container[data-tab-id="${tabId}"]`;

/** The tab ids of the lines on the page, in page order. */
export function rowIds(page: Page): Promise<number[]> {
  return page.$$eval('.data-container[data-tab-id]', (rows) =>
    rows.map((r) => Number((r as HTMLElement).dataset['tabId'])),
  );
}

/** What a test reads of a tab. https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab */
export interface TabState {
  windowId: number;
  groupId: number;
  pinned: boolean;
  muted: boolean;
  discarded: boolean;
  active: boolean;
  index: number;
}

/** The state of a tab as Chrome has it now, or `null` when the tab no longer exists. */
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

/** Resolves when `test` holds for the tab state (`null` = gone). */
export async function waitForTab(
  s: Session,
  tabId: number,
  test: 'gone' | 'pinned' | 'unpinned' | 'muted' | 'unmuted' | 'discarded',
): Promise<void> {
  await waitUntil(
    s.driver,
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

/** What a seeded tab should look like when nothing was done to it. */
const UNTOUCHED: Pick<TabState, 'pinned' | 'muted' | 'discarded'> = { pinned: false, muted: false, discarded: false };

/**
 * Asserts the outcome of a test for every tab in `ids`: a tab in `gone` no longer exists, a tab in `changed` has
 * exactly those flags changed from `UNTOUCHED`, and every other tab is untouched. Also asserts that the window holds
 * no tab but the ones in `before` minus `gone`, so a tab that was closed too much shows up, the canary included.
 */
export async function expectOutcome(
  s: Session,
  ids: number[],
  before: number[],
  outcome: { gone?: number[]; changed?: Record<number, Partial<typeof UNTOUCHED>> },
): Promise<void> {
  const gone = outcome.gone ?? [];
  for (const id of ids) {
    const state = await tabState(s, id);
    if (gone.includes(id)) expect({ id, state }).toEqual({ id, state: null });
    else expect({ id, state }).toMatchObject({ id, state: { ...UNTOUCHED, ...outcome.changed?.[id] } });
  }
  const now = await windowTabIds(s, await driverWindow(s));
  expect(now.sort()).toEqual(before.filter((id) => !gone.includes(id)).sort());
}

/** Records the tabs Chrome starts loading (a reload is one) until `stop`; see `recordLoads`. */
export interface LoadRecorder {
  /** How many times each tab started loading since the recording began. */
  counts(): Promise<Record<number, number>>;
  /** Removes the listener from the driver page. */
  stop(): Promise<void>;
}

/**
 * Starts counting `tabs.onUpdated` events with `status: 'loading'` in the driver page. Call `stop` when the test ends.
 * https://developer.chrome.com/docs/extensions/reference/api/tabs#event-onUpdated
 */
export async function recordLoads(s: Session): Promise<LoadRecorder> {
  await s.run(async () => {
    const w = window as unknown as {
      loads: Record<number, number>;
      onLoading: Parameters<typeof chrome.tabs.onUpdated.addListener>[0];
    };
    w.loads = {};
    w.onLoading = (tabId, info) => {
      if (info.status === 'loading') w.loads[tabId] = (w.loads[tabId] ?? 0) + 1;
    };
    chrome.tabs.onUpdated.addListener(w.onLoading);
  });
  return {
    counts: () => s.driver.evaluate(() => (window as unknown as { loads: Record<number, number> }).loads),
    stop: () =>
      s.run(async () => {
        const w = window as unknown as { onLoading?: Parameters<typeof chrome.tabs.onUpdated.removeListener>[0] };
        if (w.onLoading) chrome.tabs.onUpdated.removeListener(w.onLoading);
      }),
  };
}
