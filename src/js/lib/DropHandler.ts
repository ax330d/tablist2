/**
 * What happens when a dragged tab or group is dropped: the Chrome calls that move it, group or ungroup it, and the
 * DOM clean-up after the drop.
 * Does not start drags or handle drag events (see DragDropManager) and does not draw the placeholder (see DragPlaceholder).
 */
import { GroupManager } from './GroupManager';
import type { DragState } from './DragDropManager';
import type { DragPlaceholder } from './DragPlaceholder';
import type { DropVerdict } from './DropPlaces';
import { ExpectedMoves } from './ExpectedMoves';
import { NO_GROUP, planDrop, tabIsAsMoved, type DropPlan, type DropRequest } from './DropTarget';
import { logError, DEBUG, logInfo } from './logging';

const E_TYPE = 'DropHandler';

/** A drop that is made: `planDrop` answered something other than "cancel". */
type DropMove = Exclude<DropPlan, { action: 'cancel' }>;

/** Applies a drop to the DOM and to Chrome. */
export class DropHandler {
  /**
   * The moves this page asked Chrome for whose `onMoved` has not come yet: of tabs (a dropped tab, or the tabs of a dropped
   * group) and of groups. See ExpectedMoves.
   */
  private readonly tabEchoes = new ExpectedMoves();
  private readonly groupEchoes = new ExpectedMoves();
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
   * @param toIndex - Where the event says it went; an event to an index the move does not reach is somebody else's move.
   * @returns `true` once per expected move; a move of any other tab, to another index, or a second move, is foreign.
   */
  public consumeExpectedMove(tabId: number, toIndex: number): boolean {
    return this.tabEchoes.consume(tabId, toIndex);
  }

