/**
 * Where the drop placeholder goes (M5 step 4, step 5 drag feel): `pickDropPosition` is a pure function of the
 * drag-start positions, the pointer height and the marker as shown (its place and the gap it takes); nothing is read
 * from the layout while the pointer moves except one box per change of place; a row that left the list is skipped;
 * the keyboard drag's fallback works in document coordinates. jsdom has no layout, so the geometry is given as numbers
 * (and, where the marker's push matters, by a fake of `getBoundingClientRect`); what real boxes decide is in
 * tests/browser/dragPlaceholder.test.ts.
 */
import { DragPlaceholder, pickDropPosition, type DragPosition } from '../../../src/js/lib/DragPlaceholder';
import type { DragState } from '../../../src/js/lib/DragDropManager';
import { logError } from '../../../src/js/lib/logging';
import { buildPage, renderList } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

beforeEach(() => {
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  delete (window as { scrollY?: number }).scrollY;
});

/** Three rows of 80 px with 15 px between them, the first at 100, and the positions of a drag start. */
function setup() {
  const container = document.createElement('div');
  const rows = [100, 195, 290].map((top, i) => {
    const row = document.createElement('div');
    row.className = 'data-container';
    row.dataset['tabId'] = String(i + 1);
    container.appendChild(row);
    return { row, top, bottom: top + 80 };
  });
  document.body.appendChild(container);
  const state: DragState = { draggedElement: null, isGroupDrag: false, tabIdsInMove: [] };
  const placeholder = new DragPlaceholder(container as HTMLDivElement, state);
  const at = (i: number, position: 'before' | 'after'): DragPosition => {
    const { row, top, bottom } = rows[i]!;
    return { element: row, position, y: position === 'before' ? top : bottom, top, bottom };
  };
  placeholder.dragPositions = [at(0, 'before'), at(0, 'after'), at(1, 'after'), at(2, 'after')];
  return { container, rows, placeholder, at };
}

/** `[pointer height, side, row index]`: the pointer at 100 is the top of row 1 (index 0). */
const places: Array<[number, 'before' | 'after', number]> = [
  [0, 'before', 0], // above everything: the first edge
  [100, 'before', 0],
  [115, 'before', 0], // 15 px is 18 % of 80 px: the top 20 %
  [117, 'after', 0], // just past 20 %: the nearest edge is still the first row's top, but it drops after the row
  [130, 'after', 0], // up to the middle of the row
  [160, 'after', 0],
  [185, 'after', 0], // the gap: nearest is row 1's bottom
  [190, 'after', 0],
  [225, 'after', 0], // nearer to 180 than to 275 (midpoint 227.5): after row 1
  [230, 'after', 1],
  [240, 'after', 1],
  [300, 'after', 1],
  [340, 'after', 2],
  [900, 'after', 2], // below everything
];

describe('pickDropPosition', () => {
  it.each(places)('pointer at %i gives %s of row index %i', (y, side, index) => {
    const { rows, placeholder } = setup();
    const picked = pickDropPosition(placeholder.dragPositions, y)!;
    expect(picked.position).toBe(side);
    expect(picked.element).toBe(rows[index]!.row);
  });

  it('returns the y of the side it picked', () => {
    const { placeholder } = setup();
    expect(pickDropPosition(placeholder.dragPositions, 105)).toMatchObject({ position: 'before', y: 100 });
    expect(pickDropPosition(placeholder.dragPositions, 240)).toMatchObject({ position: 'after', y: 275 });
  });

  it('takes the first of two equally near edges', () => {
    const { rows, placeholder } = setup();
    // 227.5 is half way between the bottoms 180 and 275: the first one is kept
    expect(pickDropPosition(placeholder.dragPositions, 227.5)!.element).toBe(rows[0]!.row);
  });

  it('is null without positions', () => {
    expect(pickDropPosition([], 10)).toBeNull();
  });
});

/** Height of the placeholder and spacing of the browser tests' rows: the marker pushes the rows after it down by this. */
const GAP = 59;

/**
 * Fakes the layout: a row is where `setup()` put it, `gap` lower when the placeholder is before it in the document
 * (what the real page does).
 */
