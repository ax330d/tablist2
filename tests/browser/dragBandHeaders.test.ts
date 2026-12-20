/**
 * M6 Drag review round 4, finding 14: the end-of-list band when only group headers have a box (Hide TabList on, every
 * member of every group a hidden TabList page). The only way to that state is to turn the driver's own tab, which the
 * harness keeps on the options page, into a TabList page too: the list shows the current window only, and `openPage` has no
 * window option. So from then on every `s.run` and `reset` of the session runs in a TabList page. That is why these tests
 * have a session of their own and no other test shares it. docs/design.md §5.
 */
import type { Page } from 'puppeteer';
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs } from './helpers/seed';
import { edge, makeRoomBelow, placeNow, pointAt, startGroupDrag, watchLiveDrag } from './helpers/drag';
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

// Finding 14 (M6 Drag review, round 4): with Hide TabList on and every member of every group hidden, only the group headers
// have a box. The band under the list is one row tall; it was measured from tab rows only and was 0 here, so a release
// 2 px under the list was outside it and dropped nothing. The members are TabList pages (`chrome://newtab/`), which
// TabManager hides with the class `hidden` when Hide TabList is on.
describe('the end-of-list band with only group headers shown (finding 14)', () => {
  /** `count` groups of one tab each, every tab row hidden; returns the group ids and the tab ids in strip order. */
  async function headersOnly(count: number): Promise<{ groups: number[]; tabs: number[] }> {
    await s.run(async () => void (await chrome.storage.sync.set({ hide_tablist: true })));
    const tabs = await seedTabs(
      s,
      Array.from({ length: count }, (_, i) => `H${i}`),
    );
    const groups: number[] = [];
    for (const [i, id] of tabs.entries()) groups.push(await seedGroup(s, [id], `G${i}`));
    ({ page } = await s.openPage());
    // The members, the driver's tab and the tab the harness opens in front of the page in slow mode (options pages)
    // become new tab pages, which Hide TabList hides. The TabList page does it: the driver's own page would navigate
    // away in the middle of its call.
    await page.evaluate(async (members) => {
      const all = await chrome.tabs.query({});
      await Promise.all(
        all
          .filter((t) => t.id !== undefined && (members.includes(t.id) || t.url?.endsWith('/options.html')))
          .map((t) => chrome.tabs.update(t.id!, { url: 'chrome://newtab/' })),
      );
    }, tabs);
    // The driver's page navigates to its new document in the background of the update: no `s.run` before it has loaded.
    // `waitUntil` asks again when an evaluation fails during the navigation.
    await waitUntil(s.driver, () => location.pathname.endsWith('/newtab.html') && document.readyState === 'complete');
    await page.setViewport({ width: 1200, height: 800 });
    await waitUntil(page, (n) => document.querySelectorAll('.tab-group-header').length === n, count);
    // Every row hidden by the page itself: the members, the window's own tab and any other. The test proves it got there.
    await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), tabs.at(-1)!);
    await waitUntil(
      page,
      () =>
        document.querySelectorAll('.data-container').length > 0 &&
        document.querySelectorAll('.data-container:not(.hidden)').length === 0,
    );
    await watchLiveDrag(page);
    return { groups, tabs };
  }

  test('three headers: a release 2 px under the list drops the middle group after the last one', async () => {
    const { groups, tabs } = await headersOnly(3);
    const before = await chromeOrder();
    const { x } = await startGroupDrag(page, groups[1]!);
    const list = await edge(page, '#tabs-container');
    await pointAt(page, x, Math.round(list.bottom + 2));
    expect(await placeNow(page)).toMatchObject({ next: '-', in: 'list' }); // the end of the list
    // Rows that are hidden (here also the window's own tab at the end) lie between the last group and the box.
    expect(
      await page.evaluate(() => {
        let prev = document.querySelector('.drop-placeholder')?.previousElementSibling;
        while (prev?.classList.contains('hidden')) prev = prev.previousElementSibling;
        return prev?.getAttribute('data-group-id');
      }),
    ).toBe(String(groups[2]));
    await page.mouse.up();
    const rest = before.filter((id) => id !== tabs[1]);
    await waitForValue(chromeOrder, [...rest, tabs[1]!]);
  });

  test('one header: the band is a header tall, not more and not less', async () => {
    const { groups } = await headersOnly(1);
    await makeRoomBelow(page); // the real footer is about one row tall: the band covers all of it, there is no page below it
    const { x } = await startGroupDrag(page, groups[0]!);
    const header = (await edge(page, `[data-group-id="${groups[0]}"] .tab-group-header`)).height;
    await pointAt(page, x, Math.round((await edge(page, '#tabs-container')).bottom + 2)); // the box is shown
    const settled = await edge(page, '#tabs-container');
    await pointAt(page, x, Math.round(settled.bottom + header - 2)); // inside the band
    expect(await placeNow(page)).not.toBeNull();
    await pointAt(page, x, Math.round(settled.bottom + header + 2)); // just below it
    expect(await placeNow(page)).toBeNull();
    await page.mouse.up();
  });
});

