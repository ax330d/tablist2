/**
 * The drop placeholder and the list of drop positions of a drag: where a dragged tab or group can land, which
 * one is nearest to the pointer, and the placeholder element shown there.
 * Does not start or end drags and does not talk to Chrome (see DragDropManager and DropHandler).
 */
import type { DragState } from './DragDropManager';
import { assertElement, logError, DEBUG, logInfo } from './logging';

const E_TYPE = 'DragPlaceholder';

/**
 * Represents a pre-calculated position where a dragged element can be dropped.
 */
export interface DragPosition {
  element: HTMLElement; // The data-container element
  position: 'before' | 'after'; // Where the drop would occur relative to the element
  y: number; // Vertical position in the container (adjusted for scroll)
}

/** Owns the drop positions, the current drop zone and the single reusable placeholder element. */
export class DragPlaceholder {
  public dragPositions: DragPosition[] = []; // Pre-calculated drop positions for efficient lookup
  public placeholder: HTMLDivElement | null = null; // Single reusable placeholder element
  public currentDropZone: DragPosition | null = null; // Current drop position
  public initialScrolY: number = 0;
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
   * Builds an array of possible drop positions for efficient lookup.
   * @returns Array of pre-calculated drop positions.
   */
  public buildDragPositions(): DragPosition[] {
    const positions: DragPosition[] = [];
    const elements = Array.from(this.container.children) as HTMLElement[];

    if (elements.length === 0) return positions;
    const element = elements[0];
    assertElement(element, 'Element is null or undefined!');
    positions.push({ element, position: 'before', y: element.getBoundingClientRect().top });

    elements.forEach((element) => {
      const rect = element.getBoundingClientRect();
      if (
        element.classList.contains('tab-group-container') &&
        !this.dragState.isGroupDrag &&
        !element.classList.contains('collapsed')
      ) {
        const groupContent = element.querySelector('.tab-group-content') as HTMLElement | null;
        if (groupContent) {
          const groupTabs = Array.from(groupContent.children) as HTMLElement[];
          groupTabs.forEach((tab, index) => {
            const tabRect = tab.getBoundingClientRect();
            if (index === 0) positions.push({ element: tab, position: 'before', y: tabRect.top });
            positions.push({ element: tab, position: 'after', y: tabRect.bottom });
          });
        }
      }
      positions.push({ element, position: 'after', y: rect.bottom });
    });
    if (DEBUG) logInfo(E_TYPE, 'Built drag positions:', positions.length);
    return positions;
  }

  /**
   * Finds the closest drop position based on the mouse Y coordinate, using a 30% threshold logic.
   * Places the placeholder before a tab if the mouse is in the upper 30%, after if below 30%.
   * Adjusts for the current scroll position.
   * @param mouseY - The current mouse Y position, adjusted for scroll.
   * @returns The closest drop position or null if none found.
   */
  private findClosestDragPosition(mouseY: number): DragPosition | null {
    if (!this.dragPositions.length) {
      logError(E_TYPE, 'No drag positions available');
      return null;
    }

    const firstPosElement = this.dragPositions[0];
    assertElement(firstPosElement, 'Element is null or undefined!');
    const closestPos = this.dragPositions.reduce((closest: DragPosition, pos: DragPosition) => {
      // Take into account scroll
      const diff = window.scrollY - this.initialScrolY;
      const distance = Math.abs(mouseY - pos.y + diff);
      return distance < Math.abs(mouseY - closest.y + diff) ? pos : closest;
    }, firstPosElement);

    const elementRect = closestPos.element.getBoundingClientRect();

    const elementTop = elementRect.top;
    const elementBottom = elementRect.bottom;

    // Use a 30% threshold instead of 50% (midpoint)
    const threshold = elementTop + (elementBottom - elementTop) * 0.2;

    const position = mouseY < threshold ? 'before' : 'after';
    return {
      element: closestPos.element,
      position,
      y: position === 'before' ? elementTop : elementBottom,
    };
  }

  /**
   * Updates the placeholder position based on mouse or keyboard input.
   * For mouse dragging, finds the closest drop zone; for keyboard, uses the current index.
   * Adjusts group heights when dropping at the bottom of a group and resets when leaving.
   * @param mouseY - Mouse Y position (required for mouse dragging, ignored for keyboard).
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
      dropZone = this.findClosestDragPosition(mouseY);
      if (!dropZone) {
        logError(E_TYPE, 'No drop zone found for mouseY:', mouseY);
        return;
      }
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
