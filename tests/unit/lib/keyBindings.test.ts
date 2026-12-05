/**
 * The key table (docs/milestones/M3.md item 3): every single-letter shortcut in every focus context, with and without
 * modifiers and key repeat, and exactly which action runs. The markup is the real templates; the Chrome calls are the
 * fake in tests/helpers/fakeChrome.ts. A row passes only if the expected action ran and no other did.
 */
import { DialogManager } from '../../../src/js/lib/DialogManager';
import { DragDropManager } from '../../../src/js/lib/DragDropManager';
import { showPopup } from '../../../src/js/lib/popup';
import { buildPage } from '../../helpers/page';
import { installDialogPolyfill } from '../../helpers/dialogPolyfill';
import { flushPromises } from '../../helpers/deferred';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

type Action = 'close' | 'discard' | 'reload' | 'pin' | 'mute' | 'drag' | 'select-start' | 'select-end';
type Context =
  | 'line'
  | 'favicon'
  | 'closeButton'
  | 'reloadButton'
  | 'groupHeader'
  | 'nameInput'
  | 'otherLineDuringDrag'
  | 'lineInSelectionMode'
  | 'lineWithPopupOpen';

interface Mods {
  ctrl?: boolean;
  meta?: boolean;
  alt?: boolean;
  shift?: boolean;
  repeat?: boolean;
}

function press(target: Element, key: string, mods: Mods = {}, type: 'keydown' | 'keyup' = 'keydown'): KeyboardEvent {
  const event = new KeyboardEvent(type, {
    key,
    ctrlKey: !!mods.ctrl,
    metaKey: !!mods.meta,
    altKey: !!mods.alt,
    shiftKey: !!mods.shift,
    repeat: !!mods.repeat,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

async function settle() {
  await flushPromises();
  await jest.advanceTimersByTimeAsync(500);
  await flushPromises();
}

/** A page with three lines (tab 3 is in group 5), the managers' key listeners and a name field in an open dialog. */
async function setup() {
  const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }, { id: 3, groupId: 5 }] });
  page.fake.addGroup({ id: 5, title: 'G' });
  const dialogManager = new DialogManager(page.container);
  dialogManager.setupTabSelection();
  await page.tabManager.renderTabs(await chrome.tabs.query({ currentWindow: true }), page.groupManager);
  const opener = document.createElement('a');
  opener.id = 'footer-help';
  opener.tabIndex = 0;
  document.body.appendChild(opener);
  const dialog = document.createElement('dialog');
  dialog.innerHTML = '<input type="text" id="group-name-input" />';
  document.body.appendChild(dialog);
  const line = (id: number) => page.container.querySelector(`.data-container[data-tab-id="${id}"]`) as HTMLElement;
  return { ...page, dialog, dialogManager, line };
}

type Page = Awaited<ReturnType<typeof setup>>;

function observe(page: Page, selectingBefore: boolean): Action[] {
  const seen: Action[] = [];
  const calls = (fn: unknown) => (fn as jest.Mock).mock.calls;
  if (calls(page.fake.tabs.remove).length) seen.push('close');
  if (calls(page.fake.tabs.discard).length) seen.push('discard');
  if (calls(page.fake.tabs.reload).length) seen.push('reload');
  const updates = calls(page.fake.tabs.update).map((c) => c[1] as Record<string, unknown>);
  if (updates.some((u) => 'pinned' in u)) seen.push('pin');
  if (updates.some((u) => 'muted' in u)) seen.push('mute');
  if (page.container.querySelector('.dragging, .dragging-group')) seen.push('drag');
  const selecting = page.container.classList.contains('no-select');
  if (!selectingBefore && selecting) seen.push('select-start');
  if (selectingBefore && !selecting) seen.push('select-end');
  return seen;
}

/** Puts the page into `context` and returns the element that receives the key. */
async function enter(page: Page, context: Context): Promise<{ target: Element; selecting: boolean }> {
  const one = page.line(1);
  switch (context) {
    case 'line':
      return { target: one, selecting: false };
    case 'favicon':
      return { target: one.querySelector('.favicon-container-image')!, selecting: false };
    case 'closeButton':
      return { target: one.querySelector('.options-container-close')!, selecting: false };
    case 'reloadButton':
      return { target: one.querySelector('.options-container-reload')!, selecting: false };
    case 'groupHeader':
      return { target: page.container.querySelector('.tab-group-header')!, selecting: false };
    case 'nameInput':
      return { target: page.dialog.querySelector('input')!, selecting: false };
    case 'otherLineDuringDrag':
      press(page.line(2), 'd');
      expect(page.line(2).classList.contains('dragging')).toBe(true);
      return { target: one, selecting: false };
    case 'lineInSelectionMode':
      press(one, 's');
      expect(page.container.classList.contains('no-select')).toBe(true);
      return { target: one, selecting: true };
    case 'lineWithPopupOpen': {
      // The real popup, opened the real way. jsdom does not make the page behind a modal inert, so this tests
      // the guard that is the second line of defence; the first (inertness) is in the Chrome smoke test.
      showPopup('menu-help', document.getElementById('footer-help')!);
      await jest.advanceTimersByTimeAsync(400);
      expect((document.getElementById('menu-help') as HTMLDialogElement).open).toBe(true);
      return { target: one, selecting: false };
    }
  }
}

