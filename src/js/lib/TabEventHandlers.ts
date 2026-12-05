/**
 * Handles the `chrome.tabs` events (created, updated, removed, moved, attached, detached, replaced) for the
 * current window: keeps the tab lines in step with the browser's tabs.
 * Does not register the listeners (see EventListenerManager) and does not decide where a line goes (see TabPlacement).
 */
import { TabManager } from './TabManager';
import { GroupManager } from './GroupManager';
import { DragDropManager } from './DragDropManager';
import { TabPlacement } from './TabPlacement';
import { updateDomIndices } from './utils';
import { DEBUG, logError, logInfo } from './logging';

const E_TYPE = 'TabEventHandlers';

/** Reacts to `chrome.tabs` events by updating the tab list. */
export class TabEventHandlers {
  /** Tabs whose line is being built, so a second `onCreated` for the same tab is ignored. */
  private creating = new Set<number>();

  /**
   * @param {HTMLElement} tabContainer - Holds reference to the tab container element.
   * @param {TabManager} tabManager - Manages tab-related operations and DOM updates.
   * @param {GroupManager} groupManager - Manages group-related operations and states.
   * @param {DragDropManager} dragDropManager - Handles drag-and-drop functionality.
   * @param {TabPlacement} placement - Places tab lines in the list.
   * @param {() => void} debounceRenderTabs - Debounced function to re-render tabs.
   */
  constructor(
    private tabContainer: HTMLElement,
    private tabManager: TabManager,
    private groupManager: GroupManager,
    private dragDropManager: DragDropManager,
    private placement: TabPlacement,
    private debounceRenderTabs: () => void,
  ) {}

  /**
   * Handles updates to a tab’s properties (e.g., title, URL, favicon).
   * @param {number} tabId - The ID of the updated tab.
   * @param {chrome.tabs.OnUpdatedInfo} changeInfo - Information about what changed.
   * @param {chrome.tabs.Tab} tab - The updated tab object.
   * @returns {Promise<void>} Resolves when the update is complete.
   */
  public async handleTabUpdated(
    tabId: number,
    changeInfo: chrome.tabs.OnUpdatedInfo,
    tab: chrome.tabs.Tab,
  ): Promise<void> {
    const win = await chrome.windows.getCurrent();
    if (tab.windowId !== win.id) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabs.onUpdated', changeInfo);

    const tabLine = document.querySelector(`[data-tab-id="${tabId}"]`) as HTMLElement | null;
    if (!tabLine) return;

    await this.tabManager.updateTabContent(tabLine, tab, changeInfo);

    if (typeof changeInfo.groupId !== 'number') return;

    if (changeInfo.groupId === -1) {
      this.placement.handleUngroup(tabLine, tab);
    } else if (changeInfo.groupId >= 0) {
      this.placement.handleGroupChange(tabLine, tab);
    }

    // this.updateDomIndices();
    updateDomIndices(this.tabContainer);
  }

  /**
   * Handles the creation of a new tab.
   * Events for the tab that arrive while its line is being built find no line and are dropped, so afterwards the
   * tab is read again (N4, N4b); a tab that already has a line, from the first render or an earlier `onCreated`, gets
   * no second one (N4c).
   * @param {chrome.tabs.Tab} tab - The newly created tab.
   * @returns {Promise<void>} Resolves when the tab is inserted into the DOM.
   */
  public async handleTabCreated(tab: chrome.tabs.Tab): Promise<void> {
    const win = await chrome.windows.getCurrent();
    if (tab.windowId !== win.id) return;
    if (tab.id === undefined || this.creating.has(tab.id) || this.hasLine(tab.id)) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabs.onCreated');

    this.creating.add(tab.id);
    try {
      const newTabLine = await this.tabManager.createTabLine(tab);
      if (!newTabLine) return;
      if (this.hasLine(tab.id)) {
        // A full render showed the tab while this line was being built.
        this.tabManager.tabCount--;
        return;
      }

      if (tab.groupId !== undefined && tab.groupId !== -1) {
        this.groupManager.appendToGroup(tab, newTabLine, this.tabContainer);
      } else {
        await this.placement.insertTabInOrderNew(newTabLine, tab, this.tabContainer);
      }
      updateDomIndices(this.tabContainer);
    } finally {
      this.creating.delete(tab.id);
    }
    await this.syncCreatedLine(tab);
  }

  /** Whether a line for the tab is in the list. */
  private hasLine(tabId: number): boolean {
    return this.tabContainer.querySelector(`[data-tab-id="${tabId}"]`) !== null;
  }

