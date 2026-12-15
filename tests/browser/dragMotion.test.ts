/**
 * The look of a drag in real Chrome (M6 step 5, decisions 1, 7 and 8): rows glide when the box moves (170 ms), the dropped
 * row slides from where the drag image was drawn or, with the keyboard, from the box (240 ms), nothing moves under
 * `prefers-reduced-motion`, a drop in the middle of a glide lands by the layout, and a new drag that starts during a drop's
 * slide ends it. The animations are held paused at their start (`holdGlides`), so each test reads a fixed state and nothing
 * waits for an animation to end. The mouse slide's start is in dragDropEnd.test.ts.
 */
import type { KeyInput, Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { rowIds, rowSelector } from './helpers/tabs';
import { edge, glideCalls, holdGlides, pointAt, startMouseDrag, watchLiveDrag } from './helpers/drag';
import { waitForValue, waitUntil } from './helpers/wait';

let s: Session;
let page: Page;
beforeAll(async () => {
  s = await startSession();
});
beforeEach(() => s.reset());
afterAll(async () => {
  await s?.close();
});
const chromeOrder = (): Promise<number[]> =>
  s.run(async () => (await chrome.tabs.query({ currentWindow: true })).map((t) => t.id as number));
const press = (key: KeyInput): Promise<void> => page.keyboard.press(key);
const ready = async (last: number): Promise<void> => {
  ({ page } = await s.openPage());
  await page.setViewport({ width: 1200, height: 1000 });
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), last);
  await watchLiveDrag(page);
};
const top = async (selector: string): Promise<number> => (await edge(page, selector)).top;
/** Cancels the glides of one row and returns where it is drawn then: its layout place. */
const layoutTopOf = (selector: string): Promise<number> =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel)!;
    for (const a of el.getAnimations()) a.cancel();
    return el.getBoundingClientRect().top;
  }, selector);

describe('the glide', () => {
  test('a mouse move of the box: the rows it pushed start where they were drawn and glide for 170 ms, ease-out', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    await ready(ids[6]!);
    await holdGlides(page);
    const [, b, , , , f] = ids as [number, number, number, number, number, number, number];
    const { x } = await startMouseDrag(page, f);
    await pointAt(page, x, Math.round((await edge(page, rowSelector(ids[4]!))).top + 8));
    await glideCalls(page);
    const drawnBefore = await top(rowSelector(b));
    await pointAt(page, x, Math.round(drawnBefore + 8));
    const calls = await glideCalls(page);
    expect(calls.map((c) => c.target)).toContain(String(b));
    for (const c of calls) expect(c).toMatchObject({ duration: 170, easing: 'ease-out' });
    expect(Math.abs((await top(rowSelector(b))) - drawnBefore)).toBeLessThanOrEqual(1); // held at its start
    expect(Math.abs((await layoutTopOf(rowSelector(b))) - drawnBefore)).toBeGreaterThan(20); // its place moved by the box
    await page.mouse.up();
  });

  test('a keyboard move of the box glides the same way, and so does the box appearing', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
    await ready(ids[4]!);
    await holdGlides(page);
    await page.focus(rowSelector(ids[0]!));
    await press('d');
    await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
    const appeared = await glideCalls(page);
    expect(appeared.length).toBeGreaterThan(0);
    await press('ArrowDown');
    const moved = await glideCalls(page);
    expect(moved.length).toBeGreaterThan(0);
    for (const c of [...appeared, ...moved]) expect(c).toMatchObject({ duration: 170, easing: 'ease-out' });
    await press('Escape');
  });
});

describe('the keyboard drop', () => {
  test('the dropped row slides from the box into its place, over 240 ms, and the rows around it at the same pace', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
    await ready(ids[4]!);
    await holdGlides(page);
    const [a, , , d] = ids as [number, number, number, number, number];
    await page.focus(rowSelector(a));
    await press('d');
    await press('ArrowDown');
    await press('ArrowDown'); // before D (the first place is before B)
    await waitUntil(
      page,
      (id) =>
        document.querySelector('.drop-placeholder')?.nextElementSibling?.getAttribute('data-tab-id') === String(id),
      d,
    );
    await glideCalls(page);
    const box = await top('.drop-placeholder');
    await press('Enter');
    const calls = await glideCalls(page);
    expect(calls.find((c) => c.target === String(a))).toMatchObject({
      duration: 240,
      easing: 'cubic-bezier(0.2, 0, 0, 1)',
    });
    for (const c of calls) expect(c.duration).toBe(240);
    expect(Math.abs((await top(rowSelector(a))) - box)).toBeLessThanOrEqual(1); // starts at the box
    await waitForValue(() => rowIds(page), await chromeOrder());
  });
});

