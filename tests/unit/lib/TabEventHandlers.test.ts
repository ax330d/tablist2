/**
 * Event orders that can happen in Chrome (docs/agent-lessons.md): events for a tab arrive while its line is still
 * being built, and the first query and `onCreated` can both report the same tab.
 */
import { buildPage, renderList } from '../../helpers/page';
import { deferred, flushPromises } from '../../helpers/deferred';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

const lines = (container: HTMLElement, id: number) => container.querySelectorAll(`[data-tab-id="${id}"]`);
const titleOf = (container: HTMLElement, id: number) =>
  container.querySelector(`[data-tab-id="${id}"] .text-container-title`)?.textContent;

/** A page with tab 1 rendered, and tab 2's line held back until the test releases it. */
async function setup() {
  const page = buildPage({ tabs: [{ id: 1 }] });
  await renderList(page);
  const gate = deferred();
  const original = page.tabManager.createTabLine.bind(page.tabManager);
  let held = false;
  jest.spyOn(page.tabManager, 'createTabLine').mockImplementation(async (tab) => {
    // Only the first call for tab 2 waits: later ones (a full render) must not.
    if (tab.id === 2 && !held) {
      held = true;
      await gate.promise;
    }
    return original(tab);
  });
  const created = page.fake.addTab({ id: 2, title: 'Old title' });
  return { page, gate, created };
}

describe('tab events that arrive while onCreated is still building the line', () => {
  it('N4: an onUpdated during the build is not lost', async () => {
    const { page, gate, created } = await setup();
    const oldTab = { ...created };
    page.fake.state.tabs.set(2, { ...created, title: 'New title' });

    const done = page.fake.emit.tabCreated.emit(oldTab);
    await flushPromises();
    page.fake.emit.tabUpdated.emit(2, { title: 'New title' }, page.fake.state.tabs.get(2)!);
    await flushPromises();
    gate.resolve();
    await Promise.all(done);
    await flushPromises();

    expect(titleOf(page.container, 2)).toBe('New title');
  });

  it('N4b: an onRemoved during the build leaves no line behind', async () => {
    const { page, gate, created } = await setup();
    const done = page.fake.emit.tabCreated.emit(created);
    await flushPromises();
    page.fake.vanish(2);
    page.fake.emit.tabRemoved.emit(2, { windowId: 1, isWindowClosing: false });
    await flushPromises();
    gate.resolve();
    await Promise.all(done);
    await flushPromises();

    expect(lines(page.container, 2)).toHaveLength(0);
    expect(page.tabManager.tabCount).toBe(1);
  });

  it('N4c: a tab that the first render already shows does not get a second line', async () => {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }] });
    await renderList(page);

    await Promise.all(page.fake.emit.tabCreated.emit(page.fake.state.tabs.get(2)!));
    await flushPromises();

    expect(lines(page.container, 2)).toHaveLength(1);
    expect(page.tabManager.tabCount).toBe(2);
  });

  it('N4c: two onCreated for the same tab give one line', async () => {
    const { page, gate, created } = await setup();
    const done = [...page.fake.emit.tabCreated.emit(created), ...page.fake.emit.tabCreated.emit(created)];
    await flushPromises();
    gate.resolve();
    await Promise.all(done);
    await flushPromises();

    expect(lines(page.container, 2)).toHaveLength(1);
  });
});

describe('N4c: a full render shows the tab while onCreated is still building its line', () => {
  it('gives one line', async () => {
    const { page, gate, created } = await setup();
    const done = page.fake.emit.tabCreated.emit(created);
    await flushPromises();
    await renderList(page);
    gate.resolve();
    await Promise.all(done);
    await flushPromises();

    expect(lines(page.container, 2)).toHaveLength(1);
    expect(page.tabManager.tabCount).toBe(2);
  });
});

describe('N5: overlapping renders', () => {
  it('an older render that finishes last does not replace the newer one', async () => {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    const all = await chrome.tabs.query({ currentWindow: true });
    const gate = deferred();
    const original = page.tabManager.createTabLine.bind(page.tabManager);
    let first = true;
    jest.spyOn(page.tabManager, 'createTabLine').mockImplementation(async (tab) => {
      if (first) await gate.promise;
      return original(tab);
    });

    const older = renderList(page, all);
    first = false;
    page.fake.vanish(3);
    await renderList(page, all.slice(0, 2));
    gate.resolve();
    await older;

    expect(page.container.querySelectorAll('.data-container')).toHaveLength(2);
    expect(lines(page.container, 3)).toHaveLength(0);
    expect(page.tabManager.tabCount).toBe(2);
  });

  it('empties the list before it builds the new lines (500 lines built beside 500 old ones are 8 times slower in jsdom)', async () => {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }] });
    await renderList(page);
    expect(page.container.children).toHaveLength(2);

    const pending = renderList(page, await chrome.tabs.query({ currentWindow: true }));
    expect(page.container.children).toHaveLength(0);
    await pending;
    expect(page.container.children).toHaveLength(2);
  });

  it('two renders started together give one line per tab', async () => {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    const tabs = () => chrome.tabs.query({ currentWindow: true });

    const first = renderList(page, await tabs());
    const second = renderList(page, await tabs());
    await Promise.all([first, second]);

    expect(page.container.querySelectorAll('.data-container')).toHaveLength(3);
    expect(page.tabManager.tabCount).toBe(3);
  });
});

