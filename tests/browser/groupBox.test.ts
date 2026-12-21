/**
 * The box of an open group is as tall as its rows, whatever the rows did since they were drawn (M6 Drag round 9: decision
 * 21): a row shown later, a title that loads long, a row that joins, a marker at the end of the group. Folding and
 * unfolding animate the `height` of the box from and to the rows' own height. Each test reaches its state through Chrome
 * calls and the stored options, and checks the box once the list's transitions have ended.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { pageUrl, seedGroup, seedTabs } from './helpers/seed';
import { waitForFrames, waitForTransitions } from './helpers/drag';
import { waitUntil, waitForElement, waitForValue } from './helpers/wait';

let s: Session;
beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(() => s.reset());

type Win = Window & {
  __heights?: { type: string; t: number; elapsed: number }[];
  __samples?: number[];
  __stop?: boolean;
};

/** Starts recording the `height` transitions of the group boxes from the first moment of the page. */
const recordTransitions = async (page: Page): Promise<void> => {
  await page.evaluateOnNewDocument(() => {
    const w = window as unknown as Win;
    w.__heights = [];
    for (const type of ['transitionrun', 'transitionend', 'transitioncancel']) {
      document.addEventListener(
        type,
        (e) => {
          const te = e as TransitionEvent;
          if (te.propertyName === 'height' && (te.target as Element).classList.contains('tab-group-content'))
            w.__heights?.push({ type, t: performance.now(), elapsed: te.elapsedTime });
        },
        true,
      );
    }
  });
};

const heightEvents = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as Win).__heights?.map((e) => e.type) ?? []);

/** Forgets the `height` transition events recorded so far, so the next read has only what follows. */
const forgetHeightEvents = (page: Page): Promise<void> =>
  page.evaluate(() => {
    (window as unknown as Win).__heights = [];
  });

/**
 * The `elapsedTime` of the `transitionend` events of the group boxes' `height`: the seconds the transition had run when it
 * ended, which is its configured duration when nothing interrupted it (the delay is not counted).
 * https://developer.mozilla.org/en-US/docs/Web/API/TransitionEvent/elapsedTime
 */
const heightEndTimes = (page: Page): Promise<number[]> =>
  page.evaluate(
    () => (window as unknown as Win).__heights?.filter((e) => e.type === 'transitionend').map((e) => e.elapsed) ?? [],
  );

/** Samples the box height of the first group on every frame until `stopSampling`. */
const startSampling = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const w = window as unknown as Win;
    w.__samples = [];
    w.__stop = false;
    const loop = (): void => {
      const c = document.querySelector('.tab-group-content');
      if (c) w.__samples?.push(Math.round(c.getBoundingClientRect().height));
      if (!w.__stop) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });

const stopSampling = async (page: Page): Promise<number[]> => {
  await page.evaluate(() => {
    (window as unknown as Win).__stop = true;
  });
  return page.evaluate(() => (window as unknown as Win).__samples ?? []);
};

/**
 * The rows of a group (and its drop marker) that are not wholly inside the group's box: their height minus the part that
 * lies within the box. Rows with `hidden` have no box.
 */
async function cutOff(page: Page, group: number): Promise<string[]> {
  return page.evaluate((group) => {
    const box = document.querySelector(`[data-group-id="${group}"] .tab-group-content`)!.getBoundingClientRect();
    const out: string[] = [];
    const parts = document.querySelectorAll(
      `[data-group-id="${group}"] .tab-group-content > .data-container:not(.hidden), [data-group-id="${group}"] .tab-group-content > .drop-placeholder`,
    );
    for (const el of parts) {
      const r = el.getBoundingClientRect();
      const inside = Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top);
      if (r.height - inside > 0.5)
        out.push(
          `${el.className} ${el.getAttribute('data-tab-id') ?? ''}: ${Math.round(inside)} of ${Math.round(r.height)} px inside the box`,
        );
    }
    return out;
  }, group);
}

