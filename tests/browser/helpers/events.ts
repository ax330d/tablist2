/**
 * Makes the page's list lag Chrome the way the real world does, so a drop is made against a list that no longer shows the
 * strip, and tells when the page has handled a tab event. The page's event handlers each ask `windows.getCurrent` first
 * (`TabEventHandlers`); holding those answers keeps every event of a change away from the list until the test lets it go.
 * Does not hold the calls of a drop (see hold.ts) and does not create tabs (see seed.ts).
 */
import type { Page } from 'puppeteer';
import { waitUntil } from './wait';

/** What the page keeps of the frozen events and of the watched ones. */
interface EventWatch {
  frozen?: { held: number; restore: () => void; release: () => void };
  membership?: number[];
  started: number;
  answered: number;
}
type WatchedWindow = Window & { __events?: EventWatch };

/**
 * From now on every `windows.getCurrent` the page makes (they are the first step of each tab and group event handler) is
 * answered by Chrome and then held. `waitForFrozenEvent` puts the real call back, so the drop that follows reads live.
 */
export async function freezeEvents(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as WatchedWindow;
    const real = chrome.windows.getCurrent.bind(chrome.windows);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const frozen = { held: 0, release, restore: () => void ((chrome.windows as any).getCurrent = real) };
    w.__events = { ...w.__events, frozen, started: 0, answered: 0 };
    (chrome.windows as any).getCurrent = async (...args: unknown[]) => {
      const value = await (real as (...a: unknown[]) => Promise<chrome.windows.Window>)(...args);
      frozen.held++;
      await gate;
      return value;
    };
  });
}

/** Resolves when an event handler of the page is held, and puts the real `windows.getCurrent` back for the drop. */
export async function waitForFrozenEvent(page: Page): Promise<void> {
  await waitUntil(page, () => ((window as WatchedWindow).__events?.frozen?.held ?? 0) > 0);
  await page.evaluate(() => (window as WatchedWindow).__events!.frozen!.restore());
}

/** Lets the held event handlers go on (and puts the real call back if `waitForFrozenEvent` has not). */
export async function unfreezeEvents(page: Page): Promise<void> {
  await page.evaluate(() => {
    const frozen = (window as WatchedWindow).__events?.frozen;
    frozen?.restore();
    frozen?.release();
  });
}

/**
 * Starts watching how far the page's event handlers have got: every group membership change (`tabs.onUpdated` with a
 * `groupId`) is noted, and the calls of `windows.getCurrent` are counted when they start and when they are answered. After
 * the answer of a handler's `windows.getCurrent` the handler has only microtasks left (no call to Chrome, no timer), so
 * when every call that started has been answered, every handler that started has finished.
 */
export async function watchEventHandlers(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as WatchedWindow;
    const watch: EventWatch = { ...w.__events, membership: [], started: 0, answered: 0 };
    w.__events = watch;
    const real = chrome.windows.getCurrent.bind(chrome.windows);
    (chrome.windows as any).getCurrent = (...args: unknown[]) => {
      watch.started++;
      return (real as (...a: unknown[]) => Promise<chrome.windows.Window>)(...args).finally(() => watch.answered++);
    };
    chrome.tabs.onUpdated.addListener((tabId, info) => {
      if ('groupId' in info) watch.membership!.push(tabId);
    });
  });
}

/** Resolves when the page has been told that `tabId` changed group and every handler it started has finished. */
export async function waitForMembershipHandled(page: Page, tabId: number): Promise<void> {
  await waitUntil(
    page,
    (id) => {
      const watch = (window as WatchedWindow).__events!;
      return watch.membership!.includes(id) && watch.started === watch.answered;
    },
    tabId,
  );
}

/** What `watchGroupRemoval` keeps: the `tabGroups.onRemoved` events seen and the `tabs.query` calls started. */
interface RemovalWatch {
  removed: number;
  queries: number;
}
type RemovalWindow = Window & { __events?: EventWatch; __removal?: RemovalWatch };

/**
 * Starts counting `tabGroups.onRemoved` events and `tabs.query` calls (a render reads the whole window with it). Call it
 * after `watchEventHandlers`: the page's own listener was added earlier, so when the count here has risen the page's handler
 * has started and its `windows.getCurrent` is counted.
 */
export async function watchGroupRemoval(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as RemovalWindow;
    const watch: RemovalWatch = { removed: 0, queries: 0 };
    w.__removal = watch;
    const real = chrome.tabs.query.bind(chrome.tabs);
    (chrome.tabs as any).query = (...args: unknown[]) => {
      watch.queries++;
      return (real as (...a: unknown[]) => Promise<chrome.tabs.Tab[]>)(...args);
    };
    chrome.tabGroups.onRemoved.addListener(() => watch.removed++);
  });
}

/** Resolves when a group removal has reached the page and every event handler it started has finished (`watchEventHandlers`). */
export async function waitForGroupRemovalHandled(page: Page): Promise<void> {
  await waitUntil(page, () => {
    const w = window as RemovalWindow;
    return w.__removal!.removed > 0 && w.__events!.started === w.__events!.answered;
  });
}

/**
 * How many event handlers or renders started (`windows.getCurrent` calls) and how many `tabs.query` calls were made while a
 * 100 ms timer, set now, ran. The page's own redraw after an event is a 100 ms debounce timer set by the handler, which has
 * finished: HTML runs timers of the same or a shorter delay in the order they were set (the timer initialisation steps,
 * https://html.spec.whatwg.org/multipage/timers-and-user-prompts.html#timer-initialisation-steps), so a redraw that was on
 * its way has started (its `windows.getCurrent` is the first call of `renderTabs`) before this timer ends.
 */
export function startsWithin100ms(page: Page): Promise<{ started: number; queries: number }> {
  return page.evaluate(async () => {
    const w = window as RemovalWindow;
    const before = { started: w.__events!.started, queries: w.__removal!.queries };
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { started: w.__events!.started - before.started, queries: w.__removal!.queries - before.queries };
  });
}

/**
 * Resolves when no save of a fold state (`GroupManager.persistFold`) is held or waiting. The page makes each save, a read
 * and then a write of `storage.session`, inside an exclusive Web Lock of that name, so when the lock is neither held nor
 * requested every save that was started has finished. A save is started synchronously by the event handler, so call it
 * after the handlers have finished (`waitForGroupRemovalHandled`) or after the row went from the list.
 * https://developer.mozilla.org/en-US/docs/Web/API/LockManager/query
 */
export async function waitForFoldWrites(page: Page): Promise<void> {
  await waitUntil(page, async () => {
    const { held, pending } = await navigator.locks.query();
    return ![...(held ?? []), ...(pending ?? [])].some((l) => l.name === 'tablist-group-states');
  });
}
