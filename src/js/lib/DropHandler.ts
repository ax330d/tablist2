/**
 * What happens when a dragged tab or group is dropped: the Chrome calls that move it, group or ungroup it, and the
 * DOM clean-up after the drop.
 * Does not start drags or handle drag events (see DragDropManager) and does not draw the placeholder (see DragPlaceholder).
 */
import { GroupManager } from './GroupManager';
import type { DragState } from './DragDropManager';
import type { DragPlaceholder } from './DragPlaceholder';
import type { DropVerdict } from './DropPlaces';
import { logError, DEBUG, logInfo } from './logging';

const E_TYPE = 'DropHandler';

/** One move this page asked Chrome for; see `DropHandler.expectedMoves`. */
interface ExpectedMove {
  toIndex: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Applies a drop to the DOM and to Chrome. */
export class DropHandler {
  /**
   * Tabs this page asked Chrome to move whose `onMoved` echo has not arrived. Each entry belongs to one move
   * operation: the strip index it asked for, and the timer that gives it up (null while the move is still running).
   * Whatever ends an operation (its echo, its timer, its failure) touches only its own entry.
   */
  private expectedMoves = new Map<number, ExpectedMove>();
  /** Re-reads the tabs after a change that did not work, so the list shows what Chrome has. */
  private reconcile: () => void = () => {};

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
   * @param reconcile - Called when a drop failed in Chrome: it schedules a render of the real tab order.
   */
  public setReconcile(reconcile: () => void): void {
    this.reconcile = reconcile;
  }

  /**
   * Tells whether an `onMoved` of a tab is the echo of this page's own move of that tab, and uses it up.
   * @param tabId - The moved tab.
   * @param toIndex - Where the event says it went; an event to any other index is somebody else's move.
   * @returns `true` once per expected move; a move of any other tab, to another index, or a second move, is foreign.
   */
  public consumeExpectedMove(tabId: number, toIndex: number): boolean {
    if (this.expectedMoves.get(tabId)?.toIndex !== toIndex) return false;
    this.forgetExpectedMove(tabId);
    return true;
  }

  /** Drops the expectation of a tab; `only` limits it to that operation's own entry. */
  private forgetExpectedMove(tabId: number, only?: ExpectedMove): void {
    const move = this.expectedMoves.get(tabId);
    if (!move || (only && move !== only)) return;
    if (move.timer) clearTimeout(move.timer);
    this.expectedMoves.delete(tabId);
  }

  /**
   * Makes a drop that was not refused: the row goes in front of the box and Chrome is told, unless the box is at the row's
   * own place (`stays`), where nothing moves in the page or in Chrome. Runs inside the drop's slide (`DragMotion.drop`).
   * @param verdict - From `DragPlaceholder.verdict`, never `refused`.
   * @param dropped - The dragged row or group.
   * @param marker - The drop placeholder.
   * @param targetContainer - The box's parent: the list or the content of a group.
   */
  public apply(
    verdict: Exclude<DropVerdict, 'refused'>,
    dropped: HTMLElement,
    marker: Element,
    targetContainer: HTMLElement,
  ): void {
    if (verdict === 'moves') {
      targetContainer.insertBefore(dropped, marker);
      this.handleDropLogic(dropped, targetContainer);
    }
    this.finalizeDrop(targetContainer);
  }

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
        this.reconcile();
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

    // A drop that leaves the tab where it is makes Chrome send no `onMoved`: nothing to expect, and nothing that
    // could swallow the next real move of this tab (M3 re-check item 7). The tab's index in the list is still the one
    // from before the drop here; `finalizeDrop` renumbers it afterwards.
    const stationary = element.dataset['tabIndex'] === String(newIndex);
    this.forgetExpectedMove(tabId);
    const expected: ExpectedMove | null = stationary ? null : { toIndex: newIndex, timer: null };
    if (expected) this.expectedMoves.set(tabId, expected);
    // https://developer.chrome.com/docs/extensions/reference/api/tabs#method-move
    chrome.tabs
      .move(tabId, { index: newIndex })
      .then((movedTab) => {
        // N2: the echo is expected for 500 ms after the move; if it came already the entry is gone.
        if (expected && this.expectedMoves.get(tabId) === expected) {
          expected.timer = setTimeout(() => this.forgetExpectedMove(tabId, expected), 500);
        }
        if (!movedTab) return;
        // Chrome put the tab at another index than the one the list shows (a pinned tab moved or a tab pinned while
        // the drag was on): the list is wrong, and when the tab ended where it was no `onMoved` comes to say so.
        if (movedTab.index !== newIndex) this.reconcile();
        this.updateTabGroup(tabId, targetContainer, movedTab.groupId);
      })
      .catch((err: unknown) => {
        logError(E_TYPE, `Error moving tab ${tabId}:`, err);
        // No move happened, so no echo will come; the list shows a drop that Chrome did not make.
        if (expected) this.forgetExpectedMove(tabId, expected);
        this.reconcile();
      });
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
        chrome.tabs.group({ tabIds: [tabId], groupId }).catch((err) => {
          logError(E_TYPE, `Failed to group tab ${tabId} into group ${groupId}`, err);
          this.reconcile();
        });
        if (DEBUG) logInfo(E_TYPE, 'Grouped tab:', `${tabId} into group: ${groupId}`);
      }
    } else if (currentGroupId !== -1) {
      chrome.tabs.ungroup(tabId).catch((err) => {
        logError(E_TYPE, `Failed to ungroup tab ${tabId}`, err);
        this.reconcile();
      });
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
