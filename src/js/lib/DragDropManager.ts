/**
 * Mouse and keyboard drag and drop of tabs and groups: starts and ends drags, follows the pointer or the arrow keys,
 * and owns the drag state. A mouse drag is followed by a frame loop (DragFollower) that lives exactly as long as the
 * drag: every way it ends (drop, dragend, Escape, the row gone, the page hidden) aborts one signal, at once.
 * Does not draw the placeholder (see DragPlaceholder), does not choose the places (see DropPlaces) and does not apply
 * drops to Chrome (see DropHandler).
 */
import { GroupManager } from './GroupManager';
import { DEBUG, logInfo } from './logging';
import { isModalOpen } from './shortcuts';

import { DragMotion } from './DragMotion';
import { DragFollower } from './DragFollower';
import { DragPlaceholder } from './DragPlaceholder';
import { DropHandler } from './DropHandler';
import { KeyboardDrag } from './KeyboardDrag';
/** The state of the drag in progress, shared by the mouse drag, the keyboard drag, the placeholder and the drop handler. */
export interface DragState {
  draggedElement: HTMLElement | null;
  isGroupDrag: boolean;
}

const E_TYPE = 'DragDropManager';

/**
 * A data type this page puts on every drag it starts itself. `dataTransfer.types` can be read in every drag event,
 * while the data itself is hidden until `drop` (the "protected mode" of the drag data store), so `dragenter`,
 * `dragover` and `drag` can tell this page's own drag from selected text, a file or a drag from another window.
 * It is not a stored contract.
 * https://developer.mozilla.org/en-US/docs/Web/API/DataTransfer/types
 * https://html.spec.whatwg.org/multipage/dnd.html#the-drag-data-store
 */
const OWN_DRAG_TYPE = 'application/x-tablist-row';

/**
 * Whether a drag event is one with no pointer position: `clientX`, `clientY`, `screenX` and `screenY` all 0. It is
 * kept (narrowed) from the first version, which skipped every event with `clientY` 0 and so also a live pointer at the
 * top of a scrolled page. Not observed in Chrome for Testing 159 under Puppeteer: no `drag` event of that shape came
 * before `drop` or `dragend`, and a live pointer at the viewport top has a non-zero `clientX`. The HTML standard and
 * MDN say nothing about the coordinates of any drag event; `dragover` is guarded the same way as `drag` was. Needs
 * `=== 0`: a missing field is not a position of 0.
 * https://developer.mozilla.org/en-US/docs/Web/API/HTMLElement/drag_event
 */
const hasNoPosition = (e: MouseEvent): boolean =>
  e.clientX === 0 && e.clientY === 0 && e.screenX === 0 && e.screenY === 0;

/**
 * Manages drag-and-drop operations for a tab list extension.
 * Handles dragging of tabs and groups via mouse and keyboard, including placeholder positioning and group height adjustments.
 */
export class DragDropManager {
  // Drag operation state and configuration
  private container: HTMLDivElement; // Root container element (#tabs-container)
  /**
   * Whether the mouse drag in progress is one this page started (from a drag handle or a group header). Drags of
   * anything else (the favicon image, selected text, a file from outside) reach the same container listeners and are
   * ignored. Not `dragState.draggedElement`: the keyboard drag sets that too, so it cannot tell whose drag is running.
   */
  private mouseDragActive = false;
  /**
   * The row or group the mouse drag started on. When a render or a tab removal takes it out of the list the browser
   * never sends `dragend` to it, so the drag is ended here (`cancelIfOriginGone`) and, as a second line, a drag event
   * finds the source gone (`isOwnDrag`).
   */
  private mouseSource: HTMLElement | null = null;
  /**
   * The drop box in the list is still the one of a keyboard drag that this mouse drag took over: no frame has placed it for
   * the mouse drag yet. A drop while it is set moves nothing. Set at the takeover, cleared by the first `followPointer`.
   */
  private boxIsStale = false;
  /** Owner of everything the running mouse drag listens to or has scheduled; aborted on every end of the drag. */
  private dragEnd: AbortController | null = null;
  private readonly follower: DragFollower;
  private readonly motion: DragMotion;
  /** Where the browser holds the mouse drag's image from its top left (the point the pointer drags it by); null: not known. */
  private grab: { x: number; y: number } | null = null;

