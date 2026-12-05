/**
 * The dialogs of the new tab page (choose an action, name a group, pick a group, pick a window).
 * Each returns the user's answer as a promise. Does not know which tabs are selected (see DialogManager).
 * The markup is in src/html/dialog-templates.html; page text (tab titles, group names) is only set with textContent.
 */
import { COLOR_MAP } from './colors';
import { logError } from './logging';
import { hexToRGBA } from './utils';

const E_TYPE = 'DialogPrompts';

/** One button of the action dialog. */
interface ActionChoice {
  value: string;
  icon: string;
  title: string;
  label: string;
}

const MOVE_TO_OTHER_WINDOW: ActionChoice = {
  value: 'window',
  icon: 'open_in_browser',
  title: 'Move to other window',
  label: 'Move to other window',
};
const MOVE_TO_NEW_WINDOW: ActionChoice = {
  value: 'new-window',
  icon: 'open_in_new',
  title: 'Move to new window',
  label: 'Move to new window',
};

/** Offered when groups are selected (with or without tabs). */
const GROUP_ACTIONS: readonly ActionChoice[] = [
  { ...MOVE_TO_OTHER_WINDOW, icon: 'window' },
  { ...MOVE_TO_NEW_WINDOW, icon: 'window' },
];

/** Offered when only tabs are selected. */
const TAB_ACTIONS: readonly ActionChoice[] = [
  { value: 'create', icon: 'create_new_folder', title: 'Create group', label: 'Move to new group' },
  { value: 'move', icon: 'group_add', title: 'Move to existing group', label: 'Move to existing group' },
  MOVE_TO_OTHER_WINDOW,
  MOVE_TO_NEW_WINDOW,
];

/** Clones the content of a `<template>` of newtab.html; throws when the page lacks it (a packaging error). */
function cloneTemplate(id: string): DocumentFragment {
  const template = document.getElementById(id);
  if (!(template instanceof HTMLTemplateElement)) throw new Error(`Template ${id} is missing`);
  return template.content.cloneNode(true) as DocumentFragment;
}

/** Clones a dialog template, adds the dialog to the page and returns it. */
function openDialogElement(templateId: string): HTMLDialogElement {
  const dialog = cloneTemplate(templateId).querySelector('dialog') as HTMLDialogElement;
  document.body.appendChild(dialog);
  return dialog;
}

/**
 * Opens a dialog as a modal. A failure (for example a dialog that is not in the document) is logged and the dialog
 * is removed, so no dead element stays on the page.
 * https://developer.mozilla.org/en-US/docs/Web/API/HTMLDialogElement/showModal
 * @returns Whether the dialog is open.
 */
function openModal(dialog: HTMLDialogElement): boolean {
  try {
    dialog.showModal();
    return true;
  } catch (err) {
    logError(E_TYPE, 'Failed to open a dialog', err);
    dialog.remove();
    return false;
  }
}

/** Escape closes the dialog as "cancel" (the browser's own Escape would leave the return value empty). */
function cancelOnEscape(dialog: HTMLDialogElement): void {
  dialog.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      dialog.close('cancel');
    }
  });
}

/** What the user did in a dialog that has closed. */
interface DialogAnswer {
  /** Value of the button pressed; '' when the dialog was closed without one. */
  returnValue: string;
  /** Value of the checked radio button, '' when none. */
  checked: string;
  /** Text in the name field, '' when there is none. */
  typed: string;
}

/** Resolves with the answer when the dialog closes, and removes the dialog from the page. */
function whenClosed(dialog: HTMLDialogElement): Promise<DialogAnswer> {
  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        const answer = {
          returnValue: dialog.returnValue,
          checked: dialog.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value ?? '',
          typed: dialog.querySelector<HTMLInputElement>('.dialog-name-input')?.value ?? '',
        };
        dialog.remove();
        resolve(answer);
      },
      { once: true },
    );
  });
}

/** Shows the dialogs and returns the choices. */
export class DialogPrompts {
  /**
   * Shows a dialog to select target window for moving tabs/groups.
   * @returns The chosen window id, or null when canceled or when the windows could not be read.
   */
  public async showWindowSelectionDialog(): Promise<number | null> {
    const dialog = openDialogElement('tpl-window-dialog');
    try {
      const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
      const currentWindow = await chrome.windows.getCurrent();
      const otherWindows = windows.filter((w) => w.id !== currentWindow.id);

      const list = dialog.querySelector('.radio-group') as HTMLElement;
      const groupCounts = await Promise.all(
        otherWindows.map(async (w) => (await chrome.tabGroups.query({ windowId: w.id })).length),
      );
      otherWindows.forEach((w, index) => {
        list.appendChild(this.windowOption(w, groupCounts[index] ?? 0, index === 0));
      });
      if (otherWindows.length === 0) {
        const none = document.createElement('p');
        none.textContent = 'No other windows available.';
        list.appendChild(none);
        (dialog.querySelector('button.confirm') as HTMLButtonElement).disabled = true;
      }

      cancelOnEscape(dialog);
      if (!openModal(dialog)) return null;
    } catch (error) {
      logError(E_TYPE, 'Failed to get windows:', error);
      dialog.remove();
      return null;
    }

    const answer = await whenClosed(dialog);
    return answer.returnValue === 'confirm' && answer.checked ? parseInt(answer.checked, 10) : null;
  }

