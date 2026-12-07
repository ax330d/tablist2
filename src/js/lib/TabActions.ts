/**
 * Wires what the user can do with a tab from the list: the action buttons and keyboard shortcuts (close, discard,
 * reload, pin, mute) of a tab line, and switching to a tab by its favicon.
 * Keys: `x` close, `m` discard, `r` reload, `p` pin, `a` mute, each only through `shortcutKey` (no Ctrl/Meta/Alt, no
 * key repeat, not while typing, not during a drag); `Enter` on an action button runs that button's action only.
 * Does not render tab lines (see TabManager) and does not handle arrow-key navigation (see TabKeyboardNavigation).
 */
import { logError, logInfo } from './logging';
import { isDragActive, isModalOpen, isPlainEnter, shortcutKey } from './shortcuts';

const E_TYPE = 'TabActions';

/**
 * The Chrome tab id stored on a tab line.
 * @param tabLine - A `.data-container` element.
 * @returns The id, or -1 if the line has none.
 */
function getTabId(tabLine: HTMLElement): number {
  const tabId = tabLine.dataset['tabId'];
  return tabId ? parseInt(tabId, 10) : -1;
}

type ActionName = 'pin' | 'mute' | 'discard' | 'close' | 'reload';

/** The shortcut letter of each action (docs/design.md §5). */
const ACTION_KEYS: Record<string, ActionName> = { x: 'close', m: 'discard', r: 'reload', p: 'pin', a: 'mute' };

/** Time the line plays its `disintegrate` animation before the tab is closed. */
const CLOSE_DELAY_MS = 400;

/**
 * Asks Chrome whether the tab of a line still exists and is in this page's window, right before an action acts on it.
 * A line can outlive its tab or show a tab that went to another window (a render's snapshot that was overtaken by an
 * event), and acting on it would close, discard, reload, pin or mute a tab the user cannot see here. When the tab is gone
 * or elsewhere, the line is removed (`onGone`) and nothing is done; when Chrome cannot tell, nothing is done either.
 * A tab that could not be read may still exist, so one render is requested (`requestRender`) to bring its line back.
 * https://developer.chrome.com/docs/extensions/reference/api/tabs#method-get
 * https://developer.chrome.com/docs/extensions/reference/api/windows#method-getCurrent
 * @returns The tab as Chrome has it now, or `null` when the action must not run.
 */
async function confirmTabHere(
  tabId: number,
  onGone: (tabId: number) => void,
  requestRender: () => void,
): Promise<chrome.tabs.Tab | null> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch (err) {
    // The message text is not relied on: a tab that cannot be read is treated as gone.
    logError(E_TYPE, `Tab ${tabId} cannot be read, removing its line`, err);
    onGone(tabId);
    requestRender();
    return null;
  }
  let windowId: number | undefined;
  try {
    windowId = (await chrome.windows.getCurrent()).id;
  } catch (err) {
    logError(E_TYPE, `Cannot tell which window this page is in; leaving tab ${tabId} alone`, err);
    return null;
  }
  if (tab.windowId !== windowId) {
    logInfo(E_TYPE, `Tab ${tabId} is in another window now, removing its line`);
    onGone(tabId);
    return null;
  }
  return tab;
}

/**
 * Closes the tab of a line and reports it gone (`onGone`) once Chrome closed it, or once Chrome says the tab is already gone.
 * If the close fails and the tab still exists, the line is restored and the error is logged.
 * https://developer.chrome.com/docs/extensions/reference/api/tabs#method-remove
 */
async function closeTab(
  tabLine: HTMLElement,
  tabId: number,
  onGone: (tabId: number) => void,
  requestRender: () => void,
): Promise<void> {
  // The line played its animation for 400 ms: the tab may have moved to another window meanwhile.
  if (!(await confirmTabHere(tabId, onGone, requestRender))) {
    tabLine.classList.remove('disintegrate');
    return;
  }
  try {
    await chrome.tabs.remove(tabId);
    onGone(tabId);
  } catch (err) {
    try {
      await chrome.tabs.get(tabId);
    } catch (getErr) {
      // The tab is gone (the message text is not relied on): there is nothing left to show. Both errors are logged.
      logError(E_TYPE, `Failed to close tab ${tabId}; it is gone`, err);
      logError(E_TYPE, `Tab ${tabId} could not be read after the failed close`, getErr);
      onGone(tabId);
      return;
    }
    tabLine.classList.remove('disintegrate');
    logError(E_TYPE, `Failed to close tab ${tabId}`, err);
  }
}

/**
 * Sets up actions (discard, close, reload, pin, mute) for a tab line, including keyboard shortcuts. Every action
 * first checks that the tab still exists in this page's window (see `confirmTabHere`).
 * @param tabLine - The tab line element to configure actions for.
 * @param onGone - Called with the tab id when the tab is closed or found gone; it removes the line and its bookkeeping.
 * @param requestRender - Asks the page for one debounced render, after a line was removed because its tab could not be read.
 * @throws {Error} Throws an error if an action button is not found.
 */
