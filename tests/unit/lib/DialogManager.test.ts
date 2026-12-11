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
  // Rows are found by id (TabRow), so the container is in the document and each row has its id.
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  container.innerHTML = '<div data-tab-id="4" id="tab-4"></div><div data-tab-id="9" id="tab-9"></div>';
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

/**
 * M4 release review, finding 5: a selected tab moved to another window while an action dialog was open (its line is
 * gone). The choice made afterwards must not act on it; Chrome has no "only if still here" call, so the selection is
 * pruned right before each Chrome call.
 */
describe('a selected tab that left the window while a dialog was open is left alone (finding 5)', () => {
  function setupLeaving(choice: string) {
    const { manager, internals, group } = setup();
    const container = (manager as unknown as { tabContainer: HTMLElement }).tabContainer;
    internals.selectionState.selectedTabIds = new Set(['4', '9']);
    const leave = () => container.querySelector('[data-tab-id="4"]')!.remove(); // what `onDetached` does to the line
    jest.spyOn(internals.prompts, 'showActionDialog').mockImplementation(() => {
      leave();
      return Promise.resolve(choice);
    });
    jest.spyOn(internals.prompts, 'showNameDialog').mockResolvedValue('Name');
    jest.spyOn(internals.prompts, 'showGroupNameDialog').mockResolvedValue('12');
    jest.spyOn(internals.prompts, 'showWindowSelectionDialog').mockResolvedValue(7);
    const create = jest.fn().mockResolvedValue({ id: 8 });
    const move = jest.fn().mockResolvedValue(undefined);
    chrome.windows = { create } as never;
    chrome.tabs.move = move as never;
    chrome.tabGroups = { update: jest.fn().mockResolvedValue(undefined), move: jest.fn() } as never;
    return { internals, group, create, move };
  }

  it('create group: only the tab that stayed is grouped', async () => {
    const { internals, group } = setupLeaving('create');
    await internals.endSelection();
    expect(group).toHaveBeenCalledWith({ tabIds: [9] });
  });

  it('move to group: only the tab that stayed is grouped', async () => {
    const { internals, group } = setupLeaving('move');
    await internals.endSelection();
    expect(group).toHaveBeenCalledWith({ tabIds: [9], groupId: 12 });
  });

  it('move to another window: only the tab that stayed is moved', async () => {
    const { internals, move } = setupLeaving('window');
    await internals.endSelection();
    expect(move).toHaveBeenCalledWith([9], { windowId: 7, index: -1 });
  });

  it('move to a new window: only the tab that stayed is moved', async () => {
    const { internals, create, move } = setupLeaving('new-window');
    await internals.endSelection();
    expect(create).toHaveBeenCalledTimes(1);
    expect(move).toHaveBeenCalledWith([9], { windowId: 8, index: -1 });
  });

  it.each(['create', 'move', 'window', 'new-window'])(
    '%s: when every selected tab left, nothing is done and no window is created',
    async (choice) => {
      const { internals, group, create, move } = setupLeaving(choice);
      (internals as unknown as { tabContainer: HTMLElement }).tabContainer.querySelector('[data-tab-id="9"]')!.remove();
      await internals.endSelection();
      expect(group).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(move).not.toHaveBeenCalled();
    },
  );
});

/** The same, when the tab leaves during the second dialog (the group's name, or the choice of an existing group). */
describe('a selected tab that left the window during the second dialog is left alone (re-check N4)', () => {
  it.each([
    ['create', 'showNameDialog', 'Name', { tabIds: [9] }],
    ['move', 'showGroupNameDialog', '12', { tabIds: [9], groupId: 12 }],
  ] as const)('%s: only the tab that stayed is grouped', async (choice, second, answer, expected) => {
    const { manager, internals, group } = setup();
    const container = (manager as unknown as { tabContainer: HTMLElement }).tabContainer;
    chrome.tabGroups = { update: jest.fn().mockResolvedValue(undefined) } as never;
    internals.selectionState.selectedTabIds = new Set(['4', '9']);
    jest.spyOn(internals.prompts, 'showActionDialog').mockResolvedValue(choice);
    jest.spyOn(internals.prompts, second).mockImplementation(() => {
      container.querySelector('[data-tab-id="4"]')!.remove(); // what `onDetached` does to the line
      return Promise.resolve(answer as never);
    });
    await internals.endSelection();
    expect(group).toHaveBeenCalledWith(expected);
  });
});
