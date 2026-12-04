/**
 * Mouse and keyboard drag and drop of tabs and groups: starts and ends drags, follows the pointer or the arrow keys,
 * and owns the drag state.
 * Does not draw the placeholder (see DragPlaceholder) and does not apply drops to Chrome (see DropHandler).
 */
import { GroupManager } from './GroupManager';
import { logError, DEBUG, logInfo } from './logging';
import { shortcutKey } from './shortcuts';

import { DragPlaceholder } from './DragPlaceholder';
import { DropHandler } from './DropHandler';
export interface DragState {
  draggedElement: HTMLElement | null;
  isGroupDrag: boolean;
  tabIdsInMove: number[];
  lastHoveredGroup?: HTMLElement | null; // Track last group hovered over
}

const E_TYPE = 'DragDropManager';

/**
 * Manages drag-and-drop operations for a tab list extension.
 * Handles dragging of tabs and groups via mouse and keyboard, including placeholder positioning and group height adjustments.
 */
export class DragDropManager {
  // Drag operation state and configuration
  private container: HTMLDivElement; // Root container element (#tabs-container)
  private lastMouseY: number = 0; // Tracks last mouse Y to reduce unnecessary updates
  // private wasCollapsedBeforeDrag: boolean = false;  // Tracks if a group was collapsed before dragging
  private isKeyboardDragging: boolean = false; // Indicates if keyboard dragging is active
  private currentDragIndex: number = -1; // Index of the current keyboard drag position

  // Other instance properties
  private readonly dragPlaceholder: DragPlaceholder;
  private readonly dropHandler: DropHandler;
  public dragState: DragState = {
    draggedElement: null,
    isGroupDrag: false,
    tabIdsInMove: [],
    lastHoveredGroup: null,
  };

  // Constants
  private readonly POSITION_THRESHOLD = 2; // Minimum Y change to trigger placeholder update

  /**
   * Initializes the DragDropManager with a container and group manager.
   * Sets up event listeners for drag operations.
   *
   * @param container - The root container element (#tabs-container).
   * @param groupManager - Instance managing group-related operations.
   */
  constructor(container: HTMLDivElement, groupManager: GroupManager) {
    this.container = container;
    this.dragPlaceholder = new DragPlaceholder(container, this.dragState);
    this.dropHandler = new DropHandler(
      container,
      groupManager,
      this.dragState,
      this.dragPlaceholder,
      this.resetDragState.bind(this),
    );
    this.setupEventListeners();
  }

  /**
   * Retrieves the current drag state.
   * @returns The current state of the drag operation.
   */
  /** Suppresses `onMoved` handling while a dropped tab is being repositioned (see DropHandler). */
  public get suppressOnMoved(): boolean {
    return this.dropHandler.suppressOnMoved;
  }

  public getDragState(): DragState {
    return this.dragState;
  }

  /**
   * Sets up event listeners on the container for drag-and-drop events, including keyboard support.
   */
  private setupEventListeners(): void {
    this.container.addEventListener('dragstart', this.handleDragStart.bind(this));
    // `drag` bubbles; one listener for the whole page, not one per drag start.
    this.container.addEventListener('drag', this.handleDrag.bind(this));
    this.container.addEventListener('dragenter', this.handleDragEnter.bind(this));
    this.container.addEventListener('dragleave', this.handleDragLeave.bind(this));
    this.container.addEventListener('dragover', (e) => e.preventDefault());
    this.container.addEventListener('drop', this.handleDrop.bind(this));
    this.container.addEventListener('dragend', this.handleDragEnd.bind(this));
    this.container.addEventListener('keydown', this.handleKeyboardDrag.bind(this), true);
  }

  /**
   * Initializes common drag setup for both mouse and keyboard dragging.
   * @param element - The element being dragged.
   * @param isGroupDrag - Whether the drag involves a group.
   */
  private initializeDrag(element: HTMLElement, isGroupDrag: boolean): void {
    this.dragState.isGroupDrag = isGroupDrag;
    this.dragState.draggedElement = element;
    element.classList.add(isGroupDrag ? 'dragging-group' : 'dragging');
    setTimeout(() => (element.style.opacity = '0.1'), 0);
    this.initializeDragState(element);
    this.dragPlaceholder.dragPositions = this.dragPlaceholder.buildDragPositions();
  }