describe('prefers-reduced-motion: reduce', () => {
  test('no glide and no slide, with the mouse or the keyboard; the box and the rows jump and the moves are done', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
    await ready(ids[5]!);
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await holdGlides(page);
    const [a, b, , , , f] = ids as [number, number, number, number, number, number];
    const before = await chromeOrder();
    const rest = (moved: number, order: number[]): number[] => order.filter((id) => id !== moved);
    // mouse: F to before B
    const { x } = await startMouseDrag(page, f);
    await pointAt(page, x, Math.round((await top(rowSelector(b))) + 8));
    expect(
      await page.evaluate(() =>
        document.querySelector('.drop-placeholder')?.nextElementSibling?.getAttribute('data-tab-id'),
      ),
    ).toBe(String(b));
    await page.mouse.up();
    const afterMouse = [
      ...rest(f, before).slice(0, rest(f, before).indexOf(b)),
      f,
      ...rest(f, before).slice(rest(f, before).indexOf(b)),
    ];
    await waitForValue(chromeOrder, afterMouse);
    await waitUntil(page, () => !document.querySelector('.dragging'));
    // keyboard: A down to after C
    await page.focus(rowSelector(a));
    await press('d');
    await press('ArrowDown');
    await press('ArrowDown');
    await press('Enter');
    await waitForValue(() => chromeOrder().then((o) => o.indexOf(a) > afterMouse.indexOf(a)), true);
    expect(await glideCalls(page)).toEqual([]);
    expect(await page.evaluate(() => document.getAnimations().filter((x) => x.id === 'glide').length)).toBe(0);
  });
});

describe('a release in the middle of a glide', () => {
  test('lands where the box is in the layout, not where the rows are drawn', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    await ready(ids[6]!);
    await holdGlides(page); // every glide stays at its start: the rows are drawn where the box was before
    const [, b, , , , f] = ids as [number, number, number, number, number, number, number];
    const { x } = await startMouseDrag(page, f);
    await pointAt(page, x, Math.round((await top(rowSelector(ids[4]!))) + 8));
    await pointAt(page, x, Math.round((await top(rowSelector(b))) + 8));
    expect((await glideCalls(page)).length).toBeGreaterThan(0);
    const before = await chromeOrder();
    await page.mouse.up();
    const rest = before.filter((id) => id !== f);
    await waitForValue(chromeOrder, [...rest.slice(0, rest.indexOf(b)), f, ...rest.slice(rest.indexOf(b))]);
  });
});

describe('a new drag during the slide of a drop', () => {
  /** Drops group `g` with the keyboard (one step up), leaving its held slide on the group, and returns its selector. */
  async function dropGroupByKeyboard(g: number): Promise<string> {
    const header = `[data-group-id="${g}"] .tab-group-header`;
    await page.focus(header);
    await press('d');
    await press('ArrowUp');
    await press('ArrowUp');
    await press('Enter');
    const group = `[data-group-id="${g}"]`;
    // the barrier: the slide is on the group (held), the drop has happened
    await waitUntil(
      page,
      (sel) =>
        document
          .querySelector(sel)!
          .getAnimations()
          .some((a) => a.id === 'glide'),
      group,
    );
    await page.evaluate((sel) => {
      (window as unknown as { __slide: Animation }).__slide = document
        .querySelector(sel)!
        .getAnimations()
        .find((a) => a.id === 'glide')!;
    }, group);
    return group;
  }
  const slideEnded = (): Promise<boolean> =>
    page.evaluate(() => (window as unknown as { __slide: Animation }).__slide.playState === 'idle');

  test('a keyboard drag that starts ends it: the group is at its layout place', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
    const g = await seedGroup(s, [ids[4]!, ids[5]!], 'Two');
    await ready(ids[5]!);
    await holdGlides(page);
    const group = await dropGroupByKeyboard(g);
    expect(await slideEnded()).toBe(false);
    await page.focus(rowSelector(ids[0]!));
    await press('d');
    expect(await slideEnded()).toBe(true);
    expect(await page.evaluate((sel) => document.querySelector(sel)!.getAnimations().length, group)).toBe(0);
    await press('Escape');
  });

  test('a mouse drag that starts ends it too', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
    const g = await seedGroup(s, [ids[4]!, ids[5]!], 'Two');
    await ready(ids[5]!);
    await holdGlides(page);
    await dropGroupByKeyboard(g);
    expect(await slideEnded()).toBe(false);
    await startMouseDrag(page, ids[0]!);
    expect(await slideEnded()).toBe(true);
    await page.mouse.up();
  });
});

