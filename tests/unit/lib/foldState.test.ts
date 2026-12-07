/**
 * Fold state in `chrome.storage.session['groupStates']` (docs/design.md §3.3) when several new tab pages are open
 * (M3 review findings 6 and 19): a fold writes only its own group's entry into what is stored, painting writes
 * nothing, other pages follow `storage.onChanged`, and the stored map is read strictly.
 * The second page is played by writing to storage directly, as another page would.
 */
import { buildPage } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';
import { WINDOW_ID } from '../../helpers/fakeChrome';
import { DEFAULT_OPTIONS } from '../../../src/js/lib/constants';
import { GroupManager, parseGroupStates } from '../../../src/js/lib/GroupManager';
import { logError } from '../../../src/js/lib/logging';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

afterEach(() => jest.clearAllMocks());

const stored = async () => (await chrome.storage.session.get('groupStates'))['groupStates'];
const group = (id: number) => ({ id, windowId: WINDOW_ID, collapsed: false }) as chrome.tabGroups.TabGroup;

/** Tabs in groups 5 and 6, rendered; `groupStates` is what this page knew at load. */
async function setup(known: Record<number, boolean> = {}, options = {}) {
  const page = buildPage({
    options,
    tabs: [
      { id: 1, groupId: 5 },
      { id: 2, groupId: 6 },
    ],
    groupStates: known,
  });
  page.fake.addGroup({ id: 5 });
  page.fake.addGroup({ id: 6 });
  await chrome.storage.session.clear();
  await page.tabManager.renderTabs(await chrome.tabs.query({ currentWindow: true }), page.groupManager);
  await flushPromises();
  const container = (id: number) => page.container.querySelector<HTMLElement>(`[data-group-id="${id}"]`)!;
  const click = async (id: number) => {
    container(id).querySelector<HTMLElement>('.tab-group-header')!.click();
    await flushPromises();
  };
  return { ...page, group: container, click };
}

describe('a fold writes only its own entry (finding 6)', () => {
  it('keeps what another page stored meanwhile', async () => {
    const page = await setup({ 5: false });
    await chrome.storage.session.set({ groupStates: { 6: true, 9: true } }); // another page's folds
    await page.click(5);
    expect(await stored()).toEqual({ 5: true, 6: true, 9: true });
  });

  it.each([
    ['a folded group', { 5: true }],
    ['an unfolded group', { 5: false }],
    ['a group nobody has folded', {}],
  ] as Array<[string, Record<number, boolean>]>)('painting the page writes nothing: %s', async (_name, known) => {
    const page = buildPage({ tabs: [{ id: 1, groupId: 5 }], groupStates: known });
    page.fake.addGroup({ id: 5 });
    await chrome.storage.session.clear();
    (chrome.storage.session.set as jest.Mock).mockClear();
    await page.tabManager.renderTabs(await chrome.tabs.query({ currentWindow: true }), page.groupManager);
    await flushPromises();
    expect(page.container.querySelector('.tab-group-container')!.classList.contains('collapsed')).toBe(
      known[5] === true,
    );
    expect(chrome.storage.session.set).not.toHaveBeenCalled();
  });

  it('quick folds are written one after the other, none lost', async () => {
    const page = await setup();
    page.group(5).querySelector<HTMLElement>('.tab-group-header')!.click();
    page.group(6).querySelector<HTMLElement>('.tab-group-header')!.click();
    await flushPromises();
    expect(await stored()).toEqual({ 5: true, 6: true });
  });

  it('writes nothing when the stored map cannot be read, and says so', async () => {
    const page = await setup();
    (chrome.storage.session.get as jest.Mock).mockRejectedValueOnce(new Error('quota'));
    (chrome.storage.session.set as jest.Mock).mockClear();
    await page.click(5);
    expect(chrome.storage.session.set).not.toHaveBeenCalled();
    expect(logError).toHaveBeenCalledWith('GroupManager', expect.any(String), expect.any(Error));
  });

  it('a removed group takes only its own entry out', async () => {
    const page = await setup({ 5: true, 6: false });
    await chrome.storage.session.set({ groupStates: { 5: true, 6: false, 9: true } });
    await Promise.all(page.fake.emit.groupRemoved.emit(group(5)));
    await flushPromises();
    expect(await stored()).toEqual({ 6: false, 9: true });
  });

  it('a removed group that was never stored writes nothing', async () => {
    const page = await setup();
    (chrome.storage.session.set as jest.Mock).mockClear();
    await Promise.all(page.fake.emit.groupRemoved.emit(group(77)));
    await flushPromises();
    expect(chrome.storage.session.set).not.toHaveBeenCalled();
  });
});

