/**
 * The rules of a keyboard drag (M3 review finding 8): an active drag is cancelled independently of the focus and
 * when its row disappears, and its commands obey the same modifier, repeat and composition rules as the shortcuts.
 * Enter on a group header follows the same rules. The places a key steps through are DropPlaces' list, read at each key
 * press (M6 step 4): a tab that closes, hides, pins, or a group that folds or goes between two presses is seen by the next
 * press. Places need no layout, so jsdom is enough; what Chrome does with the keys is in tests/browser.
 */
import { buildPage, renderList } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';
import { logError } from '../../../src/js/lib/logging';
import { DragMotion } from '../../../src/js/lib/DragMotion';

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
/**
 * Design §5: no Chrome call at all, reads included (a query or a lookup is as unwanted as a move). The storage areas
 * count too: a read of the fold map is a Chrome call as much as a move. Every method of every fake area is checked, so a
 * call nobody thought of (a mute, a clear) is seen. The caller clears the mocks right before the step under test.
 */
function expectNoChromeCall(page: Pick<Awaited<ReturnType<typeof setup>>, 'fake'>): void {
  const apis: Record<string, object> = {
    tabs: page.fake.tabs,
    tabGroups: page.fake.tabGroups,
    windows: page.fake.windows,
    'storage.session': chrome.storage.session,
    'storage.local': chrome.storage.local,
    'storage.sync': chrome.storage.sync,
  };
  const called = Object.entries(apis).flatMap(([area, api]) =>
    Object.entries(api)
      .filter(([, fn]) => jest.isMockFunction(fn) && (fn as jest.Mock).mock.calls.length > 0)
      .map(([name]) => `${area}.${name}`),
  );
  expect(called).toEqual([]);
}
const logErrors = (): number => (logError as jest.Mock).mock.calls.length;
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