  /**
   * Brings a line that was just built up to date with its tab: updates and removals that arrived while the line
   * was being built found no line. A tab that cannot be read is treated as gone.
   */
  private async syncCreatedLine(created: chrome.tabs.Tab): Promise<void> {
    const tabId = created.id as number;
    const tabLine = this.tabContainer.querySelector<HTMLElement>(`[data-tab-id="${tabId}"]`);
    if (!tabLine) return;
    let fresh: chrome.tabs.Tab;
    try {
      fresh = await chrome.tabs.get(tabId);
    } catch (err) {
      logError(E_TYPE, `Tab ${tabId} is gone, removing its line`, err);
      this.removeLine(tabId);
      return;
    }
    await this.tabManager.updateTabContent(tabLine, fresh);
    if (fresh.groupId !== created.groupId) {
      if (fresh.groupId === -1) this.placement.handleUngroup(tabLine, fresh);
      else this.placement.handleGroupChange(tabLine, fresh);
      updateDomIndices(this.tabContainer);
    }
  }

  /** Removes the line of a tab, if there is one. */
  private removeLine(tabId: number): void {
    const tabLine = this.tabContainer.querySelector(`[data-tab-id="${tabId}"]`);
    if (tabLine) {
      this.tabManager.tabCount--;
      this.tabManager.resetActiveTabId(tabId);
      tabLine.remove();
    }
    updateDomIndices(this.tabContainer);
  }

  /**
   * Handles the removal of a tab from the window.
   * @param {number} tabId - The ID of the removed tab.
   * @param {chrome.tabs.OnRemovedInfo} removeInfo - Information about the removal.
   * @returns {Promise<void>} Resolves when the tab is removed from the DOM.
   */
  public async handleTabRemoved(tabId: number, removeInfo: chrome.tabs.OnRemovedInfo): Promise<void> {
    const win = await chrome.windows.getCurrent();
    if (removeInfo.windowId !== win.id) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabs.onRemoved', tabId);

    this.removeLine(tabId);
  }

  /**
   * Handles the movement of a tab within the window.
   * @param {number} tabId - The ID of the moved tab.
   * @param {chrome.tabs.OnMovedInfo} moveInfo - Information about the move.
   * @returns {Promise<void>} Resolves when the move is processed or skipped.
   */
  public async handleTabMoved(tabId: number, moveInfo: chrome.tabs.OnMovedInfo): Promise<void> {
    const win = await chrome.windows.getCurrent();
    if (moveInfo.windowId !== win.id) return;

    if (DEBUG)
      logInfo(E_TYPE, 'chrome.tabs.onMoved', {
        tabIdsInMove: this.dragDropManager.dragState.tabIdsInMove,
        tabId,
        moveInfo,
      });

    const dragState = this.dragDropManager.dragState;
    if (dragState.tabIdsInMove.length) {
      const idx = dragState.tabIdsInMove.indexOf(tabId);
      if (idx !== -1) {
        dragState.tabIdsInMove.splice(idx, 1);
        return;
      }
    }

    if (this.dragDropManager.suppressOnMoved) return;

    this.debounceRenderTabs();
  }

  /**
   * Handles a tab being attached to the current window.
   * @param {number} _tabId - The ID of the attached tab.
   * @param {chrome.tabs.OnAttachedInfo} attachInfo - Information about the attachment.
   * @returns {Promise<void>} Resolves when the attachment is processed.
   */
  public async handleTabAttached(_tabId: number, attachInfo: chrome.tabs.OnAttachedInfo): Promise<void> {
    const win = await chrome.windows.getCurrent();
    if (attachInfo.newWindowId !== win.id) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabs.onAttached');
    this.debounceRenderTabs();
  }

  /**
   * Handles a tab being detached from the current window.
   * @param {number} tabId - The ID of the detached tab.
   * @param {chrome.tabs.OnDetachedInfo} detachInfo - Information about the detachment.
   * @returns {Promise<void>} Resolves when the detachment is processed.
   */
  public async handleTabDetached(tabId: number, detachInfo: chrome.tabs.OnDetachedInfo): Promise<void> {
    const win = await chrome.windows.getCurrent();
    if (detachInfo.oldWindowId !== win.id) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabs.onDetached');

    const tabLine = document.querySelector(`[data-tab-id="${tabId}"]`) as HTMLElement | null;
    if (tabLine) {
      tabLine.remove();
      this.tabManager.tabCount--;
    }

    updateDomIndices(this.tabContainer);
  }

  /**
   * Handles a tab being replaced (e.g., due to prerendering).
   * @param {number} addedTabId - The ID of the new tab.
   * @param {number} removedTabId - The ID of the replaced tab.
   */
  public handleTabReplaced(addedTabId: number, removedTabId: number): void {
    if (DEBUG) logInfo(E_TYPE, 'chrome.tabs.onReplaced');

    const tabLine = document.querySelector(`[data-tab-id="${removedTabId}"]`) as HTMLElement | null;
    if (tabLine) {
      tabLine.dataset['tabId'] = addedTabId.toString();
      chrome.tabs
        .get(addedTabId)
        .then((tab) => this.tabManager.updateTabContent(tabLine, tab))
        .catch((err) => logError(E_TYPE, `Failed to update replaced tab ${addedTabId}`, err));
    }

    updateDomIndices(this.tabContainer);
  }
}