  // Other instance properties
  private readonly dragPlaceholder: DragPlaceholder;
  private readonly dropHandler: DropHandler;
  private readonly keyboard: KeyboardDrag;
  /** The drag in progress (nothing is dragged while `draggedElement` is null). */
  public dragState: DragState = {
    draggedElement: null,
    isGroupDrag: false,
  };

  /**
   * Initializes the DragDropManager with a container and group manager.
   * Sets up event listeners for drag operations.
   *
   * @param container - The root container element (#tabs-container).
   * @param groupManager - Instance managing group-related operations.
   */
  constructor(container: HTMLDivElement, groupManager: GroupManager) {
    this.container = container;
    this.motion = new DragMotion(container, this.dragState);
    this.dragPlaceholder = new DragPlaceholder(container, this.dragState, this.motion);
    this.follower = new DragFollower(container, (clientY) => this.followPointer(clientY));
    this.dropHandler = new DropHandler(container, groupManager, this.dragState, this.dragPlaceholder, (element) =>
      this.keyboard.resetDragState(element),
    );
    this.keyboard = new KeyboardDrag(
      this.dragState,
      this.dragPlaceholder,
      this.dropHandler,
      this.motion,
      this.initializeDrag.bind(this),
    );
    this.setupEventListeners();
  }

  /** Whether an `onMoved` is the echo of this page's own move of that tab to that index, and uses it up (see DropHandler). */
  public consumeExpectedMove(tabId: number, toIndex: number): boolean {
    return this.dropHandler.consumeExpectedMove(tabId, toIndex);
  }

  /** Whether a `tabGroups.onMoved` is the echo of this page's own move of that group, and uses it up (see DropHandler). */
  public consumeExpectedGroupMove(groupId: number): boolean {
    return this.dropHandler.consumeExpectedGroupMove(groupId);
  }

  /** Sets what happens when a drop failed in Chrome (see DropHandler). */
  public setReconcile(reconcile: () => void): void {
    this.dropHandler.setReconcile(reconcile);
  }

  /**
   * Ends a drag, mouse or keyboard, whose row has left the page (after a render, or when its tab left the window or
   * closed): the placeholder goes and the state is cleared, so nothing that follows (a drop from somewhere else, a
   * hover) is taken for the old drag. The mouse drag has no event to tell: the browser sends `dragend` to the source,
   * which is gone. See KeyboardDrag for the keyboard side.
   * @returns Whether a drag was cancelled.
   */
  public cancelIfOriginGone(): boolean {
    const keyboard = this.keyboard.cancelIfOriginGone();
    if (!this.mouseDragActive || this.mouseSource?.isConnected) return keyboard;
    this.endMouseDrag();
    return true;
  }

  /**
   * Whether a drag event belongs to the mouse drag this page started and that is still running: the source is still in
   * the list and the event carries the marker of this page's drag. A source that is gone ends the drag here.
   * Anything else (text, a file, another window's tab, a drag with no `dragstart` of this page) is not ours.
   */
  private isOwnDrag(e: DragEvent): boolean {
    if (!this.mouseDragActive) return false;
    if (!this.mouseSource?.isConnected) {
      this.endMouseDrag();
      return false;
    }
    return e.dataTransfer?.types.includes(OWN_DRAG_TYPE) ?? false;
  }