describe('a dragged row hidden by Hide TabList (round 11 check, finding 19)', () => {
  it('ends the drag: no marker, the row looks as before (the dimming timer included), the focus stays', async () => {
    const page = await setup();
    page.line(1).focus();
    press(page.line(1), 'd');
    page.line(3).focus();
    page.line(1).classList.add('hidden'); // what TabManager.updateTabContent does for a tab on a TabList page

    jest.clearAllMocks(); // every call of the fake from here on is one the cancellation made
    expect(page.dragDropManager.cancelIfOriginGone()).toBe(true);
    await jest.advanceTimersByTimeAsync(600);
    expectNoChromeCall(page);

    expect(placeholder(page)).toBeNull();
    expect(dragging(page)).toHaveLength(0);
    expect(page.line(1).style.opacity).toBe('1');
    expect(document.activeElement).toBe(page.line(3));
    page.line(1).classList.remove('hidden');
    press(page.line(1), 'd'); // the next drag can start
    expect(page.line(1).classList.contains('dragging')).toBe(true);
  });

  it('leaves a drag whose row is shown and in the list alone', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    const marker = placeholder(page);
    expect(page.dragDropManager.cancelIfOriginGone()).toBe(false);
    expect(placeholder(page)).toBe(marker);
    expect(page.line(1).classList.contains('dragging')).toBe(true);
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
    jest.clearAllMocks(); // every call of the fake from here on is one the page made after Enter
    press(page.line(1), 'Enter');
    await flushPromises();
    await jest.advanceTimersByTimeAsync(600);
    expectNoChromeCall(page);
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

/** Where the placeholder is, as the row it is before: `t<id>`, `g` for the group, `end` or `end-of-group`; hidden rows are not rows. */
function whereIs(page: { container: HTMLElement }): string {
  const marker = placeholder(page)!;
  let next = marker.nextElementSibling;
  while (next?.classList.contains('hidden')) next = next.nextElementSibling;
  if (next) return (next as HTMLElement).dataset['tabId'] ? `t${(next as HTMLElement).dataset['tabId']}` : 'g';
  return marker.parentElement === page.container ? 'end' : 'end-of-group';
}

describe('the keyboard steps through the places of the page as it is at each key press (M6 step 4)', () => {
  it('visits every place in order and wraps round both ends; the first one is right after the dragged row', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    const seen = [whereIs(page)];
    for (let i = 0; i < 8; i++) {
      press(page.line(1), 'ArrowDown');
      seen.push(whereIs(page));
    }
    expect(seen).toEqual(['t2', 't3', 'g', 't4', 't5', 'end-of-group', 'end', 't1', 't2']);
    press(page.line(1), 'ArrowUp');
    expect(whereIs(page)).toBe('t1');
    press(page.line(1), 'ArrowUp');
    expect(whereIs(page)).toBe('end');
  });

  it('a group is offered the places among the top-level rows only', async () => {
    const page = await setup();
    press(page.header(), 'd');
    const seen = [whereIs(page)];
    for (let i = 0; i < 4; i++) {
      press(page.header(), 'ArrowDown');
      seen.push(whereIs(page));
    }
    expect(seen).toEqual(['end', 't1', 't2', 't3', 'g']);
  });

  it('a row that closes above the placeholder between two presses: the next press starts from where the placeholder is', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    press(page.line(1), 'ArrowDown'); // before 3
    page.line(2).remove();
    press(page.line(1), 'ArrowDown');
    expect(whereIs(page)).toBe('g');
  });

  it('the group the placeholder is in goes between two presses: the step starts from the dragged row', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    for (let i = 0; i < 3; i++) press(page.line(1), 'ArrowDown'); // before 4, inside the group
    expect(whereIs(page)).toBe('t4');
    page.container.querySelector('.tab-group-container')!.remove(); // the placeholder goes with it
    expect(() => press(page.line(1), 'ArrowDown')).not.toThrow();
    expect(placeholder(page)?.parentElement).toBe(page.container);
    expect(whereIs(page)).toBe('t3'); // from after row 1 (before 2), one step down
    expect(logErrors()).toBe(0);
  });

  it('a group that folds between two presses: its rows are no places, and the placeholder inside it is moved out', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    for (let i = 0; i < 3; i++) press(page.line(1), 'ArrowDown'); // before 4, inside the group
    page.container.querySelector('.tab-group-container')!.classList.add('collapsed');
    expect(() => press(page.line(1), 'ArrowDown')).not.toThrow();
    expect(placeholder(page)?.parentElement).toBe(page.container);
    expect(whereIs(page)).toBe('t3'); // its place is not one any more: one step on from after the dragged row (before 2)
    const seen = [whereIs(page)];
    for (let i = 0; i < 3; i++) {
      press(page.line(1), 'ArrowDown');
      seen.push(whereIs(page));
    }
    expect(seen).not.toContain('t4');
    expect(seen).not.toContain('t5');
    expect(seen).not.toContain('end-of-group');
  });

  it("the dragged row's own group folds: the group stands in for the row, the next arrow starts from the place after it", async () => {
    const page = await setup();
    press(page.line(4), 'd'); // before 5, inside the group
    page.container.querySelector('.tab-group-container')!.classList.add('collapsed');
    press(page.line(4), 'ArrowUp'); // the group is the last row: after it is the end, one step up is before the group
    expect(placeholder(page)?.parentElement).toBe(page.container);
    expect(whereIs(page)).toBe('g');
  });

  it("the dragged row's own group is open and the marker's group folds: the step starts right after the row, inside its group", async () => {
    const page = buildPage({
      tabs: [{ id: 1 }, { id: 2, groupId: 8 }, { id: 3, groupId: 8 }, { id: 4, groupId: 7 }, { id: 5, groupId: 7 }],
    });
    page.fake.addGroup({ id: 8, title: 'Work' });
    page.fake.addGroup({ id: 7, title: 'Reading' });
    await renderList(page);
    await flushPromises();
    await jest.advanceTimersByTimeAsync(600);
    const line = (id: number) => page.container.querySelector<HTMLElement>(`.data-container[data-tab-id="${id}"]`)!;
    press(line(2), 'd'); // before 3, inside group 8
    for (let i = 0; i < 3; i++) press(line(2), 'ArrowDown'); // the end of group 8, before group 7, before 4 (inside group 7)
    expect(whereIs(page)).toBe('t4');
    page.container.querySelector('.tab-group-container[data-group-id="7"]')!.classList.add('collapsed');
    press(line(2), 'ArrowDown');
    // Only a folded group stands in for the dragged row: from before 3, one step down is the end of the open group 8.
    expect(whereIs(page)).toBe('end-of-group');
    expect(placeholder(page)?.closest('.tab-group-container')).toBe(line(2).closest('.tab-group-container'));
  });

  it('a row hidden between two presses is no place', async () => {
    const page = await setup();
    press(page.line(1), 'd'); // before 2
    page.line(2).classList.add('hidden');
    press(page.line(1), 'ArrowDown');
    expect(whereIs(page)).toBe('g');
    press(page.line(1), 'ArrowUp');
    press(page.line(1), 'ArrowUp');
    expect(whereIs(page)).toBe('t1'); // not before the hidden row 2
  });

  it('a tab pinned between two presses moves the boundary: the places before it are gone', async () => {
    const page = await setup();
    press(page.line(3), 'd'); // before the group
    press(page.line(3), 'ArrowUp'); // before 3
    page.line(1).dataset['pinned'] = 'true';
    press(page.line(3), 'ArrowUp');
    expect(whereIs(page)).toBe('t2');
    press(page.line(3), 'ArrowUp'); // before 1 would be before a pinned tab: Chrome would not take it
    expect(whereIs(page)).toBe('end');
  });

  it('a pinned tab is offered the places among the pinned rows only', async () => {
    const page = await setup();
    page.line(1).dataset['pinned'] = 'true';
    page.line(2).dataset['pinned'] = 'true';
    press(page.line(2), 'd');
    const seen = [whereIs(page)];
    for (let i = 0; i < 3; i++) {
      press(page.line(2), 'ArrowDown');
      seen.push(whereIs(page));
    }
    expect(seen).toEqual(['t3', 't1', 't2', 't3']);
  });
});

