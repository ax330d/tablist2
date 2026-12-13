/**
 * The drop placeholder: the one box that shows where a dragged tab or group will land. The mouse drag puts it at the
 * place DropPlaces names for the pointer; the keyboard drag (until M6 step 4) still steps through the list of drop
 * positions taken when it starts.
 * Does not choose the mouse drag's place (see DropPlaces), does not start or end drags and does not talk to Chrome (see
 * DragDropManager and DropHandler).
 */
import type { DragState } from './DragDropManager';
import { placeAt, placeOf, samePlace, type Place } from './DropPlaces';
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

/** Owns the keyboard drag's drop positions and drop zone and the single reusable placeholder element. */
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
   * Whether a pointer at viewport height `clientY` is outside the list for a drop (decision 3, M6): above the list's box,
   * or below the end-of-list band. The band is one row tall and right under the box (decision 9): it is the end of the
   * list, so the drop after a final open group, whose own margin is 15 px, is not a matter of aim. The height is that of
   * a row as drawn now: the first tab row that has a box (a hidden row has none) and is not the dragged one (that one is
   * dimmed and has a border while it drags). No row with a box: no band.
   * @param clientY - The pointer's height in the viewport.
   */
  public isOutside(clientY: number): boolean {
    const rect = this.container.getBoundingClientRect();
    if (clientY < rect.top) return true;
    // The row is looked for only when the pointer is below the box: most frames are not.
    return clientY > rect.bottom && clientY > rect.bottom + this.bandHeight();
  }

  /** The height of one row as it is drawn now, see `isOutside`; 0 when there is none. */
  private bandHeight(): number {
    const dragged = this.dragState.draggedElement;
    let fallback = 0;
    for (const row of this.container.querySelectorAll<HTMLElement>('.data-container')) {
      const height = row.getBoundingClientRect().height;
      if (height === 0) continue;
      if (row !== dragged) return height;
      fallback = height;
    }
    return fallback;
  }

  /**
   * Puts the placeholder at the place for a pointer at viewport height `clientY`, on the list as it is now (DropPlaces).
   * A pointer outside the list (see `isOutside`) takes the placeholder out: a drop there does nothing. In the band under
   * the list the place is the end of the list. When the place is the one shown, or the pointer is over the placeholder,
   * nothing is written to the page.
   * @param clientY - The pointer's height in the viewport.
   */
  public showAtPointer(clientY: number): void {
    if (this.isOutside(clientY)) {
      this.removePlaceholder();
      return;
    }
    const marker = this.isShown() ? this.placeholder : null;
    const place = placeAt(
      {
        container: this.container,
        marker,
        isGroupDrag: this.dragState.isGroupDrag,
        source: this.dragState.draggedElement,
      },
      clientY + window.scrollY,
    );
    if (place) this.showAt(place);
  }

  /** Puts the placeholder at `place`, unless it is already there (the page is not written to then). */
  private showAt(place: Place): void {
    const marker = this.ensureMarker();
    if (marker.isConnected && samePlace(placeOf(marker), place)) return;
    place.parent.insertBefore(marker, place.before);
    if (DEBUG) logInfo(E_TYPE, 'Placeholder shown at:', place.before?.dataset['tabId'] ?? 'the end');
  }

  /**
   * Moves the placeholder to the drop zone of the keyboard drag (`currentDropZone`, set by KeyboardDrag).
   * Skips a zone whose row has left the list.
   */
  public updatePlaceholderPosition(): void {
    const dropZone = this.currentDropZone;
    if (!dropZone) {
      logError(E_TYPE, 'No currentDropZone set for keyboard dragging');
      return;
    }
    // The keyboard names its position by index and can name a row that has left the list (its tab closed or moved to
    // another window during the drag; the positions are those of the drag start). A row that is gone has no parent to
    // put the placeholder in. This is an expected race, not an error: skipped, logged only while debugging.
    if (!dropZone.element.isConnected) {
      if (DEBUG) logInfo(E_TYPE, 'Drop position skipped: its row left the list');
      return;
    }
    this.removePlaceholder();
    this.showPlaceholder(dropZone);
    if (DEBUG) {
      const info = `${dropZone.position} of element ${dropZone.element.dataset['tabId'] || dropZone.element.dataset['groupId']}`;
      logInfo(E_TYPE, 'Placeholder updated at:', info);
    }
  }

  /** The placeholder element, made on first use. Its height is half a row's. */
  private ensureMarker(): HTMLDivElement {
    if (!this.placeholder) {
      const height = this.getTabHeight(this.container);
      this.placeholder = document.createElement('div');
      this.placeholder.className = 'drop-placeholder';
      this.placeholder.style.height = `${height * this.PLACEHOLDER_HEIGHT_FACTOR}px`;
    }
    return this.placeholder;
  }

  /**
   * Displays the placeholder at the specified drop position.
   * @param dropZone - The position where the placeholder should appear.
   */
  private showPlaceholder(dropZone: DragPosition): void {
    const marker = this.ensureMarker();
    const parent = dropZone.element.parentNode as HTMLElement;
    if (dropZone.position === 'before') {
      parent.insertBefore(marker, dropZone.element);
    } else {
      parent.insertBefore(marker, dropZone.element.nextSibling || null);
    }
    if (DEBUG) logInfo(E_TYPE, 'Placeholder shown at:', dropZone.position);
  }

  /** Whether the placeholder is in the list: it is not after `removePlaceholder`, nor when the group it was in is gone, nor elsewhere in the page. */
  public isShown(): boolean {
    return this.placeholder !== null && this.container.contains(this.placeholder);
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
