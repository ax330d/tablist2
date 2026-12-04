import { DialogManager } from '../../../src/js/lib/DialogManager';

jest.mock('../../../src/js/lib/logging', () => ({
  logError: jest.fn(),
}));

/** The parts of DialogManager's private state and methods that the selection flow needs. */
interface DialogManagerInternals {
  selectionState: { selectedTabIds: Set<string>; selectedGroupIds: Set<string> };
  endSelection(): Promise<void>;
}

function setup() {
  const manager = new DialogManager(document.createElement('div'));
  const internals = manager as unknown as DialogManagerInternals;
  const group = jest.fn().mockResolvedValue(7);
  chrome.tabs.group = group;
  return { manager, internals, group };
}

describe('DialogManager moves the selected tabs into a group', () => {
  it('passes every selected tab id to chrome.tabs.group', async () => {
    const { manager, internals, group } = setup();
    internals.selectionState.selectedTabIds = new Set(['4', '9']);
    jest.spyOn(manager, 'showActionDialog').mockResolvedValue('move');
    jest.spyOn(manager, 'showGroupNameDialog').mockResolvedValue('12');

    await internals.endSelection();

    expect(group).toHaveBeenCalledTimes(1);
    expect(group).toHaveBeenCalledWith({ tabIds: [4, 9], groupId: 12 });
  });

  it('does not call chrome.tabs.group when the selection was cleared while the dialog was open', async () => {
    const { manager, internals, group } = setup();
    internals.selectionState.selectedTabIds = new Set(['4', '9']);
    jest.spyOn(manager, 'showActionDialog').mockImplementation(() => {
      internals.selectionState.selectedTabIds.clear();
      return Promise.resolve('move');
    });
    const groupNameDialog = jest.spyOn(manager, 'showGroupNameDialog').mockResolvedValue('12');

    await internals.endSelection();

    expect(group).not.toHaveBeenCalled();
    expect(groupNameDialog).not.toHaveBeenCalled();
  });
});
