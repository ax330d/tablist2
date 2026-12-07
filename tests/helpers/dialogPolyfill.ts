/**
 * jsdom has `<dialog>` but not `showModal()` or `close()`. These stand-ins model only what the code under test
 * can observe: the `open` attribute, `showModal` on an open dialog doing nothing, and a `close` event with
 * `returnValue` after `close()`. By default `close` is dispatched at once; with `{ queuedClose: true }` it is queued
 * until `deliverQueuedCloseEvents()`, as Chrome queues it as a task, so a test can reopen the dialog before the
 * event arrives (https://developer.mozilla.org/en-US/docs/Web/API/HTMLDialogElement/close_event). They do NOT model what only Chrome does: the top layer, the inert page behind the
 * dialog, the focus trap, initial focus, focus restoration, `Esc` firing `cancel`, and `::backdrop`
 * (https://developer.mozilla.org/en-US/docs/Web/API/HTMLDialogElement/showModal). Those are in the smoke test.
 */

const queued: Array<() => void> = [];

/** Delivers the `close` events that were queued (see `queuedClose`), in the order the dialogs closed. */
export function deliverQueuedCloseEvents(): void {
  queued.splice(0).forEach((deliver) => deliver());
}

/**
 * Installs the stand-ins on `HTMLDialogElement.prototype`; call it in `beforeAll`.
 * @param options.queuedClose - Queue `close` events instead of dispatching them inside `close()`.
 */
export function installDialogPolyfill({ queuedClose = false }: { queuedClose?: boolean } = {}): void {
  queued.length = 0;
  HTMLDialogElement.prototype.showModal = jest.fn(function (this: HTMLDialogElement) {
    this.open = true;
  });
  HTMLDialogElement.prototype.close = jest.fn(function (this: HTMLDialogElement, value?: string) {
    if (!this.open) return;
    if (value !== undefined) this.returnValue = value;
    this.open = false;
    const deliver = () => this.dispatchEvent(new Event('close'));
    if (queuedClose) queued.push(deliver);
    else deliver();
  });
}
