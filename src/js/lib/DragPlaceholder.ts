/**
 * The drop placeholder and the list of drop positions of a drag: where a dragged tab or group can land, which
 * one is nearest to the pointer, and the placeholder element shown there.
 * Does not start or end drags and does not talk to Chrome (see DragDropManager and DropHandler).
 */
import type { DragState } from './DragDropManager';
import { assertElement, logError, DEBUG, logInfo } from './logging';

const E_TYPE = 'DragPlaceholder';

/**
 * A pre-calculated position where a dragged element can be dropped. All numbers are document coordinates (the box
 * in the viewport plus the scroll offset) taken once when the drag starts, so they do not move when the placeholder
 * takes space or the page scrolls.
 */
export interface DragPosition {
  element: HTMLElement; // The data-container element
  position: 'before' | 'after'; // Where the drop would occur relative to the element
  y: number; // The edge of the element this position stands for: its top for 'before', its bottom for 'after'
  top: number; // Top of the element
  bottom: number; // Bottom of the element
}

/**
 * Within the top 20 % of its box a pointer drops before an element whose top edge is the nearest one; below that it
 * drops after it. Only 'before' edges (the first row, the first tab of an open group) are ever nearest with the
 * pointer this high, so the fraction decides there and nowhere else; when the nearest edge is a bottom edge, the
 * drop is after that element, wherever the pointer is.
 */
const BEFORE_FRACTION = 0.2;

/**
 * Index of the position whose edge is nearest to `pointerY` on the rows as they are shown now; the first one on a tie;
 * -1 without a position. The marker (index `marker`, -1 without one) takes `gap` px, so its own edge is the stretch
 * `[y, y + gap]` (distance 0 inside it) and every edge after it in document order is `gap` lower than at drag start;
 * edges before it have not moved.
 * @param onlyConnected - Skip the positions whose row has left the list.
 */
