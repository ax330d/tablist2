/**
 * Mouse selection mode (Shift held) and keyboard selection mode (`s`): how they end, including when the Shift
 * key-up never reaches this page because the user switched tabs (Ctrl+Shift+Tab, Cmd+Shift+[ ]).
 */
import { DialogManager } from '../../../src/js/lib/DialogManager';
import { buildPage, renderList } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';
import { installDialogPolyfill } from '../../helpers/dialogPolyfill';
import { showPopup } from '../../../src/js/lib/popup';
import { logError } from '../../../src/js/lib/logging';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

/** The part of DialogManager that the tests reach into. */
interface Internals {
  prompts: { showActionDialog: (...args: unknown[]) => Promise<string | null> };
  listeners: AbortController | null;
}

beforeAll(installDialogPolyfill);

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
  await renderList(page);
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

const press = (target: Element | Document, type: 'keydown' | 'keyup', k: string, repeat = false) =>
  target.dispatchEvent(new KeyboardEvent(type, { key: k, repeat, bubbles: true, cancelable: true }));
const shiftMousedown = (el: Element) =>
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, shiftKey: true }));
const openHelp = () => showPopup('menu-help', document.body);

describe('N7: cancelling ends both selection modes (finding 7)', () => {
  it('s, Escape, then Shift+mousedown and Shift release ends the new mouse selection', async () => {
    const { page, dialogManager } = await setup();
    key('keydown', 's');
    key('keydown', 'Escape');
    expect(dialogManager.isSelecting()).toBe(false);

    shiftMousedown(lineOf(page.container, 1));
    expect(dialogManager.isSelecting()).toBe(true);
    key('keyup', 'Shift');

    expect(dialogManager.isSelecting()).toBe(false);
    expect(page.container.classList.contains('no-select')).toBe(false);
  });

  it('s, Escape, then Shift+mousedown ends on blur as well', async () => {
    const { page, dialogManager } = await setup();
    key('keydown', 's');
    key('keydown', 'Escape');
    shiftMousedown(lineOf(page.container, 1));
    window.dispatchEvent(new Event('blur'));
    expect(dialogManager.isSelecting()).toBe(false);
  });

  it('s, Escape, then s starts keyboard selection again', async () => {
    const { page, dialogManager } = await setup();
    key('keydown', 's');
    key('keydown', 'Escape');
    key('keydown', 's');
    expect(dialogManager.isSelecting()).toBe(true);
    expect(page.container.classList.contains('no-select')).toBe(true);
  });
});

