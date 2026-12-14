/**
 * A drop is made only at a place that is still offered, and a drop at the dragged row's own place moves nothing (M6
 * decisions 11 and 13, Astra's review findings 3, 4 and 6). Each test changes the page under a drop box that stands
 * still (a group folds, a tab beside it is pinned, a TabList tab is hidden), then drops with the key or the mouse, and
 * asserts that no move, group or ungroup call was made and that Chrome's strip is as it was. The calls are recorded in
 * the page (`recordCalls`): they are made before Chrome answers, so "no call" needs no waiting; a canary tab closed
 * afterwards (`barrierByClosing`) proves that the page had time to act before the strip is read.
 * docs/design.md §5.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { barrierByClosing, recordCalls, rowSelector } from './helpers/tabs';
import { edge, placeNow, pointAt, startMouseDrag, waitForGlides, watchLiveDrag } from './helpers/drag';
import { waitUntil } from './helpers/wait';

let s: Session;
let page: Page;
let ids: number[];

beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(async () => {
  await s.reset();
});

const MOVES = ['tabs.move', 'tabs.group', 'tabs.ungroup', 'tabGroups.move'];
const chromeOrder = (): Promise<number[]> =>
  s.run(async () => (await chrome.tabs.query({ currentWindow: true })).map((t) => t.id as number));
const groupOf = (id: number): Promise<number> => s.run(async (id) => (await chrome.tabs.get(id)).groupId, id);

/** Opens the page once the last of `ids` has a row. */
async function ready(): Promise<void> {
  ({ page } = await s.openPage());
  await page.setViewport({ width: 1200, height: 800 });
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), ids.at(-1)!);
}

interface FrameGate {
  __frameHeld: boolean;
  __frameQueue: Array<() => void>;
}

/**
 * Makes the page's animation frames holdable: every callback goes through a wrapper that, while `__frameHeld` is set when
 * the frame comes, queues the callback instead of running it. Installed before the drag starts, so that every frame the
 * drag asks for passes through it (a frame asked for before a replacement of `requestAnimationFrame` would still run).
 */
async function gateFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as Window & FrameGate;
    const real = w.requestAnimationFrame.bind(w);
    w.__frameHeld = false;
    w.__frameQueue = [];
    w.requestAnimationFrame = (callback) =>
      real((time) => {
        if (w.__frameHeld) w.__frameQueue.push(() => callback(time));
        else callback(time);
      });
  });
}

/** `d` on a tab's row; returns when the drop box is shown. */
async function startKeyboard(id: number): Promise<void> {
  await page.focus(rowSelector(id));
  await page.keyboard.press('d');
  await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
}

/** After the drop: the drag has ended, no call to Chrome was made, and the strip is `expected` (the canary closed). */
async function expectNothingSent(read: () => Promise<unknown[]>, canary: number, expected: number[]): Promise<void> {
  await waitUntil(page, () => !document.querySelector('.dragging, .dragging-group, .drop-placeholder'));
  expect(await read()).toEqual([]);
  await barrierByClosing(s, page, canary);
  expect(await chromeOrder()).toEqual(expected.filter((id) => id !== canary));
}

async function pin(id: number): Promise<void> {
  await s.run(async (id) => void (await chrome.tabs.update(id, { pinned: true })), id);
  await waitUntil(
    page,
    (id) => document.querySelector(`[data-tab-id="${id}"]`)?.getAttribute('data-pinned') === 'true',
    id,
  );
}

describe('a group folds under the drop box (finding 4)', () => {
  test('keyboard: Enter after the fold has finished moves nothing', async () => {
    ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
    const [a, b, c, , e] = ids as [number, number, number, number, number];
    const g = await seedGroup(s, [b, c], 'Pair');
    await ready();
    const before = await chromeOrder();
    await startKeyboard(a);
    await page.keyboard.press('ArrowDown'); // before B, inside the group
    await waitForGlides(page);
    expect((await placeNow(page))?.in).toBe('group');
    await page.click(`[data-group-id="${g}"] .tab-group-header`);
    await waitUntil(
      page,
      () =>
        document.querySelector('.drop-placeholder')?.closest('.tab-group-content[inert]')?.getBoundingClientRect()
          .height === 0,
    );
    const read = await recordCalls(page, MOVES);
    await page.keyboard.press('Enter');
    await expectNothingSent(read, e, before);
    expect(await groupOf(a)).toBe(-1);
  });

  test('mouse: a release in the frame before the placement sees the fold', async () => {
    ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
    const [a, b, c, , e] = ids as [number, number, number, number, number];
    const g = await seedGroup(s, [b, c], 'Pair');
    await ready();
    await gateFrames(page); // before the drag: a frame asked for earlier must be held too
    await watchLiveDrag(page);
    const before = await chromeOrder();
    const { x } = await startMouseDrag(page, a);
    const box = await edge(page, rowSelector(c));
    await pointAt(page, x, Math.round(box.top + 6)); // the upper half of C: before C, inside the group
    expect((await placeNow(page))?.in).toBe('group');
    // From here on no frame callback runs, also one that was asked for before: the page cannot have moved the box out of
    // the folded group yet, however many `dragover` events armed a frame.
    await page.evaluate((g) => {
      (window as unknown as FrameGate).__frameHeld = true;
      document.querySelector(`[data-group-id="${g}"]`)!.classList.add('collapsed');
    }, g);
    const read = await recordCalls(page, MOVES);
    await page.mouse.up();
    await expectNothingSent(read, e, before);
    expect(await groupOf(a)).toBe(-1);
  });
});

