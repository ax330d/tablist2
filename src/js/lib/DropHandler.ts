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
import { NO_GROUP, isStillPlaced, planDrop, type DropPlan, type DropRequest, type ListRow } from './DropTarget';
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
   * The drops go to Chrome one at a time: a drop starts its read of the strip when the one before has finished, whether it
   * succeeded or not (every step of `run` handles its own failure, so the chain never rejects).
   */
  private queue: Promise<void> = Promise.resolve();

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
   * What Chrome is told is taken from the list before the row is put in it: the insertion changes the row's group.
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
      const anchor = this.anchorFor(dropped, marker, targetContainer);
      const request = this.requestFor(dropped, anchor, targetContainer);
      targetContainer.insertBefore(dropped, anchor);
      if (request) this.handleDropLogic(request, dropped);
    }
    this.finalizeDrop(targetContainer);
  }

  /**
   * The element the dropped row goes before. It is the box, except for a pinned tab dropped in the list: the place after the
   * last pinned tab can be drawn behind hidden TabList rows (Hide TabList), and a pinned tab behind an unpinned one is a
   * place Chrome does not take, so the row goes before the first hidden row that is not pinned.
   */
  private anchorFor(dropped: HTMLElement, marker: Element, targetContainer: HTMLElement): Element {
    if (this.dragState.isGroupDrag || dropped.dataset['pinned'] !== 'true' || targetContainer !== this.container)
      return marker;
    let anchor = marker;
    for (let row = marker.previousElementSibling; row?.classList.contains('hidden'); row = row.previousElementSibling) {
      if ((row as HTMLElement).dataset['pinned'] !== 'true') anchor = row;
    }
    return anchor;
  }

  /**
   * Sends a drop to Chrome in the background, behind the drops before it (see DropTarget for what is decided).
   * @param request - The drop, taken from the list before the row was put in it.
   * @param dropped - The dropped element. Its only use is to tell, once the drop is done, whether the list was drawn again
   *   meanwhile: a render empties the list first, so a row that was put in place before it is out of the document after
   *   it, and every render that ran between the row's insertion and the end of the drop took the tabs from Chrome before
   *   the drop's own move, or while it was being made. The list is then read again. No other read of the element is made.
   */
  public handleDropLogic(request: DropRequest, dropped: HTMLElement): void {
    this.queue = this.queue.then(async () => {
      try {
        await this.commit(request);
      } catch (err) {
        logError(E_TYPE, 'The drop failed:', err);
        this.reconcile();
      }
      if (!dropped.isConnected) this.reconcile();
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
   * What the page knows of the drop, as ids and flags: every row of the list in document order with its group and pin, the
   * dragged block, and where the block goes. No element is kept: the Chrome reads that follow are awaited and the DOM goes on.
   * @param anchor - The element the dropped row will be put before (rows after it in the document are after the gap).
   * @returns The request, or null when the dragged row has no usable id.
   */
  private requestFor(element: HTMLElement, anchor: Element, targetContainer: HTMLElement): DropRequest | null {
    const kind = this.dragState.isGroupDrag ? 'group' : 'tab';
    const all = Array.from(this.container.querySelectorAll<HTMLElement>('.data-container'));
    const inBlock = (row: HTMLElement): boolean => (kind === 'group' ? element.contains(row) : row === element);
    const rowOf = (row: HTMLElement): ListRow => ({
      tabId: parseInt(row.dataset['tabId'] || '', 10),
      groupId: parseInt(row.closest<HTMLElement>('.tab-group-container')?.dataset['groupId'] || `${NO_GROUP}`, 10),
      pinned: row.dataset['pinned'] === 'true',
    });
    const block = all.filter(inBlock).map(rowOf);
    const rest = all.filter((row) => !inBlock(row));
    const rows = rest.map(rowOf);
    // The first row that is not the block and that is the anchor itself or comes after it.
    const following = rest.findIndex(
      (row) => row === anchor || !!(anchor.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING),
    );
    const id = parseInt((kind === 'group' ? element.dataset['groupId'] : element.dataset['tabId']) || '', 10);
    const destGroupId = targetContainer.classList.contains('tab-group-content')
      ? parseInt(targetContainer.parentElement?.dataset['groupId'] || '', 10)
      : NO_GROUP;
    const valid = (row: ListRow): boolean => !isNaN(row.tabId) && !isNaN(row.groupId);
    if (isNaN(id) || isNaN(destGroupId) || !block.length || !block.every(valid) || !rows.every(valid)) return null;
    return { kind, id, block, rows, at: following === -1 ? rows.length : following, destGroupId };
  }

  /**
   * Decides the drop from Chrome's strip and makes it; a drop that cannot be made as the list shows it asks for the list again.
   * Two things stay as they are, because Chrome offers no call that does better: there is no atomic "move if unchanged", so
   * a change made between the strip's read and the move call is not seen; and when the group that a tab was to join is gone
   * after the move, the tab stays where the move put it and the list is read again.
   */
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
    const span = { lo: plan.target, hi: plan.target + request.block.length - 1 };
    const tabs = request.block.map(({ tabId }) => ({ tabId, expected: this.tabEchoes.expect(tabId, span) }));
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
      await this.updateTabGroup(request, plan.source);
      return;
    }
    const tabId = request.id;
    const expected = this.tabEchoes.expect(tabId, { lo: plan.target, hi: plan.target });
    try {
      // https://developer.chrome.com/docs/extensions/reference/api/tabs#method-move
      const movedTab = await chrome.tabs.move(tabId, { index: plan.target });
      if (movedTab && movedTab.index !== plan.target) {
        // Chrome put the tab at another index than the one asked for (a tab was pinned, or the strip changed, between the
        // read and the call). The entry is this operation's own and is given up now: a later real move of the tab to the index
        // that was asked for is somebody else's and must not be taken for the echo. The list is wrong, and when the tab ended
        // where it was no `onMoved` comes to say so. The group is left alone: it was decided for another place.
        this.tabEchoes.forget(tabId, expected);
        this.reconcile();
        return;
      }
      // N2: the echo is expected for 500 ms after the move; if it came already the entry is gone.
      this.tabEchoes.settle(tabId, expected);
      if (!movedTab) return;
      await this.updateTabGroup(request, movedTab);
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
   * strip is read again first (`isStillPlaced`), also when no move was needed: a tab that was pinned, moved, grouped or
   * whose place changed since `current` was read is left alone (an older drop must not undo a newer edit) and the list is
   * read again.
   * @param request - The drop.
   * @param current - The tab as the move returned it, or as the drop's own read had it when no move was needed.
   */
  private async updateTabGroup(request: DropRequest, current: chrome.tabs.Tab): Promise<void> {
    const tabId = request.id;
    const destGroupId = request.destGroupId;
    if (current.groupId === destGroupId) return;
    if (!(await isStillPlaced(request, current))) {
      logInfo(E_TYPE, `Tab ${tabId} changed since the drop read it; its group is left alone`);
      this.reconcile();
      return;
    }
    const grouping = destGroupId !== NO_GROUP;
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
