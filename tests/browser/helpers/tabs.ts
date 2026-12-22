/**
 * Reading and waiting on real tab state from the test side, recording which tabs Chrome reloaded, and the one ordering
 * barrier the "nothing happens" tests use (it presses one key, `x`, on a canary tab). Does not create state (see seed.ts).
 */
import type { Page } from 'puppeteer';
import type { Session } from './session';
import { waitUntil } from './wait';
import { waitForFoldWrites } from './events';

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

/**
 * The tab as Chrome has it now, or `null` when it is gone. "Gone" means that a read failed AND a successful
 * `tabs.query({})` of every window does not list the tab. A read that fails for a tab that is still listed (a
 * transient driver error) is not "gone": it is thrown, as is a failing enumeration, so a broken read can never
 * pass for a closed tab. Runs in the page that evaluates it (it uses nothing from outside).
 * https://developer.chrome.com/docs/extensions/reference/api/tabs#method-query
 */
async function readTabOrNull(id: number): Promise<chrome.tabs.Tab | null> {
  try {
    return await chrome.tabs.get(id);
  } catch (err) {
    const listed = (await chrome.tabs.query({})).some((t) => t.id === id);
    if (listed) throw err;
    return null;
  }
}

/** The state of a tab as Chrome has it now, or `null` when the tab no longer exists (see `readTabOrNull`). */
export function tabState(s: Session, tabId: number): Promise<TabState | null> {
  return s.run(
    async (read: string, id: number) => {
      const t = await (new Function(`return (${read})`)() as typeof readTabOrNull)(id);
      return t
        ? {
            windowId: t.windowId,
            groupId: t.groupId,
            pinned: t.pinned,
            muted: t.mutedInfo?.muted ?? false,
            discarded: t.discarded,
            active: t.active,
            index: t.index,
          }
        : null;
    },
    readTabOrNull.toString(),
    tabId,
  );
}

/**
 * Resolves when `test` holds for the tab state (`null` = gone). "Gone" needs a successful enumeration of the tabs
 * without the id (see `readTabOrNull`); an unexpected error from Chrome fails the wait instead of being counted.
 */
