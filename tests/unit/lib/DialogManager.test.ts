import { DialogManager } from '../../../src/js/lib/DialogManager';
import DIALOG_TEMPLATES from '../../../src/html/dialog-templates.html';
import type { DialogPrompts } from '../../../src/js/lib/DialogPrompts';

jest.mock('../../../src/js/lib/logging', () => ({
  logError: jest.fn(),
}));

/** The parts of DialogManager's private state and methods that the selection flow needs. */
interface DialogManagerInternals {
  selectionState: { selectedTabIds: Set<string>; selectedGroupIds: Set<string> };
  prompts: DialogPrompts;
  endSelection(): Promise<void>;
}

function setup() {
  // The selected tabs must have lines: a selected tab that is no longer in the list is dropped from the selection.
  const container = document.createElement('div');
  container.innerHTML = '<div data-tab-id="4"></div><div data-tab-id="9"></div>';
  const manager = new DialogManager(container);
  const internals = manager as unknown as DialogManagerInternals;
  const group = jest.fn().mockResolvedValue(7);
  chrome.tabs.group = group;
  return { manager, internals, group };
}

describe('DialogManager moves the selected tabs into a group', () => {
  it('passes every selected tab id to chrome.tabs.group', async () => {
    const { internals, group } = setup();
    internals.selectionState.selectedTabIds = new Set(['4', '9']);
    jest.spyOn(internals.prompts, 'showActionDialog').mockResolvedValue('move');
    jest.spyOn(internals.prompts, 'showGroupNameDialog').mockResolvedValue('12');

    await internals.endSelection();

    expect(group).toHaveBeenCalledTimes(1);
    expect(group).toHaveBeenCalledWith({ tabIds: [4, 9], groupId: 12 });
  });

  it('does not call chrome.tabs.group when the selection was cleared while the dialog was open', async () => {
    const { internals, group } = setup();
    internals.selectionState.selectedTabIds = new Set(['4', '9']);
    jest.spyOn(internals.prompts, 'showActionDialog').mockImplementation(() => {
      internals.selectionState.selectedTabIds.clear();
      return Promise.resolve('move');
    });
    const groupNameDialog = jest.spyOn(internals.prompts, 'showGroupNameDialog').mockResolvedValue('12');

    await internals.endSelection();

    expect(group).not.toHaveBeenCalled();
    expect(groupNameDialog).not.toHaveBeenCalled();
  });
});

describe('DialogManager keeps its state when a dialog step fails (N6)', () => {
  it('resets inDialog when the action dialog fails', async () => {
    const { internals } = setup();
    internals.selectionState.selectedTabIds = new Set(['4']);
    jest.spyOn(internals.prompts, 'showActionDialog').mockRejectedValue(new Error('dialog failed'));

    await expect(internals.endSelection()).rejects.toThrow('dialog failed');

    expect((internals as unknown as { selectionState: { inDialog: boolean } }).selectionState.inDialog).toBe(false);
  });

  it('removes the group dialog it created when the window lookup fails, and answers "no group"', async () => {
    const { internals } = setup();
    document.body.innerHTML = DIALOG_TEMPLATES;
    chrome.windows = { getCurrent: jest.fn().mockRejectedValue(new Error('No window with id: 1.')) } as never;

    await expect(internals.prompts.showGroupNameDialog()).resolves.toBeNull();

    expect(document.querySelector('dialog')).toBeNull();
  });
});