  /**
   * Prompts the user to choose an action based on selection type.
   * @param hasGroups - Whether groups are selected.
   * @param hasTabs - Whether individual tabs are selected.
   * @returns A promise resolving to the chosen action or null if canceled.
   */
  public async showActionDialog(hasGroups: boolean, hasTabs: boolean): Promise<string | null> {
    const dialog = openDialogElement('tpl-action-dialog');
    const choices = hasGroups ? GROUP_ACTIONS : hasTabs ? TAB_ACTIONS : [];
    const menu = dialog.querySelector('menu') as HTMLElement;
    for (const choice of choices) {
      const option = cloneTemplate('tpl-action-option');
      const button = option.querySelector('button') as HTMLButtonElement;
      button.value = choice.value;
      const icon = button.querySelector('.inline-symbol') as HTMLElement;
      icon.textContent = choice.icon;
      icon.title = choice.title;
      (button.querySelector('.dialog-option-label') as HTMLElement).textContent = choice.label;
      menu.appendChild(option);
    }
    const cancel = document.createElement('button');
    cancel.className = 'cancel';
    cancel.value = 'cancel';
    cancel.textContent = 'Cancel';
    menu.appendChild(cancel);

    if (!openModal(dialog)) return null;
    const answer = await whenClosed(dialog);
    return answer.returnValue === 'cancel' || answer.returnValue === '' ? null : answer.returnValue;
  }

  /**
   * Prompts the user to enter a new group name.
   * @returns A promise resolving to the entered group name or null if canceled.
   */
  public async showNameDialog(): Promise<string | null> {
    const dialog = openDialogElement('tpl-name-create-dialog');
    cancelOnEscape(dialog);
    if (!openModal(dialog)) return null;
    const answer = await whenClosed(dialog);
    return answer.returnValue === 'confirm' ? answer.typed : null;
  }

  /**
   * Displays a dialog with radio options for selecting an existing group.
   * @returns A promise resolving to the selected group ID (as a string) or null if canceled.
   */
  public async showGroupNameDialog(): Promise<string | null> {
    const dialog = openDialogElement('tpl-name-move-dialog');
    try {
      const currentWindow = await chrome.windows.getCurrent();
      if (!currentWindow.id) {
        dialog.remove();
        return null;
      }
      const groups = await chrome.tabGroups.query({ windowId: currentWindow.id });
      const tabs = await chrome.tabs.query({ windowId: currentWindow.id });

      const firstIndex = (id: number) => tabs.find((tab) => tab.groupId === id)?.index ?? Infinity;
      const ordered = [...groups].sort((a, b) => firstIndex(a.id) - firstIndex(b.id));
      const list = dialog.querySelector('.radio-group') as HTMLElement;
      ordered.forEach((group, index) => {
        const count = tabs.filter((tab) => tab.groupId === group.id).length;
        list.appendChild(this.groupOption(group, count, index === 0));
      });
      if (ordered.length === 0) {
        const none = document.createElement('p');
        none.textContent = 'No existing groups found.';
        list.appendChild(none);
      }
    } catch (error) {
      // N6: do not leave an empty dialog element behind.
      logError(E_TYPE, 'Failed to read the groups:', error);
      dialog.remove();
      return null;
    }

    cancelOnEscape(dialog);
    if (!openModal(dialog)) return null;
    const answer = await whenClosed(dialog);
    return answer.returnValue === 'confirm' && answer.checked ? answer.checked : null;
  }

  /** One radio line of the window list. */
  private windowOption(w: chrome.windows.Window, groupCount: number, checked: boolean): DocumentFragment {
    const option = cloneTemplate('tpl-window-option');
    const input = option.querySelector('input') as HTMLInputElement;
    input.id = `window-${w.id}`;
    input.value = String(w.id);
    input.checked = checked;
    (option.querySelector('label') as HTMLLabelElement).htmlFor = input.id;
    if (!w.incognito) option.querySelector('.window-incognito-icon')?.remove();
    const firstTitle = w.tabs?.[0]?.title;
    (option.querySelector('.dialog-window-title') as HTMLElement).textContent = ` ${firstTitle || `Window ${w.id}`}`;
    (option.querySelector('.group-count-badge') as HTMLElement).textContent = `${groupCount} groups`;
    (option.querySelector('.tab-count-badge') as HTMLElement).textContent = `${w.tabs?.length ?? 0} tabs`;
    return option;
  }

  /** One radio line of the group list. */
  private groupOption(group: chrome.tabGroups.TabGroup, tabCount: number, checked: boolean): DocumentFragment {
    const option = cloneTemplate('tpl-group-option');
    const input = option.querySelector('input') as HTMLInputElement;
    input.id = `group-${group.id}`;
    input.value = String(group.id);
    input.checked = checked;
    (option.querySelector('label') as HTMLLabelElement).htmlFor = input.id;
    (option.querySelector('.dialog-tab-icon') as HTMLElement).style.color = hexToRGBA(
      COLOR_MAP[group.color] || group.color,
      0.7,
    );
    (option.querySelector('.dialog-group-name') as HTMLElement).textContent = group.title || `Group ${group.id}`;
    (option.querySelector('.tab-count-badge') as HTMLElement).textContent = `${tabCount} tabs`;
    return option;
  }
}