function fakeLayout(
  rows: Array<{ row: HTMLElement; top: number; bottom: number }>,
  getPlaceholder: () => HTMLElement | null,
  gap = GAP,
) {
  const boxes = new Map(rows.map((r) => [r.row, r]));
  return jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const box = boxes.get(this as HTMLElement);
    if (!box) return { top: 0, bottom: 0, height: 0 } as DOMRect;
    const placeholder = getPlaceholder();
    const pushed =
      placeholder?.isConnected && placeholder.compareDocumentPosition(this) & Node.DOCUMENT_POSITION_FOLLOWING
        ? gap
        : 0;
    return { top: box.top + pushed, bottom: box.bottom + pushed, height: box.bottom - box.top } as DOMRect;
  });
}

/** The measured gap, which is private. */
const gapOf = (placeholder: DragPlaceholder): number => (placeholder as unknown as { gap: number }).gap;

describe('the placeholder follows the pointer as the rows are shown (decision 20)', () => {
  const where = (placeholder: DragPlaceholder) => ({
    element: placeholder.currentDropZone?.element.dataset['tabId'],
    position: placeholder.currentDropZone?.position,
    before: placeholder.placeholder?.previousElementSibling?.getAttribute('data-tab-id') ?? null,
  });
  const afterRow = (id: string) => ({ element: id, position: 'after', before: id });

  function shownSetup() {
    const s = setup();
    fakeLayout(s.rows, () => s.placeholder.placeholder);
    return s;
  }

  it.each([
    ['from above, the marker is still after row 1 at 286', [120, 200, 250, 286], '1'],
    ['from above, past the shifted boundary (227.5 + 59)', [120, 200, 250, 287], '2'],
    ['from below, the marker stays after row 2 down to 228', [900, 400, 300, 250, 228], '2'],
    ['from below, past the unshifted boundary 227.5', [900, 400, 300, 227], '1'],
    ['with a jump from nowhere (no marker: the drag-start geometry)', [250], '2'],
  ])('%s', (_path, heights, row) => {
    const { placeholder } = shownSetup();
    for (const y of heights) placeholder.updatePlaceholderPosition(y);
    expect(where(placeholder)).toEqual(afterRow(row));
  });

  it('gives two places for one height, by the way the pointer came', () => {
    const above = shownSetup();
    [120, 250].forEach((y) => above.placeholder.updatePlaceholderPosition(y));
    const below = shownSetup();
    [900, 300, 250].forEach((y) => below.placeholder.updatePlaceholderPosition(y));
    expect(where(above.placeholder)).toEqual(afterRow('1'));
    expect(where(below.placeholder)).toEqual(afterRow('2'));
  });

  it('keeps the place when the same event comes again, wherever the pointer is', () => {
    const { placeholder } = shownSetup();
    for (const y of [120, 287, 330, 381, 382, 500, 150, 100, 101]) {
      placeholder.updatePlaceholderPosition(y);
      const first = placeholder.currentDropZone;
      placeholder.updatePlaceholderPosition(y);
      expect(placeholder.currentDropZone).toBe(first);
    }
  });

  it('puts the placeholder in the list at that place', () => {
    const { container, placeholder } = shownSetup();
    placeholder.updatePlaceholderPosition(300);
    expect([...container.children].map((c) => c.className)).toEqual([
      'data-container',
      'data-container',
      'drop-placeholder',
      'data-container',
    ]);
  });

  it('forgets the push when the placeholder leaves: the next pick is on the drag-start geometry', () => {
    const { placeholder } = shownSetup();
    placeholder.updatePlaceholderPosition(120);
    placeholder.removePlaceholder(); // the pointer left the list
    placeholder.currentDropZone = null;
    placeholder.updatePlaceholderPosition(250); // 227.5 is the boundary without a marker
    expect(where(placeholder)).toEqual(afterRow('2'));
  });

  it('does not use a marker that is no longer in the page', () => {
    const { placeholder } = shownSetup();
    placeholder.updatePlaceholderPosition(120);
    placeholder.placeholder!.remove(); // taken away by something else; `currentDropZone` is stale
    placeholder.updatePlaceholderPosition(250);
    expect(where(placeholder)).toEqual(afterRow('2'));
  });
});

