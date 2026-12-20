/**
 * Handles the `chrome.tabGroups` events (created, moved, updated, removed) for the current window.
 * Does not register the listeners (see EventListenerManager) and does not handle tab events (see TabEventHandlers).
 */
import { TabManager } from './TabManager';
import { GroupManager } from './GroupManager';
import { DragDropManager } from './DragDropManager';
import type { Options } from './constants';
import { DEBUG, logInfo } from './logging';

const E_TYPE = 'GroupEventHandlers';

/** Reacts to `chrome.tabGroups` events by updating the group containers. */
export class GroupEventHandlers {
  /**
   * @param {TabManager} tabManager - Told about structural changes, so a render in progress can tell it is out of date.
   * @param {GroupManager} groupManager - Manages group-related operations and states.
   * @param {DragDropManager} dragDropManager - Handles drag-and-drop functionality.
   * @param {Options} options - Configuration options for the extension.
   * @param {() => void} debounceRenderTabs - Debounced function to re-render tabs.
   */
  constructor(
    private tabManager: TabManager,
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
    this.tabManager.noteStructureChange(group.windowId); // before the first await (A2)
    const win = await chrome.windows.getCurrent();
    if (group.windowId !== win.id) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabGroups.onCreated');

    const groupId = group.id;
    const groupStates = this.groupManager.groupStates;
    // Only this page's view; the stored map gets an entry when someone folds the group.
    if (!(groupId in groupStates)) groupStates[groupId] = false;
    this.debounceRenderTabs();
  }

  /**
   * Handles the movement of a tab group.
   * @param {chrome.tabGroups.TabGroup} group - The moved group.
   * @returns {Promise<void>} Resolves when the move is processed or skipped.
   */
  public async handleGroupMoved(group: chrome.tabGroups.TabGroup): Promise<void> {
    this.tabManager.noteStructureChange(group.windowId); // before the first await (A2)
    const win = await chrome.windows.getCurrent();
    if (group.windowId !== win.id) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabGroups.onMoved', group.id);

    // The echo of our own drop is skipped once; any other move (another window's script, another extension) renders.
    if (this.dragDropManager.consumeExpectedGroupMove(group.id)) return;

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
          if (!this.groupManager.consumeFoldEcho(group.id, group.collapsed)) {
            group.collapsed
              ? this.groupManager.collapseGroup(groupContainer, group.id)
              : this.groupManager.expandGroup(groupContainer, group.id);
            this.groupManager.persistFold(group.id, group.collapsed);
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
    this.tabManager.noteStructureChange(group.windowId); // before the first await (A2)
    const win = await chrome.windows.getCurrent();
    if (group.windowId !== win.id) return;

    if (DEBUG) logInfo(E_TYPE, 'chrome.tabGroups.onRemoved');

    const groupId = group.id;
    const groupStates = this.groupManager.groupStates;
    if (groupId in groupStates) {
      delete groupStates[groupId];
      this.groupManager.persistFold(groupId, null);
    }
    // An empty box goes alone, in the same step as the check: a redraw would replace the line that has the keyboard focus
    // (the tab that left the group), and the box shows nothing else that could be out of date. Any other case, a line still
    // in the box or no box, may mean the page is behind Chrome, and renders as before.
    if (!this.groupManager.removeEmptyGroup(groupId)) this.debounceRenderTabs();
    // A drag whose own row sat in the box that went has lost its source (a render does the same check); a drag whose
    // marker was in it goes on.
    else this.dragDropManager.cancelIfOriginGone();
  }
}
