/**
 * Stale answers (M4 release review, findings 1, 2, 3, 5, 7 and 8): the page acts or draws from an answer that Chrome
 * gave before the world changed. Each test holds one Chrome call (`hold.ts`), changes the world meanwhile, releases it,
 * and reads the outcome from Chrome. Chrome has no "act only if still here" call, so the safe outcomes are checked at
 * the last moment the page can see (docs/design.md §5).
 */
import { type Session, startSession } from './helpers/session';
import { seedGroup, seedTabs, seedWindow } from './helpers/seed';
import { barrierByClosing, rowSelector, tabState } from './helpers/tabs';
import { holdNextCall, releaseHold, waitHeld } from './helpers/hold';
import { waitForElement, waitUntil } from './helpers/wait';

let s: Session;
beforeAll(async () => {
  s = await startSession();
});
afterAll(async () => {
  await s?.close();
});
beforeEach(() => s.reset());

/** Two inactive, discarded new tab pages; `keep_one_tablist` is turned on. */
async function twoNewTabs(): Promise<number[]> {
  const ids = await s.run(async () => {
    const created: number[] = [];
    for (let i = 0; i < 2; i++)
      created.push((await chrome.tabs.create({ url: 'chrome://newtab/', active: false })).id!);
    return created;
  });
  for (const id of ids) {
    await waitUntil(s.driver, async (id) => (await chrome.tabs.get(id)).status === 'complete', id);
    await s.run(async (id) => {
      await chrome.tabs.discard(id);
    }, id);
  }
  await s.run(async () => {
    await chrome.storage.sync.set({ keep_one_tablist: true });
  });
  return ids;
}

/** A seeded canary row that is closed last: when it is gone, every earlier action of the page has reached Chrome. */
async function barrier(page: import('puppeteer').Page): Promise<void> {
  const [canary] = await seedTabs(s, ['canary']);
  await waitForElement(page, rowSelector(canary!));
  await barrierByClosing(s, page, canary!);
}

test('finding 1: x does not close a tab that moved to another window while the final window lookup was pending', async () => {
  const [target] = await seedTabs(s, ['target']);
  const other = await seedWindow(s, 'other');
  const { page } = await s.openPage();
  await page.focus(rowSelector(target!));
  await page.keyboard.press('x');
  await waitForElement(page, rowSelector(target!) + '.disintegrate');
  await holdNextCall(page, 'windows.getCurrent', 'before');
  await waitHeld(page);
  await s.run(
    async (id, windowId) => {
      await chrome.tabs.move(id, { windowId, index: -1 });
    },
    target!,
    other.windowId,
  );
  await waitUntil(page, (id) => !document.querySelector(`[data-tab-id="${id}"]`), target);
  await releaseHold(page);
  await barrier(page);
  expect(await tabState(s, target!)).toMatchObject({ windowId: other.windowId });
});

test('finding 1: x does not close a tab that moved after Chrome answered the tab read', async () => {
  const [target] = await seedTabs(s, ['target']);
  const other = await seedWindow(s, 'other');
  const { page } = await s.openPage();
  await page.focus(rowSelector(target!));
  await page.keyboard.press('x');
  await waitForElement(page, rowSelector(target!) + '.disintegrate');
  await holdNextCall(page, 'tabs.get', 'after');
  await waitHeld(page);
  await s.run(
    async (id, windowId) => {
      await chrome.tabs.move(id, { windowId, index: -1 });
    },
    target!,
    other.windowId,
  );
  await waitUntil(page, (id) => !document.querySelector(`[data-tab-id="${id}"]`), target);
  await releaseHold(page);
  await barrier(page);
  expect(await tabState(s, target!)).toMatchObject({ windowId: other.windowId });
});

test('finding 2: keep one does not close a new tab that navigated away while the tab query was held', async () => {
  const ids = await twoNewTabs();
  const { page } = await s.openPage('newtab.html', { path: 'tabs.query', mode: 'after' });
  await waitHeld(page);
  const target = ids[0]!;
  const url = s.extensionUrl('options.html');
  await s.run(
    async (id, url) => {
      await chrome.tabs.update(id, { url });
    },
    target,
    url,
  );
  await waitUntil(s.driver, async (id, url) => (await chrome.tabs.get(id)).url === url, target, url);
  await releaseHold(page);
  await waitForElement(page, '.data-container');
  await barrier(page);
  expect(await tabState(s, target)).not.toBeNull();
});

test('finding 3: turning keep one off while the new tab page starts closes nothing', async () => {
  const ids = await twoNewTabs();
  const { page } = await s.openPage('newtab.html', { path: 'storage.session.get', mode: 'after' });
  await waitHeld(page);
  // An independent listener in the starting document proves that the change was delivered before the page is released.
  await page.evaluate(() => {
    chrome.storage.onChanged.addListener((changes) => {
      if (changes['keep_one_tablist']?.newValue === false) (window as unknown as { __off: boolean }).__off = true;
    });
  });
  await s.run(async () => {
    await chrome.storage.sync.set({ keep_one_tablist: false });
  });
  await waitUntil(page, () => (window as unknown as { __off?: boolean }).__off === true);
  await releaseHold(page);
  await waitForElement(page, '.data-container');
  await barrier(page);
  expect(await tabState(s, ids[0]!)).not.toBeNull();
});

test('finding 3: a setting changed while the session read is pending is used by the first render', async () => {
  const { page } = await s.openPage('newtab.html', { path: 'storage.session.get', mode: 'after' });
  await waitHeld(page);
  await s.run(async () => {
    await chrome.storage.sync.set({ title_font_size: 1.75 });
  });
  await page.evaluate(() => chrome.storage.sync.get('title_font_size').then(() => undefined));
  await releaseHold(page);
  await waitForElement(page, '.data-container');
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue('--dynamic-font-size-title'))).toBe(
    '1.75rem',
  );
});

