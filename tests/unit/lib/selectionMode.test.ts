/**
 * Mouse selection mode (Shift held) and keyboard selection mode (`s`): how they end, including when the Shift
 * key-up never reaches this page because the user switched tabs (Ctrl+Shift+Tab, Cmd+Shift+[ ]).
 */
import { DialogManager } from '../../../src/js/lib/DialogManager';
import { buildPage } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

/** The part of DialogManager that the tests reach into. */
interface Internals {
  prompts: { showActionDialog: (...args: unknown[]) => Promise<string | null> };
  listeners: AbortController | null;
}

const managers: DialogManager[] = [];
afterEach(() => {
  // Each test builds its own page; its document listeners must not answer the next test's events.
  managers.splice(0).forEach((m) => (m as unknown as Internals).listeners?.abort());
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});

async function setup() {
  const page = buildPage({
    tabs: [{ id: 1 }, { id: 2, groupId: 5 }],
    groupStates: { 5: false },
  });
  page.fake.addGroup({ id: 5, title: 'Reading' });
  await page.tabManager.renderTabs(await chrome.tabs.query({ currentWindow: true }), page.groupManager);
  await flushPromises();
  const dialogManager = new DialogManager(page.container);
  managers.push(dialogManager);
  dialogManager.setupTabSelection();
  page.groupManager.setDialogManager(dialogManager);
  const showAction = jest
    .spyOn((dialogManager as unknown as Internals).prompts, 'showActionDialog')
    .mockResolvedValue(null);
  const group = page.container.querySelector('.tab-group-container') as HTMLElement;
  return { page, dialogManager, showAction, group };
}

const key = (type: 'keydown' | 'keyup', k: string) =>
  document.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true }));
const shiftClick = (el: Element) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
const clickHeader = (group: HTMLElement) =>
  (group.querySelector('.tab-group-header') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
const lineOf = (c: HTMLElement, id: number) => c.querySelector(`.data-container[data-tab-id="${id}"]`) as HTMLElement;

describe('Shift selection mode ends when the page loses the keyboard', () => {
  it('a window blur ends it, so a header click folds the group again', async () => {
    const { group, dialogManager } = await setup();
    key('keydown', 'Shift');
    expect(dialogManager.isSelecting()).toBe(true);

    window.dispatchEvent(new Event('blur'));
    clickHeader(group);

    expect(dialogManager.isSelecting()).toBe(false);
    expect(group.classList.contains('collapsed')).toBe(true);
  });

  it('the page becoming hidden ends it', async () => {
    const { dialogManager } = await setup();
    key('keydown', 'Shift');
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(dialogManager.isSelecting()).toBe(false);
  });

  it('the page becoming visible does not end it', async () => {
    const { dialogManager } = await setup();
    key('keydown', 'Shift');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(dialogManager.isSelecting()).toBe(true);
  });

  it('drops what was selected and opens no dialog', async () => {
    const { page, showAction } = await setup();
    key('keydown', 'Shift');
    shiftClick(lineOf(page.container, 1));
    expect(lineOf(page.container, 1).classList.contains('selected')).toBe(true);

    window.dispatchEvent(new Event('blur'));

    expect(lineOf(page.container, 1).classList.contains('selected')).toBe(false);
    expect(showAction).not.toHaveBeenCalled();
  });

  it('keyboard selection mode (s) survives a blur', async () => {
    const { dialogManager } = await setup();
    key('keydown', 's');
    expect(dialogManager.isSelecting()).toBe(true);
    window.dispatchEvent(new Event('blur'));
    expect(dialogManager.isSelecting()).toBe(true);
  });

  it('Shift down, click a tab, Shift up still opens the action dialog', async () => {
    const { page, showAction, dialogManager } = await setup();
    key('keydown', 'Shift');
    shiftClick(lineOf(page.container, 1));
    key('keyup', 'Shift');
    await flushPromises();

    expect(showAction).toHaveBeenCalledWith(false, true);
    expect(dialogManager.isSelecting()).toBe(false);
  });

  it('setupTabSelection called twice does not double the listeners', async () => {
    const { page, showAction, dialogManager } = await setup();
    dialogManager.setupTabSelection();
    key('keydown', 'Shift');
    shiftClick(lineOf(page.container, 1));
    key('keyup', 'Shift');
    await flushPromises();
    expect(showAction).toHaveBeenCalledTimes(1);
  });
});

describe('a click on a favicon switches to the tab, also in selection mode', () => {
  it('does not select the tab', async () => {
    const { page, dialogManager } = await setup();
    key('keydown', 'Shift');
    const favicon = lineOf(page.container, 1).querySelector('.favicon-container-image') as HTMLElement;

    shiftClick(favicon);
    await flushPromises();

    expect(page.fake.tabs.update).toHaveBeenCalledWith(1, { active: true });
    expect(lineOf(page.container, 1).classList.contains('selected')).toBe(false);
    expect(dialogManager.isSelecting()).toBe(true);
  });
});