const LETTERS: Array<[string, Action]> = [
  ['x', 'close'],
  ['m', 'discard'],
  ['r', 'reload'],
  ['p', 'pin'],
  ['a', 'mute'],
  ['d', 'drag'],
  ['s', 'select-start'],
];
const MODIFIERS: Array<[string, Mods]> = [
  ['Ctrl', { ctrl: true }],
  ['Meta', { meta: true }],
  ['Alt', { alt: true }],
  ['key repeat', { repeat: true }],
];

/** [context, key, modifiers, expected action or null] */
const ROWS: Array<[Context, string, Mods, Action | null]> = [
  // The tab line: each shortcut, and the same key with a modifier or while held down does nothing.
  ...LETTERS.map(([k, a]) => ['line', k, {}, a] as [Context, string, Mods, Action | null]),
  ...LETTERS.flatMap(([k]) => MODIFIERS.map(([, m]) => ['line', k, m, null] as [Context, string, Mods, Action | null])),
  ['line', 'c', {}, null],
  ['line', 'X', { shift: true }, null],
  ['line', 'Enter', {}, null],
  // Letters pressed on a child of the line reach the line's handler once.
  ['favicon', 'x', {}, 'close'],
  ['closeButton', 'x', {}, 'close'],
  ['closeButton', 'r', {}, 'reload'],
  ['reloadButton', 'x', {}, 'close'],
  ['reloadButton', 'r', {}, 'reload'],
  ['closeButton', 'c', {}, null],
  // Enter on an action button runs that button's action only.
  ['closeButton', 'Enter', {}, 'close'],
  ['reloadButton', 'Enter', {}, 'reload'],
  ['closeButton', 'Enter', { ctrl: true }, null],
  ['closeButton', 'Enter', { meta: true }, null],
  ['closeButton', 'Enter', { alt: true }, null],
  ['closeButton', 'Enter', { repeat: true }, null],
  // Group header: only the drag and selection keys apply.
  ['groupHeader', 'd', {}, 'drag'],
  ['groupHeader', 's', {}, 'select-start'],
  ['groupHeader', 'x', {}, null],
  ['groupHeader', 'd', { meta: true }, null],
  // Typing in a text field of a dialog never runs a shortcut.
  ...LETTERS.map(([k]) => ['nameInput', k, {}, null] as [Context, string, Mods, Action | null]),
  // During a keyboard drag all other shortcuts are off.
  ...LETTERS.map(([k]) => ['otherLineDuringDrag', k, {}, null] as [Context, string, Mods, Action | null]),
  // In selection mode the tab actions still work; `s` finishes.
  ['lineInSelectionMode', 'x', {}, 'close'],
  ['lineInSelectionMode', 'm', {}, 'discard'],
  ['lineInSelectionMode', 's', {}, 'select-end'],
  // Behind an open popup nothing starts or runs: not one of the letters, not Enter on a button.
  ...LETTERS.map(([k]) => ['lineWithPopupOpen', k, {}, null] as [Context, string, Mods, Action | null]),
  ['lineWithPopupOpen', 'Enter', {}, null],
];

beforeAll(installDialogPolyfill);

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  document.body.innerHTML = '';
});

describe('key table: exactly the expected action runs', () => {
  const label = (m: Mods) => Object.keys(m).join('+') || 'no modifier';
  it.each(ROWS)('%s: %s with %o runs %s', async (context, key, mods, expected) => {
    const page = await setup();
    const { target, selecting } = await enter(page, context);
    // The state `enter` produced is the "before"; the actions are what the key changed on top of it.
    (page.fake.tabs.update as jest.Mock).mockClear();
    const drags = page.container.querySelectorAll('.dragging, .dragging-group').length;

    press(target, key, mods);
    await settle();

    const seen = observe(page, selecting).filter((a) => !(a === 'drag' && drags > 0));
    expect(seen).toEqual(expected ? [expected] : []);
    expect(label(mods)).toBeTruthy();
  });
});

