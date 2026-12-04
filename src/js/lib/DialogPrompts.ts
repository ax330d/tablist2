/**
 * The dialogs of the new tab page (choose an action, name a group, pick a group, pick a window).
 * Each returns the user's answer as a promise. Does not know which tabs are selected (see DialogManager).
 */
import { COLOR_MAP } from './colors';
import { logError } from './logging';
import { hexToRGBA } from './utils';

const E_TYPE = 'DialogPrompts';

/** Shows the dialogs and returns the choices. */
export class DialogPrompts {
  /**
   * Shows a dialog to select target window for moving tabs/groups.
   */
  public async showWindowSelectionDialog(): Promise<number | null> {
    const dialog = document.createElement('dialog');
    dialog.id = 'window-selection-dialog';
    document.body.appendChild(dialog);

    try {
      const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
      const currentWindow = await chrome.windows.getCurrent();
      console.log(windows);
      // Filter out current window and get window info
      const otherWindows = windows.filter((w) => w.id !== currentWindow.id);

      let windowOptions = '';
      if (otherWindows.length > 0) {
        windowOptions = await Promise.all(
          otherWindows.map(async (window, index) => {
            const tabCount = window.tabs ? window.tabs.length : 0;
            let incognito = '';
            if (window.incognito) {
              incognito = ' <span class="inline-symbol material-symbols-rounded">domino_mask</span>';
            }
            const groups = await chrome.tabGroups.query({ windowId: window.id });
            const groupTabCount = groups.length;
            const windowTitle =
              window.tabs && window.tabs.length > 0 && window.tabs[0]!.title
                ? window.tabs[0]!.title
                : `Window ${window.id}`;
            return `
            <input tabindex="0" type="radio" name="target-window" id="window-${window.id}" value="${window.id}" ${index === 0 ? 'checked' : ''}/>
            <label for="window-${window.id}" class="window-option">
                <div class="dialog-window-name">
                  ${incognito}
                  ${windowTitle}
                </div>
                <div class="group-count-badge">${groupTabCount} groups</div>
                <div class="tab-count-badge">${tabCount} tabs</div>
              </label>
              <br/>
            `;
          }),
        ).then((options) => options.join(''));
      }

      dialog.innerHTML = `
        <form method="dialog">
          <p class="dialog-title">Select the target window:</p>
          <div class="radio-group">
            ${windowOptions || '<p>No other windows available.</p>'}
          </div>
          <menu>
            <button class="confirm" value="confirm" ${otherWindows.length === 0 ? 'disabled' : ''}>Ok</button>
            <button class="cancel" value="cancel" formnovalidate>Cancel</button>
          </menu>
        </form>
      `;

      dialog.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          dialog.close('cancel');
        }
      });

      dialog.showModal();
    } catch (error) {
      logError(E_TYPE, 'Failed to get windows:', error);
      dialog.remove();
      return null;
    }

    return new Promise<number | null>((resolve) => {
      dialog.addEventListener(
        'close',
        () => {
          if (dialog.returnValue === 'confirm') {
            const selectedOption = (dialog.querySelector('input[name="target-window"]:checked') as HTMLInputElement)
              ?.value;
            resolve(selectedOption ? parseInt(selectedOption, 10) : null);
            dialog.remove();
          } else {
            resolve(null);
            dialog.remove();
          }
        },
        { once: true },
      );
    });
  }

  /**
   * Prompts the user to choose an action based on selection type.
   * @param hasGroups - Whether groups are selected.
   * @param hasTabs - Whether individual tabs are selected.
   * @returns A promise resolving to the chosen action or null if canceled.
   */
  public async showActionDialog(hasGroups: boolean, hasTabs: boolean): Promise<string | null> {
    return new Promise((resolve) => {
      let dialog = document.getElementById('action-dialog') as HTMLDialogElement | null;
      if (!dialog) {
        dialog = document.createElement('dialog');
        dialog.id = 'action-dialog';
        document.body.appendChild(dialog);
      }

      let buttons = '';
      if (hasGroups || (hasGroups && hasTabs)) {
        // Groups selected (with or without tabs) - show window move options
        buttons = `
          <button tabindex="0" class="option main-dialog-option" value="window"><span title="Move to other window" class="inline-symbol material-symbols-rounded">window</span>Move to other window</button><br/>
          <button tabindex="0" class="option main-dialog-option" value="new-window"><span title="Move to new window" class="inline-symbol material-symbols-rounded">window</span>Move to new window</button><br/>
          <button class="cancel" value="cancel">Cancel</button>
        `;
      } else if (hasTabs && !hasGroups) {
        // Only tabs selected - show all options
        buttons = `
          <button tabindex="0" class="option main-dialog-option" value="create"><span title="Create group" class="inline-symbol material-symbols-rounded">create_new_folder</span>Move to new group</button><br/>
          <button tabindex="0" class="option main-dialog-option" value="move"><span title="Move to existing group" class="inline-symbol material-symbols-rounded">group_add</span>Move to existing group</button><br/>
          <button tabindex="0" class="option main-dialog-option" value="window"><span title="Move to other window" class="inline-symbol material-symbols-rounded">open_in_browser</span>Move to other window</button><br/>
          <button tabindex="0" class="option main-dialog-option" value="new-window"><span title="Move to new window" class="inline-symbol material-symbols-rounded">open_in_new</span>Move to new window</button><br/>
          <button class="cancel" value="cancel">Cancel</button>
        `;
      }

      dialog.innerHTML = `
        <form method="dialog">
          <p class="dialog-title">Please choose an action:</p>
          <menu>
            ${buttons}
          </menu>
        </form>
      `;

      dialog.returnValue = '';
      dialog.showModal();
      dialog.addEventListener(
        'close',
        () => {
          resolve(dialog!.returnValue === 'cancel' ? null : dialog!.returnValue);
        },
        { once: true },
      );
    });
  }

  /**
   * Prompts the user to enter a new group name.
   * @returns A promise resolving to the entered group name or null if canceled.
   */
  public async showNameDialog(): Promise<string | null> {
    return new Promise((resolve) => {
      let dialog = document.getElementById('name-create-dialog') as HTMLDialogElement | null;
      if (!dialog) {
        dialog = document.createElement('dialog');
        dialog.id = 'name-create-dialog';
        document.body.appendChild(dialog);
      }
      dialog.innerHTML = `
        <form method="dialog">
          <p class="dialog-title">Please enter the group name:</p>
          <p>
            <input tabindex="0" placeholder="Group name" type="text" id="group-name-input" required />
          </p>
          <menu>
            <button class="confirm" value="confirm">Ok</button>
            <button class="cancel" value="cancel" formnovalidate>Cancel</button>
          </menu>
        </form>
      `;
      const input = dialog.querySelector('#group-name-input') as HTMLInputElement;
      input.value = '';
      dialog.returnValue = '';
      dialog.showModal();

      dialog.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          dialog!.close('cancel');
        }
      });

      dialog.addEventListener(
        'close',
        () => {
          resolve(dialog!.returnValue === 'cancel' ? null : input.value);
        },
        { once: true },
      );
    });
  }

  /**
   * Displays a dialog with radio options for selecting an existing group.
   * @returns A promise resolving to the selected group ID (as a string) or null if canceled.
   */
  public async showGroupNameDialog(): Promise<string | null> {
    const dialog = document.createElement('dialog');
    dialog.id = 'name-move-dialog';
    document.body.appendChild(dialog);

    const currentWindow = await chrome.windows.getCurrent();
    if (!currentWindow.id) {
      dialog.remove();
      return null;
    }

    const groups = await chrome.tabGroups.query({ windowId: currentWindow.id });
    const tabs = await chrome.tabs.query({ windowId: currentWindow.id });

    const groupTabCountMap = new Map<number, number>();
    const groupOrderMap = new Map<number, number>();
    groups.forEach((group) => {
      const firstTab = tabs.find((tab) => tab.groupId === group.id);
      groupOrderMap.set(group.id, firstTab ? firstTab.index : Infinity);
      groupTabCountMap.set(group.id, tabs.filter((tab) => tab.groupId === group.id).length);
    });

    const orderedGroups = groups.sort((a, b) => {
      const aIndex = groupOrderMap.get(a.id) ?? Infinity;
      const bIndex = groupOrderMap.get(b.id) ?? Infinity;
      return aIndex - bIndex;
    });

    const groupOptions = orderedGroups
      .map(
        (group, index) => `
      <input tabindex="0" type="radio" name="group-name" id="group-${group.id}" value="${group.id}" ${index === 0 ? 'checked' : ''}/>
      <label for="group-${group.id}" class="group-option">
          <span style="color: ${hexToRGBA(COLOR_MAP[group.color] || group.color, 0.7)};" class="material-symbols-rounded dialog-tab-icon">tab</span>
          <div class="dialog-group-name">${group.title || `Group ${group.id}`}</div>
          <div class="tab-count-badge">${groupTabCountMap.get(group.id) || 0} tabs</div>
        </label>
      `,
      )
      .join('');

    dialog.innerHTML = `
      <form method="dialog">
        <p class="dialog-title">Select a group to move the tabs to:</p>
        <div class="radio-group">
          ${groupOptions || '<p>No existing groups found.</p>'}
        </div>
        <menu>
          <button class="confirm" value="confirm">Ok</button>
          <button class="cancel" value="cancel" formnovalidate>Cancel</button>
        </menu>
      </form>
    `;

    dialog.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        dialog.close('cancel');
      }
    });

    return new Promise((resolve) => {
      dialog.showModal();
      dialog.addEventListener(
        'close',
        () => {
          const selectedGroupId =
            dialog.returnValue === 'confirm'
              ? (dialog.querySelector('input[name="group-name"]:checked') as HTMLInputElement)?.value
              : null;
          resolve(selectedGroupId);
          dialog.remove();
        },
        { once: true },
      );
    });
  }
}
