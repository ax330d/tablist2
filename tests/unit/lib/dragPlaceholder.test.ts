/**
 * Where the drop placeholder goes (M5 step 4): `pickDropPosition` is a pure function of the drag-start positions and
 * the pointer height, nothing is read from the layout while the pointer moves, a row that left the list is skipped,
 * and the keyboard drag's fallback works in document coordinates. jsdom has no layout, so the geometry is given as
 * numbers; what real boxes decide is in tests/browser/dragPlaceholder.test.ts.
 */
import { DragPlaceholder, pickDropPosition, type DragPosition } from '../../../src/js/lib/DragPlaceholder';
import type { DragState } from '../../../src/js/lib/DragDropManager';
import { logError } from '../../../src/js/lib/logging';
import { buildPage, renderList } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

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

describe('the placeholder follows the pointer, not the way it came', () => {
  const where = (placeholder: DragPlaceholder) => ({
    element: placeholder.currentDropZone?.element.dataset['tabId'],
    position: placeholder.currentDropZone?.position,
    before: placeholder.placeholder?.previousElementSibling?.getAttribute('data-tab-id') ?? null,
  });

  it.each([
    ['from above', [20, 120, 200, 260, 235]],
    ['from below', [900, 400, 300, 235]],
    ['with a jump', [235]],
  ])('the same height gives the same place %s', (_path, heights) => {
    const { placeholder } = setup();
    for (const y of heights) placeholder.updatePlaceholderPosition(y);
    expect(where(placeholder)).toEqual({ element: '2', position: 'after', before: '2' });
  });

  it('puts the placeholder in the list at that place', () => {
    const { container, placeholder } = setup();
    placeholder.updatePlaceholderPosition(300);
    expect([...container.children].map((c) => c.className)).toEqual([
      'data-container',
      'data-container',
      'drop-placeholder',
      'data-container',
    ]);
  });
});

describe('a move reads nothing from the layout', () => {
  it('asks neither a box nor the scroll offset', () => {
    const { placeholder } = setup();
    placeholder.updatePlaceholderPosition(120); // the first placeholder: its height is read at drag start
    const box = jest.spyOn(Element.prototype, 'getBoundingClientRect');
    const offset = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get');
    const scroll = jest.fn(() => 0);
    Object.defineProperty(window, 'scrollY', { get: scroll, configurable: true });
    for (const y of [130, 200, 280, 240, 100]) placeholder.updatePlaceholderPosition(y);
    expect(box).not.toHaveBeenCalled();
    expect(offset).not.toHaveBeenCalled();
    expect(scroll).not.toHaveBeenCalled();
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
    const picked = pickDropPosition([{ ...first, y: 175, top: 100, bottom: 180 }], 105);
    expect(picked).toMatchObject({ position: 'after', y: 180 });
    expect(first.element.dataset['tabId']).toBe('2');
  });
});
