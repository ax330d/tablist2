/**
 * Registers the Chrome event listeners (tabs, tab groups, storage) of the new tab page and passes each event to its handler.
 * Does not contain the tab and group handlers (see TabEventHandlers and GroupEventHandlers).
 */
import { TabManager } from './TabManager';
import { GroupManager } from './GroupManager';
import { DragDropManager } from './DragDropManager';
import { TabPlacement } from './TabPlacement';
import { TabEventHandlers } from './TabEventHandlers';
import { GroupEventHandlers } from './GroupEventHandlers';
import type { Options } from './constants';
import { applyOptionChanges } from './settings';
import { DEBUG, logError, logInfo } from './logging';
import { UIManager } from './UIManager';

const E_TYPE = 'EventListenerManager';

/**
 * Manages Chrome event listeners for tab and group operations in the tab list extension.
 * Coordinates updates between the DOM, TabManager, GroupManager, and DragDropManager.
 */
export class EventListenerManager {
  private tabHandlers: TabEventHandlers;
  private groupHandlers: GroupEventHandlers;

  /**
   * Initializes the EventListenerManager with necessary dependencies.
   * @param {HTMLElement} tabContainer - Holds reference to the tab container element.
   * @param {TabManager} tabManager - Manages tab-related operations and DOM updates.
   * @param {GroupManager} groupManager - Manages group-related operations and states.
   * @param {DragDropManager} dragDropManager - Handles drag-and-drop functionality.
   * @param {UIManager} uiManager - Manages UI-related updates and states.
   * @param {Options} options - Configuration options for the extension.
   * @param {() => void} debounceRenderTabs - Debounced function to re-render tabs.
   */
  constructor(
    tabContainer: HTMLElement,
    tabManager: TabManager,
    private groupManager: GroupManager,
    dragDropManager: DragDropManager,
    private uiManager: UIManager,
    private options: Options,
    private debounceRenderTabs: () => void,
  ) {
    this.tabHandlers = new TabEventHandlers(
      tabContainer,
      tabManager,
      groupManager,
      dragDropManager,
      new TabPlacement(tabContainer),
      debounceRenderTabs,
    );
    dragDropManager.setReconcile(debounceRenderTabs);
    this.groupHandlers = new GroupEventHandlers(tabManager, groupManager, dragDropManager, options, debounceRenderTabs);
    this.attachListeners();
  }

  /**
   * Attaches Chrome event listeners for tabs, groups, and storage changes.
   */
  private attachListeners(): void {
    // Tabs updated (title, URL, favicon, etc.)
    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      this.tabHandlers
        .handleTabUpdated(tabId, changeInfo, tab)
        .catch((err) => logError(E_TYPE, 'handleTabUpdated failed', err));
    });

    // Tab created
    chrome.tabs.onCreated.addListener((tab) => {
      this.tabHandlers.handleTabCreated(tab).catch((err) => logError(E_TYPE, 'handleTabCreated failed', err));
    });

    // Tab removed
    chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
      this.tabHandlers
        .handleTabRemoved(tabId, removeInfo)
        .catch((err) => logError(E_TYPE, 'handleTabRemoved failed', err));
    });

    // Tab moved
    chrome.tabs.onMoved.addListener((tabId, moveInfo) => {
      this.tabHandlers.handleTabMoved(tabId, moveInfo).catch((err) => logError(E_TYPE, 'handleTabMoved failed', err));
    });

    // Tab attached to window
    chrome.tabs.onAttached.addListener((tabId, attachInfo) => {
      this.tabHandlers
        .handleTabAttached(tabId, attachInfo)
        .catch((err) => logError(E_TYPE, 'handleTabAttached failed', err));
    });

    // Tab detached from window
    chrome.tabs.onDetached.addListener((tabId, detachInfo) => {
      this.tabHandlers
        .handleTabDetached(tabId, detachInfo)
        .catch((err) => logError(E_TYPE, 'handleTabDetached failed', err));
    });

    // Tab replaced (e.g., by prerendering)
    chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
      this.tabHandlers.handleTabReplaced(addedTabId, removedTabId);
    });

    // Tab group created
    chrome.tabGroups.onCreated.addListener((group) => {
      this.groupHandlers.handleGroupCreated(group).catch((err) => logError(E_TYPE, 'handleGroupCreated failed', err));
    });

    // Tab group moved
    chrome.tabGroups.onMoved.addListener((group) => {
      this.groupHandlers.handleGroupMoved(group).catch((err) => logError(E_TYPE, 'handleGroupMoved failed', err));
    });

    // Tab group updated (title, color, collapse state)
    chrome.tabGroups.onUpdated.addListener((group) => {
      this.groupHandlers.handleGroupUpdated(group).catch((err) => logError(E_TYPE, 'handleGroupUpdated failed', err));
    });

    // Tab group removed
    chrome.tabGroups.onRemoved.addListener((group) => {
      this.groupHandlers.handleGroupRemoved(group).catch((err) => logError(E_TYPE, 'handleGroupRemoved failed', err));
    });

    // Storage changes
    chrome.storage.onChanged.addListener((changes, areaName) => {
      this.handleStorageChanged(changes, areaName);
    });
  }

  /**
   * Handles changes in Chrome storage, updating options if applicable.
   * @param {{ [key: string]: chrome.storage.StorageChange }} changes - The storage changes.
   * @param {string} areaName - The storage area (e.g., 'sync' or 'session').
   */
  private handleStorageChanged(changes: { [key: string]: chrome.storage.StorageChange }, areaName: string): void {
    if (DEBUG) logInfo(E_TYPE, 'chrome.storage.onChanged');

    if (areaName === 'sync') {
      if (this.uiManager.consumeOwnThemeEcho(changes)) return;

      const { applied, unknown } = applyOptionChanges(this.options, changes);
      unknown.forEach((key) => logError(E_TYPE, `Such option does not exist: ${key}!`));
      if (applied.length === 0) return;

      this.debounceRenderTabs();
    } else if (areaName === 'session' && changes['groupStates']) {
      // Another new tab page folded or unfolded a group; this page shows the same state.
      this.groupManager.applyStoredStates(changes['groupStates'].newValue);
    }
  }
}