  /**
   * Tells whether a `tabGroups.onMoved` is the echo of this page's own move of that group, and uses it up.
   * @param groupId - The moved group.
   */
  public consumeExpectedGroupMove(groupId: number): boolean {
    return this.groupEchoes.consume(groupId);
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
   * Starts the Chrome side of a drop: reads what the dropped row stands next to, now, while the DOM is as the drop left it,
   * then decides and sends in the background (see DropTarget).
   * @param element - The dropped element.
   * @param targetContainer - The container where the element was dropped.
   */
  public handleDropLogic(element: HTMLElement, targetContainer: HTMLElement): void {
    const request = this.requestFor(element, targetContainer);
    if (!request) return;
    this.commit(request).catch((err: unknown) => {
      logError(E_TYPE, 'The drop failed:', err);
      this.reconcile();
    });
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
   * What the page knows of the drop, as ids: the dragged tab or group, and the tabs right before and right after it in the
   * list. No element is kept: the Chrome reads that follow are awaited and the DOM goes on.
   * @returns The request, or null when the dragged row has no usable id.
   */
  private requestFor(element: HTMLElement, targetContainer: HTMLElement): DropRequest | null {
    const kind = this.dragState.isGroupDrag ? 'group' : 'tab';
    const rows = Array.from(document.querySelectorAll<HTMLElement>('.data-container'));
    const block = kind === 'group' ? rows.filter((row) => element.contains(row)) : [element];
    const tabIds = block.map((row) => parseInt(row.dataset['tabId'] || '', 10));
    const id = parseInt((kind === 'group' ? element.dataset['groupId'] : element.dataset['tabId']) || '', 10);
    const destGroupId = targetContainer.classList.contains('tab-group-content')
      ? parseInt(targetContainer.parentElement?.dataset['groupId'] || '', 10)
      : NO_GROUP;
    if (isNaN(id) || isNaN(destGroupId) || !tabIds.length || tabIds.some(isNaN)) return null;
    const at = rows.indexOf(block[0] as HTMLElement);
    const idOf = (row: HTMLElement | undefined): number | null =>
      row ? parseInt(row.dataset['tabId'] || '', 10) : null;
    return { kind, id, tabIds, prevTabId: idOf(rows[at - 1]), nextTabId: idOf(rows[at + block.length]), destGroupId };
  }

  /** Decides the drop from Chrome's strip and makes it; a drop that cannot be made as the list shows it asks for the list again. */
  private async commit(request: DropRequest): Promise<void> {
    const plan = await planDrop(request);
    if (plan.action === 'cancel') {
      logInfo(E_TYPE, `The drop is cancelled: ${plan.reason}`);
      this.reconcile();
      return;
    }
    if (request.kind === 'group') await this.moveGroup(request, plan);
    else await this.moveTab(request, plan);
  }

  /**
   * Moves a dropped group with `tabGroups.move`; its tabs and the group itself are expected back as echoes. A group that is
   * already where the box is (`stay`) sends nothing and expects nothing.
   */
  private async moveGroup(request: DropRequest, plan: DropMove): Promise<void> {
    if (plan.action === 'stay') return;
    const groupId = request.id;
    // Each member's `onMoved` ends in the span the group occupies afterwards (observed, Chrome for Testing 159, groups of 2
    // and 3 tabs moved up, down, to the top and to the end; not stated on developer.chrome.com).
    const span = { lo: plan.target, hi: plan.target + request.tabIds.length - 1 };
    const tabs = request.tabIds.map((tabId) => ({ tabId, expected: this.tabEchoes.expect(tabId, span) }));
    const expected = this.groupEchoes.expect(groupId);
    try {
      // https://developer.chrome.com/docs/extensions/reference/api/tabGroups#method-move
      await chrome.tabGroups.move(groupId, { index: plan.target });
      tabs.forEach(({ tabId, expected }) => this.tabEchoes.settle(tabId, expected));
      this.groupEchoes.settle(groupId, expected);
    } catch (err) {
      logError(E_TYPE, `Failed to move group ${groupId}:`, err);
      // The tabs will not move, so no onMoved events will arrive to use the entries up.
      tabs.forEach(({ tabId, expected }) => this.tabEchoes.forget(tabId, expected));
      this.groupEchoes.forget(groupId, expected);
      this.reconcile();
    }
    if (DEBUG) logInfo(E_TYPE, 'Moved group:', `${groupId}, to index: ${plan.target}`);
  }

  /**
   * Moves a dropped tab with `tabs.move` and then changes its group if the drop did. A tab that is already where the box is
   * (`stay`) is not moved and no echo is expected: it makes no `onMoved`, and an entry would swallow the next real move.
   */
  private async moveTab(request: DropRequest, plan: DropMove): Promise<void> {
    if (plan.action === 'stay') {
      await this.updateTabGroup(request.destGroupId, plan.source);
      return;
    }
    const tabId = request.id;
    const expected = this.tabEchoes.expect(tabId, { lo: plan.target, hi: plan.target });
    try {
      // https://developer.chrome.com/docs/extensions/reference/api/tabs#method-move
      const movedTab = await chrome.tabs.move(tabId, { index: plan.target });
      // N2: the echo is expected for 500 ms after the move; if it came already the entry is gone.
      this.tabEchoes.settle(tabId, expected);
      if (!movedTab) return;
      // Chrome put the tab at another index than the one asked for (a pinned tab moved or a tab pinned while the drag
      // was on): the list is wrong, and when the tab ended where it was no `onMoved` comes to say so.
      if (movedTab.index !== plan.target) this.reconcile();
      await this.updateTabGroup(request.destGroupId, movedTab);
    } catch (err) {
      logError(E_TYPE, `Error moving tab ${tabId}:`, err);
      // No move happened, so no echo will come; the list shows a drop that Chrome did not make.
      this.tabEchoes.forget(tabId, expected);
      this.reconcile();
    }
    if (DEBUG) logInfo(E_TYPE, 'Moved tab:', `${tabId} to index: ${plan.target}`);
  }

  /**
   * Puts the tab into the group of the place it was dropped at, or takes it out of its group, if it is not there yet. The
   * tab is read again first: a tab that was grouped, ungrouped or moved to another window since the move answered is left
   * alone (an older drop must not undo a newer edit) and the list is read again.
   * @param destGroupId - The group of the drop place, `NO_GROUP` for the list.
   * @param current - The tab as the move (or the drop's own read) left it.
   */
  private async updateTabGroup(destGroupId: number, current: chrome.tabs.Tab): Promise<void> {
    const tabId = current.id as number;
    const grouping = destGroupId !== NO_GROUP;
    if (current.groupId === destGroupId) return;
    if (!grouping && current.groupId === NO_GROUP) return;
    if (!(await tabIsAsMoved(current))) {
      logInfo(E_TYPE, `Tab ${tabId} changed since the drop moved it; its group is left alone`);
      this.reconcile();
      return;
    }
    try {
      // https://developer.chrome.com/docs/extensions/reference/api/tabs#method-group
      // https://developer.chrome.com/docs/extensions/reference/api/tabs#method-ungroup
      if (grouping) await chrome.tabs.group({ tabIds: [tabId], groupId: destGroupId });
      else await chrome.tabs.ungroup(tabId);
    } catch (err) {
      logError(
        E_TYPE,
        grouping ? `Failed to group tab ${tabId} into group ${destGroupId}` : `Failed to ungroup tab ${tabId}`,
        err,
      );
      this.reconcile();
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
