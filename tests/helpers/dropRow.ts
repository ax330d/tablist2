/**
 * Plays a drop the way DragDropManager makes it, for tests of what the drop sends to Chrome: a box is put at the place and
 * `DropHandler.apply` puts the row before it and starts the Chrome side. The request is taken from the list before the row is
 * put in it, which a test that moved the row itself and then called the handler could not do.
 * Does not decide where the row may go (see DropPlaces).
 */
import type { DropHandler } from '../../src/js/lib/DropHandler';
import type { DragState } from '../../src/js/lib/DragDropManager';

/**
 * Drops `dropped` into `container` right before `before` (the end of `container` when null).
 * @param handler - The drop handler of the page under test.
 * @param dragState - The drag state that handler shares with the page; its `draggedElement` is set to the dropped row.
 * @param dropped - The row or group dropped.
 * @param container - The list, or the content of a group.
 * @param before - The child of `container` the row goes before.
 */
export function dropRow(
  handler: Pick<DropHandler, 'apply'>,
  dragState: DragState,
  dropped: HTMLElement,
  container: HTMLElement,
  before: Node | null = null,
): void {
  const marker = document.createElement('div');
  marker.className = 'drop-placeholder';
  container.insertBefore(marker, before);
  dragState.draggedElement = dropped;
  handler.apply('moves', dropped, marker, container);
  marker.remove();
}