export function setupTabActions(
  tabLine: HTMLElement,
  onGone: (tabId: number) => void,
  requestRender: () => void,
): void {
  const run: Record<ActionName, (tabId: number) => Promise<void>> = {
    pin: async (tabId) => {
      const tab = await confirmTabHere(tabId, onGone, requestRender);
      if (tab) await chrome.tabs.update(tabId, { pinned: !tab.pinned });
    },
    mute: async (tabId) => {
      const tab = await confirmTabHere(tabId, onGone, requestRender);
      if (tab) await chrome.tabs.update(tabId, { muted: !tab.mutedInfo?.muted });
    },
    discard: async (tabId) => {
      if (await confirmTabHere(tabId, onGone, requestRender)) await chrome.tabs.discard(tabId);
    },
    close: async (tabId) => {
      if (tabLine.classList.contains('disintegrate')) return;
      if (!(await confirmTabHere(tabId, onGone, requestRender))) return;
      tabLine.classList.add('disintegrate');
      setTimeout(() => {
        closeTab(tabLine, tabId, onGone, requestRender).catch((err) =>
          logError(E_TYPE, `Failed to close tab ${tabId}`, err),
        );
      }, CLOSE_DELAY_MS);
    },
    reload: async (tabId) => {
      if (!(await confirmTabHere(tabId, onGone, requestRender))) return;
      tabLine.classList.add('reload');
      await chrome.tabs.reload(tabId);
    },
  };

  const runAction = (name: ActionName): void => {
    if (isModalOpen()) return; // a popup or dialog is open: the line behind it must not act (second line of defence)
    const tabId = getTabId(tabLine);
    if (tabId === -1) {
      logError(E_TYPE, 'tabId is -1');
      return;
    }
    run[name](tabId).catch((err) => logError(E_TYPE, `Failed to ${name} tab ${tabId}`, err));
  };

  // One handler for the letters, so one key press runs one action. The buttons below take Enter only.
  tabLine.addEventListener('keydown', (e: KeyboardEvent) => {
    const key = shortcutKey(e);
    const name = key ? ACTION_KEYS[key] : undefined;
    if (!name || isDragActive()) return;
    e.stopPropagation();
    runAction(name);
  });

  (Object.keys(run) as ActionName[]).forEach((name) => {
    const btn = tabLine.querySelector(`.options-container-${name}`) as HTMLElement | null;
    if (!btn) {
      throw new Error('Unexpected!');
    }
    btn.addEventListener('click', (e: Event) => {
      e.stopPropagation();
      runAction(name);
    });
    btn.addEventListener('keydown', (e: KeyboardEvent) => {
      if (!isPlainEnter(e)) return;
      e.stopPropagation();
      runAction(name);
    });
  });
}

/**
 * Retrieves the tab ID from a mouse or keyboard event.
 * @param e - The mouse or keyboard event.
 * @returns The tab ID as a number, or `null` if the tab line cannot be found.
 */
function getTabLineFromEvent(e: MouseEvent | KeyboardEvent): number | null {
  if (!e.target) {
    logError(E_TYPE, 'e.target is nul or undefined');
    return null;
  }
  const tabLine = (e.target as HTMLElement).closest('.data-container') as HTMLElement;
  if (!tabLine) {
    logError(E_TYPE, 'tabLine is nul or undefined');
    return null;
  }
  return getTabId(tabLine);
}

/**
 * Adds the favicon's click and Enter handlers once, on the container, for every favicon now and later (`click` and
 * `keydown` bubble). The favicon switches to its tab. The selection handler (DialogManager) skips clicks on a
 * favicon by the same selector, so a Shift+click there is not also a selection.
 * @param container - The tabs container.
 */
export function setupFaviconActivation(container: HTMLElement): void {
  const faviconOf = (e: Event): Element | null =>
    e.target instanceof Element ? e.target.closest('.favicon-container-image') : null;
  const activate = (e: MouseEvent | KeyboardEvent): void => {
    if (isModalOpen()) return; // the page behind a popup or dialog must not act, as for the action buttons
    const tabId = getTabLineFromEvent(e);
    if (!tabId) return;
    chrome.tabs
      .update(tabId, { active: true })
      .catch((err) => logError(E_TYPE, `Failed to activate tab ${tabId}`, err));
  };

  container.addEventListener('click', (e: MouseEvent) => {
    // DialogManager's selection click ignores favicon clicks by the same selector, so a Shift+click here only
    // switches the tab; no dependence on the order in which the listeners were added.
    if (!faviconOf(e)) return;
    activate(e);
  });

  container.addEventListener('keydown', (e: KeyboardEvent) => {
    const favicon = faviconOf(e);
    if (!favicon) return;
    if (isPlainEnter(e)) {
      activate(e);
    }
    if (e.key === 'Tab') {
      favicon.removeAttribute('tabindex');
    }
  });
}