test('finding 5: a tab selected, then moved to another window while the dialog was open, is not moved again', async () => {
  const [target] = await seedTabs(s, ['target']);
  const other = await seedWindow(s, 'other');
  const { page } = await s.openPage();
  await page.focus(rowSelector(target!));
  await page.keyboard.press('s');
  await page.keyboard.press('Enter');
  await page.keyboard.press('s');
  await waitForElement(page, '#action-dialog[open]');
  await s.run(
    async (id, windowId) => {
      await chrome.tabs.move(id, { windowId, index: -1 });
    },
    target!,
    other.windowId,
  );
  await waitUntil(page, (id) => !document.querySelector(`[data-tab-id="${id}"]`), target);
  await page.click('#action-dialog button[value="new-window"]');
  await barrier(page);
  expect(await tabState(s, target!)).toMatchObject({ windowId: other.windowId });
  // No empty window was left behind by the choice (the driver's, the other one).
  expect(await s.run(async () => (await chrome.windows.getAll()).length)).toBe(2);
});

test('finding 7: a fold saved by another page while the first page reads its fold state is shown', async () => {
  const [a] = await seedTabs(s, ['A']);
  const group = await seedGroup(s, [a!], 'Group');
  const selector = `[data-group-id="${group}"]`;
  const { page: old } = await s.openPage();
  await waitForElement(old, `${selector} .data-container`);
  await s.run(async (id) => chrome.storage.session.set({ groupStates: { [id]: false } }), group);
  const { page } = await s.openPage('newtab.html', { path: 'storage.session.get', mode: 'after' });
  await waitHeld(page);
  await old.$eval(`${selector} .tab-group-header`, (el) => (el as HTMLElement).click());
  await waitForElement(old, `${selector}.collapsed`);
  await waitUntil(
    s.driver,
    async (id) =>
      ((await chrome.storage.session.get('groupStates'))['groupStates'] as Record<number, boolean>)[id] === true,
    group,
  );
  // The page's own read answers with the fold state as it was before: `false`.
  await releaseHold(page);
  await waitForElement(page, `${selector} .data-container`);
  expect(await page.$eval(selector, (el) => el.classList.contains('collapsed'))).toBe(true);
});

test('finding 8: a mute shown by an update is not undone by the read that follows the created line', async () => {
  const { page } = await s.openPage();
  await holdNextCall(page, 'tabs.get', 'after');
  const [target] = await seedTabs(s, ['target']);
  await waitHeld(page);
  await waitForElement(page, rowSelector(target!));
  await s.run(async (id) => {
    await chrome.tabs.update(id, { muted: true });
  }, target!);
  await waitUntil(
    page,
    (id) =>
      document.querySelector<HTMLElement>(`[data-tab-id="${id}"] .text-container-mute`)?.style.display === 'initial',
    target,
  );
  await releaseHold(page);
  await barrier(page);
  expect(await tabState(s, target!)).toMatchObject({ muted: true });
  expect(
    await page.$eval(`${rowSelector(target!)} .text-container-mute`, (e) => (e as HTMLElement).style.display),
  ).toBe('initial');
});

test('finding 8 (re-check N1): a tab grouped while its line is built, then updated during the follow-up read, ends in its group', async () => {
  const [a] = await seedTabs(s, ['A']);
  const group = await seedGroup(s, [a!], 'G');
  const { page } = await s.openPage();
  await waitForElement(page, `[data-group-id="${group}"] ${rowSelector(a!)}`);
  const index = await s.run(async (id) => (await chrome.tabs.get(id)).index, a!);

  // Two holds, each in its own gate: the follow-up `tabs.get` (after Chrome answered) is installed first and kept
  // aside, then the build's `tabs.query` (before Chrome is asked) takes the `__gate` slot that `releaseHold` opens.
  await holdNextCall(page, 'tabs.get', 'after');
  await page.evaluate(() => {
    (window as any).__getGate = (window as any).__gate;
    (window as any).__groupSeen = false;
    chrome.tabs.onUpdated.addListener((_id, info) => {
      if (typeof info.groupId === 'number') (window as any).__groupSeen = true;
    });
  });
  await holdNextCall(page, 'tabs.query', 'before');

  const created = await s.run(
    async (index) => (await chrome.tabs.create({ url: 'about:blank', index, active: false })).id!,
    index + 1,
  );
  await waitHeld(page);
  await s.run(async (id, groupId) => void (await chrome.tabs.group({ tabIds: [id], groupId })), created, group);
  await waitUntil(page, () => (window as any).__groupSeen === true);
  // The page's own `onUpdated` handler was called before this listener; its window lookup is answered before ours.
  await page.evaluate(() => chrome.windows.getCurrent().then(() => undefined));
  await releaseHold(page);
  await waitUntil(page, () => (window as any).__getGate.reached === true);
  await waitForElement(page, rowSelector(created));
  await s.run(async (id) => void (await chrome.tabs.update(id, { muted: true })), created);
  await waitUntil(
    page,
    (id) =>
      document.querySelector<HTMLElement>(`[data-tab-id="${id}"] .text-container-mute`)?.style.display === 'initial',
    created,
  );
  await page.evaluate(() => (window as any).__getGate.release());
  await barrier(page);
  expect(
    await page.$eval(rowSelector(created), (row) => row.closest('.tab-group-container')?.getAttribute('data-group-id')),
  ).toBe(String(group));
});