describe('a drop is made only at a place that is still offered, and the own place moves nothing (decisions 11 and 13)', () => {
  const order = (page: { container: HTMLElement }) =>
    [...page.container.querySelectorAll('.data-container')].map((e) => e.getAttribute('data-tab-id'));
  const nothingSent = (page: Awaited<ReturnType<typeof setup>>) => {
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
    expect(page.fake.tabs.group).not.toHaveBeenCalled();
    expect(page.fake.tabs.ungroup).not.toHaveBeenCalled();
  };

  it('Enter after the group of the box folded: the drag is cancelled and nothing is sent', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    for (let i = 0; i < 3; i++) press(page.line(1), 'ArrowDown'); // before 4, inside the group
    page.container.querySelector('.tab-group-container')!.classList.add('collapsed');
    press(page.line(1), 'Enter');
    await flushPromises();
    nothingSent(page);
    expect(order(page)).toEqual(['1', '2', '3', '4', '5']);
    expect(dragging(page)).toHaveLength(0);
    expect(placeholder(page)).toBeNull();
    expect(page.line(1).style.opacity).toBe('1');
  });

  it('Enter after a tab beside the box was pinned: the drag is cancelled and nothing is sent', async () => {
    const page = await setup();
    press(page.line(3), 'd');
    for (let i = 0; i < 3; i++) press(page.line(3), 'ArrowUp'); // before 1
    expect(whereIs(page)).toBe('t1');
    page.line(1).dataset['pinned'] = 'true';
    press(page.line(3), 'Enter');
    await flushPromises();
    nothingSent(page);
    expect(order(page)).toEqual(['1', '2', '3', '4', '5']);
    expect(dragging(page)).toHaveLength(0);
  });

  it('a pinned dragged tab with the box inside a group: Enter sends nothing', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    for (let i = 0; i < 3; i++) press(page.line(1), 'ArrowDown');
    page.line(1).dataset['pinned'] = 'true';
    press(page.line(1), 'Enter');
    await flushPromises();
    nothingSent(page);
  });

  it('the first place after d moves nothing, with a hidden row between the dragged row and the next shown one', async () => {
    const page = await setup();
    page.line(2).classList.add('hidden');
    press(page.line(1), 'd');
    press(page.line(1), 'Enter');
    await flushPromises();
    nothingSent(page);
    expect(order(page)).toEqual(['1', '2', '3', '4', '5']);
    expect(dragging(page)).toHaveLength(0);
    expect(placeholder(page)).toBeNull();
  });

  it.each([
    ['right after the row', 0],
    ['right before the row', 1],
  ])('the box %s: Enter moves nothing and the drag ends', async (_where, ups) => {
    const page = await setup();
    press(page.line(2), 'd');
    for (let i = 0; i < ups; i++) press(page.line(2), 'ArrowUp');
    press(page.line(2), 'Enter');
    await flushPromises();
    nothingSent(page);
    expect(dragging(page)).toHaveLength(0);
    expect(placeholder(page)).toBeNull();
  });

  it('a refused drop is not an error', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    for (let i = 0; i < 3; i++) press(page.line(1), 'ArrowDown');
    page.container.querySelector('.tab-group-container')!.classList.add('collapsed');
    press(page.line(1), 'Enter');
    expect(logErrors()).toBe(0);
  });
});

