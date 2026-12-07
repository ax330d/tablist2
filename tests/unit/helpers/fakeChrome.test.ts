/**
 * Checks the Chrome fake against the documented behaviour it stands for (see the header of
 * tests/helpers/fakeChrome.ts for the links). If the fake drifts, tests of the real code stop meaning anything.
 */
import { installFakeChrome } from '../../helpers/fakeChrome';

const ids = (tabs: chrome.tabs.Tab[]) => tabs.map((t) => t.id);
const order = (fake: ReturnType<typeof installFakeChrome>, windowId: number) =>
  [...fake.state.tabs.values()]
    .filter((t) => t.windowId === windowId)
    .sort((a, b) => a.index - b.index)
    .map((t) => [t.id, t.index]);

describe('fake chrome.tabs.query', () => {
  const twoWindows = () =>
    installFakeChrome([
      { id: 1, windowId: 1, index: 0 },
      { id: 2, windowId: 2, index: 0 },
      { id: 3, windowId: 1, index: 1 },
    ]);

  it.each([
    ['currentWindow: true', { currentWindow: true }, [1, 3]],
    ['currentWindow: false', { currentWindow: false }, [2]],
    ['windowId: 2', { windowId: 2 }, [2]],
    ['no filter (ordered by window, then index)', {}, [1, 3, 2]],
  ])('filters by %s', async (_name, query, expected) => {
    twoWindows();
    expect(ids(await chrome.tabs.query(query))).toEqual(expected);
  });

  it('follows the current window when it changes', async () => {
    const fake = twoWindows();
    fake.state.currentWindowId = 2;
    expect(ids(await chrome.tabs.query({ currentWindow: true }))).toEqual([2]);
    expect((await chrome.windows.getCurrent()).id).toBe(2);
  });
});

describe('fake chrome.tabs.move', () => {
  const four = () =>
    installFakeChrome([
      { id: 1, index: 0 },
      { id: 2, index: 1 },
      { id: 3, index: 2 },
      { id: 4, index: 3 },
    ]);

  it.each([
    ['forward', 1, 2, [2, 3, 1, 4]],
    ['backward', 4, 0, [4, 1, 2, 3]],
    ['to the end with -1', 1, -1, [2, 3, 4, 1]],
    ['past the end', 1, 99, [2, 3, 4, 1]],
  ])('moves a tab %s and shifts its neighbours', async (_name, id, index, expected) => {
    const fake = four();
    await chrome.tabs.move(id, { index });
    expect(order(fake, 1)).toEqual(expected.map((tabId, i) => [tabId, i]));
  });

  it('moves several tabs as a block', async () => {
    const fake = four();
    await chrome.tabs.move([1, 2], { index: -1 });
    expect(order(fake, 1)).toEqual([
      [3, 0],
      [4, 1],
      [1, 2],
      [2, 3],
    ]);
  });

  it('moves a tab to another window, reindexes both windows and drops its group', async () => {
    const fake = installFakeChrome([
      { id: 1, index: 0, groupId: 7 },
      { id: 2, index: 1, groupId: 7 },
      { id: 3, index: 2 },
      { id: 4, windowId: 2, index: 0 },
    ]);
    fake.addGroup({ id: 7 });
    const moved = await chrome.tabs.move(1, { windowId: 2, index: -1 });
    expect(moved).toMatchObject({ id: 1, windowId: 2, index: 1, groupId: -1 });
    expect(order(fake, 1)).toEqual([
      [2, 0],
      [3, 1],
    ]);
    expect(order(fake, 2)).toEqual([
      [4, 0],
      [1, 1],
    ]);
    expect(fake.state.groups.has(7)).toBe(true); // tab 2 is still in it
  });

  it('removes a group when its last tab leaves, and on close', async () => {
    const fake = installFakeChrome([
      { id: 1, index: 0, groupId: 7 },
      { id: 2, index: 1, groupId: 8 },
    ]);
    fake.addGroup({ id: 7 });
    fake.addGroup({ id: 8 });
    await chrome.tabs.ungroup(1);
    await chrome.tabs.remove(2);
    expect([...fake.state.groups.keys()]).toEqual([]);
    expect(order(fake, 1)).toEqual([[1, 0]]);
  });

  it('rejects a missing tab with the message verified in Chrome 158', async () => {
    four();
    await expect(chrome.tabs.move(99, { index: 0 })).rejects.toThrow('No tab with id: 99.');
  });
});

describe('fake chrome.tabs.remove', () => {
  it('renumbers the later tabs of its window only', async () => {
    const fake = installFakeChrome([
      { id: 1, index: 0 },
      { id: 2, index: 1 },
      { id: 3, index: 2 },
      { id: 4, index: 3 },
      { id: 5, windowId: 2, index: 0 },
      { id: 6, windowId: 2, index: 1 },
    ]);
    await chrome.tabs.remove(2);
    expect(order(fake, 1)).toEqual([
      [1, 0],
      [3, 1],
      [4, 2],
    ]);
    expect(order(fake, 2)).toEqual([
      [5, 0],
      [6, 1],
    ]);
  });
});

describe('fake chrome.tabGroups.move', () => {
  it('moves the group block to the index and reindexes', async () => {
    const fake = installFakeChrome([
      { id: 1, index: 0 },
      { id: 2, index: 1, groupId: 7 },
      { id: 3, index: 2, groupId: 7 },
      { id: 4, index: 3 },
    ]);
    fake.addGroup({ id: 7 });
    await chrome.tabGroups.move(7, { index: -1 });
    expect(order(fake, 1)).toEqual([
      [1, 0],
      [4, 1],
      [2, 2],
      [3, 3],
    ]);
    await expect(chrome.tabGroups.move(99, { index: 0 })).rejects.toThrow('No group with id: 99.');
  });
});

describe('fake results are snapshots', () => {
  it('does not change a result later', async () => {
    const fake = installFakeChrome([{ id: 1, index: 0 }]);
    const before = await chrome.tabs.get(1);
    const queried = await chrome.tabs.query({});
    await chrome.tabs.update(1, { pinned: true });
    await chrome.tabs.move(1, { index: 5 });
    expect(before.pinned).toBe(false);
    expect(queried[0]?.pinned).toBe(false);
    before.title = 'changed by the caller';
    expect(fake.state.tabs.get(1)?.title).toBe('Tab 1');
  });
});

describe('fake chrome.tabs.update with active', () => {
  it('leaves one active tab in the window: the others of that window are deactivated, other windows are not', async () => {
    installFakeChrome([
      { id: 1, windowId: 1, index: 0, active: true },
      { id: 2, windowId: 1, index: 1 },
      { id: 3, windowId: 2, index: 0, active: true },
    ]);
    await chrome.tabs.update(2, { active: true });
    expect(ids(await chrome.tabs.query({ windowId: 1, active: true }))).toEqual([2]);
    expect(ids(await chrome.tabs.query({ windowId: 2, active: true }))).toEqual([3]);
  });
});