describe('pickDropPosition with the marker as shown', () => {
  // Rows of setup(): 1 at 100-180, 2 at 195-275, 3 at 290-370; positions: 1 before 100, 1 after 180, 2 after 275, 3 after 370.
  const name = (p: DragPosition | null) => (p ? `${p.element.dataset['tabId']} ${p.position}` : null);
  const pick = (current: number | null, y: number, gap = GAP) => {
    const { placeholder } = setup();
    const positions = placeholder.dragPositions;
    return name(pickDropPosition(positions, y, current === null ? null : positions[current]!, gap));
  };
  // current: 0 = 1 before, 1 = 1 after, 2 = 2 after, 3 = 3 after
  it.each([
    [null, 105, '1 before'],
    [null, 130, '1 after'],
    [null, 240, '2 after'],
    [1, 226, '1 after'], // inside the marker's stretch 180 to 239
    [1, 238, '1 after'],
    [1, 286, '1 after'],
    [1, 287, '2 after'], // 227.5 + 59 = 286.5
    [2, 227, '1 after'], // going up the boundary is 227.5, not moved
    [2, 228, '2 after'],
    [2, 381, '2 after'],
    [2, 382, '3 after'], // 322.5 + 59 = 381.5
    [0, 110, '1 before'],
    [0, 170, '1 before'], // the marker is before row 1, so it is shown at 159: its top fifth is 159 to 175
    [0, 174, '1 before'],
    [0, 175, '1 after'],
    [1, 110, '1 before'], // the marker is after row 1: row 1 is where it was, its top fifth ends at 116
    [1, 115, '1 before'],
    [1, 118, '1 after'],
  ])('marker %s, pointer at %i: %s', (current, y, expected) => {
    expect(pick(current, y)).toBe(expected);
  });

  it('a gap of 0 or a marker that is not one of the positions is the drag-start geometry', () => {
    expect(pick(1, 250, 0)).toBe('2 after');
    const { placeholder } = setup();
    const alien = { ...placeholder.dragPositions[1]! };
    expect(name(pickDropPosition(placeholder.dragPositions, 250, alien, GAP))).toBe('2 after');
  });

  it('takes the first of two equally near edges also with a marker', () => {
    expect(pick(1, 286.5)).toBe('1 after'); // exactly on the boundary: the first
  });

  it('returns a member of the positions', () => {
    const { placeholder } = setup();
    const positions = placeholder.dragPositions;
    expect(pickDropPosition(positions, 130)).toBe(positions[1]);
    expect(pickDropPosition(positions, 105)).toBe(positions[0]);
  });

  it('skips a row that left the list, the marker keeping its index', () => {
    const { rows, placeholder } = setup();
    const positions = placeholder.dragPositions;
    rows[2]!.row.remove();
    expect(name(pickDropPosition(positions, 400, positions[2]!, GAP))).toBe('2 after');
  });

  it('never changes its answer when asked again with that answer as the marker', () => {
    // A seeded walk over a list with a group (tab, group of two, tabs) and several gaps, including the first place's 46.
    const positions: DragPosition[] = [];
    const [o, d, e, group, g, h] = Array.from({ length: 6 }, () =>
      document.body.appendChild(document.createElement('div')),
    );
    const add = (el: HTMLElement, side: 'before' | 'after', top: number, bottom: number) =>
      positions.push({ element: el, position: side, y: side === 'before' ? top : bottom, top, bottom });
    add(o!, 'before', 92, 172);
    add(o!, 'after', 92, 172);
    add(d!, 'before', 280, 360);
    add(d!, 'after', 280, 360);
    add(e!, 'after', 375, 455);
    add(group!, 'after', 235, 485);
    add(g!, 'after', 500, 580);
    add(h!, 'after', 595, 675);
    let seed = 12345;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    let moves = 0;
    for (const gap of [59, 46, 30, 100]) {
      for (let walk = 0; walk < 100; walk++) {
        let current: DragPosition | null = null;
        let y = random() * 800;
        for (let step = 0; step < 40; step++) {
          y += (random() - 0.5) * 80;
          const next: DragPosition = pickDropPosition(positions, y, current, current ? gap : 0)!;
          if (next !== current) moves++;
          expect(pickDropPosition(positions, y, next, gap)).toBe(next);
          current = next;
        }
      }
    }
    expect(moves).toBeGreaterThan(500); // the walks really moved the marker
  });
});

