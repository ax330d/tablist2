/**
 * The test helpers themselves (M4 release review, findings 13 and 20): "gone" is proved by a successful enumeration,
 * a failing driver read is an error and not "gone", `recordCalls` sees a call that a canary cannot, and `reset`
 * leaves one window with one tab even after a test created and moved windows and tabs, and `waitForFrames` ends at its own
 * deadline for a page that gets no animation frames (M6 review, finding 21).
 */
import { type Session, startSession } from './helpers/session';
import { seedTabs, seedWindow } from './helpers/seed';
import { holdNextCall, releaseHold, waitHeld } from './helpers/hold';
import { barrierByClosing, recordCalls, rowSelector, tabState, waitForTab } from './helpers/tabs';
import { waitForFrames, waitForPlaceholder } from './helpers/drag';
import { waitUntil } from './helpers/wait';

let s: Session;
beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(() => s.reset());

/** Makes the driver's next `chrome.tabs.get` reject once, as a transient failure would. */
function failNextGet(): Promise<void> {
  return s.driver.evaluate(() => {
    const real = chrome.tabs.get.bind(chrome.tabs);
    (chrome.tabs as { get: unknown }).get = async (id: number) => {
      (chrome.tabs as { get: unknown }).get = real;
      throw new Error(`one failed read of ${id}`);
    };
  });
}

describe('"gone" needs a successful enumeration without the tab', () => {
  test('tabState throws for a live tab whose read failed, and is null for a closed one', async () => {
    const [tab] = await seedTabs(s, ['Live']);
    await failNextGet();
    await expect(tabState(s, tab!)).rejects.toThrow(/one failed read/);
    expect(await tabState(s, tab!)).toMatchObject({ pinned: false });
    await s.run(async (id) => chrome.tabs.remove(id), tab!);
    expect(await tabState(s, tab!)).toBeNull();
  });

  test('waitForTab(gone) does not take a failed read of a live tab for a closed tab', async () => {
    const [tab] = await seedTabs(s, ['Live']);
    await failNextGet();
    await expect(waitForTab(s, tab!, 'gone')).rejects.toThrow(/one failed read/);
    expect(await s.run(async (id) => (await chrome.tabs.get(id)).id, tab!)).toBe(tab);
  });
});

test('recordCalls shows that a held action was dispatched, which a canary closing first cannot', async () => {
  const [target, canary] = await seedTabs(s, ['Target', 'Canary']);
  const { page } = await s.openPage();
  const calls = await recordCalls(page, ['tabs.update']);
  await holdNextCall(page, 'tabs.get', 'after');
  await page.focus(rowSelector(target!));
  await page.keyboard.press('p');
  await waitHeld(page);
  await barrierByClosing(s, page, canary!);
  expect(await tabState(s, target!)).toMatchObject({ pinned: false }); // the old canary check passes here
  expect(await calls()).toEqual([]); // not dispatched yet
  await releaseHold(page);
  await waitForTab(s, target!, 'pinned');
  expect(await calls()).toEqual([{ path: 'tabs.update', firstArg: target }]);
});

// Before the test that creates a second window: after a window was created and closed, Chrome for Testing 132 kept the
// tab that was not in front 'visible' (observed in this file; no documentation states it), and nothing here hides a page then.
test('waitForFrames on a page that is not shown rejects at its own deadline and says why; shown, the same wait passes', async () => {
  const { page } = await s.openPage();
  const { page: front } = await s.openPage();
  await front.bringToFront(); // the first page is hidden, so it gets no animation frames
  await waitUntil(page, () => document.visibilityState === 'hidden');
  const started = Date.now();
  await expect(waitForFrames(page, 2, 2000)).rejects.toThrow(
    'The page ran no 2 animation frames within 2000 ms (page hidden; a page that is not in front gets none)',
  );
  // its own deadline, not the 20 s protocol timeout of a promise evaluated in the page
  expect(Date.now() - started).toBeLessThan(10_000);
  await page.bringToFront();
  await waitUntil(page, () => document.visibilityState === 'visible');
  await waitForFrames(page, 2);
  await front.close();
});

// Round 6, R11: the drag helpers end their last wait through `waitForPlaceholder` too; a page that is hidden at that point
// must fail at that wait's own deadline, not at the protocol timeout of a promise evaluated in the page.
test('waitForPlaceholder, with its box already in the list, ends at its own deadline on a page that is not shown, and passes when it is', async () => {
  const [a] = await seedTabs(s, ['A']);
  const { page } = await s.openPage();
  await waitUntil(page, (id) => !!document.querySelector(`[data-tab-id="${id}"]`), a!);
  await page.focus(rowSelector(a!));
  await page.keyboard.press('d'); // the keyboard drag puts the box in the list
  await waitUntil(page, () => !!document.querySelector('.drop-placeholder'));
  const { page: front } = await s.openPage('options.html');
  await front.bringToFront();
  await waitUntil(page, () => document.visibilityState === 'hidden');
  const started = Date.now();
  await expect(waitForPlaceholder(page, 300, 300, 2000)).rejects.toThrow(
    'The page ran no 2 animation frames within 2000 ms (page hidden; a page that is not in front gets none)',
  );
  expect(Date.now() - started).toBeLessThan(10_000);
  await page.bringToFront();
  await waitUntil(page, () => document.visibilityState === 'visible');
  await waitForPlaceholder(page, 300, 300, 2000);
  await page.keyboard.press('Escape');
  await front.close();
});

test('reset leaves one window with one tab after windows were created and tabs moved', async () => {
  const [a, b] = await seedTabs(s, ['A', 'B']);
  const other = await seedWindow(s, 'Other');
  await s.run(
    async (ids, windowId) => {
      await chrome.tabs.move(ids as number[], { windowId, index: -1 });
    },
    [a!, b!],
    other.windowId,
  );
  await s.reset();
  const windows = await s.run(async () => {
    const all = await chrome.windows.getAll({ populate: true });
    return all.map((w) => w.tabs?.length ?? 0);
  });
  expect(windows).toEqual([1]);
});