function nearest(
  positions: readonly DragPosition[],
  pointerY: number,
  marker: number,
  gap: number,
  onlyConnected: boolean,
): number {
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < positions.length; i++) {
    const pos = positions[i]!;
    if (onlyConnected && !pos.element.isConnected) continue;
    let distance: number;
    if (marker < 0 || i < marker) distance = Math.abs(pointerY - pos.y);
    else if (i === marker) distance = Math.max(pos.y - pointerY, pointerY - pos.y - gap, 0);
    else distance = Math.abs(pointerY - pos.y - gap);
    if (distance < bestDistance) {
      best = i;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * The drop position for a pointer height, on the rows as they are shown (docs/design.md §5). The marker takes `gap`
 * px and pushes the rows after it down, so the nearest edge is looked for among the drag-start edges with those after
 * the marker moved down by `gap`, and the marker's own edge standing for the whole stretch it occupies. Going down
 * the marker therefore moves on later than the drag-start geometry says, going up exactly as it does: the same
 * pointer height can give two places, and once the marker has moved the same pointer gives the same place again.
 * Then, as before, a nearest top edge means "before" only within the top fifth of that row's box, as it is shown; the
 * rest of the row means after it. No layout is read. A row that has left the list is not a drop place; the nearest
 * one still there is.
 * @param positions - The positions from `buildDragPositions`, in document order.
 * @param pointerY - The pointer height in document coordinates (`MouseEvent.pageY`).
 * @param current - The place of the marker as it is shown (a member of `positions`), or null when none is shown.
 * @param gap - How far the marker pushes the rows after it down, in px (ignored without a marker).
 * @returns A member of `positions`, or null without a position whose row is in the list.
 */
export function pickDropPosition(
  positions: readonly DragPosition[],
  pointerY: number,
  current: DragPosition | null = null,
  gap: number = 0,
): DragPosition | null {
  const marker = current ? positions.indexOf(current) : -1;
  const shift = marker < 0 ? 0 : gap;
  let index = nearest(positions, pointerY, marker, shift, false);
  // The common case reads one flag; only after a row has left the list is the search made again without such rows.
  if (index >= 0 && !positions[index]!.element.isConnected) index = nearest(positions, pointerY, marker, shift, true);
  const closest = positions[index];
  if (!closest) return null;
  // The bottom edge of a row is the nearest one for a pointer above it only when the places before it were taken away
  // (the pinned boundary, a row that left the list): the drop is after that row.
  if (closest.position === 'after') return closest;
  // The row is shown `shift` lower when the marker is before it (at its own top edge or above).
  const shownTop = closest.top + (marker >= 0 && index >= marker ? shift : 0);
  if (pointerY < shownTop + (closest.bottom - closest.top) * BEFORE_FRACTION) return closest;
  return (
    positions.find((pos) => pos.element === closest.element && pos.position === 'after') ?? {
      ...closest,
      position: 'after',
      y: closest.bottom,
    }
  );
}

/** Owns the drop positions, the current drop zone and the single reusable placeholder element. */
export class DragPlaceholder {
  public dragPositions: DragPosition[] = []; // Pre-calculated drop positions for efficient lookup
  public placeholder: HTMLDivElement | null = null; // Single reusable placeholder element
  public currentDropZone: DragPosition | null = null; // Current drop position
  private tabHeight: number = 0;
  /** How far the placeholder pushes the rows after it down, in px, measured when it was shown; 0 while none is shown. */
  private gap = 0;

  private readonly DEFAULT_TAB_HEIGHT_PX = 80;
  private readonly PLACEHOLDER_HEIGHT_FACTOR = 0.5;

  /**
   * @param container - The root container element (#tabs-container).
   * @param dragState - The drag state owned by DragDropManager.
   */
  constructor(
    private container: HTMLDivElement,
    private dragState: DragState,
  ) {}

  /**
   * Builds the drop positions in one read phase at drag start: the box of each place's row (twice for the first row and
   * for the first tab of each open group: once per edge), the scroll offset once and the height of a row for the
   * placeholder. Choosing a place during the drag reads no layout (the `dragleave` handler still reads the list's box).
   * `window.scrollY` is the document's scroll offset: https://developer.mozilla.org/en-US/docs/Web/API/Window/scrollY
   * @returns Array of pre-calculated drop positions.
   */
  public buildDragPositions(): DragPosition[] {
    const positions: DragPosition[] = [];
    const elements = Array.from(this.container.children) as HTMLElement[];
    this.getTabHeight(this.container);

    if (elements.length === 0) return positions;
    const scrollY = window.scrollY;
    const add = (element: HTMLElement, position: 'before' | 'after') => {
      const rect = element.getBoundingClientRect();
      const top = rect.top + scrollY;
      const bottom = rect.bottom + scrollY;
      positions.push({ element, position, y: position === 'before' ? top : bottom, top, bottom });
    };

    const firstElement = elements[0];
    assertElement(firstElement, 'Element is null or undefined!');
    add(firstElement, 'before');

    elements.forEach((element) => {
      if (
        element.classList.contains('tab-group-container') &&
        !this.dragState.isGroupDrag &&
        !element.classList.contains('collapsed')
      ) {
        const groupContent = element.querySelector('.tab-group-content') as HTMLElement | null;
        if (groupContent) {
          const groupTabs = Array.from(groupContent.children) as HTMLElement[];
          groupTabs.forEach((tab, index) => {
            if (index === 0) add(tab, 'before');
            add(tab, 'after');
          });
        }
      }
      add(element, 'after');
    });
    const allowed = this.onSourceSideOfPinnedBoundary(positions, elements);
    if (DEBUG) logInfo(E_TYPE, 'Built drag positions:', `${allowed.length} of ${positions.length}`);
    return allowed;
  }

  /**
   * Keeps the positions on the dragged row's side of the pinned boundary. Chrome keeps pinned tabs before the others
   * and moves a tab that is dropped on the wrong side of the boundary to it, so a place beyond it would be shown and
   * then not taken. Observed in Chrome for Testing 159: `tabs.move` to an index before the last pinned tab puts an
   * unpinned tab at the first unpinned index (the tabs.move page of developer.chrome.com does not state this; the
   * rule is in Chromium's tab_strip_model.cc, https://chromium.googlesource.com/chromium/src/+/5369596de2bbd4cb130284f1aa271f1f0a12b75a/chrome/browser/ui/tabs/tab_strip_model.cc).
   * A pinned tab keeps the places among the pinned rows (before the first one, after each); a tab that is not pinned,
   * or a group, keeps those after the last pinned row and below. Pinned rows are always direct children of the list
   * (a pinned tab is never in a group). Reads `data-pinned` only, so no layout.
   */
  private onSourceSideOfPinnedBoundary(positions: DragPosition[], elements: HTMLElement[]): DragPosition[] {
    const isPinned = (element: Element): boolean => (element as HTMLElement).dataset['pinned'] === 'true';
    const lastPinned = elements.filter(isPinned).at(-1);
    if (!lastPinned) return positions;
    const dragged = this.dragState.draggedElement;
    const sourcePinned = !this.dragState.isGroupDrag && !!dragged && isPinned(dragged);
    return positions.filter((pos) => {
      if (sourcePinned) return isPinned(pos.element);
      return !isPinned(pos.element) || (pos.element === lastPinned && pos.position === 'after');
    });
  }

  /**
   * Updates the placeholder position based on mouse or keyboard input.
   * For mouse dragging, picks the drop zone for the pointer (see `pickDropPosition`); for keyboard, uses the current index.
   * Adjusts group heights when dropping at the bottom of a group and resets when leaving.
   * @param mouseY - Pointer height in document coordinates (required for mouse dragging, ignored for keyboard).
   * @param isKeyboard - Whether this is a keyboard-driven update (default: false).
   */
  public updatePlaceholderPosition(mouseY?: number, isKeyboard: boolean = false): void {
    let dropZone: DragPosition | null;
    if (isKeyboard) {
      dropZone = this.currentDropZone;
      if (!dropZone) {
        logError(E_TYPE, 'No currentDropZone set for keyboard dragging');
        return;
      }
    } else {
      if (mouseY === undefined) {
        logError(E_TYPE, 'mouseY required for mouse dragging');
        return;
      }
      if (this.dragPositions.length === 0) {
        logError(E_TYPE, 'No drop zone found for mouseY:', mouseY);
        return;
      }
      const marker = this.isShown() ? this.currentDropZone : null;
      dropZone = pickDropPosition(this.dragPositions, mouseY, marker, marker ? this.gap : 0);
      if (!dropZone) {
        // Every row of the positions has left the list (their tabs closed or moved to another window during the drag):
        // nowhere to drop. The placeholder goes, so a release cancels the drop. Expected, not an error.
        this.removePlaceholder();
        this.currentDropZone = null;
        if (DEBUG) logInfo(E_TYPE, 'No drop position: every row left the list');
        return;
      }
    }

    // The keyboard names its position by index and can name a row that has left the list (its tab closed or moved to
    // another window during the drag; the positions are those of the drag start). A row that is gone has no parent to
    // put the placeholder in. This is an expected race, not an error: skipped, logged only while debugging.
    if (!dropZone.element.isConnected) {
      if (DEBUG) logInfo(E_TYPE, 'Drop position skipped: its row left the list');
      return;
    }

    if (
      !isKeyboard &&
      dropZone.element === this.currentDropZone?.element &&
      dropZone.position === this.currentDropZone?.position
    ) {
      if (DEBUG) logInfo(E_TYPE, 'Drop zone unchanged, skipping update');
      return;
    }

    this.removePlaceholder();
    this.showPlaceholder(dropZone);
    this.currentDropZone = dropZone;
    if (!isKeyboard) this.gap = this.measureGap(dropZone);
    if (DEBUG) {
      const info = `${dropZone.position} of element ${dropZone.element.dataset['tabId'] || dropZone.element.dataset['groupId']}`;
      logInfo(E_TYPE, 'Placeholder updated at:', info);
    }
  }

  /**
   * Displays the placeholder at the specified drop position.
   * @param dropZone - The position where the placeholder should appear.
   */
  private showPlaceholder(dropZone: DragPosition): void {
    if (!this.placeholder) {
      const height = this.getTabHeight(this.container);
      this.placeholder = document.createElement('div');
      this.placeholder.className = 'drop-placeholder';
      this.placeholder.style.height = `${height * this.PLACEHOLDER_HEIGHT_FACTOR}px`;
    }

    const parent = dropZone.element.parentNode as HTMLElement;
    if (dropZone.position === 'before') {
      parent.insertBefore(this.placeholder, dropZone.element);
    } else {
      parent.insertBefore(this.placeholder, dropZone.element.nextSibling || null);
    }
    if (DEBUG) logInfo(E_TYPE, 'Placeholder shown at:', dropZone.position);
  }

  /**
   * How far the placeholder just shown at `dropZone` pushed the rows after it down: the shown edge of the next place
   * whose row is in the list and has a box, minus its edge at drag start (one box read per change of place, not per
   * move; the next frame needs that layout anyway). Measured, not assumed: it is 59 px at the default row spacing, 46 px
   * at the very first place (the placeholder's 2 px top margin replaces the row's), and depends on the spacing setting.
   * A hidden row has no box and is skipped. 0 when no place is after it: nothing is pushed.
   */
  private measureGap(dropZone: DragPosition): number {
    const positions = this.dragPositions;
    for (let i = positions.indexOf(dropZone) + 1; i > 0 && i < positions.length; i++) {
      const next = positions[i]!;
      if (!next.element.isConnected) continue;
      const rect = next.element.getBoundingClientRect();
      if (rect.height === 0) continue;
      const shown = (next.position === 'after' ? rect.bottom : rect.top) + window.scrollY;
      const pushed = shown - next.y;
      return Number.isFinite(pushed) ? Math.max(0, pushed) : 0;
    }
    return 0;
  }

  /** Whether the placeholder is in the list: it is not after `removePlaceholder`, nor when the group it was in is gone, nor elsewhere in the page. */
  public isShown(): boolean {
    return this.placeholder !== null && this.container.contains(this.placeholder);
  }

  /**
   * Removes the placeholder from the DOM if it exists.
   */
  public removePlaceholder(): void {
    this.gap = 0;
    if (this.placeholder && this.placeholder.parentNode) {
      this.placeholder.remove();
      if (DEBUG) logInfo(E_TYPE, 'Removed existing placeholder');
    }
  }

  /**
   * Calculates the height of a tab element or returns a default value.
   * @param container - The container to query for tab height.
   * @returns The height of a tab in pixels.
   */
  public getTabHeight(container: HTMLElement): number {
    if (this.tabHeight === 0) {
      this.tabHeight =
        (container.querySelector('.data-container') as HTMLElement | null)?.offsetHeight || this.DEFAULT_TAB_HEIGHT_PX;
    }
    return this.tabHeight;
  }
}
