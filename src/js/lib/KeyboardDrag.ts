/**
 * Keyboard drag of a tab or group: `d` starts, the arrow keys move the placeholder, Enter drops, Escape cancels.
 * Shares the drag state, placeholder and drop handling with the mouse drag (see DragDropManager).
 * Does not handle mouse drags.
 */
import { logError, DEBUG, logInfo } from './logging';
import { hasCommandModifier, isModalOpen, isTextFieldTarget, shortcutKey } from './shortcuts';
import type { DragState } from './DragDropManager';
import type { DragPlaceholder } from './DragPlaceholder';
import type { DropHandler } from './DropHandler';

const E_TYPE = 'KeyboardDrag';

/** The keyboard side of drag and drop. */
export class KeyboardDrag {
  private isKeyboardDragging: boolean = false; // Indicates if keyboard dragging is active
  private currentDragIndex: number = -1; // Index of the current keyboard drag position
  /** Owner of the document listener of the running drag; aborted when the drag ends. */
  private commands: AbortController | null = null;

  /**
   * @param dragState - The drag state owned by DragDropManager.
   * @param dragPlaceholder - The placeholder of the drag.
   * @param dropHandler - Applies the drop.
   * @param initializeDrag - DragDropManager's common drag set-up.
   */
  constructor(
    private dragState: DragState,
    private dragPlaceholder: DragPlaceholder,
    private dropHandler: DropHandler,
    private initializeDrag: (element: HTMLElement, isGroupDrag: boolean) => void,
  ) {}

  /** Forgets a keyboard drag (a mouse drag ended). */
  public clearState(): void {
    this.isKeyboardDragging = false;
    this.currentDragIndex = -1;
    this.commands?.abort();
    this.commands = null;
  }

  /**
   * Starts a drag on `d` (the container's capture listener). The commands of a running drag are not handled here
   * but by the document listener that `startKeyboardDrag` adds, so they work wherever the focus is.
   * @param e - The keydown event.
   */
  public handleKeyDown(e: KeyboardEvent): void {
    if (e.code === 'Tab') return; // Allow default tab navigation
    // `shortcutKey` is null for Ctrl, Meta, Alt, a held key, a composing input method and a text field.
    if (shortcutKey(e) !== 'd' || isModalOpen()) return;

    const target = e.target as HTMLElement;
    const element = (target.closest('.data-container') || target.closest('.tab-group-container')) as HTMLElement;
    if (!element) return;

    this.cancelIfOriginGone();
    if (this.isKeyboardDragging) return;
    e.preventDefault();
    this.startKeyboardDrag(element);
  }

  /**
   * Ends a keyboard drag whose row is no longer in the page (a render replaced it, or the tab was closed): the
   * placeholder goes and the next drag can start.
   * @returns Whether a drag was cancelled.
   */
  public cancelIfOriginGone(): boolean {
    if (!this.isKeyboardDragging || this.dragState.draggedElement?.isConnected) return false;
    this.dragPlaceholder.removePlaceholder();
    this.dragPlaceholder.dragPositions = [];
    this.dragPlaceholder.currentDropZone = null;
    this.dragState.draggedElement = null;
    this.clearState();
    return true;
  }

  /**
   * The commands of a running drag. Arrow keys move the placeholder, Enter drops, Escape cancels. They apply
   * wherever the focus is, but not with Ctrl, Meta or Alt (browser shortcuts), not while an input method composes,
   * not in a text field, and not while a popup is open; Enter and Escape need a fresh press, the arrows may repeat. A key that is not a
   * command is left alone.
   * @param e - The keydown event.
   */
  private handleCommand(e: KeyboardEvent): void {
    if (this.cancelIfOriginGone()) return;
    if (isModalOpen() || e.isComposing || hasCommandModifier(e) || isTextFieldTarget(e.target)) return;

    const consume = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    switch (e.key) {
      case 'ArrowUp':
        consume();
        this.moveKeyboardDrag(-1);
        break;
      case 'ArrowDown':
        consume();
        this.moveKeyboardDrag(1);
        break;
      case 'Enter':
        if (e.repeat) return;
        consume();
        this.dropKeyboardDrag();
        break;
      case 'Escape':
        if (e.repeat) return;
        consume();
        this.cancelKeyboardDrag();
        break;
    }
  }

