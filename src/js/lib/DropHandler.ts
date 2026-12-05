/**
 * What happens when a dragged tab or group is dropped: the Chrome calls that move it, group or ungroup it, and the
 * DOM clean-up after the drop.
 * Does not start drags or handle drag events (see DragDropManager) and does not draw the placeholder (see DragPlaceholder).
 */
import { GroupManager } from './GroupManager';
import type { DragState } from './DragDropManager';
import type { DragPlaceholder } from './DragPlaceholder';
import { logError, DEBUG, logInfo } from './logging';

const E_TYPE = 'DropHandler';

/** Applies a drop to the DOM and to Chrome. */
export class DropHandler {
  public suppressOnMoved: boolean = false; // Suppresses moved events during tab repositioning

  /**
   * @param container - The root container element (#tabs-container).
   * @param groupManager - Instance managing group-related operations.
   * @param dragState - The drag state owned by DragDropManager.
   * @param dragPlaceholder - The placeholder of the drag.
   * @param resetDragState - DragDropManager's reset after a drop.
   */
  constructor(
    private container: HTMLDivElement,
    private readonly groupManager: GroupManager,
    private dragState: DragState,
    private dragPlaceholder: DragPlaceholder,
    private resetDragState: (element: HTMLElement) => void,
  ) {}

  /**
   * Processes drop logic based on whether a group or tab was dropped.
   * @param element - The dropped element.
   * @param targetContainer - The container where the element was dropped.
   */
  public handleDropLogic(element: HTMLElement, targetContainer: HTMLElement): void {
    if (this.dragState.isGroupDrag) {
      this.handleGroupDrop(element);
    } else {
      this.handleTabDrop(element, targetContainer);
    }
  }

  /**
   * Finalizes the drop by updating the UI and resetting temporary states.
   * @param targetContainer - The container where the drop occurred.
   */
  public finalizeDrop(targetContainer: HTMLElement): void {
    const draggedElement = this.dragState.draggedElement;
    if (!draggedElement) throw new Error('Unexpected: draggedElement is null');

    this.finalizeGroupDrop(targetContainer);
    this.updateDomIndices(this.container);
    this.dragPlaceholder.removePlaceholder();
    this.resetDragState(draggedElement);
    if (DEBUG) logInfo(E_TYPE, 'Drop finalized in container');
  }

  /**
   * Finalizes group-specific adjustments after a drop.
   * @param targetContainer - The container where the drop occurred.
   */
  private finalizeGroupDrop(targetContainer: HTMLElement): void {
    const groupContainer = targetContainer.closest('.tab-group-container') as HTMLElement | null;
    if (groupContainer) {
      const content = groupContainer.querySelector('.tab-group-content') as HTMLElement;
      this.groupManager.adjustGroupHeight(content);
    }
  }

  /**
   * Handles dropping a group, updating its position via Chrome API.
   * @param element - The group element being dropped.
   */
  private handleGroupDrop(element: HTMLElement): void {
    const groupId = parseInt(element.dataset['groupId'] || '', 10);
    const firstTab = element.querySelector('.data-container') as HTMLElement | null;
    const tabs = Array.from(element.querySelectorAll('.data-container')) as HTMLElement[];
    this.dragState.tabIdsInMove = tabs.map((tab) => parseInt(tab.dataset['tabId'] || '', 10));
    const tabNodes = Array.from(document.querySelectorAll('.data-container')) as HTMLElement[];
    const newIndex = firstTab ? tabNodes.indexOf(firstTab) : -1;

    if (!isNaN(groupId) && newIndex !== -1) {
      // https://developer.chrome.com/docs/extensions/reference/api/tabGroups#method-move
      chrome.tabGroups.move(groupId, { index: newIndex }).catch((err: unknown) => {
        logError(E_TYPE, `Failed to move group ${groupId}:`, err);
        // The tabs will not move, so no onMoved events will arrive to clear them.
        this.dragState.tabIdsInMove = [];
      });
      if (DEBUG) logInfo(E_TYPE, 'Moved group:', `${groupId}, to index: ${newIndex}`);
    }
  }

  /**
   * Handles dropping a tab, updating its position and group membership.
   * @param element - The tab element being dropped.
   * @param targetContainer - The container where the tab was dropped.
   */
  private handleTabDrop(element: HTMLElement, targetContainer: HTMLElement): void {
    const tabId = parseInt(element.dataset['tabId'] || '', 10);
    if (isNaN(tabId)) return;

    const tabNodes = Array.from(document.querySelectorAll('.data-container')) as HTMLElement[];
    const newIndex = tabNodes.indexOf(element);

    this.suppressOnMoved = true;
    // https://developer.chrome.com/docs/extensions/reference/api/tabs#method-move
    chrome.tabs
      .move(tabId, { index: newIndex })
      .then((movedTab) => {
        if (movedTab) this.updateTabGroup(tabId, targetContainer, movedTab.groupId);
      })
      .catch((err: unknown) => logError(E_TYPE, 'Error moving tab:', err))
      // N2: whether the move worked or not, onMoved is only ignored for 500 ms.
      .finally(() => setTimeout(() => (this.suppressOnMoved = false), 500));
    if (DEBUG) logInfo(E_TYPE, 'Moved tab:', `${tabId} to index: ${newIndex}`);
  }

  /**
   * Updates a tab's group membership after dropping.
   * @param tabId - The ID of the moved tab.
   * @param targetContainer - The drop target container.
   * @param currentGroupId - The tab's current group ID.
   */
  private updateTabGroup(tabId: number, targetContainer: HTMLElement, currentGroupId: number): void {
    if (targetContainer.classList.contains('tab-group-content')) {
      const groupId = parseInt(targetContainer.parentElement!.dataset['groupId'] || '', 10);
      if (!isNaN(groupId) && currentGroupId !== groupId) {
        chrome.tabs
          .group({ tabIds: [tabId], groupId })
          .catch((err) => logError(E_TYPE, `Failed to group tab ${tabId} into group ${groupId}`, err));
        if (DEBUG) logInfo(E_TYPE, 'Grouped tab:', `${tabId} into group: ${groupId}`);
      }
    } else if (currentGroupId !== -1) {
      chrome.tabs.ungroup(tabId).catch((err) => logError(E_TYPE, `Failed to ungroup tab ${tabId}`, err));
      if (DEBUG) logInfo(E_TYPE, 'Ungrouped tab:', tabId);
    }
  }

  /**
   * Updates DOM indices for tabs after a drop to maintain order.
   * @param container - The container with reordered tabs.
   */
  private updateDomIndices(container: HTMLElement): void {
    const tabElements = container.querySelectorAll('.data-container') as NodeListOf<HTMLElement>;
    tabElements.forEach((el, index) => (el.dataset['tabIndex'] = index.toString()));
    if (DEBUG) logInfo(E_TYPE, 'Updated DOM indices for', `${tabElements.length} tabs`);
  }
}