describe('the gap the placeholder takes is measured when it is shown', () => {
  function measured(gap: number, prepare?: (s: ReturnType<typeof setup>) => void): number {
    const s = setup();
    prepare?.(s);
    fakeLayout(s.rows, () => s.placeholder.placeholder, gap);
    s.placeholder.updatePlaceholderPosition(120); // marker after row 1; row 2 is the next place
    return gapOf(s.placeholder);
  }

  it.each([59, 46, 30])('is %i px when the next row is shown that much lower', (gap) => {
    expect(measured(gap)).toBe(gap);
  });

  it('is 0 when no place is after the marker', () => {
    const { placeholder, rows } = setup();
    fakeLayout(rows, () => placeholder.placeholder);
    placeholder.updatePlaceholderPosition(900); // the last place
    expect(gapOf(placeholder)).toBe(0);
  });

  it('uses the next place whose row is in the list', () => {
    expect(measured(59, ({ rows }) => rows[1]!.row.remove())).toBe(59);
  });

  it('skips a row with no box (hidden) and uses the next one', () => {
    const s = setup();
    const layout = fakeLayout(s.rows, () => s.placeholder.placeholder);
    const real = layout.getMockImplementation()!;
    const hidden = s.rows[1]!.row;
    layout.mockImplementation(function (this: Element) {
      return this === hidden ? ({ top: 0, bottom: 0, height: 0 } as DOMRect) : real.call(this);
    });
    s.placeholder.updatePlaceholderPosition(120);
    expect(gapOf(s.placeholder)).toBe(59);
  });

  it('is 0 when the box is not a number, so that no distance becomes NaN and the placeholder stays', () => {
    const s = setup();
    jest
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ top: NaN, bottom: NaN, height: 80 } as DOMRect);
    s.placeholder.updatePlaceholderPosition(120);
    expect(gapOf(s.placeholder)).toBe(0);
    s.placeholder.updatePlaceholderPosition(250);
    expect(s.placeholder.currentDropZone).not.toBeNull();
  });

  it('is never negative', () => {
    expect(measured(-20)).toBe(0);
  });

  it('is measured in document coordinates, the scroll offset added to the box', () => {
    const s = setup();
    Object.defineProperty(window, 'scrollY', { get: () => 50, configurable: true });
    // row 2 was at 195 in the document at drag start; its box in the viewport is now 59 lower than 195 - 50
    jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this === s.rows[1]!.row
        ? ({ top: 195 - 50 + 59, bottom: 275 - 50 + 59, height: 80 } as DOMRect)
        : ({ top: 0, bottom: 0, height: 0 } as DOMRect);
    });
    s.placeholder.updatePlaceholderPosition(120);
    expect(gapOf(s.placeholder)).toBe(59);
  });

  it('is forgotten when the placeholder is removed', () => {
    const s = setup();
    fakeLayout(s.rows, () => s.placeholder.placeholder);
    s.placeholder.updatePlaceholderPosition(120);
    expect(gapOf(s.placeholder)).toBe(59);
    s.placeholder.removePlaceholder();
    expect(gapOf(s.placeholder)).toBe(0);
  });

  it('is not measured for the keyboard drag', () => {
    const s = setup();
    const box = jest.spyOn(Element.prototype, 'getBoundingClientRect');
    s.placeholder.currentDropZone = s.placeholder.dragPositions[1]!; // one of the positions: a measurement would find its next place
    s.placeholder.updatePlaceholderPosition(undefined, true);
    expect(s.placeholder.placeholder).not.toBeNull(); // it was shown
    expect(box).not.toHaveBeenCalled();
  });
});

