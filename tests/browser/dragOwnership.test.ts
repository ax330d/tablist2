/**
 * One drag at a time, and a drag that is only ever its own (M6 Drag review round 3, Astra's findings 5 and 8; M6
 * decision 15; docs/design.md §5). A mouse drag that starts while a keyboard drag is running takes over: the keyboard
 * drag is cancelled and its row shown again, for a tab and for a group. A group move that somebody else makes while a
 * group drag is running is a change of the list, not the echo of the drag: the list is read again and the drag ends, it
 * does not turn into a tab drag that nests the group in itself.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { barrierByClosing, recordCalls, rowIds, rowSelector, waitForTab } from './helpers/tabs';
import { holdNextCall, releaseHold, waitHeld } from './helpers/hold';
import {
  edge,
  gateFrames,
  holdFrames,
  placeNow,
  pointAt,
  startGroupDrag,
  startMouseDrag,
  waitForGlides,
  waitForTransitions,
  watchLiveDrag,
} from './helpers/drag';
import { waitForValue, waitUntil } from './helpers/wait';

let s: Session;
let page: Page;

beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(async () => {
  await s.reset();
});

const chromeOrder = (): Promise<number[]> =>
  s.run(async () => (await chrome.tabs.query({ currentWindow: true })).map((t) => t.id as number));

/** Opens the page once the row of the last of `ids` is there. */
async function ready(ids: number[]): Promise<void> {
  ({ page } = await s.openPage());
  await page.setViewport({ width: 1200, height: 800 });
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), ids.at(-1)!);
}

const headerOf = (groupId: number): string => `[data-group-id="${groupId}"] .tab-group-header`;

/** `d` on an element; returns when the keyboard drag has its drop box and the source is dimmed. */
async function startKeyboard(selector: string): Promise<void> {
  await page.focus(selector);
  await page.keyboard.press('d');
  await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
  await waitUntil(
    page,
    () => (document.querySelector('.dragging, .dragging-group') as HTMLElement).style.opacity === '0.1',
  );
}

describe('a mouse drag started during a keyboard drag takes over (finding 8, decision 15)', () => {
  const cases = [
    ['a tab', 'a tab'],
    ['a tab', 'a group'],
    ['a group', 'a tab'],
    ['a group', 'a group'],
  ] as const;

  test.each(cases)('keyboard drag of %s, then a mouse drag of %s', async (keyboardKind, mouseKind) => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
    const [a, b, c, d, e, f] = ids as [number, number, number, number, number, number];
    const g1 = await seedGroup(s, [b, c], 'One');
    const g2 = await seedGroup(s, [e, f], 'Two');
    await ready(ids);
    const keyboardSource = keyboardKind === 'a tab' ? rowSelector(a) : `[data-group-id="${g1}"]`;
    await startKeyboard(keyboardKind === 'a tab' ? rowSelector(a) : headerOf(g1));
    expect(await page.$eval(keyboardSource, (el) => (el as HTMLElement).style.opacity)).toBe('0.1');

    if (mouseKind === 'a tab') await startMouseDrag(page, d);
    else await startGroupDrag(page, g2);
    // The keyboard drag is gone: its row is shown again and the one box on the page is the mouse drag's.
    expect(
      await page.$eval(keyboardSource, (el) => [el.className.includes('dragging'), (el as HTMLElement).style.opacity]),
    ).toEqual([false, '1']);
    expect(await page.$$eval('.dragging, .dragging-group', (els) => els.length)).toBe(1);
    expect(await page.$$eval('.drop-placeholder', (els) => els.length)).toBe(1);
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging, .dragging-group, .drop-placeholder'));

    // Nothing of either drag is left: both rows are at full opacity and the shortcuts work (`x` closes the canary).
    expect(
      await page.$$eval('[data-tab-id], [data-group-id]', (els) => els.map((el) => (el as HTMLElement).style.opacity)),
    ).not.toContain('0.1');
    const canary = ids.at(-1)!;
    const calls = await recordCalls(page, ['tabs.remove']);
    await page.focus(rowSelector(canary));
    await page.keyboard.press('x');
    await waitForTab(s, canary, 'gone');
    expect(await calls()).toEqual([{ path: 'tabs.remove', firstArg: canary }]);
  });
});

