/**
 * The mouse drag's events (M5 step 5, release review fixes): every `drag` position counts, also the one that crosses the
 * edge of a row by one pixel; only an event with no position at all is ignored; a row that leaves the list during the
 * drag is replaced by the nearest one still there, and a drop with no placeholder in the list does nothing. jsdom has no
 * layout, so the drop positions are given as numbers (as in dragPlaceholder.test.ts).
 */
import type { DragPlaceholder, DragPosition } from '../../../src/js/lib/DragPlaceholder';
import { dragFirer } from '../../helpers/dragData';
import { buildPage, renderList } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';
import { logError } from '../../../src/js/lib/logging';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

async function settle() {
  await flushPromises();
  await jest.advanceTimersByTimeAsync(600);
  await flushPromises();
}

type Started = Awaited<ReturnType<typeof startDrag>>;

/** Rows 1 to 4 of 80 px at 100, 195, 290 and 385 (15 px between them), a drag of row 1 started on its handle. */
async function startDrag() {
  const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }] });
  await renderList(page);
  await settle();
  const line = (id: number) => page.container.querySelector<HTMLElement>(`.data-container[data-tab-id="${id}"]`)!;
  const fire = dragFirer();
  const handle = line(1).querySelector('.drag-handle')!;
  fire(handle, 'dragstart');
  const placeholder = (page.dragDropManager as unknown as { dragPlaceholder: DragPlaceholder }).dragPlaceholder;
  const at = (id: number, position: 'before' | 'after'): DragPosition => {
    const top = 100 + (id - 1) * 95;
    return { element: line(id), position, y: position === 'before' ? top : top + 80, top, bottom: top + 80 };
  };
  placeholder.dragPositions = [at(1, 'before'), at(1, 'after'), at(2, 'after'), at(3, 'after'), at(4, 'after')];
  /** A `drag` event of a pointer at document height `pageY`; Chrome gives it its viewport position as well. */
  const drag = (pageY: number, extra: object = {}) =>
    fire(page.container, 'drag', {
      pageY,
      clientX: 200,
      clientY: pageY - 50,
      screenX: 300,
      screenY: pageY + 40,
      ...extra,
    });
  /** The row before the placeholder, by tab id, or null when it is the first thing in the list. */
  const after = () => placeholder.placeholder?.previousElementSibling?.getAttribute('data-tab-id') ?? null;
  return { page, line, fire, drag, after, placeholder, handle };
}

describe('the edge of a row decides, not the direction the pointer came from', () => {
  // Row 1 is 100 to 180: its top 20 % ends at 116. 115 is "before row 1", 116 is "after row 1".
  it.each([
    ['from above', [115, 116]],
    ['from below', [125, 116]],
    ['in one step', [116]],
    ['from above, one pixel at a time', [114, 115, 116]],
  ])('116 gives the same place %s', async (_path, heights) => {
    const { drag, after } = await startDrag();
    for (const y of heights) drag(y);
    expect(after()).toBe('1');
  });

  it('115 gives the place before the row, from either side', async () => {
    const { drag, after } = await startDrag();
    for (const y of [125, 115]) drag(y);
    expect(after()).toBeNull();
    drag(104);
    drag(115);
    expect(after()).toBeNull();
  });

  it('an event that moves less than 2 px is still looked at', async () => {
    const { drag, after, placeholder } = await startDrag();
    drag(200);
    const spy = jest.spyOn(placeholder, 'updatePlaceholderPosition');
    drag(201);
    expect(spy).toHaveBeenCalledWith(201);
    expect(after()).toBe('1');
  });
});

describe('a drag event without a position', () => {
  it('is ignored: the placeholder stays where it is', async () => {
    const { drag, after } = await startDrag();
    drag(240); // after row 2
    expect(after()).toBe('2');
    drag(0, { pageY: 0, clientX: 0, clientY: 0, screenX: 0, screenY: 0 });
    expect(after()).toBe('2');
  });

  it('a pointer at the top of the viewport of a scrolled page is a position: clientY 0, pageY 240', async () => {
    const { drag, after } = await startDrag();
    drag(110); // before row 1
    drag(240, { clientX: 200, clientY: 0 });
    expect(after()).toBe('2');
  });

  it('an event that carries only some coordinates is a position', async () => {
    const { drag, after } = await startDrag();
    drag(240, { clientX: 0, clientY: 0, screenX: 0, screenY: 40 });
    expect(after()).toBe('2');
  });
});