describe('a move reads nothing from the layout', () => {
  it('asks neither a box nor the scroll offset while the place stays, and one box when it changes', () => {
    const { rows, placeholder } = setup();
    placeholder.updatePlaceholderPosition(120); // the first placeholder: its height is read at drag start
    const box = jest.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 254,
      bottom: 334,
      height: 80,
    } as DOMRect);
    const offset = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get');
    const scroll = jest.fn(() => 0);
    Object.defineProperty(window, 'scrollY', { get: scroll, configurable: true });
    for (const y of [130, 150, 170, 200, 225]) placeholder.updatePlaceholderPosition(y); // all after row 1
    expect(box).not.toHaveBeenCalled();
    expect(scroll).not.toHaveBeenCalled();
    placeholder.updatePlaceholderPosition(300); // past the marker's stretch: one change of place
    expect(box).toHaveBeenCalledTimes(1);
    expect(box.mock.contexts[0]).toBe(rows[2]!.row); // the row of the place after the new marker
    expect(offset).not.toHaveBeenCalled();
  });

  it('reads the scroll offset and the row height once, and the boxes only when the positions are built', () => {
    const { container, placeholder } = setup();
    const scroll = jest.fn(() => 50);
    Object.defineProperty(window, 'scrollY', { get: scroll, configurable: true });
    const tops = new Map([...container.children].map((c, i) => [c, 100 + i * 95]));
    jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const top = tops.get(this) ?? 0;
      return { top, bottom: top + 80, height: 80 } as DOMRect;
    });
    const offset = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(80);
    const positions = placeholder.buildDragPositions();
    expect(positions.map((p) => [p.position, p.y, p.top, p.bottom])).toEqual([
      ['before', 150, 150, 230],
      ['after', 230, 150, 230],
      ['after', 325, 245, 325],
      ['after', 420, 340, 420],
    ]);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(offset).toHaveBeenCalledTimes(1);
  });
});

describe('a row that left the list', () => {
  it('is not a drop place: the nearest row still there is, nothing throws, nothing is logged as an error', () => {
    const { rows, placeholder } = setup();
    placeholder.updatePlaceholderPosition(120);
    rows[2]!.row.remove(); // its tab closed during the drag
    expect(() => placeholder.updatePlaceholderPosition(340)).not.toThrow();
    // 340 is nearest to the bottom of row 3 (370); with that row gone the bottom of row 2 (275) is the nearest left
    expect(placeholder.placeholder!.previousElementSibling).toBe(rows[1]!.row);
    expect(placeholder.currentDropZone?.element).toBe(rows[1]!.row);
    expect(logError).not.toHaveBeenCalled();
  });

  it('leaves no placeholder when no row of the positions is left', () => {
    const { rows, placeholder } = setup();
    placeholder.updatePlaceholderPosition(120);
    rows.forEach(({ row }) => row.remove());
    expect(() => placeholder.updatePlaceholderPosition(340)).not.toThrow();
    expect(placeholder.isShown()).toBe(false);
    expect(placeholder.currentDropZone).toBeNull();
    expect(logError).not.toHaveBeenCalled();
  });

  it('is skipped also for the keyboard', () => {
    const { rows, placeholder, at } = setup();
    rows[1]!.row.remove();
    placeholder.currentDropZone = at(1, 'after');
    expect(() => placeholder.updatePlaceholderPosition(undefined, true)).not.toThrow();
    expect(placeholder.placeholder).toBeNull();
  });

  it('is found again when the pointer reaches a row that is still there', () => {
    const { rows, placeholder } = setup();
    rows[2]!.row.remove();
    placeholder.updatePlaceholderPosition(340);
    placeholder.updatePlaceholderPosition(120);
    expect(placeholder.currentDropZone?.element).toBe(rows[0]!.row);
  });
});

describe('pickDropPosition with a row that left the list', () => {
  it('takes the nearest edge among the rows that are still there, and the same fraction rule', () => {
    const { rows, placeholder } = setup();
    rows[0]!.row.remove(); // the first row: its 'before' and 'after' positions are gone
    expect(pickDropPosition(placeholder.dragPositions, 105)).toMatchObject({ position: 'after', y: 275 });
    expect(pickDropPosition(placeholder.dragPositions, 105)!.element).toBe(rows[1]!.row);
  });

  it('is null when none is left', () => {
    const { rows, placeholder } = setup();
    rows.forEach(({ row }) => row.remove());
    expect(pickDropPosition(placeholder.dragPositions, 105)).toBeNull();
  });
});

