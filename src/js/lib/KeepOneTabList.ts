/**
 * The "Keep one TabList" cleanup: closes the extra, inactive new tab pages of a window and keeps the last one.
 * Does not render anything and does not decide when to run (see TabManager); it is given the candidates and the
 * tab to keep.
 *
 * A render's `tabs.query` answer can be old by the time the cleanup acts: a candidate may have navigated away, been
 * activated or moved, and the setting may have been turned off. Each tab is therefore read again, and every
 * condition is checked once more in one synchronous step that ends with the `tabs.remove` call.
 * Chrome has no "remove this tab only if it is still X" call. What remains is the time between that synchronous
 * check and Chrome handling the `remove` (one call to the browser process): a navigation or activation that is
 * decided in that interval is not seen.
 * https://developer.chrome.com/docs/extensions/reference/api/tabs#method-get
 * https://developer.chrome.com/docs/extensions/reference/api/tabs#method-remove
 */
import { logError } from './logging';

const E_TYPE = 'KeepOneTabList';

/** The address of Chrome's new tab page, which TabList replaces (docs/design.md §4). */
export const NEW_TAB_URL = 'chrome://newtab/';

/** Whether a tab is, and is not about to stop being, a new tab page: a pending navigation elsewhere disqualifies it. */
function isPlainNewTab(tab: chrome.tabs.Tab): boolean {
  return tab.url === NEW_TAB_URL && (!tab.pendingUrl || tab.pendingUrl === NEW_TAB_URL);
}

async function readTab(tabId: number): Promise<chrome.tabs.Tab | null> {
  try {
    return await chrome.tabs.get(tabId);
  } catch (err) {
    logError(E_TYPE, `Tab ${tabId} cannot be read; it is left open`, err);
    return null;
  }
}

/**
 * Closes the candidates that are still extra new tab pages. A candidate that cannot be read, has another address or a
 * pending one, is active, is not in the page's window, or whose keeper has itself gone or left the page's window,
 * is left open; so is every candidate once the setting is off. "The page's window" is the window of the snapshot's
 * keeper: the render queries by window, so the snapshot holds only tabs of the page's window.
 * @param candidates - New tab pages of the snapshot to close (not active in it).
 * @param keeper - The new tab page to keep, as the snapshot had it.
 * @param isEnabled - Reads the setting now, not when the render started.
 */
export async function closeExtraTabListTabs(
  candidates: chrome.tabs.Tab[],
  keeper: chrome.tabs.Tab,
  isEnabled: () => boolean,
): Promise<void> {
  const ids = candidates.map((tab) => tab.id).filter((id): id is number => id !== undefined);
  if (keeper.id === undefined || ids.length === 0) return;
  const [keeperNow, ...now] = await Promise.all([keeper.id, ...ids].map(readTab));
  // Synchronous from here to the last `remove` call: nothing else of this page runs in between.
  if (!isEnabled() || !keeperNow || !isPlainNewTab(keeperNow) || keeperNow.windowId !== keeper.windowId) return;
  now.forEach((tab, i) => {
    const id = ids[i] as number;
    if (!tab || !isPlainNewTab(tab) || tab.active || tab.windowId !== keeper.windowId) return;
    chrome.tabs.remove(id).catch((err) => logError(E_TYPE, `Failed to close the extra TabList tab ${id}`, err));
  });
}