describe('other pages follow a stored change', () => {
  const changed = (page: Awaited<ReturnType<typeof setup>>, newValue: unknown) =>
    page.fake.emit.storageChanged.emit({ groupStates: { newValue } } as never, 'session');

  it('folds and unfolds the group it names, and leaves the others', async () => {
    const page = await setup({ 5: false, 6: true });
    changed(page, { 5: true, 6: true });
    expect(page.group(5).classList.contains('collapsed')).toBe(true);
    changed(page, { 5: false, 6: true });
    expect(page.group(5).classList.contains('collapsed')).toBe(false);
    expect(page.groupManager.groupStates).toEqual({ 5: false, 6: true });
  });

  it('writes nothing back', async () => {
    const page = await setup({ 5: false });
    (chrome.storage.session.set as jest.Mock).mockClear();
    changed(page, { 5: true });
    await flushPromises();
    expect(chrome.storage.session.set).not.toHaveBeenCalled();
  });

  it('is ignored with sync_group_folding (Chrome is the truth), and for other areas and garbage', async () => {
    const synced = await setup({ 5: false }, { sync_group_folding: true });
    changed(synced, { 5: true });
    expect(synced.group(5).classList.contains('collapsed')).toBe(false);

    const page = await setup({ 5: false });
    page.fake.emit.storageChanged.emit({ groupStates: { newValue: { 5: true } } } as never, 'local');
    changed(page, 'nonsense');
    changed(page, { '07': true });
    expect(page.group(5).classList.contains('collapsed')).toBe(false);
  });

  it('remembers a state for a group it has no container for yet', async () => {
    const page = await setup();
    changed(page, { 42: true });
    expect(page.groupManager.groupStates[42]).toBe(true);
  });
});

describe('the echo of Chrome folding a group is tracked per group (finding 11)', () => {
  const fold = async (page: Awaited<ReturnType<typeof setup>>, id: number, collapsed: boolean) => {
    await Promise.all(page.fake.emit.groupUpdated.emit({ ...group(id), collapsed }));
    await flushPromises();
  };

  it('a rejected fold of group 5 does not swallow a later, foreign change of group 6 or of group 5', async () => {
    const page = await setup({}, { sync_group_folding: true });
    (page.fake.tabGroups.update as jest.Mock).mockRejectedValueOnce(new Error('No group with id: 5.'));
    await page.click(5);
    expect(page.group(5).classList.contains('collapsed')).toBe(true);

    await fold(page, 6, true);
    expect(page.group(6).classList.contains('collapsed')).toBe(true);
    await fold(page, 5, false); // someone unfolds group 5 in Chrome: not our echo, applied
    expect(page.group(5).classList.contains('collapsed')).toBe(false);
  });

  it('the echo is used up once; a later foreign change to the same value is applied', async () => {
    const page = await setup({}, { sync_group_folding: true });
    await page.click(5);
    await fold(page, 5, true); // our own echo
    expect(page.group(5).classList.contains('collapsed')).toBe(true);
    await fold(page, 5, false); // foreign
    expect(page.group(5).classList.contains('collapsed')).toBe(false);
    await fold(page, 5, true); // foreign, same value as our earlier fold
    expect(page.group(5).classList.contains('collapsed')).toBe(true);
  });

  it('a rejected fold leaves no echo behind: the same change made by someone else is applied and saved', async () => {
    const page = await setup({}, { sync_group_folding: true });
    (page.fake.tabGroups.update as jest.Mock).mockRejectedValueOnce(new Error('No group with id: 5.'));
    await page.click(5);
    (chrome.storage.session.set as jest.Mock).mockClear();
    await fold(page, 5, true);
    expect(chrome.storage.session.set).toHaveBeenCalledTimes(1);
  });

  it('a change to the other value arriving before our own echo is applied', async () => {
    const page = await setup({}, { sync_group_folding: true });
    await page.click(5); // we collapse; Chrome has not reported it yet
    await fold(page, 5, false); // someone else unfolds first
    expect(page.group(5).classList.contains('collapsed')).toBe(false);
  });

  it('a folded group of another id is not an echo', async () => {
    const page = await setup({}, { sync_group_folding: true });
    await page.click(5);
    await fold(page, 6, true);
    expect(page.group(6).classList.contains('collapsed')).toBe(true);
  });
});