// Round 6, R8 (Astra's re-review): the members of a folded group are clipped, not hidden, so their rows keep a box. The band
// was measured from the first row with a box, and with only folded groups on the list that was a member's row, 79.6 px
// against a header of 32 px.
describe('the end-of-list band with only folded groups shown (round 6, R8)', () => {
  test('three folded groups of two tabs: the band is a header tall, not the height of a clipped member row', async () => {
    await s.run(async () => void (await chrome.storage.sync.set({ hide_tablist: true, keep_one_tablist: false })));
    const tabs = await seedTabs(s, ['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
    const groups: number[] = [];
    for (const pair of [tabs.slice(0, 2), tabs.slice(2, 4), tabs.slice(4)])
      groups.push(await seedGroup(s, pair, 'Folded', 'blue', true));
    ({ page } = await s.openPage());
    // The window's own tab and the slow mode's cover page are the other rows: both become TabList pages, which are hidden.
    await page.evaluate(async () => {
      const all = await chrome.tabs.query({});
      await Promise.all(
        all
          .filter((t) => t.id !== undefined && t.url?.endsWith('/options.html'))
          .map((t) => chrome.tabs.update(t.id!, { url: 'chrome://newtab/' })),
      );
    });
    await waitUntil(s.driver, () => location.pathname.endsWith('/newtab.html') && document.readyState === 'complete');
    await page.setViewport({ width: 1200, height: 800 });
    await waitUntil(
      page,
      () =>
        document.querySelectorAll('.tab-group-container.collapsed').length === 3 &&
        document.querySelectorAll('#tabs-container > .data-container:not(.hidden)').length === 0,
    );
    await watchLiveDrag(page);
    await makeRoomBelow(page);
    const before = await chromeOrder();
    const { x } = await startGroupDrag(page, groups[1]!);
    const header = (await edge(page, `[data-group-id="${groups[1]}"] .tab-group-header`)).height;
    const member = (await edge(page, `[data-group-id="${groups[1]}"] .data-container`)).height;
    expect(member).toBeGreaterThan(header * 1.5); // the clipped member row is much taller than the header
    await pointAt(page, x, Math.round((await edge(page, '#tabs-container')).bottom + 2)); // the box is shown
    const settled = await edge(page, '#tabs-container');
    await pointAt(page, x, Math.round(settled.bottom + header - 2)); // inside the band
    expect(await placeNow(page)).not.toBeNull();
    await pointAt(page, x, Math.round(settled.bottom + header + 4)); // just below it, still inside a member row's height
    expect(await placeNow(page)).toBeNull();
    await page.mouse.up();
    await waitUntil(page, () => !document.querySelector('.dragging-group'));
    expect(await chromeOrder()).toEqual(before);
  });
});
