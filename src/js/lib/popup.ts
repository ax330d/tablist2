/**
 * The Help, About and Shortcuts popups: native modal `<dialog>` elements opened with `showModal()`.
 * The browser makes the page behind a modal dialog inert, keeps Tab inside it, and fires `cancel` on `Esc`
 * (https://developer.mozilla.org/en-US/docs/Web/HTML/Element/dialog,
 * https://developer.mozilla.org/en-US/docs/Web/API/HTMLDialogElement/showModal).
 * This module adds the fade animation, closing by the close button, a click on the backdrop and `Esc`, and focus
 * returning to the opener. Each opening owns its listeners and timers; a new opening cancels the old ones.
 * Does not know what the popups say and does not build them (the markup is in src/html).
 */
import { logError } from './logging';

const E_TYPE = 'popup';

/** Length of the exit animation; matches the `.popup-content` transition in newtab.css and options.css. */
const EXIT_MS = 300;

/** One opening of a popup and everything it must clean up. */
interface Opening {
  dialog: HTMLDialogElement;
  opener: HTMLElement;
  /** Aborts the listeners of this opening. */
  controller: AbortController;
  frame: number | null;
  exitTimer: number | null;
}

let current: Opening | null = null;

/**
 * Shows a popup as a modal dialog and fades it in. Opening it again while it is fading out keeps it open.
 * @param popupId - The id of the `<dialog>` to show.
 * @param opener - The element that gets focus back when the popup closes.
 */
export function showPopup(popupId: string, opener: HTMLElement): void {
  const dialog = document.getElementById(popupId);
  if (!(dialog instanceof HTMLDialogElement)) {
    logError(E_TYPE, `No dialog with id ${popupId}`);
    return;
  }
  // A reopen of the popup that is fading out keeps it open; any other open popup is closed without moving focus.
  if (current) end(current, current.dialog === dialog ? 'reopened' : 'replaced');

  try {
    if (!dialog.open) dialog.showModal();
  } catch (err) {
    logError(E_TYPE, `Failed to open ${popupId}`, err);
    return;
  }

  const opening: Opening = { dialog, opener, controller: new AbortController(), frame: null, exitTimer: null };
  current = opening;
  // One frame later, so the browser has painted the closed state and the transition has something to start from.
  opening.frame = requestAnimationFrame(() => {
    opening.frame = null;
    dialog.classList.add('active');
  });
  listen(opening);
}

/** Wires the ways of closing; all listeners die with the opening's signal. */
function listen(opening: Opening): void {
  const { dialog } = opening;
  const { signal } = opening.controller;

  // Esc: the browser would close the dialog at once; keep it for the exit animation.
  dialog.addEventListener(
    'cancel',
    (e) => {
      e.preventDefault();
      beginClose(opening);
    },
    { signal },
  );
  // Closed by the browser (a second Esc, or `close()`): the animation is moot, clean up. The event is queued, so
  // it can arrive after the popup was opened again; it then belongs to the earlier opening and is ignored.
  // https://developer.mozilla.org/en-US/docs/Web/API/HTMLDialogElement/close_event
  dialog.addEventListener(
    'close',
    () => {
      if (!dialog.open) end(opening, 'closed');
    },
    { signal },
  );
  dialog.addEventListener(
    'click',
    (e) => {
      const target = e.target as Element;
      if (target.closest('.popup-close') || (target === dialog && isOutside(e, dialog))) beginClose(opening);
    },
    { signal },
  );
  dialog.querySelector('.popup-close')?.addEventListener(
    'keyup',
    (e) => {
      if ((e as KeyboardEvent).key === 'Enter') {
        e.preventDefault();
        beginClose(opening);
      }
    },
    { signal },
  );
}

/** A click that lands on the dialog element itself but outside its box is a click on the `::backdrop`. */
function isOutside(e: MouseEvent, dialog: HTMLElement): boolean {
  const r = dialog.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

/** Starts the fade-out, then closes the dialog. */
function beginClose(opening: Opening): void {
  if (opening.exitTimer !== null) return;
  opening.dialog.classList.remove('active');
  opening.exitTimer = window.setTimeout(() => {
    opening.exitTimer = null;
    opening.dialog.close();
  }, EXIT_MS);
}

/** Why an opening ends: its popup is opened again, another popup takes over, or the dialog has closed. */
type EndReason = 'reopened' | 'replaced' | 'closed';

/** Cancels every callback of an opening and, depending on `reason`, closes the dialog and returns focus. */
function end(opening: Opening, reason: EndReason): void {
  opening.controller.abort();
  if (opening.frame !== null) cancelAnimationFrame(opening.frame);
  if (opening.exitTimer !== null) clearTimeout(opening.exitTimer);
  opening.frame = null;
  opening.exitTimer = null;
  if (current === opening) current = null;
  if (reason === 'reopened') return;
  opening.dialog.classList.remove('active');
  if (reason === 'replaced' && opening.dialog.open) opening.dialog.close();
  if (reason === 'closed') opening.opener.focus();
}