describe('the keyboard drag fallback uses document coordinates', () => {
  /** Rows 1, 2 and 3 of 80 px at 0, 100 and 200; tabs 4 and 5 in a folded group at 300 to 500; the page is scrolled 500 px. */
  it('puts the placeholder after the row nearest to a line that has no position of its own', async () => {
    const scrolled = 500;
    Object.defineProperty(window, 'scrollY', { value: scrolled, configurable: true });
    const page = buildPage({
      tabs: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4, groupId: 7 }, { id: 5, groupId: 7 }],
      groupStates: { 7: true },
    });
    page.fake.addGroup({ id: 7, title: 'Reading' });
    await renderList(page);
    await flushPromises();
    const documentTop = (el: Element): number => {
      const tab = el.closest<HTMLElement>('.data-container');
      if (tab) return 100 * [...document.querySelectorAll('.data-container')].indexOf(tab);
      return el.classList.contains('tab-group-container') ? 300 : 0;
    };
    jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const group = this.classList.contains('tab-group-container');
      const top = documentTop(this) - scrolled;
      return { top, bottom: top + (group ? 200 : 80), height: group ? 200 : 80 } as DOMRect;
    });
    const line = page.container.querySelector<HTMLElement>('.data-container[data-tab-id="4"]')!;
    line.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));
    // tab 4 ends at 380 in the document: row 3's bottom (280) is the nearest of the positions (0, 80, 180, 280, 500)
    const shown = page.container.querySelector('.drop-placeholder');
    expect(shown?.previousElementSibling).toBe(page.container.querySelector('[data-tab-id="3"]'));
  });
});

describe('the pinned boundary (release review of 2.0.4)', () => {
  /** Rows 1 and 2 pinned, 3 and 4 not, then a group of tab 5 (not pinned); `dragged` is the row the drag starts on. */
  function pinnedSetup(dragged: string | 'group') {
    const container = document.createElement('div');
    const row = (id: number, pinned: boolean): HTMLElement => {
      const el = document.createElement('div');
      el.className = 'data-container';
      el.dataset['tabId'] = String(id);
      el.dataset['pinned'] = String(pinned);
      return el;
    };
    const group = document.createElement('div');
    group.className = 'tab-group-container';
    group.dataset['groupId'] = '9';
    const content = document.createElement('div');
    content.className = 'tab-group-content';
    content.appendChild(row(5, false));
    group.appendChild(content);
    [row(1, true), row(2, true), row(3, false), row(4, false), group].forEach((el) => container.appendChild(el));
    document.body.appendChild(container);
    const state: DragState = {
      draggedElement: dragged === 'group' ? group : container.querySelector<HTMLElement>(`[data-tab-id="${dragged}"]`),
      isGroupDrag: dragged === 'group',
      tabIdsInMove: [],
    };
    const placeholder = new DragPlaceholder(container as HTMLDivElement, state);
    const named = (positions: DragPosition[]) =>
      positions.map((p) => `${p.position} ${p.element.dataset['tabId'] ?? 'g' + p.element.dataset['groupId']}`);
    return { placeholder, named, container };
  }

  it('a pinned tab is offered the places among the pinned rows only', () => {
    const { placeholder, named } = pinnedSetup('2');
    expect(named(placeholder.buildDragPositions())).toEqual(['before 1', 'after 1', 'after 2']);
  });

  it.each([
    ['an unpinned tab', '4', ['after 2', 'after 3', 'after 4', 'before 5', 'after 5', 'after g9']],
    ['a group', 'group', ['after 2', 'after 3', 'after 4', 'after g9']],
  ])('%s is offered the places after the last pinned row and below', (_name, dragged, expected) => {
    const { placeholder, named } = pinnedSetup(dragged);
    expect(named(placeholder.buildDragPositions())).toEqual(expected);
  });

  it('every place is offered when no row is pinned', () => {
    const { placeholder, named, container } = pinnedSetup('4');
    container.querySelectorAll<HTMLElement>('[data-pinned]').forEach((el) => (el.dataset['pinned'] = 'false'));
    expect(named(placeholder.buildDragPositions())).toHaveLength(8);
  });

  it('a pointer above the first place that is left drops after the last pinned row, not before it', () => {
    const { placeholder } = pinnedSetup('4');
    const positions = placeholder.buildDragPositions(); // jsdom: every box is 0, so give the first place real numbers
    const first = positions[0]!;
    const picked = pickDropPosition([{ ...first, y: 180, top: 100, bottom: 180 }], 105);
    expect(picked).toMatchObject({ position: 'after', y: 180 });
    expect(first.element.dataset['tabId']).toBe('2');
  });
});