describe('one key press, one owner (findings 9 and the Escape collision)', () => {
  /** Keyboard selection mode with the focus on a line. */
  async function selecting() {
    const ctx = await setup();
    key('keydown', 's');
    return ctx;
  }
  const enter = (el: Element) => {
    press(el, 'keydown', 'Enter');
    press(el, 'keyup', 'Enter');
  };

  it('Enter on a favicon switches tabs and does not also select the row', async () => {
    const { page } = await selecting();
    const favicon = lineOf(page.container, 1).querySelector('.favicon-container-image') as HTMLElement;
    enter(favicon);
    await flushPromises();
    expect(page.fake.tabs.update).toHaveBeenCalledTimes(1);
    expect(lineOf(page.container, 1).classList.contains('selected')).toBe(false);
  });

  it('Enter on a line selects it, once', async () => {
    const { page } = await selecting();
    enter(lineOf(page.container, 1));
    expect(lineOf(page.container, 1).classList.contains('selected')).toBe(true);
  });

  it('Enter that drops a keyboard drag moves the tab and does not also select the row', async () => {
    const { page } = await selecting();
    const line = lineOf(page.container, 1);
    press(line, 'keydown', 'd');
    expect(line.classList.contains('dragging')).toBe(true);
    press(line, 'keydown', 'ArrowDown'); // the first place is the row's own: a drop there moves nothing
    press(line, 'keydown', 'ArrowDown');
    press(line, 'keydown', 'ArrowDown');

    enter(line);
    await flushPromises();

    expect(line.classList.contains('dragging')).toBe(false);
    expect(page.fake.tabs.move).toHaveBeenCalled();
    expect(line.classList.contains('selected')).toBe(false);
  });

  it('a later plain Enter on a line still selects it (the owner is per key press)', async () => {
    const { page } = await selecting();
    enter(lineOf(page.container, 1).querySelector('.favicon-container-image')!);
    enter(lineOf(page.container, 2));
    expect(lineOf(page.container, 2).classList.contains('selected')).toBe(true);
  });

  it('Escape that closes a popup does not also cancel the selection', async () => {
    const { page, dialogManager } = await selecting();
    enter(lineOf(page.container, 1));
    openHelp();

    key('keydown', 'Escape');
    key('keyup', 'Escape');

    expect(dialogManager.isSelecting()).toBe(true);
    expect(lineOf(page.container, 1).classList.contains('selected')).toBe(true);
  });

  it('the auto-repeat of the Enter that dropped a drag does not make the dropped row selected on release (C1)', async () => {
    const { page } = await selecting();
    const line = lineOf(page.container, 1);
    press(line, 'keydown', 'd');
    press(line, 'keydown', 'Enter'); // drops the drag: the key belongs to the drag until it is released
    await flushPromises();
    expect(line.classList.contains('dragging')).toBe(false);
    press(line, 'keydown', 'Enter', true); // the drag is over, so a fresh look would say "free": it must not look
    press(line, 'keyup', 'Enter');
    expect(line.classList.contains('selected')).toBe(false);
  });

  it('the auto-repeat of the Enter that a favicon used does not select the row on release (C1)', async () => {
    const { page } = await selecting();
    const line = lineOf(page.container, 1);
    const favicon = line.querySelector('.favicon-container-image') as HTMLElement;
    press(favicon, 'keydown', 'Enter');
    press(line, 'keydown', 'Enter', true); // the repeat arrives on the row (focus moved)
    press(line, 'keyup', 'Enter');
    expect(line.classList.contains('selected')).toBe(false);
  });

  it('the auto-repeat of the Escape that closed a popup does not cancel the selection (C1)', async () => {
    const { page, dialogManager } = await selecting();
    enter(lineOf(page.container, 1));
    openHelp();
    key('keydown', 'Escape'); // closes the popup; the key is still held
    (document.getElementById('menu-help') as HTMLDialogElement).close();

    press(document, 'keydown', 'Escape', true);
    press(document, 'keyup', 'Escape');

    expect(dialogManager.isSelecting()).toBe(true);
    expect(lineOf(page.container, 1).classList.contains('selected')).toBe(true);
  });

  it('Escape without a popup still cancels, on the key press', async () => {
    const { page, dialogManager } = await selecting();
    enter(lineOf(page.container, 1));
    key('keydown', 'Escape');
    expect(dialogManager.isSelecting()).toBe(false);
    expect(lineOf(page.container, 1).classList.contains('selected')).toBe(false);
  });

  it('releasing Shift over an open popup drops the selection and opens no second dialog', async () => {
    const { page, showAction } = await setup();
    key('keydown', 'Shift');
    shiftClick(lineOf(page.container, 1));
    openHelp();

    key('keyup', 'Shift');
    await flushPromises();

    expect(showAction).not.toHaveBeenCalled();
    expect(lineOf(page.container, 1).classList.contains('selected')).toBe(false);
    expect(page.container.classList.contains('no-select')).toBe(false);
  });
});

describe('N6: a dialog that fails to open ends the selection cleanly (finding 14)', () => {
  it('removes the dialog, clears the selection, and the next selection works', async () => {
    const { page, dialogManager, showAction } = await setup();
    showAction.mockRestore(); // the real prompts, with a showModal that fails once
    (HTMLDialogElement.prototype.showModal as jest.Mock).mockImplementationOnce(() => {
      throw new DOMException('not connected', 'InvalidStateError');
    });
    (logError as jest.Mock).mockClear();
    key('keydown', 's');
    press(lineOf(page.container, 1), 'keyup', 'Enter');
    expect(lineOf(page.container, 1).classList.contains('selected')).toBe(true);

    key('keydown', 's');
    await flushPromises();

    expect(document.getElementById('action-dialog')).toBeNull();
    expect(lineOf(page.container, 1).classList.contains('selected')).toBe(false);
    expect(page.container.classList.contains('no-select')).toBe(false);
    expect(logError).toHaveBeenCalled();

    key('keydown', 's');
    expect(dialogManager.isSelecting()).toBe(true);
  });
});