const boxState = (page: Page, group: number) =>
  page.evaluate((group) => {
    const c = document.querySelector(`[data-group-id="${group}"] .tab-group-content`)!;
    return {
      height: Math.round(c.getBoundingClientRect().height),
      content: c.scrollHeight,
      inert: c.hasAttribute('inert'),
      collapsed: !!c.closest('.collapsed'),
    };
  }, group);

/** Waits until the list's transitions ended, then returns what is cut off. */
async function settledCutOff(page: Page, group: number): Promise<string[]> {
  await page.bringToFront();
  await waitForTransitions(page);
  await waitForFrames(page, 3);
  await waitForTransitions(page);
  return cutOff(page, group);
}

/**
 * Waits until the page has folded the group (its box is in the folded class and `inert`) and then until the list's
 * transitions ended. A group that starts folded is drawn open and folds when Chrome answers `tabGroups.get`: a wait for
 * "no transition is running" alone can end before that, when nothing has started yet.
 */
async function waitForFolded(page: Page, group: number): Promise<void> {
  await page.bringToFront();
  await waitUntil(
    page,
    (group) => {
      const box = document.querySelector(`[data-group-id="${group}"] .tab-group-content`);
      return !!box?.closest('.collapsed') && box.hasAttribute('inert');
    },
    group,
  );
  await waitForFrames(page, 3); // the style change of the fold starts its transition at the next frame
  await waitForTransitions(page);
}

const setOptions = (options: Record<string, unknown>): Promise<void> =>
  s.run(async (o) => void (await chrome.storage.sync.set(o)), options);

const header = (group: number): string => `[data-group-id="${group}"] .tab-group-header`;
const rowsIn = (page: Page, group: number): Promise<number> =>
  page.evaluate((g) => document.querySelectorAll(`[data-group-id="${g}"] .data-container`).length, group);

