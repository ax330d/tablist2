/**
 * What is left of the drop positions (M6 step 3; the keyboard drag still uses them until step 4): the positions are
 * built from the layout once, a position whose row left the list is skipped, the keyboard fallback works in document
 * coordinates, and the pinned boundary keeps the places on the dragged row's side. The mouse drag's places are DropPlaces
 * (tests/unit/lib/DropPlaces.test.ts) and their wiring is tests/unit/lib/dragMouse.test.ts. jsdom has no layout, so the
 * geometry is given as numbers; what real boxes decide is in tests/browser.
 */
import { DragPlaceholder, type DragPosition } from '../../../src/js/lib/DragPlaceholder';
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

describe('the keyboard places the placeholder from the positions, reading nothing from the layout', () => {
  it('shows the placeholder at the drop zone with no box asked for', () => {
    const s = setup();
    const box = jest.spyOn(Element.prototype, 'getBoundingClientRect');
    s.placeholder.currentDropZone = s.placeholder.dragPositions[1]!;
    s.placeholder.updatePlaceholderPosition();
    expect(s.placeholder.placeholder).not.toBeNull();
    expect(box).not.toHaveBeenCalled();
  });
});

describe('the positions are read once', () => {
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
  it('is skipped for the keyboard: nothing throws and no placeholder is shown', () => {
    const { rows, placeholder, at } = setup();
    rows[1]!.row.remove();
    placeholder.currentDropZone = at(1, 'after');
    expect(() => placeholder.updatePlaceholderPosition()).not.toThrow();
    expect(placeholder.placeholder).toBeNull();
    expect(logError).not.toHaveBeenCalled();
  });

  it('no drop zone: logged, nothing shown', () => {
    const { placeholder } = setup();
    placeholder.updatePlaceholderPosition();
    expect(placeholder.placeholder).toBeNull();
    expect(logError).toHaveBeenCalledTimes(1);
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
});
