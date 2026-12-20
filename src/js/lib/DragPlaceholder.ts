/**
 * The drop placeholder: the one box that shows where a dragged tab or group will land. The mouse drag puts it at the
 * place DropPlaces names for the pointer; the keyboard drag puts it at the place it steps to (`showAt`).
 * Does not choose a place (see DropPlaces and KeyboardDrag), does not start or end drags and does not talk to Chrome (see
 * DragDropManager and DropHandler).
 */
import type { DragState } from './DragDropManager';
import {
  dropVerdict,
  placeAt,
  placeOf,
  samePlace,
  type DropVerdict,
  type Place,
  type PlaceContext,
} from './DropPlaces';
import type { DragMotion } from './DragMotion';
import { DEBUG, logInfo } from './logging';

const E_TYPE = 'DragPlaceholder';

/** Owns the single reusable placeholder element and decides what is outside the list for a pointer. */
export class DragPlaceholder {
  public placeholder: HTMLDivElement | null = null; // Single reusable placeholder element
  private tabHeight: number = 0;

  private readonly DEFAULT_TAB_HEIGHT_PX = 80;
  private readonly PLACEHOLDER_HEIGHT_FACTOR = 0.5;

  /**
   * @param container - The root container element (#tabs-container).
   * @param dragState - The drag state owned by DragDropManager.
   * @param motion - Glides the rows when the placeholder moves.
   */
  constructor(
    private container: HTMLDivElement,
    private dragState: DragState,
    private motion: DragMotion,
  ) {}

  /**
   * Whether a pointer at viewport height `clientY` is outside the list for a drop (decision 3, M6): above the list's box,
   * or below the end-of-list band. The band is one row tall and right under the box (decision 9): it is the end of the
   * list, so the drop after a final open group, whose own margin is 15 px, is not a matter of aim. The height is that of
   * a row as drawn now: the first tab row that has a box (a hidden row has none) and is not the dragged one (that one is
   * dimmed and has a border while it drags). A row in a folded group does not count: it is clipped but keeps its box, and
   * the list shows only the header. No row with a box (Hide TabList with every member of every group hidden, or only
   * folded groups shown): the first group header that has one; no header either: no band.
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
      if (row.closest('.tab-group-container.collapsed')) continue;
      const height = row.getBoundingClientRect().height;
      if (height === 0) continue;
      if (row !== dragged) return height;
      fallback = height;
    }
    if (fallback > 0) return fallback;
    for (const header of this.container.querySelectorAll<HTMLElement>('.tab-group-header')) {
      const height = header.getBoundingClientRect().height;
      if (height > 0) return height;
    }
    return 0;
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
    const place = placeAt(this.context(), clientY + window.scrollY);
    if (place) this.showAt(place);
  }

  /** What the places of this drag depend on, as the page is now (see DropPlaces). */
  public context(): PlaceContext {
    return {
      container: this.container,
      marker: this.isShown() ? this.placeholder : null,
      isGroupDrag: this.dragState.isGroupDrag,
      source: this.dragState.draggedElement,
    };
  }

  /** What a drop at the placeholder does now: nothing is offered there, nothing moves, or the row moves (see `dropVerdict`). */
  public verdict(): DropVerdict {
    return dropVerdict(this.context());
  }

  /**
   * Puts the placeholder at `place`, unless it is already there (the page is not written to then).
   * @param place - A place from DropPlaces.
   */
  public showAt(place: Place): void {
    const marker = this.ensureMarker();
    if (marker.isConnected && samePlace(placeOf(marker), place)) return;
    this.motion.moving(() => {
      // Taken out first: a node that is moved while it is in the page may not restart its CSS animation, and the fade-in
      // must play on every move.
      marker.remove();
      place.parent.insertBefore(marker, place.before);
    });
    if (DEBUG) logInfo(E_TYPE, 'Placeholder shown at:', place.before?.dataset['tabId'] ?? 'the end');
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

  /** Whether the placeholder is in the list: it is not after `removePlaceholder`, nor when the group it was in is gone, nor elsewhere in the page. */
  public isShown(): boolean {
    return this.placeholder !== null && this.container.contains(this.placeholder);
  }

  /**
   * Removes the placeholder from the DOM if it is there, and ends the glides that its moves started: the rows are drawn at
   * their layout place at once, not off it for the rest of the 170 ms. Called when no drop follows (Escape, the pointer leaving
   * the list, the end of a drag) and when a drop takes the box out first. Only when a box was removed: the call at `dragend`
   * after a drop finds none and so cannot end the drop's own slide, which starts after the box is out (`DragMotion.drop`).
   */
  public removePlaceholder(): void {
    if (this.placeholder && this.placeholder.parentNode) {
      this.placeholder.remove();
      this.motion.finishAll();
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
