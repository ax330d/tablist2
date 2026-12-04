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
   */
  constructor(
    private selectionState: SelectionState,
    private prompts: DialogPrompts,
  ) {}

  /**
   * Moves selected tabs and/or groups to a new window.
   */
  public async moveToNewWindow(): Promise<void> {
    try {
      // Create new window first
      const newWindow = await new Promise<chrome.windows.Window>((resolve, reject) => {
        chrome.windows.create({}, (window) => {
          if (chrome.runtime.lastError || !window) {
            reject(chrome.runtime.lastError || new Error('Failed to create window'));
          } else {
            resolve(window);
          }
        });
      });

      if (!newWindow.id) {
        throw new Error('Failed to get new window ID');
      }

      // Move selected groups
      for (const groupIdStr of this.selectionState.selectedGroupIds) {
        const groupId = parseInt(groupIdStr, 10);
        if (!isNaN(groupId)) {
          await new Promise<void>((resolve, reject) => {
            chrome.tabGroups.move(groupId, { windowId: newWindow.id!, index: -1 }, () => {
              if (chrome.runtime.lastError) {
                reject(chrome.runtime.lastError);
              } else {
                resolve();
              }
            });
          });
        }
      }

      // Move selected individual tabs
      if (this.selectionState.selectedTabIds.size > 0) {
        const tabIds = Array.from(this.selectionState.selectedTabIds).map((id) => parseInt(id, 10));
        await new Promise<void>((resolve, reject) => {
          chrome.tabs.move(tabIds, { windowId: newWindow.id!, index: -1 }, () => {
            if (chrome.runtime.lastError) {
              reject(chrome.runtime.lastError);
            } else {
              resolve();
            }
          });
        });
      }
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
      // Move selected groups
      for (const groupIdStr of this.selectionState.selectedGroupIds) {
        const groupId = parseInt(groupIdStr, 10);
        if (!isNaN(groupId)) {
          await new Promise<void>((resolve, reject) => {
            chrome.tabGroups.move(groupId, { windowId: targetWindowId, index: -1 }, () => {
              if (chrome.runtime.lastError) {
                reject(chrome.runtime.lastError);
              } else {
                resolve();
              }
            });
          });
        }
      }

      // Move selected individual tabs
      if (this.selectionState.selectedTabIds.size > 0) {
        const tabIds = Array.from(this.selectionState.selectedTabIds).map((id) => parseInt(id, 10));
        await new Promise<void>((resolve, reject) => {
          chrome.tabs.move(tabIds, { windowId: targetWindowId, index: -1 }, () => {
            if (chrome.runtime.lastError) {
              reject(chrome.runtime.lastError);
            } else {
              resolve();
            }
          });
        });
      }
    } catch (error) {
      logError(E_TYPE, 'Failed to move tabs/groups to the other window:', error);
      alert('Failed to move tabs/groups to the other window. Please try again.');
    }
  }
}
