/**
 * Wires the action buttons and keyboard shortcuts (close, discard, reload, pin, mute) of one tab line.
 * Keys: `x` close, `m` discard, `r` reload, `p` pin, `a` mute, each only through `shortcutKey` (no Ctrl/Meta/Alt, no
 * key repeat, not while typing, not during a drag); `Enter` on an action button runs that button's action only.
 * Does not render tab lines (see TabManager) and does not handle arrow-key navigation (see TabKeyboardNavigation).
 */
import { logError } from './logging';
import { isDragActive, isModalOpen, isPlainEnter, shortcutKey } from './shortcuts';

const E_TYPE = 'TabActions';

/**
 * The Chrome tab id stored on a tab line.
 * @param tabLine - A `.data-container` element.
 * @returns The id, or -1 if the line has none.
 */
export function getTabId(tabLine: HTMLElement): number {
  const tabId = tabLine.dataset['tabId'];
  return tabId ? parseInt(tabId, 10) : -1;
}

type ActionName = 'pin' | 'mute' | 'discard' | 'close' | 'reload';

/** The shortcut letter of each action (docs/design.md §5). */
const ACTION_KEYS: Record<string, ActionName> = { x: 'close', m: 'discard', r: 'reload', p: 'pin', a: 'mute' };

/** Time the line plays its `disintegrate` animation before the tab is closed. */
const CLOSE_DELAY_MS = 400;

/**
 * Closes the tab of a line and reports it gone (`onGone`) once Chrome closed it, or once Chrome says the tab is already gone.
 * If the close fails and the tab still exists, the line is restored and the error is logged.
 * https://developer.chrome.com/docs/extensions/reference/api/tabs#method-remove
 */
async function closeTab(tabLine: HTMLElement, tabId: number, onGone: (tabId: number) => void): Promise<void> {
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
 * Sets up actions (discard, close, reload, pin, mute) for a tab line, including keyboard shortcuts.
 * @param tabLine - The tab line element to configure actions for.
 * @param onGone - Called with the tab id when the tab is closed or found gone; it removes the line and its bookkeeping.
 * @throws {Error} Throws an error if an action button is not found.
 */
export function setupTabActions(tabLine: HTMLElement, onGone: (tabId: number) => void): void {
  const run: Record<ActionName, (tabId: number) => void> = {
    pin: (tabId) => {
      chrome.tabs
        .get(tabId)
        .then((tab) => chrome.tabs.update(tabId, { pinned: !tab.pinned }))
        .catch((err) => logError(E_TYPE, `Failed to pin or unpin tab ${tabId}`, err));
    },
    mute: (tabId) => {
      chrome.tabs
        .get(tabId)
        .then((tab) => chrome.tabs.update(tabId, { muted: !tab.mutedInfo?.muted }))
        .catch((err) => logError(E_TYPE, `Failed to mute or unmute tab ${tabId}`, err));
    },
    discard: (tabId) => {
      chrome.tabs.discard(tabId).catch((err) => logError(E_TYPE, `Failed to discard tab ${tabId}`, err));
    },
    close: (tabId) => {
      if (tabLine.classList.contains('disintegrate')) return;
      tabLine.classList.add('disintegrate');
      setTimeout(() => {
        closeTab(tabLine, tabId, onGone).catch((err) => logError(E_TYPE, `Failed to close tab ${tabId}`, err));
      }, CLOSE_DELAY_MS);
    },
    reload: (tabId) => {
      tabLine.classList.add('reload');
      chrome.tabs.reload(tabId).catch((err) => logError(E_TYPE, `Failed to reload tab ${tabId}`, err));
    },
  };

  const runAction = (name: ActionName): void => {
    if (isModalOpen()) return; // a popup or dialog is open: the line behind it must not act (second line of defence)
    const tabId = getTabId(tabLine);
    if (tabId === -1) {
      logError(E_TYPE, 'tabId is -1');
      return;
    }
    run[name](tabId);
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
