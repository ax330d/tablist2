/**
 * The one guard every single-key shortcut of the new tab page goes through, so that a shortcut never fires when the
 * key means something else: a browser shortcut (Cmd+R), typing in a field, a key held down, or a drag in progress.
 * Does not run any action and does not know which keys mean what (see TabActions, DragDropManager, DialogManager).
 */

/** Elements in which a key press is typing: the shortcuts stay off. */
const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/**
 * Tells whether the target of a key event is a place where the user types.
 * `closest` is used and not `isContentEditable`, which jsdom (the test environment) does not implement.
 * @param target - `event.target`.
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(EDITABLE) !== null;
}

/** Input types that take no typed text: arrows, Enter and Escape mean something else there. */
const NON_TEXT_INPUT_TYPES = [
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'image',
  'file',
  'color',
  'range',
  'hidden',
];
const TEXT_FIELD = [
  'input:not(' + NON_TEXT_INPUT_TYPES.map((t) => `[type="${t}" i]`).join(', ') + ')',
  'textarea',
  '[contenteditable]:not([contenteditable="false"])',
].join(', ');

/**
 * Tells whether the target of a key event is a text field: an `input` that takes text, a `textarea` or a
 * `contenteditable` element. Narrower than `isEditableTarget`: a radio button, a checkbox or a select is not one, so
 * the arrow keys and Escape of a keyboard drag work there.
 * https://developer.mozilla.org/en-US/docs/Web/HTML/Element/input#input_types
 * @param target - `event.target`.
 */
export function isTextFieldTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(TEXT_FIELD) !== null;
}

/**
 * Tells whether Ctrl, Meta (Cmd) or Alt is held, which makes a key press a browser or system shortcut.
 * https://developer.mozilla.org/en-US/docs/Web/API/KeyboardEvent/metaKey (`ctrlKey` and `altKey` are its siblings)
 * @param e - The key event.
 */
export function hasCommandModifier(e: KeyboardEvent): boolean {
  return e.ctrlKey || e.metaKey || e.altKey;
}

/**
 * Tells whether a modal dialog or popup (both are `<dialog>`) is open; the page behind it takes no shortcuts.
 * The browser already makes the page behind a modal dialog inert (https://developer.mozilla.org/en-US/docs/Web/HTML/Element/dialog#usage_notes);
 * this is the second line of defence, for the tab actions, navigation and drag entry.
 */
export function isModalOpen(): boolean {
  return document.querySelector('dialog[open]') !== null;
}

/**
 * Tells whether a drag is in progress (`.dragging` and `.dragging-group` are set while it lasts). During a drag
 * every other shortcut is off until the drop or the cancel.
 */
export function isDragActive(): boolean {
  return document.querySelector('.dragging, .dragging-group') !== null;
}

/**
 * The key of a single-letter shortcut, or `null` if this key press must not trigger one.
 * Null when: Ctrl, Meta or Alt is held; the key is auto-repeating
 * (https://developer.mozilla.org/en-US/docs/Web/API/KeyboardEvent/repeat); an input method is composing
 * (https://developer.mozilla.org/en-US/docs/Web/API/KeyboardEvent/isComposing); focus is in a text field;
 * or the key is not a single character. Shift is not special: `X` is not `x`, so it never matches a shortcut.
 * @param e - The key event.
 */
export function shortcutKey(e: KeyboardEvent): string | null {
  if (hasCommandModifier(e) || e.repeat || e.isComposing) return null;
  if (e.key.length !== 1 || isEditableTarget(e.target)) return null;
  return e.key;
}

/**
 * Tells whether this is a plain `Enter` press that may activate a button: no Ctrl, Meta or Alt, not auto-repeating,
 * not part of an input method composition.
 * @param e - The key event.
 */
export function isPlainEnter(e: KeyboardEvent): boolean {
  return e.key === 'Enter' && !hasCommandModifier(e) && !e.repeat && !e.isComposing;
}
