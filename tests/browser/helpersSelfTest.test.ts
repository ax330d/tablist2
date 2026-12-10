/**
 * The test helpers themselves (M4 release review, findings 13 and 20): "gone" is proved by a successful enumeration,
 * a failing driver read is an error and not "gone", `recordCalls` sees a call that a canary cannot, and `reset`
 * leaves one window with one tab even after a test created and moved windows and tabs.
 */
import { type Session, startSession } from './helpers/session';
import { seedTabs, seedWindow } from './helpers/seed';
import { holdNextCall, releaseHold, waitHeld } from './helpers/hold';
import { barrierByClosing, recordCalls, rowSelector, tabState, waitForTab } from './helpers/tabs';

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
