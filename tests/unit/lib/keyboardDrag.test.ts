/**
 * The rules of a keyboard drag (M3 review finding 8): an active drag is cancelled independently of the focus and
 * when its row disappears, and its commands obey the same modifier, repeat and composition rules as the shortcuts.
 * Enter on a group header follows the same rules. jsdom has no layout; the drop position comes from the order of the
 * drag positions (see groupsAndDrag.test.ts).
 */
import { buildPage, renderList } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

/** Tabs 1, 2 and 3 ungrouped, tabs 4 and 5 in group 7. */
async function setup() {
  const page = buildPage({
    tabs: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4, groupId: 7 }, { id: 5, groupId: 7 }],
  });
  page.fake.addGroup({ id: 7, title: 'Reading' });
  const render = async () => {
    await renderList(page);
    await flushPromises();
    await jest.advanceTimersByTimeAsync(600);
  };
  await render();
  const line = (id: number) => page.container.querySelector<HTMLElement>(`.data-container[data-tab-id="${id}"]`)!;
  const header = () => page.container.querySelector<HTMLElement>('.tab-group-header')!;
  return { ...page, line, header, render };
}

interface Mods {
  ctrl?: boolean;
  meta?: boolean;
  alt?: boolean;
  repeat?: boolean;
  composing?: boolean;
}
function press(target: Element, key: string, mods: Mods = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    ctrlKey: !!mods.ctrl,
    metaKey: !!mods.meta,
    altKey: !!mods.alt,
    repeat: !!mods.repeat,
    isComposing: !!mods.composing,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}
const dragging = (page: { container: HTMLElement }) => page.container.querySelectorAll('.dragging, .dragging-group');
const placeholder = (page: { container: HTMLElement }) => page.container.querySelector('.drop-placeholder');

describe('an active drag is cancelled by Escape wherever the focus is', () => {
  it('after the focus moved to another row', async () => {
    const page = await setup();
    page.line(1).focus();
    press(page.line(1), 'd');
    expect(dragging(page)).toHaveLength(1);

    page.line(2).focus(); // Tab
    press(page.line(2), 'Escape');

    expect(dragging(page)).toHaveLength(0);
    expect(placeholder(page)).toBeNull();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
  });

  it('before the row was dimmed: it stays at full opacity', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    press(page.line(1), 'Escape');
    await jest.advanceTimersByTimeAsync(1);
    expect(page.line(1).style.opacity).toBe('1');
  });

  it('with the focus on the page body', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    (document.activeElement as HTMLElement | null)?.blur();
    press(document.body, 'Escape');
    expect(dragging(page)).toHaveLength(0);
    expect(placeholder(page)).toBeNull();
  });

  it('Enter drops it from another row too, and the dragged row ends where the placeholder was', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    press(page.line(1), 'ArrowDown');
    page.line(3).focus();
    press(page.line(3), 'Enter');
    await flushPromises();
    expect(page.fake.tabs.move).toHaveBeenCalledTimes(1);
    expect(dragging(page)).toHaveLength(0);
  });

  it('is cancelled when its row disappears in a render, and a new drag can start', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    expect(placeholder(page)).not.toBeNull();

    await page.render(); // every row is replaced

    expect(dragging(page)).toHaveLength(0);
    expect(placeholder(page)).toBeNull();
    press(page.line(2), 'd');
    expect(dragging(page)).toHaveLength(1);
    expect(page.line(2).classList.contains('dragging')).toBe(true);
  });

  it('is cancelled by the next key when its row was removed some other way', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    page.line(1).remove();
    expect(() => press(page.line(2), 'ArrowDown')).not.toThrow();
    expect(placeholder(page)).toBeNull();
    press(page.line(2), 'd');
    expect(page.line(2).classList.contains('dragging')).toBe(true);
  });
});

describe('a row that leaves the list during a keyboard drag (release review of 2.0.4)', () => {
  it('is stepped over by the arrow keys', async () => {
    const page = await setup();
    press(page.line(1), 'd'); // the placeholder is after row 1
    page.line(2).remove(); // its tab closed
    press(page.line(1), 'ArrowDown');
    expect(placeholder(page)?.previousElementSibling).toBe(page.line(3));
    press(page.line(1), 'ArrowUp'); // back over the same gap
    expect(placeholder(page)?.previousElementSibling).toBe(page.line(1));
  });

  it('a drop with the placeholder in a group that has left the list moves nothing and ends the drag', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    document.createElement('div').appendChild(placeholder(page)!); // the group the placeholder was in is gone
    press(page.line(1), 'Enter');
    await flushPromises();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
    expect(dragging(page)).toHaveLength(0);
  });
});

