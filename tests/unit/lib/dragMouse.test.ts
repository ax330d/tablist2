/**
 * The mouse drag's events (M6 Drag step 3): the pointer comes from `dragover`, `dragenter` and `drop`; the place is
 * chosen from the layout once per animation frame, also when the page scrolls or the list changes; nothing is written
 * when the place is the one shown; every end of the drag stops the loop at once; the drop lands where the placeholder
 * is shown. jsdom has no layout, so a stacked one is faked (tests/helpers/fakeLayout.ts): rows 1 to 4 are 30 px high at
 * 0, 30, 60 and 90; the placeholder is 59 px high. What real boxes decide is in tests/browser/dragLive.test.ts.
 */
import { dragFirer } from '../../helpers/dragData';
import { installFakeLayout } from '../../helpers/fakeLayout';
import { buildPage, renderList } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';
import { logError } from '../../../src/js/lib/logging';
import { DragMotion } from '../../../src/js/lib/DragMotion';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

let uninstallLayout: () => void;
let animations: unknown[];
/** Ends every drag a test started, so that a drag left running does not answer the next test's `scroll` or Escape. */
const running: Array<() => void> = [];
beforeEach(() => {
  jest.useFakeTimers();
  uninstallLayout = installFakeLayout();
  animations = [];
  // the page asks the list for running animations while it settles
  Element.prototype.getAnimations = jest.fn(() => animations) as unknown as typeof Element.prototype.getAnimations;
});
afterEach(() => {
  running.splice(0).forEach((end) => end());
  uninstallLayout();
  jest.useRealTimers();
  jest.restoreAllMocks();
  jest.clearAllMocks();
  window.scrollY = 0;
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});

async function settle() {
  await flushPromises();
  await jest.advanceTimersByTimeAsync(600);
  await flushPromises();
}
/** Lets one animation frame (and the microtasks before it, such as a MutationObserver callback) run. */
const frame = () => jest.advanceTimersByTimeAsync(17);

type Started = Awaited<ReturnType<typeof startDrag>>;

/** Rows 1 to 4, a drag of row 1 started on its handle. */
async function startDrag(
  tabs: Array<Partial<chrome.tabs.Tab> & { id: number }> = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }],
  opts: { dragId?: number; groups?: number[]; afterRender?: (c: HTMLElement) => void } = {},
) {
  const page = buildPage({ tabs });
  for (const id of opts.groups ?? []) page.fake.addGroup({ id, title: `G${id}` });
  await renderList(page);
  await settle();
  opts.afterRender?.(page.container);
  const line = (id: number) => page.container.querySelector<HTMLElement>(`.data-container[data-tab-id="${id}"]`)!;
  const fire = dragFirer();
  const handle = line(opts.dragId ?? 1).querySelector('.drag-handle')!;
  fire(handle, 'dragstart');
  running.push(() => fire(handle, 'dragend'));
  /** A `dragover` of a pointer at viewport height `y`. */
  const over = (y: number, extra: object = {}) =>
    fire(page.container, 'dragover', { clientX: 200, clientY: y, screenX: 300, screenY: y + 40, ...extra });
  const marker = () => page.container.querySelector('.drop-placeholder');
  /** The row before the placeholder, by tab id; null when it is the first thing in the list; undefined without one. */
  const after = () => {
    const m = marker();
    return m ? (m.previousElementSibling?.getAttribute('data-tab-id') ?? null) : undefined;
  };
  /** Counts the times the placeholder is put into the list. */
  const insertions = { count: 0 };
  new MutationObserver((records) => {
    for (const r of records)
      for (const n of r.addedNodes) if ((n as Element).classList?.contains('drop-placeholder')) insertions.count++;
  }).observe(page.container, { childList: true, subtree: true });
  const count = async () => {
    await flushPromises();
    return insertions.count;
  };
  return { page, line, fire, over, marker, after, handle, count };
}