// https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_colors/Forced_colors_mode: the system replaces the page's colours
// with a few system colours and removes `box-shadow`, so a marker made only of a shadow or a tint disappears; a border
// stays, in the colour `CanvasText`. The emulation of the media feature
// (https://developer.chrome.com/docs/devtools/rendering/emulate-css#emulate_css_media_features) does the same in Chrome
// for Testing 159 (observed: the borders below, black and #888 in the stylesheet, compute to CanvasText).
describe('forced-colors: active', () => {
  /** The top border of an element and the box it draws, and the two system colours the page sits on (`Canvas`, `CanvasText`). */
  const look = (selector: string) =>
    page.evaluate((sel) => {
      const el = document.querySelector(sel)!;
      const cs = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const system = (name: string): string => {
        const probe = document.createElement('span');
        probe.style.color = name;
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      };
      return {
        width: box.width,
        height: box.height,
        borderStyle: cs.borderTopStyle,
        borderWidth: cs.borderTopWidth,
        borderColor: cs.borderTopColor,
        canvas: system('Canvas'),
        canvasText: system('CanvasText'),
      };
    }, selector);

  test('during a mouse drag the drop placeholder keeps its dashed edge and the dragged row its border, in the system colour', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D']);
    await ready(ids[3]!);
    await page.emulateMediaFeatures([{ name: 'forced-colors', value: 'active' }]);
    expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(true);
    const [, b, , d] = ids as [number, number, number, number];
    const { x } = await startMouseDrag(page, d);
    await pointAt(page, x, Math.round((await top(rowSelector(b))) + 8));
    const placeholder = await look('.drop-placeholder');
    const dragged = await look(`${rowSelector(d)}.dragging`);
    const rest = await look(rowSelector(b));
    await page.mouse.up();
    expect(placeholder.canvasText).not.toBe(placeholder.canvas); // the edge can be told from the page
    expect(placeholder.width).toBeGreaterThan(0);
    expect(placeholder.height).toBeGreaterThan(0);
    expect([placeholder.borderStyle, placeholder.borderWidth, placeholder.borderColor]).toEqual([
      'dashed',
      '2px',
      placeholder.canvasText,
    ]);
    expect([dragged.borderStyle, dragged.borderWidth, dragged.borderColor]).toEqual([
      'solid',
      '1px',
      dragged.canvasText,
    ]);
    expect(rest.borderStyle).toBe('none'); // what marks the dragged row is the border: no other row has one
  });
});

// Finding 9 (M6 Drag review, round 4): a hidden row has an all-zero box, which pulled the search for the rows near the viewport
// to the left, so every row from the hidden one down to the viewport glided. The rows at the search's first midpoint are
// hidden by the product: Hide TabList is on and those tabs are TabList pages (`chrome://newtab/`), so TabManager gives their
// lines the class `hidden` (and keeps it on every update). The page is scrolled to the bottom and the box jumps from the top to the end.
test('a hidden row in the middle of a long list: only the rows near the viewport glide', async () => {
  await s.run(async () => void (await chrome.storage.sync.set({ hide_tablist: true })));
  const ids = await seedTabs(
    s,
    Array.from({ length: 70 }, (_, i) => `T${i}`),
  );
  await ready(ids.at(-1)!);
  await page.setViewport({ width: 1200, height: 600 });
  // The first midpoint of a search over the list is the row in the middle of its children; the box is a child of the list
  // too, so the middle is one place off: the row before it, it and the row after it. Counted from the DOM, the page's own
  // tab (hidden by the same option) included.
  const middle = await page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('.data-container')];
    return [-1, 0, 1]
      .map((i) => rows[(rows.length >> 1) + i]!)
      .filter((row) => !row.classList.contains('hidden'))
      .map((row) => Number(row.dataset['tabId']));
  });
  await s.run(async (middle) => {
    for (const id of middle) await chrome.tabs.update(id, { url: 'chrome://newtab/' });
  }, middle);
  await waitUntil(page, () => {
    const rows = [...document.querySelectorAll<HTMLElement>('.data-container')];
    return [-1, 0, 1].every((i) => rows[(rows.length >> 1) + i]!.classList.contains('hidden'));
  });
  expect(middle.length).toBeGreaterThan(0); // the test did change rows: it did not start with them hidden
  await holdGlides(page);
  await page.focus(rowSelector(ids[0]!));
  await press('d'); // the box is at the top
  await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); // the focus stays on the dragged row
  await waitUntil(page, () => scrollY + innerHeight >= document.documentElement.scrollHeight - 1);
  // ArrowUp goes up through the places at the top and then round to the end of the list: the box leaves the top, and every
  // row below it, among them those in the viewport, is drawn 59 px higher.
  await glideCalls(page); // the glides of the box appearing at the top
  let calls: Awaited<ReturnType<typeof glideCalls>> = [];
  for (let i = 0; i < 8 && calls.length === 0; i++) {
    await press('ArrowUp');
    calls = await glideCalls(page);
  }
  expect(calls.length).toBeGreaterThan(0);
  // Where each row that glides is by the layout, in the viewport: none is more than the margin (200 px) above it, plus the
  // 59 px that the box took, plus one row (a row that reaches into the margin by its bottom edge) and one more for the
  // rounding of the layout. The rows that the hidden midpoint pulled in are thousands of px above.
  const row = (await edge(page, rowSelector(ids[0]!))).height;
  const farthest = await page.evaluate(
    (targets) => {
      const tops = targets.map((id) => {
        const row = document.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)!;
        return row.offsetTop - window.scrollY;
      });
      return Math.min(...tops);
    },
    calls.map((c) => c.target),
  );
  expect(farthest).toBeGreaterThan(-(200 + 59 + 2 * row));
  await press('Escape');
});

