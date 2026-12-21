/**
 * Keyboard drag of a tab or group: `d` starts, the arrow keys move the placeholder, Enter drops, Escape cancels.
 * The arrow keys step through the places DropPlaces lists for the page as it is at the key press; nothing but the
 * placeholder itself is kept between presses, so a tab that closes, a group that folds, a tab that is pinned or a row that
 * is hidden between two presses is seen by the next one. A drag ends when its own row leaves the list or is hidden by
 * Hide TabList.
 * Shares the drag state, placeholder and drop handling with the mouse drag (see DragDropManager).
 * Does not handle mouse drags.
 */
import { DEBUG, logInfo } from './logging';
import { foldedGroupHeader } from './GroupManager';
import { isShown, listPlaces, placeAfter, placeOf, samePlace } from './DropPlaces';
import { hasCommandModifier, isModalOpen, isTextFieldTarget, shortcutKey } from './shortcuts';
import type { DragState } from './DragDropManager';
import type { DragPlaceholder } from './DragPlaceholder';
import type { DropHandler } from './DropHandler';
import type { DragMotion } from './DragMotion';

const E_TYPE = 'KeyboardDrag';

/** The keyboard side of drag and drop. */
export class KeyboardDrag {
  private isKeyboardDragging: boolean = false; // Indicates if keyboard dragging is active
  /** Owner of the document listener of the running drag; aborted when the drag ends. */
  private commands: AbortController | null = null;

  /**
   * @param dragState - The drag state owned by DragDropManager.
   * @param dragPlaceholder - The placeholder of the drag.
   * @param dropHandler - Applies the drop.
   * @param motion - Slides the dropped row into place.
   * @param initializeDrag - DragDropManager's common drag set-up.
   */
  constructor(
    private dragState: DragState,
    private dragPlaceholder: DragPlaceholder,
    private dropHandler: DropHandler,
    private motion: DragMotion,
    private initializeDrag: (element: HTMLElement, isGroupDrag: boolean) => void,
  ) {}

  /**
   * Cancels a running keyboard drag because a mouse drag takes over: the row is shown again, nothing is moved and the
   * focus is left where it is. Must run before the mouse drag overwrites `dragState.draggedElement`.
   *
   * The drop box is left in the list: it is the one reusable element of `DragPlaceholder`, so the mouse drag moves it at its
   * first `dragover` frame or removes it (pointer outside the list), and `endMouseDrag` removes it. Taking it out here, inside
   * `dragstart`, shifts the rows and Chrome for Testing 132 then ends the drag at once (`dragend` right after `dragstart`;
   * observed, not documented; 159 does not). The box then belongs to no drag until the mouse drag has placed it, so the
   * caller must not take it for a drop place (`DragDropManager.boxIsStale`).
   * @returns Whether a keyboard drag was running.
   */
  public abandon(): boolean {
    if (!this.isKeyboardDragging) return false;
    this.endWithoutDrop();
    return true;
  }

  /** Ends the drag with nothing sent to Chrome and the focus untouched: the row looks as before, the state is cleared. */
  private endWithoutDrop(): void {
    const source = this.dragState.draggedElement;
    if (source) {
      source.classList.remove('dragging', 'dragging-group');
      source.style.opacity = '1';
    }
    this.dragState.draggedElement = null;
    this.clearState();
  }