  /**
   * Handles the start of a mouse-based drag operation, initializing state and data transfer.
   * @param e - The dragstart event.
   */
  private handleDragStart(e: DragEvent): void {
    this.dragPlaceholder.initialScrolY = window.scrollY;
    const target = e.target as HTMLElement;
    const dragHandle = target.closest('.drag-handle') as HTMLElement | null;
    const groupHeader = target.closest('.tab-group-header') as HTMLElement | null;

    if (!dragHandle && !groupHeader) return;

    const element = dragHandle
      ? (target.closest('.data-container') as HTMLElement)
      : (groupHeader?.closest('.tab-group-container') as HTMLElement);
    if (!element) return;

    const isGroupDrag = !!groupHeader;
    this.initializeDrag(element, isGroupDrag);

    const dataTransfer = e.dataTransfer!;
    dataTransfer.dropEffect = 'move';
    dataTransfer.effectAllowed = 'move';
    dataTransfer.setData('text/plain', isGroupDrag ? element.dataset['groupId']! : element.dataset['tabId']!);

    if (!isGroupDrag) {
      const rect = element.getBoundingClientRect();
      dataTransfer.setDragImage(element, rect.width - 130, rect.height / 2);
    }

    if (DEBUG) {
      const info = `${isGroupDrag ? 'group' : 'tab'}, ${element.dataset['groupId'] || element.dataset['tabId']}`;
      logInfo(E_TYPE, 'Mouse drag started on:', info);
    }
  }

  /**
   * Updates the placeholder position during continuous mouse dragging.
   * @param e - The drag event.
   */
  private handleDrag(e: DragEvent): void {
    const mouseY = e.clientY + this.container.scrollTop;
    if (mouseY === 0 && e.clientY === 0) return;

    if (Math.abs(mouseY - this.lastMouseY) < this.POSITION_THRESHOLD) return;
    this.lastMouseY = mouseY;
    this.dragPlaceholder.updatePlaceholderPosition(mouseY);
  }

  /**
   * Handles drag entering the container for mouse dragging, updating the placeholder.
   * @param e - The dragenter event.
   */
  private handleDragEnter(e: DragEvent): void {
    e.preventDefault();
    const mouseY = e.clientY + this.container.scrollTop;
    this.lastMouseY = mouseY;
    this.dragPlaceholder.updatePlaceholderPosition(mouseY);
    if (DEBUG) logInfo(E_TYPE, 'Drag entered container at mouseY:', mouseY);
  }

  /**
   * Handles drag leaving the container for mouse dragging, cleaning up if necessary.
   * @param e - The dragleave event.
   */
  private handleDragLeave(e: DragEvent): void {
    const rect = this.container.getBoundingClientRect();
    const mouseY = e.clientY;
    if (mouseY < rect.top || mouseY > rect.bottom) {
      // this.resetLastHoveredGroup();
      this.dragPlaceholder.removePlaceholder();
      this.dragPlaceholder.currentDropZone = null;
      if (DEBUG) logInfo(E_TYPE, 'Drag left container, cleaned up placeholder');
    }
  }

  /**
   * Handles dropping an element via mouse, repositioning it in the DOM and updating state.
   * @param e - The drop event.
   */
  private handleDrop(e: DragEvent): void {
    e.preventDefault();
    if (!this.dragState.draggedElement || !this.dragPlaceholder.placeholder) return;

    const targetContainer = this.dragPlaceholder.placeholder.parentNode as HTMLElement;
    targetContainer.insertBefore(this.dragState.draggedElement, this.dragPlaceholder.placeholder);
    this.dropHandler.handleDropLogic(this.dragState.draggedElement, targetContainer);
    this.dropHandler.finalizeDrop(targetContainer);
    if (DEBUG) logInfo(E_TYPE, 'Dropped element into container via mouse:', targetContainer);
  }

