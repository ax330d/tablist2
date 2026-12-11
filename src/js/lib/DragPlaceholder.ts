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
 * pointer this high, so the fraction decides there and nowhere else.
 */
const BEFORE_FRACTION = 0.2;

/**
 * The drop position for a pointer height. The nearest edge of the drag-start positions wins (the first one on a
 * tie); the pointer is then compared with that element's box from the same snapshot. A pure function of its two
 * arguments: no layout is read and nothing depends on where the placeholder is now or how the pointer got here.
 * @param positions - The positions from `buildDragPositions`, in document order.
 * @param pointerY - The pointer height in document coordinates (`MouseEvent.pageY`).
 * @returns The element and side to drop at, with the `y` of that side, or null without positions.
 */
export function pickDropPosition(positions: readonly DragPosition[], pointerY: number): DragPosition | null {
  const first = positions[0];
  if (!first) return null;
  const closest = positions.reduce(
    (best, pos) => (Math.abs(pointerY - pos.y) < Math.abs(pointerY - best.y) ? pos : best),
    first,
  );
  const position = pointerY < closest.top + (closest.bottom - closest.top) * BEFORE_FRACTION ? 'before' : 'after';
  return { ...closest, position, y: position === 'before' ? closest.top : closest.bottom };
}

/** Owns the drop positions, the current drop zone and the single reusable placeholder element. */
export class DragPlaceholder {
  public dragPositions: DragPosition[] = []; // Pre-calculated drop positions for efficient lookup
  public placeholder: HTMLDivElement | null = null; // Single reusable placeholder element
  public currentDropZone: DragPosition | null = null; // Current drop position
  private tabHeight: number = 0;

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
   * Builds the drop positions in one read phase at drag start: every box is read once, and so is the scroll offset
   * and the height of a row for the placeholder. Nothing is read from the layout while the drag runs.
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
    if (DEBUG) logInfo(E_TYPE, 'Built drag positions:', positions.length);
    return positions;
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
      dropZone = pickDropPosition(this.dragPositions, mouseY);
      if (!dropZone) {
        logError(E_TYPE, 'No drop zone found for mouseY:', mouseY);
        return;
      }
    }

    // A row can leave the list during a drag (its tab closed or moved to another window). The positions are those of
    // the drag start, so one can name it; a row that is gone has no parent to put the placeholder in. This is an
    // expected race, not an error, and it can repeat on every move: skipped, logged only while debugging.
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
   * Removes the placeholder from the DOM if it exists.
   */
  public removePlaceholder(): void {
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