  /** Forgets a keyboard drag (a mouse drag ended). */
  public clearState(): void {
    this.isKeyboardDragging = false;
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
   * Ends a keyboard drag whose row is no longer in the page (a render replaced it, or the tab was closed) or that Hide
   * TabList has hidden (the tab went to a TabList page): the placeholder goes, the row looks as before, the next drag can
   * start, nothing is sent to Chrome and the focus is not touched.
   * @returns Whether a drag was cancelled.
   */
  public cancelIfOriginGone(): boolean {
    if (!this.isKeyboardDragging) return false;
    const source = this.dragState.draggedElement;
    if (source?.isConnected && isShown(source)) return false;
    this.dragPlaceholder.removePlaceholder();
    this.endWithoutDrop();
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
    // The first place is the one right after the dragged row: dropping at once moves nothing.
    this.dragPlaceholder.showAt(placeAfter(element, null));
    element.focus();
    this.commands?.abort();
    this.commands = new AbortController();
    // Capture phase on the document: before any listener of the page that would also act on the key.
    document.addEventListener('keydown', (e) => this.handleCommand(e), { capture: true, signal: this.commands.signal });
    if (DEBUG) {
      logInfo(
        E_TYPE,
        'Keyboard drag started on:',
        `${isGroupDrag ? 'group' : 'tab'}, ${element.dataset['groupId'] || element.dataset['tabId']}`,
      );
    }
  }

  /**
   * Moves the placeholder up or down by one place, round the ends. The places are listed now and the placeholder's own place
   * is looked up in them: it is where the page has it, not where it was at the last key. When the placeholder is not in the
   * list (the group it was in is gone), the step starts from the place after the dragged row; when that row is inside a folded
   * group, the group stands in for it and the step starts from the place after the group.
   * @param direction - Direction to move (-1 for up, 1 for down).
   */
  private moveKeyboardDrag(direction: number): void {
    const source = this.dragState.draggedElement;
    if (!source) return;
    const ctx = this.dragPlaceholder.context();
    const places = listPlaces(ctx);
    if (places.length === 0) return;
    const marker = ctx.marker;
    const here = marker ? placeOf(marker) : placeAfter(source, null);
    let index = places.findIndex((place) => samePlace(place, here));
    if (index === -1) {
      const folded = source.closest<HTMLElement>('.tab-group-container.collapsed');
      const start = placeAfter(folded ?? source, marker); // once: it walks the hidden rows after the source
      index = places.findIndex((place) => samePlace(place, start));
    }
    const target =
      index === -1 ? (direction > 0 ? 0 : places.length - 1) : (index + direction + places.length) % places.length;
    this.dragPlaceholder.showAt(places[target]!);
    if (DEBUG) logInfo(E_TYPE, 'Keyboard moved to place:', `${target} of ${places.length}`);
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
      // Nothing to drop at: the placeholder left the list with its group's box, or a redraw. Not an error: design §5 has the
      // next key start again right after the dragged row, and a drop there moves nothing, so the drag ends here.
      this.dragPlaceholder.removePlaceholder();
      this.resetDragState(draggedElement);
      logInfo(E_TYPE, 'The drop placeholder is not in the list; the keyboard drag is cancelled');
      return;
    }
    const verdict = this.dragPlaceholder.verdict();
    if (verdict === 'refused') {
      // The page changed under the box (its group folded, a tab beside it was pinned): nothing is sent to Chrome.
      this.dragPlaceholder.removePlaceholder();
      this.resetDragState(draggedElement);
      logInfo(E_TYPE, 'The drop place is not offered any more; the keyboard drag is cancelled');
      return;
    }
    this.motion.drop(dropPlaceholder, draggedElement, null, () =>
      this.dropHandler.apply(verdict, draggedElement, dropPlaceholder, targetContainer),
    );
    if (DEBUG) logInfo(E_TYPE, 'Keyboard drop completed');
  }

  /**
   * Cancels the keyboard drag operation, resetting state.
   */
  private cancelKeyboardDrag(): void {
    const draggedElement = this.dragState.draggedElement;
    const dropPlaceholder = this.dragPlaceholder.placeholder;
    if (!draggedElement || !dropPlaceholder) return;

    this.dragPlaceholder.removePlaceholder();
    this.resetDragState(draggedElement);
    if (DEBUG) logInfo(E_TYPE, 'Keyboard drag canceled');
  }

  /**
   * Resets the drag state after a keyboard drag operation ends, and gives the focus back: to the row, to the header for a
   * group, or, when the row is inside a folded group (it cannot hold the focus there), to that group's header, wherever the
   * focus was left (Astra's round 10, finding 16).
   * @param element - The element that was dragged.
   */
  public resetDragState(element: HTMLElement): void {
    this.clearState();
    this.dragState.draggedElement = null;
    element.classList.remove(this.dragState.isGroupDrag ? 'dragging-group' : 'dragging');
    element.style.opacity = '1';
    // A group's container has no `tabindex`: the focus goes to its header, which had it when the drag started.
    const focusTarget = element.classList.contains('tab-group-container')
      ? element.querySelector<HTMLElement>('.tab-group-header')
      : (foldedGroupHeader(element) ?? element);
    if (element.isConnected) focusTarget?.focus();
    if (DEBUG) logInfo(E_TYPE, 'Drag state reset after keyboard operation');
  }
}