describe('one key press, one action', () => {
  it('Enter on an action button in selection mode runs the action and does not toggle the selection', async () => {
    const page = await setup();
    press(page.line(1), 's');
    const button = page.line(1).querySelector('.options-container-reload')!;

    press(button, 'Enter');
    press(button, 'Enter', {}, 'keyup');
    await settle();

    expect(page.fake.tabs.reload).toHaveBeenCalledTimes(1);
    expect(page.line(1).classList.contains('selected')).toBe(false);
  });

  it('a held-down x closes one tab, not several', async () => {
    const page = await setup();
    press(page.line(1), 'x');
    press(page.line(1), 'x', { repeat: true });
    press(page.line(1), 'x', { repeat: true });
    await settle();
    expect(page.fake.tabs.remove).toHaveBeenCalledTimes(1);
  });

  it('x pressed twice quickly closes the tab once', async () => {
    const page = await setup();
    press(page.line(1), 'x');
    press(page.line(1), 'x');
    await settle();
    expect(page.fake.tabs.remove).toHaveBeenCalledTimes(1);
  });
});

describe('arrow keys are left to the browser with Ctrl, Meta or Alt', () => {
  it.each([
    ['ArrowRight', {}, true],
    ['ArrowLeft', {}, true],
    ['ArrowRight', { ctrl: true }, false],
    ['ArrowLeft', { meta: true }, false],
    ['ArrowLeft', { alt: true }, false],
    ['ArrowRight', { alt: true }, false],
  ] as Array<[string, Mods, boolean]>)('%s with %o: defaultPrevented is %s', async (key, mods, prevented) => {
    const page = await setup();
    page.line(1).focus();
    const event = press(page.line(1), key, mods);
    expect(event.defaultPrevented).toBe(prevented);
  });
});

describe('keyboard drag', () => {
  it('keeps the other shortcuts off until the drop', async () => {
    const page = await setup();
    press(page.line(2), 'd');
    press(page.line(1), 'x');
    await settle();
    expect(page.fake.tabs.remove).not.toHaveBeenCalled();
    expect(page.dragDropManager).toBeInstanceOf(DragDropManager);

    press(page.line(2), 'Escape');
    press(page.line(1), 'x');
    await settle();
    expect(page.fake.tabs.remove).toHaveBeenCalledTimes(1);
  });
});

describe('selection mode', () => {
  it('a selected tab that closes leaves the selection, so the group call has only the others', async () => {
    const page = await setup();
    press(page.line(1), 's');
    const internals = page.dialogManager as unknown as {
      selectionState: { selectedTabIds: Set<string> };
      prompts: object;
    };
    internals.selectionState.selectedTabIds = new Set(['1', '2']);

    press(page.line(1), 'x');
    await settle();
    expect(page.container.querySelector('[data-tab-id="1"]')).toBeNull();

    const prompts = internals.prompts as {
      showActionDialog(): Promise<string>;
      showGroupNameDialog(): Promise<string>;
    };
    jest.spyOn(prompts, 'showActionDialog').mockResolvedValue('move');
    jest.spyOn(prompts, 'showGroupNameDialog').mockResolvedValue('5');
    const group = page.fake.tabs.group as jest.Mock;

    press(page.line(2), 's');
    await settle();

    expect(group).toHaveBeenCalledWith({ tabIds: [2], groupId: 5 });
  });
});

describe('with a popup open, navigation and drag entry also do nothing', () => {
  const arrow = (target: Element, key: string, shift = false) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey: shift, bubbles: true, cancelable: true }));

  it.each([
    ['Shift+ArrowDown moves focus to the next line', 'ArrowDown', true],
    ['ArrowRight opens the options of the line', 'ArrowRight', false],
  ])('%s only without the popup', async (_name, key, shift) => {
    const page = await setup();
    page.line(1).focus();
    arrow(page.line(1), key, shift);
    const normal = [document.activeElement === page.line(2), page.line(1).querySelector('.options-open') !== null];
    expect(normal).toContain(true); // the control: without a popup the key does its job

    const second = await setup();
    await enter(second, 'lineWithPopupOpen');
    second.line(1).focus();
    arrow(second.line(1), key, shift);
    expect(document.activeElement).toBe(second.line(1));
    expect(second.line(1).querySelector('.options-open')).toBeNull();
  });

  it('does not start a mouse drag', async () => {
    const page = await setup();
    await enter(page, 'lineWithPopupOpen');
    const start = new Event('dragstart', { bubbles: true, cancelable: true });
    page.line(1).querySelector('.drag-handle')!.dispatchEvent(start);
    expect(page.container.querySelector('.dragging')).toBeNull();
    expect(start.defaultPrevented).toBe(true);
  });
});
