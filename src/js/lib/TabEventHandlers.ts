/**
 * Handles the `chrome.tabs` events (created, updated, removed, moved, attached, detached, replaced) for the
 * current window: keeps the tab lines in step with the browser's tabs.
 * Does not register the listeners (see EventListenerManager) and does not decide where a line goes (see TabPlacement).
 */
import { TabManager } from './TabManager';
import { GroupManager } from './GroupManager';
import { DragDropManager } from './DragDropManager';
import { TabPlacement, type TabOrder } from './TabPlacement';
import { updateDomIndices } from './utils';
import { DEBUG, logError, logInfo } from './logging';

const E_TYPE = 'TabEventHandlers';

/** A tab whose line is being built; `cancelled` is set when the tab goes away meanwhile. */
interface PendingCreate {
  cancelled: boolean;
}

/** The state of a created line's follow-up read; see `TabEventHandlers.syncing`. */
interface SyncingTab {
  updated: boolean;
  latest: chrome.tabs.Tab | undefined;
}

/** The id of the group whose container holds the line, or -1 for a top-level line. */
function lineGroupId(line: HTMLElement): number {
  const id = line.closest<HTMLElement>('.tab-group-container')?.dataset['groupId'];
  return id === undefined ? -1 : parseInt(id, 10);
}

/** Reacts to `chrome.tabs` events by updating the tab list. */
export class TabEventHandlers {
  /** Tabs whose line is being built: a second `onCreated` for the same tab is ignored, and a removal cancels it. */
  private creating = new Map<number, PendingCreate>();
  /**
   * Tabs whose created line is being brought up to date by a second read (`syncCreatedLine`); `updated` is set when
   * an `onUpdated` for the tab arrives meanwhile, and `latest` is the newest tab of such an event. That event is
   * newer than the read that is under way, so the read must not overwrite what the event put on the line; but the
   * event may have found no line of the tab's group to move (the group change came during the build), so the line
   * is still placed by `latest`.
   */
  private syncing = new Map<number, SyncingTab>();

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
    // Synchronous, before the first await: a render that commits while this event waits must see it (A2).
    if (typeof changeInfo.groupId === 'number') this.tabManager.noteStructureChange(tab.windowId);
    const syncing = this.syncing.get(tabId);
    if (syncing) {
      syncing.updated = true;
      syncing.latest = tab;
    }
    const win = await chrome.windows.getCurrent();
    if (tab.windowId !== win.id) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabs.onUpdated', changeInfo);

    const tabLine = document.querySelector(`[data-tab-id="${tabId}"]`) as HTMLElement | null;
    if (!tabLine) return;

    await this.tabManager.updateTabContent(tabLine, tab, changeInfo);