describe('a group move from outside during a group drag is a change of the list (finding 5)', () => {
  test('the group drag stays a group drag: no key offers a place inside the group', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    const [, b, c, , e, f] = ids as [number, number, number, number, number, number, number];
    const source = await seedGroup(s, [b, c], 'Source');
    const other = await seedGroup(s, [e, f], 'Other');
    await ready(ids);
    await startKeyboard(headerOf(source));
    const before = await chromeOrder();
    const moves = await recordCalls(page, ['tabs.move', 'tabGroups.move', 'tabs.group']);
    // The render that the move causes waits at its first read of the tabs. It starts 100 ms after the last event of the
    // move (the page's debounce), so when it is held every handler of the move has run and the list still shows the old order.
    await holdNextCall(page, 'tabs.query', 'before');
    try {
      await s.run(async (id) => void (await chrome.tabGroups.move(id, { index: -1 })), other);
      await waitHeld(page);
      // A tab drag could go inside the source group (a group in itself); a group drag only has places in the list.
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press('ArrowUp');
        expect((await placeNow(page))?.in).toBe('list');
      }
      expect(await page.$$eval(`[data-group-id="${source}"] .drop-placeholder`, (els) => els.length)).toBe(0);
      await page.keyboard.press('Escape');
      await waitUntil(page, () => !document.querySelector('.drop-placeholder, .dragging-group'));
    } finally {
      await releaseHold(page);
    }
    // The list is read again and shows Chrome's order; the drag sent nothing.
    await waitForValue(() => rowIds(page), await chromeOrder());
    expect(await chromeOrder()).not.toEqual(before);
    expect(await moves()).toEqual([]);
  });
});

describe("the keyboard drag's box is not a drop place for the mouse drag that took over", () => {
  const MOVES = ['tabs.move', 'tabs.group', 'tabs.ungroup', 'tabGroups.move'];

  /** A keyboard drag of A (its box at A's place), then a press and 20 px of move on C with the page's frames held or not. */
  async function takeOver(held: boolean): Promise<{ ids: number[]; x: number; y: number }> {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
    const [a, , c] = ids as [number, number, number, number, number];
    await ready(ids);
    await gateFrames(page); // before any drag: a frame asked for earlier must be held too
    await watchLiveDrag(page);
    await startKeyboard(rowSelector(a));
    // The rows that the keyboard drag's box pushed must be at rest before the press: Chrome for Testing 132 ends a native drag
    // whose `dragstart` comes while rows move (observed: `dragend` right after `dragstart`, 10 animations running). The
    // frames are held only after this wait, which needs them.
    await waitForTransitions(page);
    await waitForGlides(page);
    if (held) await holdFrames(page);
    await page.bringToFront();
    await page.hover(rowSelector(c));
    const box = (await (await page.$(`${rowSelector(c)} .drag-handle`))!.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 20, { steps: 20 });
    await waitUntil(page, (selector) => !!document.querySelector(selector), `${rowSelector(c)}.dragging`);
    return { ids, x, y: y + 20 };
  }

  test('a release before the follower has placed the box moves nothing', async () => {
    const { ids } = await takeOver(true);
    const [a, , , , e] = ids as [number, number, number, number, number];
    // The keyboard's box is still where it was (the mouse drag has not placed it: no frame ran) and the keyboard row is back.
    expect(await page.$$eval('.drop-placeholder', (els) => els.length)).toBe(1);
    expect(await page.$eval(rowSelector(a), (el) => (el as HTMLElement).style.opacity)).toBe('1');
    const before = await chromeOrder();
    const sent = await recordCalls(page, MOVES);
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging, .dragging-group, .drop-placeholder'));
    expect(await sent()).toEqual([]);
    await barrierByClosing(s, page, e);
    expect(await chromeOrder()).toEqual(before.filter((id) => id !== e));
  });

  test("with the frames running, the drop lands where the mouse drag's box is", async () => {
    const { ids, x } = await takeOver(false);
    const [, , c, , e] = ids as [number, number, number, number, number];
    await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
    const before = await chromeOrder();
    const bottom = await edge(page, rowSelector(e));
    await pointAt(page, x, Math.round(bottom.bottom - 4)); // the lower half of E: after it
    expect((await placeNow(page))?.prev).toBe(`t${e}`);
    await page.mouse.up();
    const expected = before.filter((id) => id !== c);
    expected.splice(expected.indexOf(e) + 1, 0, c);
    await waitForValue(() => chromeOrder(), expected);
  });
});