describe('the place follows the pointer, once per frame', () => {
  it('a dragover puts the placeholder at the nearer half of the row under the pointer, at the next frame', async () => {
    const { over, after, marker } = await startDrag();
    over(40); // row 2 spans 30 to 60: its upper half is before it
    expect(marker()).toBeNull(); // nothing is written before the frame
    await frame();
    expect(after()).toBe('1');
  });

  it.each([
    ['upper half', 100, '3'],
    ['lower half', 118, '4'],
  ])('row 4, %s: the place is before or after it', async (_half, y, expected) => {
    const { over, after } = await startDrag();
    over(y);
    await frame();
    expect(after()).toBe(expected);
  });

  it('two events in one frame are one evaluation, of the last pointer', async () => {
    const { over, after, count } = await startDrag();
    over(10);
    over(100);
    await frame();
    expect(after()).toBe('3');
    expect(await count()).toBe(1);
  });

  it.each([
    ['over the placeholder (upper half of row 2)', 40, '1'],
    ['over the row the placeholder is after (lower half of row 4)', 118, '4'],
  ])('a pointer held still %s writes nothing after the first place', async (_where, y, expected) => {
    const { over, after, count } = await startDrag();
    over(y);
    await frame();
    for (let i = 0; i < 5; i++) {
      over(y); // dragover repeats while the pointer rests
      await frame();
    }
    expect(after()).toBe(expected);
    expect(await count()).toBe(1);
    expect(jest.getTimerCount()).toBe(0); // and the loop has stopped: no frame is waiting
  });

  it('an event with no position at all is not a position', async () => {
    const { over, after } = await startDrag();
    over(100);
    await frame();
    over(0, { clientX: 0, clientY: 0, screenX: 0, screenY: 0 });
    await frame();
    expect(after()).toBe('3');
  });

  it('a pointer at the top of the viewport (clientY 0) with some other coordinate is a position', async () => {
    const { over, after } = await startDrag();
    over(100);
    await frame();
    over(0, { clientX: 0, screenY: 40 });
    await frame();
    expect(after()).toBeNull(); // above the first row: before it
  });

  it('a drag event no longer places it: the pointer comes from dragover', async () => {
    const { fire, page, marker } = await startDrag();
    fire(page.container, 'drag', { clientX: 200, clientY: 100, screenX: 300, screenY: 140 });
    await frame();
    expect(marker()).toBeNull();
  });

  it('a drag that is not this page’s own is ignored', async () => {
    const { page, marker } = await startDrag();
    const foreign = dragFirer();
    foreign(page.container, 'dragover', { clientX: 200, clientY: 100, screenX: 300, screenY: 140 });
    await frame();
    expect(marker()).toBeNull();
  });

  it('a dragenter is a pointer too', async () => {
    const { fire, page, after } = await startDrag();
    fire(page.container, 'dragenter', { clientX: 200, clientY: 100, screenX: 300, screenY: 140 });
    await frame();
    expect(after()).toBe('3');
  });
});