    if (typeof changeInfo.groupId !== 'number') return;
    // The line may have left the list while its content was updated.
    if (tabLine.isConnected) this.placement.place(tabLine, tab);
  }

  /**
   * Handles the creation of a new tab.
   * Events for the tab that arrive while its line is being built find no line and are dropped, so afterwards the
   * tab is read again (N4, N4b); a tab that already has a line, from the first render or an earlier `onCreated`, gets
   * no second one (N4c). The line is put in the list in one synchronous step after the last `await`, where it is
   * checked again whether the tab is still wanted: not removed, replaced or detached meanwhile, not already shown by
   * a render, and no render under way that is about to show it.
   * @param {chrome.tabs.Tab} tab - The newly created tab.
   * @returns {Promise<void>} Resolves when the tab is inserted into the DOM.
   */
  public async handleTabCreated(tab: chrome.tabs.Tab): Promise<void> {
    this.tabManager.noteStructureChange(tab.windowId);
    if (tab.id === undefined || this.creating.has(tab.id) || this.hasLine(tab.id)) return;

    // Registered before the first await, so an event for this id that arrives while the window is looked up
    // (`onReplaced`, `onRemoved`, `onDetached`) finds the creation and cancels or hands it over (B1).
    const pending: PendingCreate = { cancelled: false };
    this.creating.set(tab.id, pending);
    try {
      const win = await chrome.windows.getCurrent();
      if (tab.windowId !== win.id) return;

      if (DEBUG) logInfo(E_TYPE, 'chrome.tabs.onCreated');

      const newTabLine = await this.tabManager.createTabLine(tab);
      if (!newTabLine) return;
      const grouped = tab.groupId !== undefined && tab.groupId !== -1;
      const order = grouped ? undefined : await this.placement.readOrder();
      if (!this.commitCreated(tab, newTabLine, pending, order)) return;
    } finally {
      if (this.creating.get(tab.id) === pending) this.creating.delete(tab.id);
    }
    await this.syncCreatedLine(tab);
  }

  /**
   * Puts the line of a created tab in the list, if the tab is still wanted. Synchronous: nothing can change between
   * the checks and the insertion.
   * @returns Whether the line was put in the list.
   */
  private commitCreated(
    tab: chrome.tabs.Tab,
    line: HTMLElement,
    pending: PendingCreate,
    order: TabOrder | undefined,
  ): boolean {
    const id = tab.id as number;
    if (pending.cancelled || this.hasLine(id)) return false;
    if (this.tabManager.isRendering()) {
      // The render's own query may have been taken before this tab existed: let a later render decide.
      this.debounceRenderTabs();
      return false;
    }
    if (order) {
      const index = order.get(id);
      if (index === undefined) return false; // the tab is not in the window any more
      this.placement.place(line, { ...tab, index }, order);
    } else {
      this.groupManager.appendToGroup(tab, line, this.tabContainer);
    }
    this.tabManager.tabCount++;
    this.tabManager.trackRecent(tab);
    return true;
  }

  /** Whether a line for the tab is in the list. */
  private hasLine(tabId: number): boolean {
    return this.tabContainer.querySelector(`[data-tab-id="${tabId}"]`) !== null;
  }

  /**
   * Brings a line that was just built up to date with its tab: updates and removals that arrived while the line
   * was being built found no line. Two reads (the tab and the window) are made; the answer is used only if
   *  - both succeeded: a read that failed does not show that the tab is gone, so the line stays and one debounced
   *    render decides from a full list (`debounceRenderTabs`);
   *  - no `onUpdated` for the tab arrived meanwhile: such an event is newer and has put its change on the line already,
   *    so only the content update is skipped. The line is still placed by the group of the newest tab seen (the event's
   *    or this read's) when that differs from the group the line is in now: a group change that came during the
   *    build found no line, and a later event (title, load, mute) does not carry it.
   * A row is removed only when BOTH reads succeeded and show the tab in another window (confirmed foreign).
   * Remaining interval: a change of the tab that happens after Chrome answered and whose event reaches the page
   * later is applied by that event, not by this read.
   */
  private async syncCreatedLine(created: chrome.tabs.Tab): Promise<void> {
    const tabId = created.id as number;
    const tabLine = this.tabContainer.querySelector<HTMLElement>(`[data-tab-id="${tabId}"]`);
    if (!tabLine) return;
    const sync: SyncingTab = { updated: false, latest: undefined };
    this.syncing.set(tabId, sync);
    try {
      let fresh: chrome.tabs.Tab;
      let windowId: number | undefined;
      try {
        [fresh, windowId] = await Promise.all([chrome.tabs.get(tabId), chrome.windows.getCurrent().then((w) => w.id)]);
      } catch (err) {
        logError(
          E_TYPE,
          `Tab ${tabId} could not be read after it was created; keeping its line and asking for a render`,
          err,
        );
        this.debounceRenderTabs();
        return;
      }
      if (fresh.windowId !== windowId) {
        this.tabManager.removeTabLine(tabId);
        return;
      }
      if (!tabLine.isConnected) return;
      if (!sync.updated) await this.tabManager.updateTabContent(tabLine, fresh);
      if (!tabLine.isConnected) return;
      const newest = sync.latest ?? fresh;
      if ((newest.groupId ?? -1) !== lineGroupId(tabLine)) this.placement.place(tabLine, newest);
    } finally {
      if (this.syncing.get(tabId) === sync) this.syncing.delete(tabId);
    }
  }

  /** Drops the unfinished creation of a tab, if there is one, so its line is never put in the list. */
  private cancelPendingCreate(tabId: number): boolean {
    const pending = this.creating.get(tabId);
    if (!pending) return false;
    pending.cancelled = true;
    return true;
  }

  /**
   * Handles the removal of a tab from the window.
   * @param {number} tabId - The ID of the removed tab.
   * @param {chrome.tabs.OnRemovedInfo} removeInfo - Information about the removal.
   * @returns {Promise<void>} Resolves when the tab is removed from the DOM.
   */
  public async handleTabRemoved(tabId: number, removeInfo: chrome.tabs.OnRemovedInfo): Promise<void> {
    this.tabManager.noteStructureChange(removeInfo.windowId);
    const win = await chrome.windows.getCurrent();
    if (removeInfo.windowId !== win.id) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabs.onRemoved', tabId);

    this.cancelPendingCreate(tabId);
    this.tabManager.removeTabLine(tabId);
    this.dragDropManager.cancelIfOriginGone();
  }

  /**
   * Handles the movement of a tab within the window.
   * @param {number} tabId - The ID of the moved tab.
   * @param {chrome.tabs.OnMovedInfo} moveInfo - Information about the move.
   * @returns {Promise<void>} Resolves when the move is processed or skipped.
   */
  public async handleTabMoved(tabId: number, moveInfo: chrome.tabs.OnMovedInfo): Promise<void> {
    this.tabManager.noteStructureChange(moveInfo.windowId);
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

    // The echo of this page's own move of exactly this tab to exactly this index; a move of any other tab is a foreign change.
    if (this.dragDropManager.consumeExpectedMove(tabId, moveInfo.toIndex)) return;

    this.debounceRenderTabs();
  }

  /**
   * Handles a tab being attached to the current window.
   * @param {number} _tabId - The ID of the attached tab.
   * @param {chrome.tabs.OnAttachedInfo} attachInfo - Information about the attachment.
   * @returns {Promise<void>} Resolves when the attachment is processed.
   */
  public async handleTabAttached(_tabId: number, attachInfo: chrome.tabs.OnAttachedInfo): Promise<void> {
    this.tabManager.noteStructureChange(attachInfo.newWindowId);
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
    this.tabManager.noteStructureChange(detachInfo.oldWindowId);
    const win = await chrome.windows.getCurrent();
    if (detachInfo.oldWindowId !== win.id) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabs.onDetached');

    this.cancelPendingCreate(tabId);
    this.tabManager.removeTabLine(tabId);
    this.dragDropManager.cancelIfOriginGone();
  }

  /**
   * Handles a tab being replaced (e.g., due to prerendering). A line of the old id is relabelled and refreshed from
   * the new tab; if the old tab's line was still being built, the new tab gets its line instead. A new tab that
   * cannot be read leaves no line.
   * @param {number} addedTabId - The ID of the new tab.
   * @param {number} removedTabId - The ID of the replaced tab.
   */
  public handleTabReplaced(addedTabId: number, removedTabId: number): void {
    this.tabManager.noteStructureChange(); // the event has no window: it counts for every window
    if (DEBUG) logInfo(E_TYPE, 'chrome.tabs.onReplaced');

    const wasPending = this.cancelPendingCreate(removedTabId);
    const tabLine = document.querySelector(`[data-tab-id="${removedTabId}"]`) as HTMLElement | null;
    if (tabLine) {
      tabLine.dataset['tabId'] = addedTabId.toString();
      chrome.tabs
        .get(addedTabId)
        .then((tab) => this.tabManager.updateTabContent(tabLine, tab))
        .catch((err) => {
          logError(E_TYPE, `Failed to update replaced tab ${addedTabId}`, err);
          this.tabManager.removeTabLine(addedTabId);
        });
    } else if (wasPending) {
      chrome.tabs
        .get(addedTabId)
        .then((tab) => this.handleTabCreated(tab))
        .catch((err) => logError(E_TYPE, `Failed to read replaced tab ${addedTabId}`, err));
    }

    updateDomIndices(this.tabContainer);
  }
}