describe('the drag state is empty when a keyboard drag has ended (finding 22)', () => {
  it.each([
    ['dropped', 'Enter'],
    ['cancelled', 'Escape'],
  ])('%s with %s: no dragged element is kept', async (_name, key) => {
    const page = await setup();
    page.line(1).focus();
    press(page.line(1), 'd');
    expect(page.dragDropManager.dragState.draggedElement).toBe(page.line(1));
    press(page.line(1), 'ArrowDown');
    press(page.line(1), key);
    await jest.advanceTimersByTimeAsync(600);
    expect(dragging(page)).toHaveLength(0);
    expect(page.dragDropManager.dragState.draggedElement).toBeNull();
  });

  it('a refused drop clears it too', async () => {
    const page = await setup();
    page.line(1).focus();
    press(page.line(1), 'd');
    page.container.querySelector('.drop-placeholder')!.remove(); // something took the box away
    press(page.line(1), 'Enter');
    expect(page.dragDropManager.dragState.draggedElement).toBeNull();
  });
});

describe('the fallback place after a fold is found once (finding 10)', () => {
  it('the source is row 500 of 1,000 and the 500 rows after it are hidden, the box in a group that folds: one arrow reads the siblings a few thousand times, not 250,000', async () => {
    const tabs = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1 }));
    const page = buildPage({ tabs: [...tabs, { id: 1001, groupId: 7 }, { id: 1002, groupId: 7 }] });
    page.fake.addGroup({ id: 7, title: 'Reading' });
    await renderList(page);
    await flushPromises();
    await jest.advanceTimersByTimeAsync(600);
    const line = (id: number) => page.container.querySelector<HTMLElement>(`.data-container[data-tab-id="${id}"]`)!;
    press(line(500), 'd');
    for (let id = 501; id <= 1000; id++) line(id).classList.add('hidden');
    // The box is in the group, which then folds: the place the box stands at is not offered any more, so the step starts
    // from the place after the dragged row, which lies behind 500 hidden rows. It is the 500th place in the list: the old
    // code looked it up once per place, each time walking the hidden rows.
    const group = page.container.querySelector<HTMLElement>('.tab-group-container')!;
    group.querySelector('.tab-group-content')!.append(placeholder(page)!);
    group.classList.add('collapsed');
    const original = Object.getOwnPropertyDescriptor(Element.prototype, 'nextElementSibling')!;
    let reads = 0;
    Object.defineProperty(Element.prototype, 'nextElementSibling', {
      configurable: true,
      get(this: Element) {
        reads++;
        return original.get!.call(this);
      },
    });
    try {
      press(line(500), 'ArrowDown');
    } finally {
      Object.defineProperty(Element.prototype, 'nextElementSibling', original);
    }
    expect(reads).toBeLessThan(5000);
    expect(placeholder(page)).not.toBeNull();
  });
});

describe('the focus after a keyboard drop (finding 11)', () => {
  it('a tab drop leaves the focus on the row', async () => {
    const page = await setup();
    press(page.line(1), 'd');
    press(page.line(1), 'ArrowDown');
    press(page.line(1), 'Enter');
    await flushPromises();
    await jest.advanceTimersByTimeAsync(600);
    expect(document.activeElement).toBe(page.line(1));
  });

  it.each([
    ['Enter', 'a drop'],
    ['Escape', 'a cancel'],
  ])('a group %s leaves the focus on its header, and `d` starts the next drag at once', async (key) => {
    const page = await setup();
    press(page.header(), 'd');
    if (key === 'Enter') press(page.header(), 'ArrowUp');
    press(page.header(), key);
    await flushPromises();
    await jest.advanceTimersByTimeAsync(600);
    expect(document.activeElement).toBe(page.header());
    press(document.activeElement!, 'd');
    expect(dragging(page)).toHaveLength(1);
  });
});

describe('a cancel ends the glides of the rows the box pushed (finding 15)', () => {
  it('Escape takes the box out and finishes the glides after it', async () => {
    const page = await setup();
    const finish = jest.spyOn(DragMotion.prototype, 'finishAll');
    press(page.line(1), 'd');
    finish.mockClear(); // the start of a drag finishes the earlier ones
    press(page.line(1), 'Escape');
    expect(placeholder(page)).toBeNull();
    expect(finish).toHaveBeenCalledTimes(1);
  });
});