describe('a tab beside the drop box is pinned under it (finding 3)', () => {
  test.each(['key', 'mouse'] as const)('%s: a drop before a tab that became pinned moves nothing', async (mode) => {
    const driver = (await chromeOrder())[0]!;
    await s.run(async (id) => void (await chrome.tabs.update(id, { pinned: false })), driver);
    ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
    await ready();
    const before = await chromeOrder();
    const first = before[0]!;
    const d = ids[3]!;
    const canary = ids[4]!;
    if (mode === 'key') {
      await startKeyboard(d);
      for (let i = 0; i < 20 && (await placeNow(page))?.next !== `t${first}`; i++) await page.keyboard.press('ArrowUp');
    } else {
      await watchLiveDrag(page);
      const { x } = await startMouseDrag(page, d);
      await page.evaluate(() => scrollTo(0, 0));
      await waitUntil(page, () => scrollY === 0);
      await pointAt(page, x, Math.round((await edge(page, rowSelector(first))).top + 6));
      const box = await edge(page, '.drop-placeholder');
      await pointAt(page, x, Math.round(box.top + box.height / 2)); // over the box: the place stays
    }
    expect((await placeNow(page))?.next).toBe(`t${first}`);
    await pin(first);
    await waitForGlides(page);
    expect((await placeNow(page))?.next).toBe(`t${first}`); // the box stays until the pointer or a key moves it
    const read = await recordCalls(page, MOVES);
    if (mode === 'key') await page.keyboard.press('Enter');
    else await page.mouse.up();
    await expectNothingSent(read, canary, before);
  });

  test('the dragged tab pinned while the box is inside a group: Enter does not unpin it', async () => {
    const driver = (await chromeOrder())[0]!;
    await s.run(async (id) => void (await chrome.tabs.update(id, { pinned: true })), driver);
    ids = await seedTabs(s, ['A', 'B', 'C', 'D']);
    const [a, b, c, d] = ids as [number, number, number, number];
    await seedGroup(s, [b, c], 'Pair');
    await ready();
    const before = await chromeOrder();
    await startKeyboard(a);
    await page.keyboard.press('ArrowDown');
    expect((await placeNow(page))?.in).toBe('group');
    await pin(a);
    expect((await placeNow(page))?.in).toBe('group');
    const read = await recordCalls(page, MOVES);
    await page.keyboard.press('Enter');
    await waitUntil(page, () => !document.querySelector('.dragging, .drop-placeholder'));
    expect(await read()).toEqual([]);
    await barrierByClosing(s, page, d);
    const state = await s.run(async (id) => {
      const t = await chrome.tabs.get(id);
      return { pinned: t.pinned, groupId: t.groupId };
    }, a);
    expect(state).toEqual({ pinned: true, groupId: -1 });
    expect((await chromeOrder()).filter((id) => id !== d)).toEqual(before.filter((id) => id !== d));
  });
});

describe('a drop at the dragged row’s own place moves nothing (finding 6, decision 13)', () => {
  /** A, a hidden TabList tab (B), C, D: the TabList tab sits right after the dragged row. */
  async function withHiddenTabAfterA(): Promise<{ a: number; before: number[] }> {
    await s.run(async () => void (await chrome.storage.sync.set({ hide_tablist: true })));
    ids = await seedTabs(s, ['A', 'B', 'C', 'D']);
    const [a, b] = ids as [number, number];
    await s.run(async (id) => void (await chrome.tabs.update(id, { url: 'chrome://newtab/' })), b);
    await ready();
    await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"].hidden`), b);
    const before = await chromeOrder();
    expect(before.indexOf(b)).toBe(before.indexOf(a) + 1);
    return { a, before };
  }

  test('keyboard: d then Enter, with a hidden TabList tab after the row', async () => {
    const { a, before } = await withHiddenTabAfterA();
    await startKeyboard(a);
    const read = await recordCalls(page, MOVES);
    await page.keyboard.press('Enter');
    await expectNothingSent(read, ids[3]!, before);
  });

  test('mouse: a drop on the lower half of the dragged row, with a hidden TabList tab after it', async () => {
    const { a, before } = await withHiddenTabAfterA();
    await watchLiveDrag(page);
    const { x } = await startMouseDrag(page, a);
    const box = await edge(page, rowSelector(a));
    await pointAt(page, x, Math.round(box.bottom - 3));
    expect(await placeNow(page)).not.toBeNull();
    const read = await recordCalls(page, MOVES);
    await page.mouse.up();
    await expectNothingSent(read, ids[3]!, before);
  });

  test.each([
    ['right after the row', 0],
    ['right before the row', 1],
  ])('keyboard, no hidden tab: the box %s moves nothing', async (_where, ups) => {
    ids = await seedTabs(s, ['A', 'B', 'C', 'D']);
    await ready();
    const before = await chromeOrder();
    await startKeyboard(ids[1]!);
    for (let i = 0; i < ups; i++) await page.keyboard.press('ArrowUp');
    expect((await placeNow(page))?.next).toBe(ups ? `t${ids[1]}` : `t${ids[2]}`);
    const read = await recordCalls(page, MOVES);
    await page.keyboard.press('Enter');
    await expectNothingSent(read, ids[3]!, before);
  });
});