export async function waitForTab(
  s: Session,
  tabId: number,
  test: 'gone' | 'pinned' | 'unpinned' | 'muted' | 'unmuted' | 'discarded',
): Promise<void> {
  await waitUntil(
    s.driver,
    async (read: string, id: number, what: string) => {
      const t = await (new Function(`return (${read})`)() as typeof readTabOrNull)(id);
      if (t === null) return what === 'gone';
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
    readTabOrNull.toString(),
    tabId,
    test,
  );
}

/** One call that a page made to a `chrome.*` method: the method and its first argument (a tab id or a list of them). */
export interface RecordedCall {
  path: string;
  firstArg: unknown;
}

/**
 * Records the calls the page makes to the given `chrome.*` methods (`'tabs.remove'`, `'tabs.update'`, ...), from the
 * moment of the call, before Chrome answers. A "nothing happened" test asserts that the forbidden call was never
 * dispatched, which a canary tab cannot prove: an action whose earlier reads are held (or slow) is dispatched after the
 * canary has closed (M4 release review, finding 13). Wait for the operation under test, then read the calls.
 * @returns A function that reads the calls made so far.
 */
export async function recordCalls(page: Page, paths: string[]): Promise<() => Promise<RecordedCall[]>> {
  await page.evaluate((list: string[]) => {
    const w = window as unknown as { recordedCalls?: RecordedCall[] };
    w.recordedCalls = [];
    for (const path of list) {
      const parts = path.split('.');
      const method = parts.pop() as string;
      const api = parts.reduce((o: any, k) => o[k], chrome as any);
      const real = api[method].bind(api);
      api[method] = (...args: unknown[]) => {
        w.recordedCalls!.push({ path, firstArg: args[0] });
        return real(...args);
      };
    }
  }, paths);
  return () => page.evaluate(() => (window as unknown as { recordedCalls: RecordedCall[] }).recordedCalls);
}

/** The calls that change tabs or groups; a page that does nothing makes none of them. */
export const CHROME_WRITES = ['tabs.move', 'tabs.group', 'tabs.ungroup', 'tabGroups.move', 'tabGroups.update'];

/** The calls that only read the strip or the stored settings; "no Chrome call at all" (design §5) includes them. */
export const CHROME_READS = [
  'tabs.query',
  'tabs.get',
  'windows.getCurrent',
  'windows.getAll',
  'tabGroups.query',
  'tabGroups.get',
  'storage.session.get',
  'storage.local.get',
  'storage.sync.get',
];

/**
 * The calls that change the stored settings or the fold map; "no Chrome call at all" (design §5) includes them too.
 * Only these methods are watched: `set`, `remove` and `clear` of the three storage areas (`storage.StorageArea`).
 * https://developer.chrome.com/docs/extensions/reference/api/storage#type-StorageArea
 */
export const CHROME_STORAGE_WRITES = [
  'storage.session.set',
  'storage.session.remove',
  'storage.local.set',
  'storage.local.remove',
  'storage.sync.set',
  'storage.sync.remove',
  'storage.session.clear',
  'storage.local.clear',
  'storage.sync.clear',
];

/**
 * The other methods that the code under `src/js` calls and that change tabs or windows: the calls of `TabActions`,
 * `KeepOneTabList`, `TabManager` and `WindowMover`.
 */
const CHROME_OTHER_WRITES = ['tabs.update', 'tabs.remove', 'tabs.reload', 'tabs.discard', 'windows.create'];

/**
 * Every Chrome write that the code under `src/js` calls: `CHROME_WRITES`, `CHROME_OTHER_WRITES` and
 * `CHROME_STORAGE_WRITES`. Made on 2026-12-22 by listing every `chrome.<api>.<method>` in `src/js` (a call chain
 * split over two lines included) and keeping those that write: no method is passed as a value and no storage area is
 * picked by a variable. A method the code adds later is not in it until someone adds it here.
 */
export const EVERY_CHROME_WRITE = [...CHROME_WRITES, ...CHROME_OTHER_WRITES, ...CHROME_STORAGE_WRITES];

/** The calls of `list` that change tabs or groups. */
export const writesOf = (list: RecordedCall[]): RecordedCall[] => list.filter((c) => CHROME_WRITES.includes(c.path));

/**
 * Presses `Enter` in a keyboard drag that has no marker in the list and asserts the page made no Chrome call at all, reads
 * and storage writes included: the drag is live and the marker absent just before the key, the drag is over and
 * the focus is on the source's row (or, with `headerOfGroup`, on the header of the folded group the source is in) after
 * it and is not there before it (the caller moved it away), the next `d` drags the source's row (or that group), and
 * the calls recorded since the key are empty. The key comes only after the fold
 * map writes that the step before it set off (a group's removal) have finished, so none of them is counted as the key's.
 * That check comes before the canary, whose own close can make a read. Then the canary is closed (`barrierByClosing`)
 * and the page must have removed its row, so the page has finished.
 * `calls` is a recorder over `CHROME_READS`, `CHROME_WRITES` and `CHROME_STORAGE_WRITES`, started before the marker left.
 */
export async function enterWithNoMarker(
  s: Session,
  page: Page,
  calls: () => Promise<RecordedCall[]>,
  sourceId: number,
  canaryId: number,
  headerOfGroup?: number,
): Promise<void> {
  // The element that must have the focus after the key: the source's row, or its folded group's header.
  const focusIsTarget = (): Promise<boolean> =>
    page.evaluate(
      (id, group) =>
        document.activeElement ===
        (group === undefined
          ? document.querySelector(`.data-container[data-tab-id="${id}"]`)
          : document.querySelector(`[data-group-id="${group}"] .tab-group-header`)),
      sourceId,
      headerOfGroup,
    );
  expect(await page.evaluate(() => !!document.querySelector('.dragging'))).toBe(true);
  expect(await page.evaluate(() => !!document.querySelector('.drop-placeholder'))).toBe(false);
  expect(await focusIsTarget()).toBe(false);
  await waitForFoldWrites(page);
  const mark = (await calls()).length;
  await page.keyboard.press('Enter');
  await waitUntil(page, () => !document.querySelector('.dragging'));
  expect(await focusIsTarget()).toBe(true);
  expect((await calls()).slice(mark)).toEqual([]);
  // The next `d` drags the source (or its group), not the row the focus was left on.
  await page.keyboard.press('d');
  await waitUntil(
    page,
    (id, group) =>
      group === undefined
        ? document.querySelector('.dragging')?.getAttribute('data-tab-id') === String(id)
        : document.querySelector('.dragging-group')?.getAttribute('data-group-id') === String(group),
    sourceId,
    headerOfGroup,
  );
  await page.keyboard.press('Escape');
  await waitUntil(page, () => !document.querySelector('.dragging, .dragging-group'));
  await barrierByClosing(s, page, canaryId);
  await waitUntil(page, (id) => !document.querySelector(`.data-container[data-tab-id="${id}"]`), canaryId);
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
