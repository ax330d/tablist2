/**
 * Moves the selected tabs and groups to a new window or to another window.
 * Does not own the selection (see DialogManager) and does not build dialogs (see DialogPrompts).
 */
import { logError } from './logging';
import type { DialogPrompts } from './DialogPrompts';
import type { SelectionState } from './DialogManager';

const E_TYPE = 'WindowMover';

/** Window moves for the current selection. */
export class WindowMover {
  /**
   * @param selectionState - The selection owned by DialogManager (shared, read only here).
   * @param prompts - Where the target window is asked for.
   * @param pruneSelection - Drops the tabs and groups that have left the list from the selection (DialogManager).
   *   Called before the window is created and before each group and the tabs are moved, after every dialog and every
   *   `await` in between: a tab or group that was moved to another window meanwhile must not be moved again from here.
   *   Remaining intervals: a tab or group that left whose `onDetached` has not reached the page yet is still in the
   *   list; and `moveToNewWindow` creates the window before its last prune, so when everything left during
   *   `windows.create` the new window stays, with only its own new tab.
   */
  constructor(
    private selectionState: SelectionState,
    private prompts: DialogPrompts,
    private pruneSelection: () => void,
  ) {}

  /** Whether anything is selected that is still in the list (after pruning). */
  private hasSelection(): boolean {
    this.pruneSelection();
    return this.selectionState.selectedTabIds.size > 0 || this.selectionState.selectedGroupIds.size > 0;
  }

  /**
   * Moves selected tabs and/or groups to a new window.
   * https://developer.chrome.com/docs/extensions/reference/api/windows#method-create
   */
  public async moveToNewWindow(): Promise<void> {
    try {
      if (!this.hasSelection()) return; // everything selected left the list while the dialog was open: no empty window
      const newWindow = await chrome.windows.create({});
      // windows.create can resolve with undefined when the window could not be created.
      if (!newWindow?.id) {
        throw new Error('Failed to create window');
      }
      await this.moveSelectionTo(newWindow.id);
    } catch (error) {
      logError(E_TYPE, 'Failed to move tabs/groups to a new window:', error);
      alert('Failed to move tabs/groups to a new window. Please try again.');
    }
  }

  /**
   * Moves selected tabs and/or groups to another window.
   */
  public async moveToOtherWindow(): Promise<void> {
    const targetWindowId = await this.prompts.showWindowSelectionDialog();
    if (!targetWindowId) {
      return;
    }

    try {
      await this.moveSelectionTo(targetWindowId);
    } catch (error) {
      logError(E_TYPE, 'Failed to move tabs/groups to the other window:', error);
      alert('Failed to move tabs/groups to the other window. Please try again.');
    }
  }

  /**
   * Moves the selected groups, one after the other (a later move may depend on an earlier one), then the tabs.
   * Rejects when a group or tab is already gone; the caller reports it.
   * https://developer.chrome.com/docs/extensions/reference/api/tabGroups#method-move
   * https://developer.chrome.com/docs/extensions/reference/api/tabs#method-move
   */
  private async moveSelectionTo(windowId: number): Promise<void> {
    // The window may have been created or chosen long after the selection was made: ask again what is still selected.
    if (!this.hasSelection()) return;
    for (const groupIdStr of [...this.selectionState.selectedGroupIds]) {
      this.pruneSelection(); // the previous group's move was awaited; this group or a tab may have left meanwhile
      if (!this.selectionState.selectedGroupIds.has(groupIdStr)) continue;
      const groupId = parseInt(groupIdStr, 10);
      if (!isNaN(groupId)) {
        await chrome.tabGroups.move(groupId, { windowId, index: -1 });
      }
    }
    this.pruneSelection(); // the last group's move was awaited above; a tab may have left meanwhile
    if (this.selectionState.selectedTabIds.size > 0) {
      const tabIds = Array.from(this.selectionState.selectedTabIds).map((id) => parseInt(id, 10));
      await chrome.tabs.move(tabIds, { windowId, index: -1 });
    }
  }
}
