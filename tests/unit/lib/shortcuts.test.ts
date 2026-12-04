import {
  hasCommandModifier,
  isDragActive,
  isEditableTarget,
  isModalOpen,
  isPlainEnter,
  shortcutKey,
} from '../../../src/js/lib/shortcuts';

function key(init: KeyboardEventInit & { key: string }, target?: Element): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { bubbles: true, ...init });
  (target ?? document.body).dispatchEvent(e);
  return e;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('shortcutKey', () => {
  it.each([
    [{ key: 'x' }, 'x'],
    [{ key: 'x', ctrlKey: true }, null],
    [{ key: 'x', metaKey: true }, null],
    [{ key: 'x', altKey: true }, null],
    [{ key: 'x', repeat: true }, null],
    [{ key: 'x', isComposing: true }, null],
    [{ key: 'X', shiftKey: true }, 'X'],
    [{ key: 'Enter' }, null],
    [{ key: 'ArrowUp' }, null],
  ] as Array<[KeyboardEventInit & { key: string }, string | null]>)('%o gives %p', (init, expected) => {
    expect(shortcutKey(key(init))).toBe(expected);
  });

  it.each(['<input type="text">', '<textarea></textarea>', '<select></select>', '<div contenteditable="true"></div>'])(
    'is null when the target is inside %s',
    (html) => {
      document.body.innerHTML = `<div>${html}</div>`;
      const target = document.body.querySelector('input, textarea, select, [contenteditable]')!;
      expect(shortcutKey(key({ key: 's' }, target))).toBeNull();
    },
  );

  it('is not null in contenteditable="false"', () => {
    document.body.innerHTML = '<div contenteditable="false"><span id="t"></span></div>';
    expect(shortcutKey(key({ key: 's' }, document.getElementById('t')!))).toBe('s');
  });
});

describe('the other guards', () => {
  it('isEditableTarget is false for null and for non-elements', () => {
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(window)).toBe(false);
  });
  it('hasCommandModifier ignores Shift', () => {
    expect(hasCommandModifier(key({ key: 'a', shiftKey: true }))).toBe(false);
    expect(hasCommandModifier(key({ key: 'a', metaKey: true }))).toBe(true);
  });
  it('isPlainEnter', () => {
    expect(isPlainEnter(key({ key: 'Enter' }))).toBe(true);
    expect(isPlainEnter(key({ key: 'Enter', repeat: true }))).toBe(false);
    expect(isPlainEnter(key({ key: 'Enter', ctrlKey: true }))).toBe(false);
    expect(isPlainEnter(key({ key: 'x' }))).toBe(false);
  });
  it('isModalOpen sees an open dialog and an active overlay, not a closed dialog', () => {
    document.body.innerHTML = '<dialog></dialog>';
    expect(isModalOpen()).toBe(false);
    document.body.innerHTML = '<dialog open></dialog>';
    expect(isModalOpen()).toBe(true);
    document.body.innerHTML = '<div id="modal-overlay" class="active"></div>';
    expect(isModalOpen()).toBe(true);
  });
  it('isDragActive sees the dragging classes', () => {
    expect(isDragActive()).toBe(false);
    document.body.innerHTML = '<div class="dragging-group"></div>';
    expect(isDragActive()).toBe(true);
  });
});