  /**
   * Sets up event listeners on the container for drag-and-drop events, including keyboard support.
   */
  private setupEventListeners(): void {
    this.container.addEventListener('dragstart', this.handleDragStart.bind(this));
    this.container.addEventListener('dragenter', this.handleDragEnter.bind(this));
    this.container.addEventListener('dragleave', this.handleDragLeave.bind(this));
    this.container.addEventListener('dragover', this.handleDragOver.bind(this));
    this.container.addEventListener('drop', this.handleDrop.bind(this));
    this.container.addEventListener('dragend', this.handleDragEnd.bind(this));
    this.container.addEventListener('keydown', (e) => this.keyboard.handleKeyDown(e), true);
  }

  /**
   * Initializes common drag setup for both mouse and keyboard dragging.
   * @param element - The element being dragged.
   * @param isGroupDrag - Whether the drag involves a group.
   */
  private initializeDrag(element: HTMLElement, isGroupDrag: boolean): void {
    this.motion.finishAll(); // the last drop's slide may still run
    this.dragState.isGroupDrag = isGroupDrag;
    this.dragState.draggedElement = element;
    const draggingClass = isGroupDrag ? 'dragging-group' : 'dragging';
    element.classList.add(draggingClass);
    // Dim the row after the browser has taken its drag image (dimming it at once would dim the image too). Every end of a
    // drag (mouse, keyboard, drop) removes the class, so a timer that runs after the end finds it gone and leaves the row alone.
    setTimeout(() => {
      if (element.classList.contains(draggingClass)) element.style.opacity = '0.1';
    }, 0);
  }

  /**
   * Handles the start of a mouse-based drag operation, initializing state and data transfer.
   * @param e - The dragstart event.
   */
  private handleDragStart(e: DragEvent): void {
    this.endLoop(); // a drag whose `dragend` never arrived (its element was re-rendered) must not leak into this one
    this.mouseDragActive = false;
    this.mouseSource = null;
    this.boxIsStale = false;
    if (isModalOpen()) {
      e.preventDefault(); // second line of defence: no drag starts behind a popup or dialog
      return;
    }
    // A drag of selected text starts on the Text node, which has no `closest`; it is not a drag this page handles.
    // https://html.spec.whatwg.org/multipage/dnd.html#drag-and-drop-processing-model (the source node)
    const target = e.target;
    if (!(target instanceof Element)) return;
    const dragHandle = target.closest('.drag-handle') as HTMLElement | null;
    const groupHeader = target.closest('.tab-group-header') as HTMLElement | null;

    if (!dragHandle && !groupHeader) return;

    const element = dragHandle
      ? (target.closest('.data-container') as HTMLElement)
      : (groupHeader?.closest('.tab-group-container') as HTMLElement);
    if (!element) return;

    const isGroupDrag = !!groupHeader;
    // One drag at a time: a mouse drag started during a keyboard drag takes over. The keyboard's box stays in the list until
    // `followPointer` places it, and until then it is not a place the mouse drag chose (see `handleDrop`).
    this.boxIsStale = this.keyboard.abandon();
    this.initializeDrag(element, isGroupDrag);
    this.mouseDragActive = true;
    this.mouseSource = element;
    this.beginLoop();

    const dataTransfer = e.dataTransfer!;
    dataTransfer.dropEffect = 'move';
    dataTransfer.effectAllowed = 'move';
    dataTransfer.setData('text/plain', isGroupDrag ? element.dataset['groupId']! : element.dataset['tabId']!);
    dataTransfer.setData(OWN_DRAG_TYPE, '1');

    if (isGroupDrag) {
      // Without `setDragImage` the image is the dragged node held where the button went down, and `dragstart`'s pointer is
      // that press point (observed in Chrome for Testing 159).
      // https://html.spec.whatwg.org/multipage/dnd.html#dom-datatransfer-setdragimage
      const rect = groupHeader.getBoundingClientRect();
      this.grab = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    } else {
      const rect = element.getBoundingClientRect();
      dataTransfer.setDragImage(element, rect.width - 130, rect.height / 2);
      this.grab = { x: rect.width - 130, y: rect.height / 2 };
    }

    if (DEBUG) {
      const info = `${isGroupDrag ? 'group' : 'tab'}, ${element.dataset['groupId'] || element.dataset['tabId']}`;
      logInfo(E_TYPE, 'Mouse drag started on:', info);
    }
  }