describe('a row that leaves the list during the drag', () => {
  it('moves the placeholder to the nearest row that is still there, also while the pointer rests at its old place', async () => {
    const { drag, after, line } = await startDrag();
    drag(265); // nearest the bottom of row 2 (275)
    expect(after()).toBe('2');
    line(2).remove(); // its tab closed
    drag(265);
    expect(after()).toBe('1'); // row 1's bottom (180) is nearer than row 3's (370)
    expect(logError).not.toHaveBeenCalled();
  });

  it('a drop at the moved placeholder moves the tab there', async () => {
    const { page, drag, fire, line } = await startDrag();
    drag(265);
    line(2).remove();
    drag(265);
    fire(page.container, 'drop');
    await settle();
    expect(page.fake.tabs.move).toHaveBeenCalledTimes(1);
    expect([...page.container.children].map((c) => c.getAttribute('data-tab-id'))).toEqual(['1', '3', '4']);
  });

  it('leave, remove, enter again and drop: no error, and the drop goes to a row that is left', async () => {
    const { page, drag, fire, line, after } = await startDrag();
    drag(265);
    fire(page.container, 'dragleave', { clientY: -50 }); // out of the list: the placeholder is taken out
    expect(page.container.querySelector('.drop-placeholder')).toBeNull();
    line(2).remove();
    fire(page.container, 'dragenter', { pageY: 265 });
    expect(after()).toBe('1');
    expect(() => fire(page.container, 'drop')).not.toThrow();
    await settle();
    expect(page.fake.tabs.move).toHaveBeenCalledTimes(1);
    expect(logError).not.toHaveBeenCalled();
  });

  it('with no row left, a drop does nothing: no throw, no Chrome call, the row goes back at dragend', async () => {
    const { page, drag, fire, line, handle, placeholder } = await startDrag();
    placeholder.dragPositions = placeholder.dragPositions.filter((p) => p.element !== line(1)); // places at rows 2 to 4 only
    drag(265);
    expect(page.container.querySelector('.drop-placeholder')).not.toBeNull();
    for (const id of [2, 3, 4]) line(id).remove();
    drag(300);
    expect(page.container.querySelector('.drop-placeholder')).toBeNull();
    expect(() => fire(page.container, 'drop')).not.toThrow();
    fire(handle, 'dragend');
    await settle();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
    expect(line(1).classList.contains('dragging')).toBe(false);
    expect(logError).not.toHaveBeenCalled();
  });

  it('a placeholder that went with the group it was in is not dropped at', async () => {
    const { page, drag, fire } = await startDrag();
    drag(265);
    const gone = document.createElement('div'); // a group that left the list, with the placeholder in it
    gone.appendChild(page.container.querySelector('.drop-placeholder')!);
    expect(() => fire(page.container, 'drop')).not.toThrow();
    await settle();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
  });

  it('a placeholder that is in the page but outside the list is not dropped at', async () => {
    const { page, drag, fire } = await startDrag();
    drag(265);
    const outside = document.createElement('div'); // in the document, not in the list
    document.body.appendChild(outside);
    outside.appendChild(page.container.querySelector('.drop-placeholder')!);
    expect(() => fire(page.container, 'drop')).not.toThrow();
    await settle();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
    outside.remove();
  });
});

describe('the dimming of the dragged row', () => {
  it('is applied after the drag started, once the browser has its drag image', async () => {
    const { line, fire, handle } = await startDrag();
    expect(line(1).style.opacity).toBe('');
    await jest.advanceTimersByTimeAsync(1);
    expect(line(1).style.opacity).toBe('0.1');
    fire(handle, 'dragend');
    expect(line(1).style.opacity).toBe('1');
  });

  it.each([
    ['a drag that ends', (c: Started) => c.fire(c.handle, 'dragend')],
    [
      'a drop that is cancelled (no placeholder) and then ends',
      (c: Started) => {
        c.fire(c.page.container, 'drop');
        c.fire(c.handle, 'dragend');
      },
    ],
  ])('does not dim a row after %s before the timer ran', async (_what, end) => {
    const c = await startDrag();
    end(c);
    await jest.advanceTimersByTimeAsync(1);
    expect(c.line(1).style.opacity).toBe('1');
  });
});