// Finding 12: prefers-reduced-motion turned on while a glide runs. The glide was left to finish; it ends at once now.
test('reduced motion turned on during a glide ends it', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E']);
  await ready(ids[4]!);
  await holdGlides(page); // the glide stays at its start: it is "running" until something ends it
  await page.focus(rowSelector(ids[0]!));
  await press('d');
  await waitUntil(page, () => document.getAnimations().some((a) => a.id === 'glide'));
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await waitUntil(page, () => !document.getAnimations().some((a) => a.id === 'glide'));
  await press('Escape');
});

// Finding 15, mouse: the pointer goes where the box is taken out (under the end-of-list band) while the glide of the last
// move is running: the glides end with the box.
test('the pointer leaving the list ends the glides the box started', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F']);
  await ready(ids[5]!);
  await page.setViewport({ width: 1200, height: 1600 }); // room under the list and its band
  await holdGlides(page);
  const { x } = await startMouseDrag(page, ids[5]!);
  await pointAt(page, x, Math.round((await top(rowSelector(ids[1]!))) + 8));
  expect((await glideCalls(page)).length).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.getAnimations().some((a) => a.id === 'glide'))).toBe(true);
  // The real footer is about one row tall and the band covers it: a taller footer gives page to point at below the band.
  await page.addStyleTag({ content: '#footer { height: 400px; }' });
  const list = await edge(page, '#tabs-container');
  await pointAt(page, x, Math.round(list.bottom + (await edge(page, rowSelector(ids[0]!))).height + 25)); // under the band: no place, the box is taken out
  expect(await page.evaluate(() => !!document.querySelector('.drop-placeholder'))).toBe(false);
  expect(await page.evaluate(() => document.getAnimations().some((a) => a.id === 'glide'))).toBe(false);
  await page.mouse.up();
});

// Finding 15, the other way: the drop's own slide starts after the box is taken out and must not be ended by it.
describe('the slide of a drop is not ended by the box going', () => {
  test('a release while a glide runs: the dropped row still slides in, over 240 ms', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    await ready(ids[6]!);
    await holdGlides(page);
    const [, b, , , , f] = ids as [number, number, number, number, number, number, number];
    const { x } = await startMouseDrag(page, f);
    await pointAt(page, x, Math.round((await top(rowSelector(ids[4]!))) + 8));
    await pointAt(page, x, Math.round((await top(rowSelector(b))) + 8));
    expect(await page.evaluate(() => document.getAnimations().some((a) => a.id === 'glide'))).toBe(true);
    await glideCalls(page);
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging'));
    const calls = await glideCalls(page);
    expect(calls.find((c) => c.target === String(f))).toMatchObject({ duration: 240 });
    expect(
      await page.evaluate((id) => document.querySelector(`[data-tab-id="${id}"]`)!.getAnimations().length, f),
    ).toBe(1);
  });
});
