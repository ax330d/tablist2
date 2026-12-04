/**
 * Handles the `chrome.tabGroups` events (created, moved, updated, removed) for the current window.
 * Does not register the listeners (see EventListenerManager) and does not handle tab events (see TabEventHandlers).
 */
import { GroupManager } from './GroupManager';
import { DragDropManager } from './DragDropManager';
import type { Options } from './constants';
import { DEBUG, logInfo } from './logging';

const E_TYPE = 'GroupEventHandlers';

/** Reacts to `chrome.tabGroups` events by updating the group containers. */
export class GroupEventHandlers {
  /**
   * @param {GroupManager} groupManager - Manages group-related operations and states.
   * @param {DragDropManager} dragDropManager - Handles drag-and-drop functionality.
   * @param {Options} options - Configuration options for the extension.
   * @param {() => void} debounceRenderTabs - Debounced function to re-render tabs.
   */
  constructor(
    private groupManager: GroupManager,
    private dragDropManager: DragDropManager,
    private options: Options,
    private debounceRenderTabs: () => void,
  ) {}

  /**
   * Handles the creation of a new tab group.
   * @param {chrome.tabGroups.TabGroup} group - The newly created group.
   * @returns {Promise<void>} Resolves when the group creation is processed.
   */
  public async handleGroupCreated(group: chrome.tabGroups.TabGroup): Promise<void> {
    const win = await chrome.windows.getCurrent();
    if (group.windowId !== win.id) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabGroups.onCreated');

    const groupId = group.id;
    const groupStates = this.groupManager.groupStates;
    if (!(groupId in groupStates)) {
      groupStates[groupId] = false;
      this.groupManager.saveGroupStates();
    }
    this.debounceRenderTabs();
  }

  /**
   * Handles the movement of a tab group.
   * @param {chrome.tabGroups.TabGroup} group - The moved group.
   * @returns {Promise<void>} Resolves when the move is processed or skipped.
   */
  public async handleGroupMoved(group: chrome.tabGroups.TabGroup): Promise<void> {
    const win = await chrome.windows.getCurrent();
    if (group.windowId !== win.id) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabGroups.onMoved', this.dragDropManager.dragState.isGroupDrag);

    const dragState = this.dragDropManager.dragState;
    if (dragState.isGroupDrag) {
      dragState.isGroupDrag = false;
      return;
    }

    this.debounceRenderTabs();
  }

  /**
   * Handles updates to a tab group (e.g., title, color, collapse state).
   * @param {chrome.tabGroups.TabGroup} group - The updated group.
   * @returns {Promise<void>} Resolves when the update is processed.
   */
  public async handleGroupUpdated(group: chrome.tabGroups.TabGroup): Promise<void> {
    const win = await chrome.windows.getCurrent();
    if (group.windowId !== win.id) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabGroups.onUpdated', group);

    const groupContainer = document.querySelector(
      `.tab-group-container[data-group-id="${group.id}"]`,
    ) as HTMLDivElement | null;
    if (groupContainer) {
      const groupHeader = groupContainer.querySelector('.tab-group-header') as HTMLDivElement | null;
      if (groupHeader) {
        if (this.options.sync_group_folding) {
          const userInitiatedFold = this.groupManager.userInitiatedFold;
          if (!userInitiatedFold) {
            group.collapsed
              ? this.groupManager.collapseGroup(groupContainer, group.id)
              : this.groupManager.expandGroup(groupContainer, group.id);
            this.groupManager.saveGroupStates();
          }
          if (userInitiatedFold) {
            this.groupManager.userInitiatedFold = false;
          }
        }

        this.groupManager.updateInfo(group, groupContainer);
      }
    }
  }

  /**
   * Handles the removal of a tab group.
   * @param {chrome.tabGroups.TabGroup} group - The removed group.
   * @returns {Promise<void>} Resolves when the removal is processed.
   */
  public async handleGroupRemoved(group: chrome.tabGroups.TabGroup): Promise<void> {
    const win = await chrome.windows.getCurrent();
    if (group.windowId !== win.id) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabGroups.onRemoved');

    const groupId = group.id;
    const groupStates = this.groupManager.groupStates;
    if (groupId in groupStates) {
      delete groupStates[groupId];
      this.groupManager.saveGroupStates();
    }
    this.debounceRenderTabs();
  }
}