describe('scrolling and changes of the list start an evaluation with no event of the pointer', () => {
  it('a scroll with the pointer still: the document height under it changed', async () => {
    const { over, after, fire } = await startDrag();
    over(40);
    await frame();
    expect(after()).toBe('1'); // list: 1 0-30, placeholder 30-89, 2 89-119, 3 119-149, 4 149-179
    window.scrollY = 100; // the pointer is now over document height 140: row 3, lower half
    fire(window as unknown as Node, 'scroll');
    await frame();
    expect(after()).toBe('3');
  });

  it('a row that appears above the placeholder: the pointer is over it, so the place moves with no other event', async () => {
    const { over, page, line, marker } = await startDrag();
    over(40);
    await frame();
    expect(marker()!.nextElementSibling).toBe(line(2));
    const extra = document.createElement('div');
    extra.className = 'data-container';
    page.container.insertBefore(extra, marker()); // 30-60, right under the pointer; the placeholder is pushed to 60-119
    await frame();
    expect(marker()!.nextElementSibling).toBe(extra); // the pointer is in its upper half: before it
  });

  it.each([
    ['a row is hidden', (row: HTMLElement) => row.classList.add('hidden')],
    ['a row is pinned', (row: HTMLElement) => row.setAttribute('data-pinned', 'true')],
  ])('%s: a frame is asked for, and runs once', async (_what, change) => {
    const { over, line } = await startDrag();
    over(40);
    await frame();
    expect(jest.getTimerCount()).toBe(0);
    change(line(3));
    await flushPromises(); // the observer's callback
    expect(jest.getTimerCount()).toBe(1);
    await frame();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('while an animation runs the list is looked at again each frame, and stops when none runs', async () => {
    const { over, page, line } = await startDrag();
    over(40);
    await frame();
    animations = [{}];
    page.container.insertBefore(document.createElement('div'), line(3)); // a change: rows may be animating
    await frame();
    await frame();
    expect(jest.getTimerCount()).toBe(1); // a frame is waiting: an animation still moves rows
    animations = [];
    await frame();
    await frame();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('an animation that never ends is looked at for a second at most', async () => {
    const { over, page, line } = await startDrag();
    over(40);
    await frame();
    animations = [{}];
    page.container.insertBefore(document.createElement('div'), line(3));
    await jest.advanceTimersByTimeAsync(1200);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('every end of the drag stops the loop at once', () => {
  // The observer is disconnected at once, not left to notice the end at its next frame.
  let disconnect: jest.SpyInstance;
  beforeEach(() => {
    disconnect = jest.spyOn(MutationObserver.prototype, 'disconnect');
    disconnect.mockClear();
  });
  /** After the end, a change of the list and ten frames put no placeholder back and leave no frame waiting. */
  async function expectStopped({ page, line, marker, count }: Started, before: number) {
    const extra = document.createElement('div');
    extra.className = 'data-container';
    page.container.insertBefore(extra, line(3));
    window.dispatchEvent(new Event('scroll'));
    for (let i = 0; i < 10; i++) await frame();
    expect(marker()).toBeNull();
    expect(await count()).toBe(before);
    expect(jest.getTimerCount()).toBe(0);
    expect(disconnect).toHaveBeenCalledTimes(1);
  }

  it('drop: before the drop is handled, not at dragend', async () => {
    const c = await startDrag();
    c.over(100);
    await frame();
    c.over(100);
    c.fire(c.page.container, 'drop', { clientX: 200, clientY: 100, screenX: 300, screenY: 140 });
    // no `dragend` yet: Chrome sends it after the drop
    for (let i = 0; i < 10; i++) await frame();
    expect(c.marker()).toBeNull();
    expect(await c.count()).toBe(1);
    expect(jest.getTimerCount()).toBeLessThanOrEqual(1); // the dimming timer is not ours
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('dragend', async () => {
    const c = await startDrag();
    c.over(100);
    await frame();
    const inserted = await c.count();
    c.fire(c.handle, 'dragend');
    await expectStopped(c, inserted);
  });

  it('Escape', async () => {
    const c = await startDrag();
    c.over(100);
    await frame();
    const inserted = await c.count();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await expectStopped(c, inserted);
  });

  it('the dragged row leaves the page', async () => {
    const c = await startDrag();
    c.over(100);
    await frame();
    const inserted = await c.count();
    c.line(1).remove();
    await frame();
    c.page.container.append(c.line(2).cloneNode(true)); // any later change
    await frame();
    expect(c.marker()).toBeNull();
    expect(await c.count()).toBe(inserted);
    expect(jest.getTimerCount()).toBe(0);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(logError).not.toHaveBeenCalled();
  });

  it('the page is hidden', async () => {
    const c = await startDrag();
    c.over(100);
    await frame();
    const inserted = await c.count();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await expectStopped(c, inserted);
  });

  it('cancelIfOriginGone, as a render calls it', async () => {
    const c = await startDrag();
    c.over(100);
    await frame();
    const inserted = await c.count();
    c.line(1).remove();
    expect(c.page.dragDropManager.cancelIfOriginGone()).toBe(true);
    await expectStopped(c, inserted);
  });

  // A callback that was asked for and not cancelled would still run at the next frame, after the end: nothing here lets a
  // frame pass before the end, so a frame that "does nothing" because the loop is stopped cannot stand in for a cancelled one.
  it.each([
    [
      'drop',
      (c: Started) => c.fire(c.page.container, 'drop', { clientX: 200, clientY: 100, screenX: 300, screenY: 140 }),
    ],
    ['dragend', (c: Started) => c.fire(c.handle, 'dragend')],
    ['Escape', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))],
    [
      'the page is hidden',
      () => {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      },
    ],
    [
      'cancelIfOriginGone, as a render calls it',
      (c: Started) => {
        c.line(1).remove();
        expect(c.page.dragDropManager.cancelIfOriginGone()).toBe(true);
      },
    ],
  ])('%s: the frame that is waiting is cancelled before any frame runs', async (_end, end) => {
    const c = await startDrag();
    await frame(); // what the start asked for has run: the next `dragover` asks for a frame of its own
    await frame();
    const requested = jest.spyOn(window, 'requestAnimationFrame');
    const cancelled = jest.spyOn(window, 'cancelAnimationFrame');
    c.over(100);
    expect(requested).toHaveBeenCalledTimes(1);
    const id = requested.mock.results[0]!.value as number;
    end(c);
    expect(cancelled).toHaveBeenCalledWith(id); // at once: no time has passed since the request
    await frame();
    expect(c.marker()).toBeNull();
  });

  it('a new drag after an end follows the pointer again, with one loop', async () => {
    const c = await startDrag();
    c.over(100);
    await frame();
    c.fire(c.handle, 'dragend');
    c.fire(c.handle, 'dragstart');
    c.over(100);
    await frame();
    expect(c.after()).toBe('3');
    expect(await c.count()).toBe(2);
    expect(jest.getTimerCount()).toBeLessThanOrEqual(1);
  });
});

describe('the pointer outside the list', () => {
  it.each([
    ['above', -30],
    ['below', 400],
  ])('%s: no placeholder, and the drop moves nothing', async (_side, y) => {
    const { over, page, fire, marker, handle } = await startDrag();
    over(100);
    await frame();
    expect(marker()).not.toBeNull();
    over(y);
    await frame();
    expect(marker()).toBeNull();
    fire(page.container, 'drop', { clientX: 200, clientY: y, screenX: 300, screenY: y + 40 });
    fire(handle, 'dragend');
    await settle();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
  });

  it('the pointer coming back takes a place again', async () => {
    const { over, after } = await startDrag();
    over(-30);
    await frame();
    over(100);
    await frame();
    expect(after()).toBe('3');
  });

  it('dragleave out of the list takes the placeholder out and the pointer is forgotten until the next dragover', async () => {
    const { over, page, fire, marker, line } = await startDrag();
    over(100);
    await frame();
    fire(page.container, 'dragleave', { clientY: -50 });
    expect(marker()).toBeNull();
    page.container.insertBefore(document.createElement('div'), line(3));
    await frame();
    await frame();
    expect(marker()).toBeNull();
  });

  it('dragleave inside the list (onto a child) keeps the place', async () => {
    const { over, page, fire, marker } = await startDrag();
    over(100);
    await frame();
    fire(page.container, 'dragleave', { clientY: 50 });
    expect(marker()).not.toBeNull();
  });
});

describe('the pointer leaves the window (decision 9, open item)', () => {
  // Chrome fires `dragleave` with a null `relatedTarget` then; one that moves onto another element has it set.
  it('a dragleave with no related target, from anywhere on the page, takes the placeholder out and the pointer is forgotten', async () => {
    const { over, page, fire, marker, line } = await startDrag();
    over(100);
    await frame();
    expect(marker()).not.toBeNull();
    fire(line(2), 'dragleave', { clientY: 50, relatedTarget: null });
    expect(marker()).toBeNull();
    page.container.insertBefore(document.createElement('div'), line(3));
    await frame();
    await frame();
    expect(marker()).toBeNull();
  });

  it('the pointer coming back shows a place again', async () => {
    const { over, fire, marker, line } = await startDrag();
    over(100);
    await frame();
    fire(line(2), 'dragleave', { clientY: 50, relatedTarget: null });
    over(100);
    await frame();
    expect(marker()).not.toBeNull();
  });

  it('a dragleave onto another element keeps the place', async () => {
    const { over, fire, marker, line } = await startDrag();
    over(100);
    await frame();
    fire(line(2), 'dragleave', { clientY: 50, relatedTarget: line(3) });
    expect(marker()).not.toBeNull();
  });

  it('a dragleave of a drag that is not this page’s mouse drag leaves the placeholder alone', async () => {
    const { over, page, marker } = await startDrag();
    over(100);
    await frame();
    const foreign = new Event('dragleave', { bubbles: true });
    Object.assign(foreign, { dataTransfer: { types: ['text/plain'] }, relatedTarget: null, clientY: 50 });
    page.container.dispatchEvent(foreign);
    expect(marker()).not.toBeNull();
  });
});

describe('the end-of-list band (decision 9)', () => {
  // The list spans 0 to 120 and a row is 30 px: the band is 120 to 150. Past it, and above the list, nothing is placed.
  it.each([
    ['at the list bottom', 120, '4'],
    ['just inside the band', 121, '4'],
    ['half a row below the list', 135, '4'],
    ['at the band bottom', 150, '4'],
    ['just below the band', 151, undefined],
    ['far below', 400, undefined],
    ['above the list', -1, undefined],
  ])('%s (y=%d): place after the last row, or none', async (_where, y, expected) => {
    const { over, after } = await startDrag();
    over(y);
    await frame();
    expect(after()).toBe(expected);
  });

  it('a dragover that comes from outside the list (an element under the pointer that is not in it) is followed', async () => {
    const { fire, page, after } = await startDrag();
    fire(document.body, 'dragover', { clientX: 200, clientY: 135, screenX: 300, screenY: 175 });
    await frame();
    expect(after()).toBe('4');
    expect(page.container.querySelector('.drop-placeholder')).not.toBeNull();
  });

  it.each([
    [119, '4'],
    [121, undefined],
  ])('a hidden row does not make the band zero: list 0-90, a 30 px band, y=%d', async (y, expected) => {
    const { over, line, after } = await startDrag();
    line(2).classList.add('hidden');
    over(y);
    await frame();
    expect(after()).toBe(expected);
  });

  it.each([
    [240, '4'],
    [260, undefined],
  ])('the band is as tall as a row as drawn now: rows of 50 px, list 0-200, y=%d', async (y, expected) => {
    const { over, page, after } = await startDrag();
    page.container.querySelectorAll<HTMLElement>('.data-container').forEach((r) => (r.dataset['h'] = '50'));
    over(y);
    await frame();
    expect(after()).toBe(expected);
  });

  it('dragleave into the band keeps the placeholder; further out takes it away', async () => {
    const { over, page, fire, marker } = await startDrag();
    over(135);
    await frame();
    expect(marker()).not.toBeNull();
    fire(page.container, 'dragleave', { clientY: 135 });
    expect(marker()).not.toBeNull();
    fire(page.container, 'dragleave', { clientY: 400 });
    expect(marker()).toBeNull();
  });

  it('a drop with the pointer in the band moves the tab to the end', async () => {
    const c = await startDrag();
    c.over(135);
    await frame();
    c.fire(c.page.container, 'drop', { clientX: 200, clientY: 135, screenX: 300, screenY: 175 });
    await settle();
    expect([...c.page.container.children].map((e) => e.getAttribute('data-tab-id'))).toEqual(['2', '3', '4', '1']);
  });
});

describe('the end-of-list band with only group headers shown (finding 14)', () => {
  /** Three groups of one tab each; every tab is hidden (Hide TabList), so no row has a box; the middle group is dragged. */
  async function headersOnly(groupCount = 3) {
    const ids = Array.from({ length: groupCount }, (_, i) => i + 1);
    const c = await startDrag(
      ids.map((id) => ({ id, groupId: id + 8 })),
      { groups: ids.map((id) => id + 8) },
    );
    c.fire(c.handle, 'dragend');
    c.page.container.querySelectorAll('.data-container').forEach((r) => r.classList.add('hidden'));
    const header = c.page.container.querySelectorAll<HTMLElement>('.tab-group-header')[Math.floor(groupCount / 2)]!;
    c.fire(header, 'dragstart');
    return c;
  }
  const lastGroupBefore = (c: Started) =>
    c.page.container.querySelector('.drop-placeholder')?.previousElementSibling?.getAttribute('data-group-id');

  it('a pointer 2 px under the list is in the band: the group goes after the last one', async () => {
    const c = await headersOnly();
    c.over(92); // three headers of 30 px: the list ends at 90
    await frame();
    expect(lastGroupBefore(c)).toBe('11');
  });

  it('with one group the band is still a header tall', async () => {
    const c = await headersOnly(1);
    c.over(32); // one header: the list ends at 30
    await frame();
    expect(c.page.container.querySelector('.drop-placeholder')).not.toBeNull();
  });

  it('further out than a header under the list there is no place', async () => {
    const c = await headersOnly();
    c.over(130);
    await frame();
    expect(c.page.container.querySelector('.drop-placeholder')).toBeNull();
  });
});

describe('a box taken out ends the glides (finding 15)', () => {
  it('the pointer leaving the window takes the box out and finishes the glides, once', async () => {
    const { page, over, fire, marker } = await startDrag();
    over(100);
    await frame();
    expect(marker()).not.toBeNull();
    const finish = jest.spyOn(DragMotion.prototype, 'finishAll');
    fire(page.container, 'dragleave', { clientY: 400 });
    expect(marker()).toBeNull();
    expect(finish).toHaveBeenCalledTimes(1);
    fire(page.container, 'dragleave', { clientY: 400 }); // no box now: nothing to finish, a drop slide in progress stays
    expect(finish).toHaveBeenCalledTimes(1);
  });
});

describe('the drop lands where the placeholder is shown', () => {
  const order = (c: Started) => [...c.page.container.children].map((e) => e.getAttribute('data-tab-id'));

  it('at the shown place', async () => {
    const c = await startDrag();
    c.over(100);
    await frame(); // before row 4
    c.fire(c.page.container, 'drop', { clientX: 200, clientY: 100, screenX: 300, screenY: 140 });
    await settle();
    expect(order(c)).toEqual(['2', '3', '1', '4']);
    expect(c.page.fake.tabs.move).toHaveBeenCalledTimes(1);
  });

  it('a pointer that moved after the last frame does not change it: the row lands where it was shown', async () => {
    const c = await startDrag();
    c.over(100);
    await frame(); // before row 4
    c.fire(c.page.container, 'drop', { clientX: 200, clientY: 70, screenX: 300, screenY: 110 });
    await settle();
    expect(order(c)).toEqual(['2', '3', '1', '4']);
  });

  it('no placeholder at the drop (the pointer never entered the list): nothing moves', async () => {
    const c = await startDrag();
    c.fire(c.page.container, 'drop', { clientX: 200, clientY: -40, screenX: 300, screenY: 0 });
    c.fire(c.handle, 'dragend');
    await settle();
    expect(c.page.fake.tabs.move).not.toHaveBeenCalled();
    expect(c.line(1).classList.contains('dragging')).toBe(false);
  });
});

describe('a drop is made only at a place that is still offered, and the own place moves nothing (decisions 11 and 13)', () => {
  const nothingSent = (c: Started) => {
    expect(c.page.fake.tabs.move).not.toHaveBeenCalled();
    expect(c.page.fake.tabs.group).not.toHaveBeenCalled();
    expect(c.page.fake.tabs.ungroup).not.toHaveBeenCalled();
  };
  const order = (c: Started) =>
    [...c.page.container.querySelectorAll('.data-container')].map((e) => e.getAttribute('data-tab-id'));
  const drop = (c: Started, y: number) =>
    c.fire(c.page.container, 'drop', { clientX: 200, clientY: y, screenX: 300, screenY: y + 40 });

  it('the group of the box folded before the next frame: nothing is sent and the box is gone', async () => {
    // rows 1 (0-30) and 2 (30-60), header (60-90), rows 3 (90-120) and 4 (120-150) in group 7
    const c = await startDrag([{ id: 1 }, { id: 2 }, { id: 3, groupId: 7 }, { id: 4, groupId: 7 }], { groups: [7] });
    c.over(125); // upper half of row 4: before it, inside the group
    await frame();
    expect(c.marker()?.parentElement?.classList.contains('tab-group-content')).toBe(true);
    c.page.container.querySelector('.tab-group-container')!.classList.add('collapsed'); // no frame has run since
    drop(c, 125);
    await settle();
    nothingSent(c);
    expect(c.marker()).toBeNull();
    expect(order(c)).toEqual(['1', '2', '3', '4']);
  });

  it('a tab beside the box was pinned before the next frame: nothing is sent', async () => {
    const c = await startDrag(undefined, { dragId: 4 });
    c.over(5); // before row 1
    await frame();
    expect(c.marker()?.nextElementSibling).toBe(c.line(1));
    c.line(1).dataset['pinned'] = 'true';
    drop(c, 5);
    await settle();
    nothingSent(c);
    expect(order(c)).toEqual(['1', '2', '3', '4']);
    c.fire(c.handle, 'dragend'); // Chrome sends it after a drop that was not accepted too
    expect(c.line(4).classList.contains('dragging')).toBe(false);
  });

  it('a drop on the own place (lower half of the dragged row) sends nothing, with a hidden row after it', async () => {
    const c = await startDrag(undefined, {
      afterRender: (list) => list.querySelector('[data-tab-id="2"]')!.classList.add('hidden'),
    });
    c.over(20); // row 1 is 0-30, the hidden row 2 has no box: the lower half of row 1 is before row 3
    await frame();
    expect(c.marker()?.nextElementSibling).toBe(c.line(3));
    drop(c, 20);
    await settle();
    nothingSent(c);
    expect(order(c)).toEqual(['1', '2', '3', '4']);
    expect(c.marker()).toBeNull();
  });

  it('a refused drop is not an error', async () => {
    const c = await startDrag(undefined, { dragId: 4 });
    c.over(5);
    await frame();
    c.line(1).dataset['pinned'] = 'true';
    drop(c, 5);
    await settle();
    expect(logError).not.toHaveBeenCalled();
  });
});

describe('a row that leaves the list during the drag', () => {
  it('the place stays at the row under the pointer, also while the pointer rests', async () => {
    const { over, after, line } = await startDrag();
    over(118); // after row 4: list 1 0-30, 2 30-60, 3 60-90, 4 90-120, placeholder 120-179
    await frame();
    expect(after()).toBe('4');
    line(2).remove(); // its tab closed: rows move up 30 px, the placeholder with them
    await frame();
    // the pointer at 118 is over the placeholder (now 90-149): the place is kept
    expect(after()).toBe('4');
    expect(logError).not.toHaveBeenCalled();
  });

  it('a drop at the shown place moves the tab there', async () => {
    const { page, over, fire, line } = await startDrag();
    over(118);
    await frame();
    line(2).remove();
    await frame();
    fire(page.container, 'drop', { clientX: 200, clientY: 118, screenX: 300, screenY: 158 });
    await settle();
    expect(page.fake.tabs.move).toHaveBeenCalledTimes(1);
    expect([...page.container.children].map((c) => c.getAttribute('data-tab-id'))).toEqual(['3', '4', '1']);
  });

  it('with no other row left the only place is the dragged row’s own: no throw, no error, the row goes back at dragend', async () => {
    const { page, over, fire, line, handle, marker } = await startDrag();
    over(100);
    await frame();
    for (const id of [2, 3, 4]) line(id).remove();
    over(10);
    await frame();
    expect(marker()).not.toBeNull();
    expect(() => fire(page.container, 'drop', { clientX: 200, clientY: 10, screenX: 300, screenY: 50 })).not.toThrow();
    fire(handle, 'dragend');
    await settle();
    expect(marker()).toBeNull();
    expect([...page.container.children].map((c) => c.getAttribute('data-tab-id'))).toEqual(['1']);
    expect(line(1).classList.contains('dragging')).toBe(false);
    expect(logError).not.toHaveBeenCalled();
  });

  it('a placeholder that went with the group it was in is not dropped at', async () => {
    const { page, over, fire, marker } = await startDrag();
    over(100);
    await frame();
    const gone = document.createElement('div'); // a group that left the list, with the placeholder in it
    gone.appendChild(marker()!);
    expect(() => fire(page.container, 'drop')).not.toThrow();
    await settle();
    expect(page.fake.tabs.move).not.toHaveBeenCalled();
  });

  it('a placeholder that is in the page but outside the list is not dropped at', async () => {
    const { page, over, fire, marker } = await startDrag();
    over(100);
    await frame();
    const outside = document.createElement('div'); // in the document, not in the list
    document.body.appendChild(outside);
    outside.appendChild(marker()!);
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

describe('one drag at a time (findings 8 and 22)', () => {
  const key = (el: EventTarget, k: string) =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  it.each([
    ['a tab', 2, (c: HTMLElement) => c.querySelector('[data-tab-id="2"]')!],
    ['a group', 2, (c: HTMLElement) => c.querySelector('.tab-group-header')!],
  ])(
    'a mouse drag started during a keyboard drag of %s takes over: the keyboard drag is cancelled, its row restored',
    async (_k, _id, target) => {
      const { page, marker, over } = await startDrag([{ id: 1 }, { id: 2, groupId: 9 }, { id: 3 }, { id: 4 }], {
        groups: [9],
        afterRender: (c) => {
          const el = target(c);
          el.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));
        },
      });
      const keyboardSource = page.container.querySelector<HTMLElement>(
        _k === 'a tab' ? '[data-tab-id="2"]' : '.tab-group-container',
      )!;
      await jest.advanceTimersByTimeAsync(1); // the dimming timer of the keyboard drag
      expect(keyboardSource.classList.contains('dragging') || keyboardSource.classList.contains('dragging-group')).toBe(
        false,
      );
      expect(keyboardSource.style.opacity).toBe('1');
      // The keyboard drag's box stays until the mouse drag places it (taking it out inside dragstart ends the drag in Chrome 132).
      const box = marker();
      expect(box).not.toBeNull();
      const place = box!.nextElementSibling;
      key(document.body, 'ArrowDown'); // the keyboard drag's commands are gone: the box does not move
      expect(marker()).toBe(box);
      expect(box!.nextElementSibling).toBe(place);
      over(5); // the top of the list: a place the keyboard drag was not at
      await frame();
      expect(marker()).toBe(box); // the mouse drag moves the same box to the pointer
      expect(box!.nextElementSibling).not.toBe(place);
      expect(page.container.querySelectorAll('.drop-placeholder')).toHaveLength(1);
      expect(page.container.querySelectorAll('.dragging, .dragging-group')).toHaveLength(1);
    },
  );

  it.each([
    ['a tab', (c: HTMLElement) => c.querySelector('[data-tab-id="3"]')!],
    ['a group', (c: HTMLElement) => c.querySelector('.tab-group-header')!],
  ])(
    'a drop before the follower has placed the box moves nothing: the box of the keyboard drag (%s) is not a drop place',
    async (_k, target) => {
      const { page, fire, marker, handle, line } = await startDrag(
        [{ id: 1 }, { id: 2, groupId: 9 }, { id: 3 }, { id: 4 }],
        {
          groups: [9],
          afterRender: (c) =>
            target(c).dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true })),
        },
      );
      const keyboardSource = page.container.querySelector<HTMLElement>(
        _k === 'a tab' ? '[data-tab-id="3"]' : '.tab-group-container',
      )!;
      await jest.advanceTimersByTimeAsync(1);
      const order = [...page.container.querySelectorAll('[data-tab-id]')].map((el) => el.getAttribute('data-tab-id'));
      expect(marker()).not.toBeNull(); // the keyboard drag's box is still in the list: no frame has run
      fire(page.container, 'drop', { clientX: 200, clientY: 100 }); // released before the first frame
      await settle();
      const { tabs, tabGroups } = page.fake;
      for (const call of [tabs.move, tabs.group, tabs.ungroup, tabGroups.move]) expect(call).not.toHaveBeenCalled();
      expect([...page.container.querySelectorAll('[data-tab-id]')].map((el) => el.getAttribute('data-tab-id'))).toEqual(
        order,
      );
      expect(keyboardSource.classList.contains('dragging') || keyboardSource.classList.contains('dragging-group')).toBe(
        false,
      );
      expect(keyboardSource.style.opacity).toBe('1');
      fire(handle, 'dragend');
      expect(marker()).toBeNull();
      expect(page.container.querySelectorAll('.dragging, .dragging-group')).toHaveLength(0);
      expect(line(1).style.opacity).toBe('1');
    },
  );

  it("once a frame has placed the box, the drop is the mouse drag's", async () => {
    const { page, fire, over, after } = await startDrag([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }], {
      afterRender: (c) =>
        c
          .querySelector('[data-tab-id="3"]')!
          .dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true })),
    });
    over(100);
    await frame();
    expect(after()).toBe('3');
    fire(page.container, 'drop', { clientX: 200, clientY: 100 });
    await settle();
    expect(page.fake.tabs.move).toHaveBeenCalledTimes(1);
  });

  it('a drop leaves no dragged element and the dragend after it logs nothing', async () => {
    const { page, fire, over, line, handle } = await startDrag();
    over(100);
    await frame();
    fire(page.container, 'drop', { clientX: 200, clientY: 100 });
    await settle();
    fire(handle, 'dragend');
    await settle();
    expect(logError).not.toHaveBeenCalled();
    expect(page.dragDropManager.dragState.draggedElement).toBeNull();
    expect(line(1).classList.contains('dragging')).toBe(false);
    expect(line(1).style.opacity).toBe('1');
  });

  it.each([['Escape'], ['the page is hidden']])(
    'an end by %s restores the row and leaves nothing behind',
    async (how) => {
      const { page, over, line } = await startDrag();
      over(100);
      await frame();
      if (how === 'Escape') key(document, 'Escape');
      else {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      }
      expect(line(1).classList.contains('dragging')).toBe(false);
      expect(line(1).style.opacity).toBe('1');
      expect(page.dragDropManager.dragState.draggedElement).toBeNull();
      expect(logError).not.toHaveBeenCalled();
    },
  );

  it('a group drag ends with the group row restored (both class names are cleared)', async () => {
    const { page, fire } = await startDrag([{ id: 1 }, { id: 2, groupId: 9 }, { id: 3 }], { groups: [9] });
    const header = page.container.querySelector('.tab-group-header')!;
    fire(header, 'dragstart');
    const group = page.container.querySelector<HTMLElement>('.tab-group-container')!;
    expect(group.classList.contains('dragging-group')).toBe(true);
    fire(header, 'dragend');
    expect(group.classList.contains('dragging-group')).toBe(false);
    expect(group.style.opacity).toBe('1');
    expect(page.dragDropManager.dragState.draggedElement).toBeNull();
  });
});