describe('parseGroupStates accepts only canonical, safe integer ids (finding 19)', () => {
  const MAX = Number.MAX_SAFE_INTEGER;
  it.each([
    ['canonical ids', { 0: true, 7: false, 12: true }, { 0: true, 7: false, 12: true }],
    ['a leading zero', { '07': true }, {}],
    ['a plus sign', { '+7': true }, {}],
    ['an exponent', { '1e3': true }, {}],
    ['a decimal', { '1.5': true }, {}],
    ['a negative id', { '-1': true }, {}],
    ['surrounding blanks', { ' 7': true, '7 ': true }, {}],
    ['an empty key', { '': true }, {}],
    ['a hex number', { '0x10': true }, {}],
    ['the largest safe integer', { [String(MAX)]: true }, { [MAX]: true }],
    ['an unsafe integer', { [String(MAX + 2)]: true }, {}],
    ['a value that is not a boolean', { 5: 'true', 6: 1, 7: null }, {}],
    ['an array', [true], {}],
    ['null', null, {}],
    ['a string', 'x', {}],
  ])('%s', (_name, raw, expected) => {
    expect(parseGroupStates(raw)).toEqual(expected);
  });
});

describe('two pages fold at the same time (M3 re-check item 3, D1)', () => {
  /** Two pages' managers on one storage; a read answers a few ticks after it started, so two reads overlap. */
  function twoPages() {
    const real = (chrome.storage.session.get as jest.Mock).getMockImplementation()!;
    (chrome.storage.session.get as jest.Mock).mockImplementation(async (...args: unknown[]) => {
      const value = await real(...args);
      await flushPromises(5);
      return value;
    });
    const a = new GroupManager(document.createElement('div'), {}, DEFAULT_OPTIONS);
    const b = new GroupManager(document.createElement('div'), {}, DEFAULT_OPTIONS);
    return { a, b, restore: () => (chrome.storage.session.get as jest.Mock).mockImplementation(real) };
  }

  it('both folds survive', async () => {
    await chrome.storage.session.clear();
    const { a, b, restore } = twoPages();
    a.persistFold(5, true);
    b.persistFold(6, true);
    await flushPromises(100);
    restore();
    expect(await stored()).toEqual({ 5: true, 6: true });
  });

  it('a fold and the removal of another closed group survive each other', async () => {
    await chrome.storage.session.set({ groupStates: { 7: true } });
    const { a, b, restore } = twoPages();
    a.persistFold(5, true);
    b.persistFold(7, null);
    await flushPromises(100);
    restore();
    expect(await stored()).toEqual({ 5: true });
  });

  it('the folds of one page are written in the order they were made', async () => {
    await chrome.storage.session.clear();
    const { a, restore } = twoPages();
    a.persistFold(5, true);
    a.persistFold(5, false);
    a.persistFold(5, true);
    await flushPromises(200);
    restore();
    expect(await stored()).toEqual({ 5: true });
  });

  it('a failed read writes nothing, and does not stop the other page from writing', async () => {
    await chrome.storage.session.set({ groupStates: { 9: true } });
    const { a, b, restore } = twoPages();
    const set = chrome.storage.session.set as jest.Mock;
    set.mockClear();
    (chrome.storage.session.get as jest.Mock).mockRejectedValueOnce(new Error('session storage is gone'));
    a.persistFold(5, true); // its read fails
    b.persistFold(6, true);
    await flushPromises(200);
    restore();
    expect(set).toHaveBeenCalledTimes(1);
    expect(await stored()).toEqual({ 6: true, 9: true });
    expect(logError).toHaveBeenCalledWith('GroupManager', expect.stringContaining('5'), expect.any(Error));
  });

  it('writes nothing, and says so, when the lock cannot be had', async () => {
    await chrome.storage.session.set({ groupStates: { 9: true } });
    const { a, restore } = twoPages();
    const set = chrome.storage.session.set as jest.Mock;
    set.mockClear();
    jest.spyOn(navigator.locks, 'request').mockRejectedValueOnce(new Error('locks are not available'));
    a.persistFold(5, true);
    await flushPromises(100);
    restore();
    expect(set).not.toHaveBeenCalled();
    expect(logError).toHaveBeenCalledWith('GroupManager', expect.stringContaining('lock'), expect.any(Error));
  });
});