  /**
   * Starts following the pointer of the mouse drag that just started, and stops at the first of these ends: a drop (see
   * `handleDrop`), `dragend`, Escape, the source leaving the page (see `followPointer` and `cancelIfOriginGone`), the page
   * being hidden. Each aborts `dragEnd`, which stops the frame loop and removes these listeners at once.
   * Escape normally reaches the page as `dragend` (the browser cancels its own drag); the key is also listened to in
   * case the page gets it.
   */
  private beginLoop(): void {
    const end = new AbortController();
    this.dragEnd = end;
    this.follower.start(end.signal);
    const options = { signal: end.signal };
    // On the document, not the list: the end-of-list band is outside the list's box, and a pointer there is over the page
    // (observed: the footer). The events of the list bubble here too.
    document.addEventListener('dragover', (e) => this.overPage(e), options);
    document.addEventListener('dragenter', (e) => this.overPage(e), options);
    document.addEventListener('drop', (e) => this.dropOutsideList(e), options);
    document.addEventListener('dragleave', (e) => this.leftWindow(e), options);
    document.addEventListener('keydown', (e) => e.key === 'Escape' && this.endMouseDrag(), options);
    document.addEventListener(
      'visibilitychange',
      () => document.visibilityState === 'hidden' && this.endMouseDrag(),
      options,
    );
  }

  /** Stops the frame loop and everything it listens to, at once and with no frame needed. */
  private endLoop(): void {
    this.dragEnd?.abort();
    this.dragEnd = null;
  }

  /** Called once per frame with the pointer's viewport height: places the placeholder, or ends a drag whose row is gone. */
  private followPointer(clientY: number): void {
    if (!this.mouseSource?.isConnected) {
      this.endMouseDrag();
      return;
    }
    this.dragPlaceholder.showAtPointer(clientY);
    this.boxIsStale = false; // the box was placed, or taken out, for this drag
  }

  /**
   * A `dragover` or `dragenter` of this page's own drag, anywhere on the page. Records the pointer: the place is chosen at
   * the next frame. `dragover` and `dragenter` carry the pointer's current position; the `drag` event carries the previous
   * one (observed in Chrome for Testing 158 and 159, M6 analysis; MDN says nothing about the coordinates of either).
   * Over the list and its end band the event is cancelled, which is what allows a drop there: the band is outside the
   * list's box, so without it the browser would refuse a release over the footer. The drop is decided by the placeholder
   * (shown or not), not by where the cancelled event was.
   * https://developer.mozilla.org/en-US/docs/Web/API/HTMLElement/dragover_event
   * @param e - The dragover or dragenter event.
   */
  private overPage(e: DragEvent): void {
    if (!this.isOwnDrag(e)) return;
    if (!this.dragPlaceholder.isOutside(e.clientY)) e.preventDefault();
    if (!hasNoPosition(e)) this.follower.point(e.clientY);
  }

  /**
   * The pointer left the browser window: Chrome fires `dragleave` with a null `relatedTarget` at the last target (observed
   * in Chrome for Testing 159, from every side of the window). The HTML spec gives a `dragleave` a related target only when
   * the target changed, and a null one otherwise: https://html.spec.whatwg.org/multipage/dnd.html#dnd. A release outside the
   * window moves nothing, so the placeholder is taken out until the pointer comes back (the next `dragover` shows a place
   * again).
   * @param e - The dragleave event.
   */
  private leftWindow(e: DragEvent): void {
    if (e.relatedTarget !== null || !this.isOwnDrag(e)) return;
    this.follower.forget();
    this.dragPlaceholder.removePlaceholder();
  }

  /** A drop of this page's own drag on the page but not in the list (the band under it): handled like one in the list. */
  private dropOutsideList(e: DragEvent): void {
    if (e.target instanceof Node && this.container.contains(e.target)) return; // the list's own listener has it
    if (this.isOwnDrag(e)) this.handleDrop(e);
  }