/**
 * M4 release review, finding 8: the read that follows a created line (`syncCreatedLine`) must not undo a newer update
 * and must not remove the line of a live tab because a read failed. The row is removed only when both reads succeed
 * and show the tab in another window. The two cases of the reviewer's probe (`createRecovery.probe.test.ts`) are here.
 */
describe('the read after a created line (finding 8)', () => {
  /** Tab 2 is created and its line is in the list; the follow-up reads start. */
  async function createdTab() {
    const page = buildPage({ tabs: [{ id: 1 }] });
    await renderList(page);
    const tab = page.fake.addTab({ id: 2, title: 'Initial' });
    return { page, tab };
  }

  it('keeps a newer title received while the window lookup is pending', async () => {
    const { page, tab } = await createdTab();
    const held = deferred<chrome.windows.Window>();
    const getCurrent = page.fake.windows.getCurrent as jest.Mock;
    getCurrent.mockResolvedValueOnce({ id: 1 }).mockReturnValueOnce(held.promise);

    page.fake.emit.tabCreated.emit(tab);
    await flushPromises();
    expect(titleOf(page.container, 2)).toBe('Initial');
    const changed = { ...tab, title: 'Updated' };
    page.fake.state.tabs.set(2, changed);
    page.fake.emit.tabUpdated.emit(2, { title: 'Updated' }, changed);
    await flushPromises();
    expect(titleOf(page.container, 2)).toBe('Updated');

    held.resolve({ id: 1 } as chrome.windows.Window);
    await flushPromises();
    expect(titleOf(page.container, 2)).toBe('Updated');
  });

  it('keeps a mute indicator that an update showed while the tab read was held (the old answer says unmuted)', async () => {
    const { page, tab } = await createdTab();
    const get = page.fake.tabs.get as jest.Mock;
    const real = get.getMockImplementation()!;
    const gate = deferred<void>();
    get.mockImplementationOnce(async (id: number) => {
      const answer = await real(id); // Chrome answered: not muted
      await gate.promise;
      return answer;
    });
    page.fake.emit.tabCreated.emit(tab);
    await flushPromises();
    const muted = { ...tab, mutedInfo: { muted: true } };
    page.fake.state.tabs.set(2, muted);
    page.fake.emit.tabUpdated.emit(2, { mutedInfo: { muted: true } }, muted);
    await flushPromises();
    const indicator = () => page.container.querySelector<HTMLElement>('[data-tab-id="2"] .text-container-mute')!;
    expect(indicator().style.display).toBe('initial');
    gate.resolve();
    await flushPromises();
    expect(indicator().style.display).toBe('initial');
  });

  it.each([
    ['the tab read', (p: Awaited<ReturnType<typeof createdTab>>['page']) => p.fake.tabs.get as jest.Mock],
    ['the window read', (p: Awaited<ReturnType<typeof createdTab>>['page']) => p.fake.windows.getCurrent as jest.Mock],
  ])('a failed %s leaves the line of a live tab and asks for one render', async (_name, mockOf) => {
    const { page, tab } = await createdTab();
    // The first window read belongs to `onCreated` itself; the follow-up fails.
    if (mockOf(page) === (page.fake.windows.getCurrent as jest.Mock)) {
      (page.fake.windows.getCurrent as jest.Mock).mockResolvedValueOnce({ id: 1 });
    }
    mockOf(page).mockRejectedValueOnce(new Error('one failed read'));
    await Promise.all(page.fake.emit.tabCreated.emit(tab));
    await flushPromises();
    expect(lines(page.container, 2)).toHaveLength(1);
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('removes the line when both reads succeed and show the tab in another window', async () => {
    const { page, tab } = await createdTab();
    const get = page.fake.tabs.get as jest.Mock;
    const real = get.getMockImplementation()!;
    get.mockImplementationOnce(async (id: number) => ({ ...(await real(id)), windowId: 9 }));
    await Promise.all(page.fake.emit.tabCreated.emit(tab));
    await flushPromises();
    expect(lines(page.container, 2)).toHaveLength(0);
    expect(page.debounceRender).not.toHaveBeenCalled();
  });

  it('places the line in its group when the group change came during the build and another update came during the read (re-check N1)', async () => {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }, { id: 3, groupId: 5 }, { id: 4, groupId: 5 }] });
    page.fake.addGroup({ id: 5, title: 'Reading' });
    await renderList(page);
    await flushPromises();

    const build = deferred<void>();
    const original = page.tabManager.createTabLine.bind(page.tabManager);
    jest.spyOn(page.tabManager, 'createTabLine').mockImplementation(async (tab) => {
      if (tab.id === 6) await build.promise;
      return original(tab);
    });
    const created = page.fake.addTab({ id: 6, index: 4, title: 'New' });
    const done = page.fake.emit.tabCreated.emit({ ...created });
    await flushPromises();

    // The tab joins group 5 while its line is built: that event finds no line.
    const grouped = { ...page.fake.state.tabs.get(6)!, groupId: 5 };
    page.fake.state.tabs.set(6, grouped);
    await Promise.all(page.fake.emit.tabUpdated.emit(6, { groupId: 5 }, { ...grouped }));
    await flushPromises();

    const get = page.fake.tabs.get as jest.Mock;
    const real = get.getMockImplementation()!;
    const gate = deferred<void>();
    get.mockImplementationOnce(async (id: number) => {
      const answer = await real(id);
      await gate.promise;
      return answer;
    });
    build.resolve();
    await flushPromises();
    expect(lines(page.container, 6)).toHaveLength(1);

    // A title update (a loading page sends many) arrives while the follow-up read is held.
    const titled = { ...grouped, title: 'Loaded' };
    page.fake.state.tabs.set(6, titled);
    await Promise.all(page.fake.emit.tabUpdated.emit(6, { title: 'Loaded' }, { ...titled }));
    await flushPromises();
    gate.resolve();
    await Promise.all(done);
    await flushPromises();

    const line = page.container.querySelector<HTMLElement>('[data-tab-id="6"]')!;
    expect(titleOf(page.container, 6)).toBe('Loaded');
    expect(line.closest('.tab-group-container')?.getAttribute('data-group-id')).toBe('5');
    expect(page.debounceRender).not.toHaveBeenCalled();
  });

  it('places the line by the newer event, not by the read, when the group change arrives during the read (re-check N7)', async () => {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2, groupId: 7 }] });
    page.fake.addGroup({ id: 7, title: 'Seven' });
    await renderList(page);
    await flushPromises();

    const get = page.fake.tabs.get as jest.Mock;
    const real = get.getMockImplementation()!;
    const gate = deferred<void>();
    get.mockImplementationOnce(async (id: number) => {
      const answer = await real(id); // Chrome answered before the group change: no group
      await gate.promise;
      return answer;
    });
    const created = page.fake.addTab({ id: 6, index: 2, title: 'New' });
    const done = page.fake.emit.tabCreated.emit({ ...created });
    await flushPromises();
    expect(lines(page.container, 6)).toHaveLength(1);

    // The tab joins group 7 while the follow-up read is held; its event finds the line and places it.
    const grouped = { ...page.fake.state.tabs.get(6)!, groupId: 7 };
    page.fake.state.tabs.set(6, grouped);
    await Promise.all(page.fake.emit.tabUpdated.emit(6, { groupId: 7 }, { ...grouped }));
    await flushPromises();
    gate.resolve();
    await Promise.all(done);
    await flushPromises();

    expect(lines(page.container, 6)).toHaveLength(1);
    const line = page.container.querySelector<HTMLElement>('[data-tab-id="6"]')!;
    expect(line.closest('.tab-group-container')?.getAttribute('data-group-id')).toBe('7');
  });
});

describe('a keyboard drag whose line an update hid (round 11 check, finding 19)', () => {
  it('onUpdated asks the drag manager to end it after the line is updated', async () => {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }] });
    await renderList(page);
    const update = jest.spyOn(page.tabManager, 'updateTabContent');
    const cancel = jest.spyOn(page.dragDropManager, 'cancelIfOriginGone');

    await Promise.all(page.fake.emit.tabUpdated.emit(2, { title: 'New' }, page.fake.state.tabs.get(2)!));

    await flushPromises();

    expect(update).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel.mock.invocationCallOrder[0]).toBeGreaterThan(update.mock.invocationCallOrder[0]!);
  });
});