test('finding 1: rows of a group that were hidden when it was drawn are whole once they show (Hide TabList, default fonts)', async () => {
  await setOptions({ hide_tablist: true, keep_one_tablist: false });
  const [a, b, c, d, e, f, g] = (await seedTabs(s, ['A', 'B', 'C', 'D', 'E', 'F', 'G'])) as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  void [a, f, g];
  const group = await seedGroup(s, [b, c, d, e], 'G');
  const { page } = await s.openPage();
  await waitUntil(page, (n) => document.querySelectorAll('.tab-group-content .data-container').length === n, 4);
  const ungroup = (id: number): Promise<void> => s.run(async (id) => void (await chrome.tabs.ungroup(id)), id);
  const join = (id: number): Promise<void> =>
    s.run(async (id, group) => void (await chrome.tabs.group({ tabIds: [id], groupId: group })), id, group);
  const rows = (n: number): Promise<void> =>
    waitUntil(page, (n) => document.querySelectorAll('.tab-group-content .data-container').length === n, n);
  const hide = async (id: number): Promise<void> => {
    await s.run(async (id) => void (await chrome.tabs.update(id, { url: 'chrome://newtab/' })), id);
    await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"].hidden`), id);
  };
  await ungroup(e);
  await rows(3);
  await ungroup(d);
  await rows(2);
  await hide(d);
  await hide(e);
  await join(d);
  await rows(3);
  await join(e);
  await rows(4);
  for (const id of [d, e]) {
    await s.run(async (id, url) => void (await chrome.tabs.update(id, { url })), id, await pageUrl(s, `Shown ${id}`));
    await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]:not(.hidden)`), id);
  }
  expect(await settledCutOff(page, group)).toEqual([]);
});

test('finding 2: a tab that joins a group and then loads a long title is whole, and so is the row after it (full titles, 3 and 2 rem)', async () => {
  await setOptions({ show_full_title: true, title_font_size: 3, info_font_size: 2 });
  const [b, c] = await seedTabs(s, ['B', 'C']);
  const group = await seedGroup(s, [b!, c!], 'G');
  const { page } = await s.openPage();
  await waitUntil(page, (n) => document.querySelectorAll('.tab-group-content .data-container').length === n, 2);
  const index = await s.run(async (b) => (await chrome.tabs.get(b)).index + 1, b!);
  const created = await s.run(
    async (index, group) => {
      const tab = await chrome.tabs.create({ url: 'about:blank', index, active: false });
      await chrome.tabs.group({ tabIds: [tab.id!], groupId: group });
      return tab.id!;
    },
    index,
    group,
  );
  await waitUntil(page, (id) => !!document.querySelector(`.tab-group-content [data-tab-id="${id}"]`), created);
  const title = 'Long title '.repeat(11) + 'end';
  await s.run(async (id, url) => void (await chrome.tabs.update(id, { url })), created, await pageUrl(s, title));
  await waitUntil(
    page,
    (id) => document.querySelector(`[data-tab-id="${id}"]`)?.textContent?.includes('end') === true,
    created,
  );
  await waitUntil(
    page,
    () => document.querySelectorAll('.tab-group-content .data-container')[1]!.getBoundingClientRect().height > 150,
  );
  expect(await settledCutOff(page, group)).toEqual([]);
});

test('finding 3: an unfold animates the height up to the content, on one chrome.tabs.group of the active TabList tab (Sync group folding)', async () => {
  await setOptions({ sync_group_folding: true });
  const [t] = await seedTabs(s, ['T0']);
  const group = await seedGroup(s, [t!], 'G', 'blue', true);
  const { page } = await s.openPage('newtab.html', undefined, recordTransitions);
  await waitForElement(page, `[data-group-id="${group}"] .data-container`);
  await waitForFolded(page, group);
  expect((await boxState(page, group)).height).toBe(0);
  await forgetHeightEvents(page); // only the events of this test's own unfold
  await startSampling(page);
  const own = await page.evaluate(async () => (await chrome.tabs.getCurrent())!.id!);
  await s.run(async (own, group) => void (await chrome.tabs.group({ tabIds: [own], groupId: group })), own, group);
  await waitUntil(page, () => !document.querySelector('.tab-group-container.collapsed'));
  await waitForTransitions(page);
  await waitForFrames(page, 3);
  const samples = await stopSampling(page);
  const end = await boxState(page, group);
  expect(end.height).toBe(end.content);
  expect(end.height).toBeGreaterThan(0);
  expect(samples.filter((h) => h > 0 && h < end.height).length).toBeGreaterThan(2);
  expect((await heightEvents(page)).includes('transitionrun')).toBe(true);
});

test('the fold and the unfold each take 0.3 s: the height transition ends with elapsedTime 0.3 in both directions', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C']);
  const group = await seedGroup(s, ids, 'G');
  const { page } = await s.openPage('newtab.html', undefined, recordTransitions);
  await waitUntil(page, (n) => document.querySelectorAll('.tab-group-content .data-container').length === n, 3);
  await page.bringToFront();
  await waitForTransitions(page);
  await forgetHeightEvents(page);
  // One fold, left alone until its `transitionend`; then one unfold the same way. The configured duration is read from the
  // event, not from the clock, so a slow machine or a slowed page does not change it.
  await page.click(header(group));
  await waitUntil(page, () => !!document.querySelector('.tab-group-container.collapsed'));
  await waitUntil(page, () => (window as unknown as Win).__heights!.some((e) => e.type === 'transitionend'));
  expect(await heightEvents(page)).toEqual(['transitionrun', 'transitionend']);
  const fold = await heightEndTimes(page);
  await forgetHeightEvents(page);
  await page.click(header(group));
  await waitUntil(page, () => !document.querySelector('.tab-group-container.collapsed'));
  await waitUntil(page, () => (window as unknown as Win).__heights!.some((e) => e.type === 'transitionend'));
  expect(await heightEvents(page)).toEqual(['transitionrun', 'transitionend']);
  const unfold = await heightEndTimes(page);
  expect(fold).toHaveLength(1);
  expect(unfold).toHaveLength(1);
  expect(fold[0]).toBeCloseTo(0.3, 5);
  expect(unfold[0]).toBeCloseTo(0.3, 5);
});

test('the keyboard marker at the end of a group is whole (title and info 5 rem)', async () => {
  await setOptions({ title_font_size: 5, info_font_size: 5 });
  const ids = await seedTabs(s, ['A', 'B']);
  const group = await seedGroup(s, ids, 'G');
  const { page } = await s.openPage();
  await waitUntil(page, (n) => document.querySelectorAll('.tab-group-content .data-container').length === n, 2);
  await page.bringToFront();
  await waitForTransitions(page);
  await page.focus(`.data-container[data-tab-id="${ids[0]}"]`);
  await page.keyboard.press('d');
  await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
  for (let i = 0; i < 4; i++) {
    const atEnd = await page.evaluate(() => {
      const p = document.querySelector('.drop-placeholder');
      return !!p?.parentElement?.classList.contains('tab-group-content') && !p.nextElementSibling;
    });
    if (atEnd) break;
    await page.keyboard.press('ArrowDown');
    await waitForFrames(page, 3);
  }
  await waitUntil(page, () => {
    const p = document.querySelector('.drop-placeholder');
    return !!p?.parentElement?.classList.contains('tab-group-content') && !p.nextElementSibling;
  });
  expect(await settledCutOff(page, group)).toEqual([]);
  await page.keyboard.press('Escape');
});

test('rows that join an open group while it unfolds, with no redraw, end whole at the new height', async () => {
  const ids = await seedTabs(s, ['A', 'B', 'C']);
  const [x, y] = await seedTabs(s, ['X', 'Y']);
  const group = await seedGroup(s, ids, 'G');
  const { page } = await s.openPage('newtab.html', undefined, recordTransitions);
  await waitUntil(page, (n) => document.querySelectorAll('.tab-group-content .data-container').length === n, 3);
  await page.bringToFront();
  await page.click(header(group));
  await waitUntil(page, () => !!document.querySelector('.tab-group-container.collapsed'));
  await waitForTransitions(page);
  await page.evaluate(() => {
    (document.querySelector('.tab-group-content') as unknown as { __mark: boolean }).__mark = true;
  });
  await page.click(header(group));
  await waitUntil(page, () => document.querySelector('.tab-group-content')!.getBoundingClientRect().height > 30);
  // one tab at a time: a single tab is placed without a redraw of the list
  for (const id of [x!, y!]) {
    await s.run(async (id, group) => void (await chrome.tabs.group({ tabIds: [id], groupId: group })), id, group);
  }
  await waitUntil(page, (n) => document.querySelectorAll('.tab-group-content .data-container').length === n, 5);
  expect(
    await page.evaluate(() => (document.querySelector('.tab-group-content') as unknown as { __mark?: boolean }).__mark),
  ).toBe(true);
  expect(await settledCutOff(page, group)).toEqual([]);
  const end = await boxState(page, group);
  expect(end.height).toBe(end.content);
  expect(await rowsIn(page, group)).toBe(5);
  // the unfold went on to the new height: one `height` transition per unfold, never cancelled by the join
  const events = await heightEvents(page);
  expect(events.filter((e) => e === 'transitioncancel')).toEqual([]);
  expect(events.at(-1)).toBe('transitionend');
});

// Guards: they pass on the 2.0.3 box too (its limit was set before the fold). They keep the interrupted folds right.
describe('guards (green before the change too)', () => {
  test('a fold interrupted by an unfold, and an unfold interrupted by a fold, end right and no box pops open', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C', 'D']);
    const group = await seedGroup(s, ids, 'G');
    const { page } = await s.openPage();
    await waitUntil(page, (n) => document.querySelectorAll('.tab-group-content .data-container').length === n, 4);
    await page.bringToFront();
    await waitForTransitions(page);
    const full = (await boxState(page, group)).height;
    const between = (lo: number, hi: number): Promise<void> =>
      waitUntil(
        page,
        (lo, hi) => {
          const h = document.querySelector('.tab-group-content')!.getBoundingClientRect().height;
          return h > lo && h < hi;
        },
        lo,
        hi,
      );

    // a fold interrupted by an unfold
    await page.click(header(group));
    await between(20, full - 20);
    await page.click(header(group));
    await waitUntil(page, () => !document.querySelector('.tab-group-container.collapsed'));
    await waitForTransitions(page);
    let end = await boxState(page, group);
    expect(end).toMatchObject({ height: full, inert: false, collapsed: false });
    expect(await cutOff(page, group)).toEqual([]);

    // an unfold interrupted by a fold
    await page.click(header(group));
    await waitUntil(page, () => !!document.querySelector('.tab-group-container.collapsed'));
    await waitForTransitions(page);
    await page.click(header(group));
    await between(20, full / 2);
    await startSampling(page);
    // how many samples were taken by the click, read in the same task as the click
    const taken = await page.evaluate((selector) => {
      const w = window as unknown as Win;
      const count = w.__samples!.length;
      document.querySelector<HTMLElement>(selector)!.click();
      return count;
    }, header(group));
    await waitUntil(page, () => !!document.querySelector('.tab-group-container.collapsed'));
    await waitForTransitions(page);
    await waitForFrames(page, 5);
    const samples = (await stopSampling(page)).slice(taken);
    // The fold takes effect at the next frame, from wherever the unfold had got to by then (in a slowed page a frame is
    // long, so that can be well above the height at the click). From there the box only goes down: it never opens.
    expect(samples[0]).toBeLessThan(full);
    expect(samples.every((h, i) => i === 0 || h <= samples[i - 1]! + 1)).toBe(true);
    end = await boxState(page, group);
    expect(end).toMatchObject({ height: 0, inert: true, collapsed: true });
  });

  test('reduced motion: no height transition, the right sizes', async () => {
    const ids = await seedTabs(s, ['A', 'B', 'C']);
    const group = await seedGroup(s, ids, 'G');
    const { page } = await s.openPage('newtab.html', undefined, recordTransitions);
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await waitUntil(page, (n) => document.querySelectorAll('.tab-group-content .data-container').length === n, 3);
    await page.bringToFront();
    const full = (await boxState(page, group)).height;
    await page.click(header(group));
    await waitForValue(() => boxState(page, group).then((b) => b.height), 0);
    expect(await boxState(page, group)).toMatchObject({ height: 0, inert: true });
    await page.click(header(group));
    await waitForValue(() => boxState(page, group).then((b) => b.height), full);
    expect(await boxState(page, group)).toMatchObject({ inert: false });
    expect(await heightEvents(page)).toEqual([]);
  });

  test('a group folded when the page opens ends folded: no height, inert', async () => {
    const ids = await seedTabs(s, ['A', 'B']);
    const group = await seedGroup(s, ids, 'G', 'blue', true);
    const { page } = await s.openPage('newtab.html', undefined, recordTransitions);
    await waitUntil(page, (n) => document.querySelectorAll('.tab-group-content .data-container').length === n, 2);
    await waitForFolded(page, group);
    // Only the end state: the box is drawn open and folds when Chrome's reply to `tabGroups.get` arrives, so the fold
    // animates once if a frame came first (6 of 20 runs, also on `771ea51` and in 2.0.3; docs/milestones/M6.md, open issues).
    expect(await boxState(page, group)).toMatchObject({ height: 0, inert: true, collapsed: true });
  });
});
