/** The dialogs are built from the templates in src/html/dialog-templates.html; page text is never markup. */
import { DialogPrompts } from '../../../src/js/lib/DialogPrompts';
import { installFakeChrome } from '../../helpers/fakeChrome';
import { loadPageDom } from '../../helpers/dom';
import { flushPromises } from '../../helpers/deferred';
import { logError } from '../../../src/js/lib/logging';
import { installDialogPolyfill } from '../../helpers/dialogPolyfill';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());

const EVIL = '<img src=x onerror="window.pwned=1">';

beforeAll(installDialogPolyfill);

beforeEach(() => {
  loadPageDom();
});

/** Presses a button the way a form with method="dialog" does. */
function press(dialog: HTMLDialogElement, value: string): void {
  dialog.close(value);
}

describe('showActionDialog', () => {
  it.each([
    [false, true, ['create', 'move', 'window', 'new-window']],
    [true, false, ['window', 'new-window']],
    [true, true, ['window', 'new-window']],
  ])('groups %s, tabs %s offers %j', async (hasGroups, hasTabs, values) => {
    const answer = new DialogPrompts().showActionDialog(hasGroups, hasTabs);
    const dialog = document.getElementById('action-dialog') as HTMLDialogElement;
    expect([...dialog.querySelectorAll('button.option')].map((b) => (b as HTMLButtonElement).value)).toEqual(values);
    press(dialog, values[0]!);
    await expect(answer).resolves.toBe(values[0]);
    expect(document.getElementById('action-dialog')).toBeNull();
  });

  it('answers null on cancel', async () => {
    const answer = new DialogPrompts().showActionDialog(false, true);
    press(document.getElementById('action-dialog') as HTMLDialogElement, 'cancel');
    await expect(answer).resolves.toBeNull();
  });
});

describe('showNameDialog', () => {
  it('returns what was typed on Ok and null on Cancel', async () => {
    const prompts = new DialogPrompts();
    let answer = prompts.showNameDialog();
    let dialog = document.getElementById('name-create-dialog') as HTMLDialogElement;
    (dialog.querySelector('.dialog-name-input') as HTMLInputElement).value = EVIL;
    press(dialog, 'confirm');
    await expect(answer).resolves.toBe(EVIL);

    answer = prompts.showNameDialog();
    dialog = document.getElementById('name-create-dialog') as HTMLDialogElement;
    press(dialog, 'cancel');
    await expect(answer).resolves.toBeNull();
  });
});

describe('showGroupNameDialog', () => {
  it('lists the groups in tab order with text only, and returns the chosen id', async () => {
    const fake = installFakeChrome([
      { id: 1, groupId: 6 },
      { id: 2, groupId: 5 },
      { id: 3, groupId: 5 },
    ]);
    fake.addGroup({ id: 5, title: EVIL });
    fake.addGroup({ id: 6 });
    const answer = new DialogPrompts().showGroupNameDialog();
    await flushPromises();
    const dialog = document.getElementById('name-move-dialog') as HTMLDialogElement;
    const names = [...dialog.querySelectorAll('.dialog-group-name')].map((n) => n.textContent);
    expect(names).toEqual(['Group 6', EVIL]);
    expect(dialog.querySelector('img')).toBeNull();
    expect([...dialog.querySelectorAll('.tab-count-badge')].map((n) => n.textContent)).toEqual(['1 tabs', '2 tabs']);
    (dialog.querySelector('#group-5') as HTMLInputElement).checked = true;
    press(dialog, 'confirm');
    await expect(answer).resolves.toBe('5');
    expect(document.getElementById('name-move-dialog')).toBeNull();
  });

  it('says so when there are no groups', async () => {
    installFakeChrome([{ id: 1 }]);
    const answer = new DialogPrompts().showGroupNameDialog();
    await flushPromises();
    const dialog = document.getElementById('name-move-dialog') as HTMLDialogElement;
    expect(dialog.querySelector('.radio-group')!.textContent).toBe('No existing groups found.');
    press(dialog, 'confirm');
    await expect(answer).resolves.toBeNull();
  });
});

describe('showWindowSelectionDialog', () => {
  function otherWindow(id: number, title: string, incognito: boolean) {
    return { id, incognito, tabs: [{ title }, {}] } as chrome.windows.Window;
  }

  it('lists the other windows with text only, and returns the chosen id', async () => {
    const fake = installFakeChrome([{ id: 1 }]);
    (fake.windows.getAll as jest.Mock).mockResolvedValue([
      { id: 1, tabs: [] },
      otherWindow(8, EVIL, true),
      otherWindow(9, 'Plain', false),
    ]);
    const answer = new DialogPrompts().showWindowSelectionDialog();
    await flushPromises();
    const dialog = document.getElementById('window-selection-dialog') as HTMLDialogElement;
    const titles = [...dialog.querySelectorAll('.dialog-window-title')].map((n) => n.textContent!.trim());
    expect(titles).toEqual([EVIL, 'Plain']);
    expect(dialog.querySelector('img')).toBeNull();
    expect(dialog.querySelectorAll('.window-incognito-icon')).toHaveLength(1);
    expect((dialog.querySelector('#window-8') as HTMLInputElement).checked).toBe(true);
    (dialog.querySelector('#window-9') as HTMLInputElement).checked = true;
    press(dialog, 'confirm');
    await expect(answer).resolves.toBe(9);
  });

  it('disables Ok when there is no other window', async () => {
    const fake = installFakeChrome([{ id: 1 }]);
    (fake.windows.getAll as jest.Mock).mockResolvedValue([{ id: 1, tabs: [] }]);
    const answer = new DialogPrompts().showWindowSelectionDialog();
    await flushPromises();
    const dialog = document.getElementById('window-selection-dialog') as HTMLDialogElement;
    expect((dialog.querySelector('button.confirm') as HTMLButtonElement).disabled).toBe(true);
    press(dialog, 'cancel');
    await expect(answer).resolves.toBeNull();
  });

  it('removes its dialog and answers null when the windows cannot be read', async () => {
    const fake = installFakeChrome([{ id: 1 }]);
    (fake.windows.getAll as jest.Mock).mockRejectedValue(new Error('boom'));
    await expect(new DialogPrompts().showWindowSelectionDialog()).resolves.toBeNull();
    expect(document.querySelector('dialog:not(.popup-content)')).toBeNull(); // the popups stay
  });
});

describe('N6: a dialog that cannot be opened leaves nothing behind', () => {
  const failOnce = () =>
    (HTMLDialogElement.prototype.showModal as jest.Mock).mockImplementationOnce(() => {
      throw new DOMException('not connected', 'InvalidStateError');
    });

  it.each([
    ['the action dialog', () => new DialogPrompts().showActionDialog(false, true)],
    ['the name dialog', () => new DialogPrompts().showNameDialog()],
    ['the group dialog', () => new DialogPrompts().showGroupNameDialog()],
    ['the window dialog', () => new DialogPrompts().showWindowSelectionDialog()],
  ])('%s answers null, logs, and removes its element', async (_name, open) => {
    installFakeChrome([{ id: 1 }]);
    (logError as jest.Mock).mockClear();
    failOnce();

    await expect(open()).resolves.toBeNull();

    expect(document.querySelector('dialog:not(.popup-content)')).toBeNull();
    expect(logError).toHaveBeenCalledWith('DialogPrompts', expect.any(String), expect.any(DOMException));
  });
});