describe('drag commands obey the modifier, repeat and composition rules', () => {
  it.each([
    ['Ctrl', { ctrl: true }],
    ['Meta', { meta: true }],
    ['Alt', { alt: true }],
    ['composition', { composing: true }],
  ])('Enter with %s does not drop, and is not consumed', async (_name, mods) => {
    const page = await setup();
    press(page.line(1), 'd');
    const event = press(page.line(1), 'Enter', mods);
    await flushPromises();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
    expect(dragging(page)).toHaveLength(1);
    expect(event.defaultPrevented).toBe(false);
  });

  it('Enter that is held down does not drop', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    press(page.line(1), 'Enter', { repeat: true });
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
    expect(dragging(page)).toHaveLength(1);
  });

  it.each([
    ['Ctrl', { ctrl: true }],
    ['Meta', { meta: true }],
    ['Alt', { alt: true }],
    ['composition', { composing: true }],
  ])('ArrowDown with %s does not move the placeholder and is not consumed', async (_name, mods) => {
    const page = await setup();
    press(page.line(1), 'd');
    const before = placeholder(page)?.nextElementSibling;
    const event = press(page.line(1), 'ArrowDown', mods);
    expect(placeholder(page)?.nextElementSibling).toBe(before);
    expect(event.defaultPrevented).toBe(false);
  });

  it('a plain ArrowDown moves the placeholder and is consumed; holding it down keeps moving', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    const before = placeholder(page)?.nextElementSibling;
    const event = press(page.line(1), 'ArrowDown');
    expect(event.defaultPrevented).toBe(true);
    expect(placeholder(page)?.nextElementSibling).not.toBe(before);
    const mid = placeholder(page)?.nextElementSibling;
    press(page.line(1), 'ArrowDown', { repeat: true });
    expect(placeholder(page)?.nextElementSibling).not.toBe(mid);
  });

  it('Ctrl+Escape and Escape held down do not cancel; a plain Escape does', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    press(page.line(1), 'Escape', { ctrl: true });
    press(page.line(1), 'Escape', { repeat: true });
    expect(dragging(page)).toHaveLength(1);
    press(page.line(1), 'Escape');
    expect(dragging(page)).toHaveLength(0);
  });

  it('a modified or repeated d does not start a drag; a plain one does', async () => {
    const page = await setup();
    press(page.line(1), 'd', { ctrl: true });
    press(page.line(1), 'd', { repeat: true });
    expect(dragging(page)).toHaveLength(0);
    press(page.line(1), 'd');
    expect(dragging(page)).toHaveLength(1);
  });

  it('other keys during a drag are left to the page (a letter shortcut is off by the drag guard)', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    const event = press(page.line(1), 'ArrowRight');
    expect(event.defaultPrevented).toBe(false);
    expect(page.line(1).querySelector('.options-open')).toBeNull();
    press(page.line(1), 'x');
    expect(page.fake.tabs.remove).not.toHaveBeenCalled();
  });
});

describe('the commands of a running drag work from a control that is not a text field (C3)', () => {
  /** A control in the page, with the focus on it. */
  function focusControl(html: string): HTMLElement {
    const host = document.createElement('div');
    host.innerHTML = html;
    document.body.appendChild(host);
    const control = host.firstElementChild as HTMLElement;
    control.focus();
    return control;
  }

  it.each([
    ['a radio button', '<input type="radio" name="theme_switch" value="dark_mode" />'],
    ['a checkbox', '<input type="checkbox" />'],
    ['a button', '<button type="button">Options</button>'],
  ])('ArrowDown moves the placeholder and Escape cancels the drag with the focus on %s', async (_name, html) => {
    const page = await setup();
    press(page.line(1), 'd');
    const control = focusControl(html);
    expect(document.activeElement).toBe(control);

    const before = placeholder(page)?.nextElementSibling;
    const arrow = press(control, 'ArrowDown');
    expect(arrow.defaultPrevented).toBe(true);
    expect(placeholder(page)?.nextElementSibling).not.toBe(before);

    press(control, 'Escape');
    expect(dragging(page)).toHaveLength(0);
    expect(placeholder(page)).toBeNull();
  });

  it.each([
    ['a text input', '<input type="text" />'],
    ['an input without a type', '<input />'],
    ['a number input', '<input type="number" />'],
    ['a search input', '<input type="SEARCH" />'],
    ['a textarea', '<textarea></textarea>'],
    ['a contenteditable element', '<div contenteditable="true" tabindex="0"></div>'],
  ])('leaves the keys to %s', async (_name, html) => {
    const page = await setup();
    press(page.line(1), 'd');
    const control = focusControl(html);
    const before = placeholder(page)?.nextElementSibling;
    const arrow = press(control, 'ArrowDown');
    press(control, 'Escape');
    expect(arrow.defaultPrevented).toBe(false);
    expect(placeholder(page)?.nextElementSibling).toBe(before);
    expect(dragging(page)).toHaveLength(1);
  });

  it('still leaves the keys alone with Ctrl, Cmd or Alt held', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    const control = focusControl('<input type="radio" name="x" />');
    const before = placeholder(page)?.nextElementSibling;
    press(control, 'ArrowDown', { ctrl: true });
    press(control, 'ArrowDown', { meta: true });
    press(control, 'Escape', { alt: true });
    expect(placeholder(page)?.nextElementSibling).toBe(before);
    expect(dragging(page)).toHaveLength(1);
  });
});

describe('Enter on a group header follows the same rules', () => {
  const folded = (page: { container: HTMLElement }) =>
    page.container.querySelector('.tab-group-container')!.classList.contains('collapsed');

  it('a plain Enter folds the group', async () => {
    const page = await setup();
    press(page.header(), 'Enter');
    expect(folded(page)).toBe(true);
  });

  it.each([
    ['Ctrl', { ctrl: true }],
    ['Meta', { meta: true }],
    ['Alt', { alt: true }],
    ['key repeat', { repeat: true }],
    ['composition', { composing: true }],
  ])('Enter with %s does not fold it', async (_name, mods) => {
    const page = await setup();
    press(page.header(), 'Enter', mods);
    expect(folded(page)).toBe(false);
  });

  it('the header drag with Ctrl+Enter does not fold the group either', async () => {
    const page = await setup();
    press(page.header(), 'd');
    press(page.header(), 'Enter', { ctrl: true });
    expect(folded(page)).toBe(false);
  });
});