  /**
   * Initiates a keyboard-based drag operation on the specified element.
   * @param element - The element to start dragging.
   */
  private startKeyboardDrag(element: HTMLElement): void {
    if (this.isKeyboardDragging) return;

    this.isKeyboardDragging = true;
    const isGroupDrag = element.classList.contains('tab-group-container');
    this.initializeDrag(element, isGroupDrag);
    this.dragPlaceholder.dragPositions = this.dragPlaceholder.buildDragPositions();

    // Find the initial index based on the element's 'after' position
    this.currentDragIndex = this.dragPlaceholder.dragPositions.findIndex(
      (pos) => pos.element === element && pos.position === 'after',
    );
    if (this.currentDragIndex === -1) {
      // Fallback to closest position
      const elementRect = element.getBoundingClientRect();
      // The positions are in document coordinates (see DragPlaceholder), so the box gets the scroll offset too.
      const elementY = elementRect.bottom + window.scrollY;
      this.currentDragIndex = this.dragPlaceholder.dragPositions.reduce((closestIdx, pos, idx) => {
        const currentPos = this.dragPlaceholder.dragPositions[closestIdx];
        // If currentPos is null or undefined, treat it as "infinitely far" so idx wins if pos is valid
        if (currentPos == null) return idx;
        return Math.abs(pos.y - elementY) < Math.abs(currentPos.y - elementY) ? idx : closestIdx;
      }, 0);
    }

    this.moveToCurrentIndex();
    element.focus();
    this.commands?.abort();
    this.commands = new AbortController();
    // Capture phase on the document: before any listener of the page that would also act on the key.
    document.addEventListener('keydown', (e) => this.handleCommand(e), { capture: true, signal: this.commands.signal });
    if (DEBUG) {
      const info = `${isGroupDrag ? 'group' : 'tab'}, ${element.dataset['groupId'] || element.dataset['tabId']}, at index ${this.currentDragIndex}`;
      logInfo(E_TYPE, 'Keyboard drag started on:', info);
    }
  }

  /**
   * Moves the placeholder up or down during keyboard dragging.
   * @param direction - Direction to move (-1 for up, 1 for down).
   */
  private moveKeyboardDrag(direction: number): void {
    if (!this.dragState.draggedElement || !this.dragPlaceholder.placeholder) return;

    // Steps over the places whose row has left the list (its tab closed during the drag), at most once round.
    const positions = this.dragPlaceholder.dragPositions;
    for (let tries = 0; tries < positions.length; tries++) {
      this.currentDragIndex = this.wrapIndex(this.currentDragIndex + direction, positions.length);
      if (positions[this.currentDragIndex]?.element.isConnected) break;
    }
    this.moveToCurrentIndex();
    if (DEBUG) logInfo(E_TYPE, 'Keyboard moved to index:', this.currentDragIndex);
  }

  /**
   * Drops the dragged element at the current keyboard position.
   */
  private dropKeyboardDrag(): void {
    const draggedElement = this.dragState.draggedElement;
    if (!draggedElement) return;
    const dropPlaceholder = this.dragPlaceholder.placeholder;
    const targetContainer = dropPlaceholder?.parentNode as HTMLElement | null | undefined;
    if (!dropPlaceholder || !targetContainer || !this.dragPlaceholder.isShown()) {
      // Nothing to drop at (something else took the placeholder out): end the drag without moving anything.
      this.dragPlaceholder.removePlaceholder();
      this.resetDragState(draggedElement);
      logError(E_TYPE, 'The drop placeholder is not in the list; the keyboard drag is cancelled');
      return;
    }
    targetContainer.insertBefore(draggedElement, dropPlaceholder);
    this.dropHandler.handleDropLogic(draggedElement, targetContainer);
    this.dropHandler.finalizeDrop(targetContainer);
    if (DEBUG) logInfo(E_TYPE, 'Keyboard drop completed');
  }

  /**
   * Cancels the keyboard drag operation, resetting state.
   */
  private cancelKeyboardDrag(): void {
    const draggedElement = this.dragState.draggedElement;
    const dropPlaceholder = this.dragPlaceholder.placeholder;
    if (!draggedElement || !dropPlaceholder) return;

    dropPlaceholder.remove();
    this.resetDragState(draggedElement);
    if (DEBUG) logInfo(E_TYPE, 'Keyboard drag canceled');
  }

  /**
   * Moves the placeholder to the current keyboard drag index.
   */
  private moveToCurrentIndex(): void {
    const position = this.dragPlaceholder.dragPositions[this.currentDragIndex];
    if (!position) {
      logError(E_TYPE, 'Invalid drag position index:', this.currentDragIndex);
      return;
    }

    this.dragPlaceholder.currentDropZone = position;
    if (DEBUG) {
      const info = `${position.position} of element ${position.element.dataset['tabId'] || position.element.dataset['groupId']}`;
      logInfo(E_TYPE, 'Moving to position:', info);
    }

    this.dragPlaceholder.updatePlaceholderPosition();
  }

  /**
   * Wraps the index around the array bounds for circular navigation.
   * @param index - The current index.
   * @param length - The length of the positions array.
   * @returns The wrapped index.
   */
  private wrapIndex(index: number, length: number): number {
    return (index + length) % length;
  }

  /**
   * Resets the drag state after a keyboard drag operation ends.
   * @param element - The element that was dragged.
   */
  public resetDragState(element: HTMLElement): void {
    this.clearState();
    element.classList.remove(this.dragState.isGroupDrag ? 'dragging-group' : 'dragging');
    element.style.opacity = '1';
    if (element.isConnected) element.focus();
    if (DEBUG) logInfo(E_TYPE, 'Drag state reset after keyboard operation');
  }
}