  /**
   * Cleans up after a mouse drag operation ends.
   */
  private handleDragEnd(): void {
    const element = this.dragState.draggedElement;
    if (element) {
      element.classList.remove(this.dragState.isGroupDrag ? 'dragging-group' : 'dragging');
      element.style.opacity = '1';
    } else {
      logError(E_TYPE, 'draggedElement was null in handleDragEnd');
    }

    // this.resetLastHoveredGroup();
    this.dragPlaceholder.removePlaceholder();
    this.dragPlaceholder.dragPositions = [];
    this.dragPlaceholder.currentDropZone = null;
    this.isKeyboardDragging = false;
    this.currentDragIndex = -1;
    this.dragState.draggedElement = null;
    if (DEBUG) logInfo(E_TYPE, 'Mouse drag operation ended');
  }

  /**
   * Handles keyboard events to initiate and control dragging.
   * @param e - The keydown event.
   */
  private handleKeyboardDrag(e: KeyboardEvent): void {
    if (e.code === 'Tab') return; // Allow default tab navigation

    const target = e.target as HTMLElement;
    const element = (target.closest('.data-container') || target.closest('.tab-group-container')) as HTMLElement;
    if (!element) return;

    if (shortcutKey(e) === 'd' && !this.isKeyboardDragging) {
      e.preventDefault();
      this.startKeyboardDrag(element);
    } else if (this.isKeyboardDragging && this.dragState.draggedElement === element) {
      e.preventDefault();
      e.stopPropagation();
      switch (e.key) {
        case 'ArrowUp':
          this.moveKeyboardDrag(-1);
          break;
        case 'ArrowDown':
          this.moveKeyboardDrag(1);
          break;
        case 'Enter':
          this.dropKeyboardDrag();
          break;
        case 'Escape':
          this.cancelKeyboardDrag();
          break;
      }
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

    // Find the initial index based on the element's 'after' position
    this.currentDragIndex = this.dragPlaceholder.dragPositions.findIndex(
      (pos) => pos.element === element && pos.position === 'after',
    );
    if (this.currentDragIndex === -1) {
      // Fallback to closest position
      const elementRect = element.getBoundingClientRect();
      const elementY = elementRect.bottom + this.container.scrollTop;
      this.currentDragIndex = this.dragPlaceholder.dragPositions.reduce((closestIdx, pos, idx) => {
        const currentPos = this.dragPlaceholder.dragPositions[closestIdx];
        // If currentPos is null or undefined, treat it as "infinitely far" so idx wins if pos is valid
        if (currentPos == null) return idx;
        return Math.abs(pos.y - elementY) < Math.abs(currentPos.y - elementY) ? idx : closestIdx;
      }, 0);
    }

    this.moveToCurrentIndex();
    element.focus();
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

    this.currentDragIndex = this.wrapIndex(
      this.currentDragIndex + direction,
      this.dragPlaceholder.dragPositions.length,
    );
    this.moveToCurrentIndex();
    if (DEBUG) logInfo(E_TYPE, 'Keyboard moved to index:', this.currentDragIndex);
  }

  /**
   * Drops the dragged element at the current keyboard position.
   */
  private dropKeyboardDrag(): void {
    const draggedElement = this.dragState.draggedElement;
    const dropPlaceholder = this.dragPlaceholder.placeholder;
    if (!draggedElement || !dropPlaceholder) return;

    const targetContainer = dropPlaceholder.parentNode as HTMLElement;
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

    this.dragPlaceholder.updatePlaceholderPosition(undefined, true);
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
   * Initializes the drag state for a new drag operation.
   * @param element - The element being dragged.
   */
  private initializeDragState(element: HTMLElement): void {
    this.dragState.tabIdsInMove = [];
    this.dragState.lastHoveredGroup = null;
    if (DEBUG)
      logInfo(E_TYPE, 'Drag state initialized for element:', element.dataset['groupId'] || element.dataset['tabId']);
  }

  /**
   * Resets the drag state after a keyboard drag operation ends.
   * @param element - The element that was dragged.
   */
  private resetDragState(element: HTMLElement): void {
    this.isKeyboardDragging = false;
    this.currentDragIndex = -1;
    element.classList.remove(this.dragState.isGroupDrag ? 'dragging-group' : 'dragging');
    element.style.opacity = '1';
    element.focus();
    if (DEBUG) logInfo(E_TYPE, 'Drag state reset after keyboard operation');
  }
}
