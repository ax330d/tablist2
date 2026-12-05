/**
 * Event orders that can happen in Chrome (docs/agent-lessons.md): events for a tab arrive while its line is still
 * being built, and the first query and `onCreated` can both report the same tab.
 */
import { buildPage } from '../../helpers/page';
import { deferred, flushPromises } from '../../helpers/deferred';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

const lines = (container: HTMLElement, id: number) => container.querySelectorAll(`[data-tab-id="${id}"]`);
const titleOf = (container: HTMLElement, id: number) =>
  container.querySelector(`[data-tab-id="${id}"] .text-container-title`)?.textContent;

/** A page with tab 1 rendered, and tab 2's line held back until the test releases it. */
async function setup() {
  const page = buildPage({ tabs: [{ id: 1 }] });
  await page.tabManager.renderTabs(await chrome.tabs.query({ currentWindow: true }), page.groupManager);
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
    await page.tabManager.renderTabs(await chrome.tabs.query({ currentWindow: true }), page.groupManager);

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
    await page.tabManager.renderTabs(await chrome.tabs.query({ currentWindow: true }), page.groupManager);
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

    const older = page.tabManager.renderTabs(all, page.groupManager);
    first = false;
    page.fake.vanish(3);
    await page.tabManager.renderTabs(all.slice(0, 2), page.groupManager);
    gate.resolve();
    await older;

    expect(page.container.querySelectorAll('.data-container')).toHaveLength(2);
    expect(lines(page.container, 3)).toHaveLength(0);
    expect(page.tabManager.tabCount).toBe(2);
  });

  it('empties the list before it builds the new lines (500 lines built beside 500 old ones are 8 times slower in jsdom)', async () => {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }] });
    await page.tabManager.renderTabs(await chrome.tabs.query({ currentWindow: true }), page.groupManager);
    expect(page.container.children).toHaveLength(2);

    const pending = page.tabManager.renderTabs(await chrome.tabs.query({ currentWindow: true }), page.groupManager);
    expect(page.container.children).toHaveLength(0);
    await pending;
    expect(page.container.children).toHaveLength(2);
  });

  it('two renders started together give one line per tab', async () => {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    const tabs = () => chrome.tabs.query({ currentWindow: true });

    const first = page.tabManager.renderTabs(await tabs(), page.groupManager);
    const second = page.tabManager.renderTabs(await tabs(), page.groupManager);
    await Promise.all([first, second]);

    expect(page.container.querySelectorAll('.data-container')).toHaveLength(3);
    expect(page.tabManager.tabCount).toBe(3);
  });
});
