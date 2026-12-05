/**
 * jsdom has `<dialog>` but not `showModal()` or `close()`. These stand-ins model only what the code under test
 * can observe: the `open` attribute, `showModal` on an open dialog doing nothing, and a `close` event with
 * `returnValue` after `close()`. They do NOT model what only Chrome does: the top layer, the inert page behind the
 * dialog, the focus trap, initial focus, focus restoration, `Esc` firing `cancel`, and `::backdrop`
 * (https://developer.mozilla.org/en-US/docs/Web/API/HTMLDialogElement/showModal). Those are in the smoke test.
 */

/** Installs the stand-ins on `HTMLDialogElement.prototype`; call it in `beforeAll`. */
export function installDialogPolyfill(): void {
  HTMLDialogElement.prototype.showModal = jest.fn(function (this: HTMLDialogElement) {
    this.open = true;
  });
  HTMLDialogElement.prototype.close = jest.fn(function (this: HTMLDialogElement, value?: string) {
    if (!this.open) return;
    if (value !== undefined) this.returnValue = value;
    this.open = false;
    this.dispatchEvent(new Event('close'));
  });
}