  /**
   * `preventDefault` is what allows a drop here (and also for drags this page did not start: without it a drop would
   * navigate the page).
   * @param e - The dragover event.
   */
  private handleDragOver(e: DragEvent): void {
    e.preventDefault();
  }

  /**
   * Handles drag entering the container for mouse dragging.
   * @param e - The dragenter event.
   */
  private handleDragEnter(e: DragEvent): void {
    e.preventDefault();
  }

  /**
   * Handles drag leaving the container for mouse dragging, cleaning up if necessary.
   * @param e - The dragleave event.
   */
  private handleDragLeave(e: DragEvent): void {
    // A `dragleave` of a drag that is not this page's mouse drag (a favicon image dragged out of the list during a
    // keyboard drag, selected text) must not take the placeholder of another operation away.
    if (!this.isOwnDrag(e)) return;
    const mouseY = e.clientY;
    if (this.dragPlaceholder.isOutside(mouseY)) {
      this.follower.forget();
      this.dragPlaceholder.removePlaceholder();
      if (DEBUG) logInfo(E_TYPE, 'Drag left container, cleaned up placeholder');
    }
  }

  /**
   * Handles dropping an element via mouse, repositioning it in the DOM and updating state.
   * @param e - The drop event.
   */
  private handleDrop(e: DragEvent): void {
    e.preventDefault();
    if (!this.isOwnDrag(e) || !this.dragState.draggedElement) return;
    // The loop stops now, before anything else moves: a frame between `drop` and `dragend` would put a placeholder back
    // that `dragend` then takes out, a jump after the drop. The drop lands where the placeholder is shown.
    this.endLoop();
    // The box is the keyboard drag's that this drag took over, not yet moved by a frame: a release now chose no place.
    // Nothing is sent; `dragend` ends the drag and takes the box out.
    if (this.boxIsStale) return;
    // No placeholder in the page (it was taken out when the pointer left the list, or with the group it was in, or no
    // row is left to drop at): nothing to drop at. The drag ends with `dragend`, which shows the row again.
    const placeholder = this.dragPlaceholder.placeholder;
    if (!placeholder || !this.dragPlaceholder.isShown()) return;

    const verdict = this.dragPlaceholder.verdict();
    if (verdict === 'refused') {
      // The page changed under the box since the last frame (its group folded, a tab beside it was pinned): nothing is sent
      // to Chrome. The drag ends with `dragend`.
      this.dragPlaceholder.removePlaceholder();
      logInfo(E_TYPE, 'The drop place is not offered any more; the drag is cancelled');
      return;
    }
    const targetContainer = placeholder.parentNode as HTMLElement;
    const dropped = this.dragState.draggedElement;
    const ghost = this.grab ? { x: e.clientX - this.grab.x, y: e.clientY - this.grab.y } : null;
    this.motion.drop(placeholder, dropped, ghost, () =>
      this.dropHandler.apply(verdict, dropped, placeholder, targetContainer),
    );
    if (DEBUG) logInfo(E_TYPE, 'Dropped element into container via mouse:', targetContainer);
  }

  /**
   * Cleans up after a mouse drag operation ends.
   */
  private handleDragEnd(): void {
    if (!this.mouseDragActive) return;
    this.endMouseDrag();
  }

  /** Ends the mouse drag in progress: the row is shown again, the placeholder and the drag state are cleared. */
  private endMouseDrag(): void {
    this.endLoop();
    this.mouseDragActive = false;
    this.boxIsStale = false;
    const source = this.mouseSource;
    this.mouseSource = null;
    if (source) {
      source.classList.remove('dragging', 'dragging-group');
      source.style.opacity = '1';
    }

    this.dragPlaceholder.removePlaceholder();
    this.keyboard.clearState();
    this.dragState.draggedElement = null;
    if (DEBUG) logInfo(E_TYPE, 'Mouse drag operation ended');
  }
}
