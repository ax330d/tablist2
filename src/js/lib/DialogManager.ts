/**
 * Selection mode (mouse with Shift, keyboard with `s`) and what follows it: the action dialog, moving the selected
 * tabs and groups to a group or a window.
 * Does not build the dialogs (see DialogPrompts) and does not move windows itself (see WindowMover).
 */
import { logError } from './logging';
import { hasCommandModifier, isDragActive, isModalOpen, shortcutKey } from './shortcuts';
import { DialogPrompts } from './DialogPrompts';
import { WindowMover } from './WindowMover';

const E_TYPE = 'DialogManager';

/**
 * Interface representing the state of tab selection.
 */
export interface SelectionState {
  selectedTabIds: Set<string>;
  selectedGroupIds: Set<string>;
  isSelecting: boolean;
  isKbdMode: boolean;
  inDialog: boolean;
}

/**
 * Manages dialog interactions for tab selection and group management.
 */
export class DialogManager {
  /** Owner of the document and container listeners of the selection mode. */
  private listeners: AbortController | null = null;
  private tabContainer: HTMLElement;
  private selectionState: SelectionState;
  /**
   * Whether the Enter key that is down now was used by something else on its key-down (a favicon activating its tab,
   * an action button, a keyboard drag dropping): its key-up then selects nothing. One key press, one owner.
   */
  private enterUsedElsewhere = false;
  private prompts = new DialogPrompts();
  private windowMover: WindowMover;

  constructor(tabContainer: HTMLElement) {
    this.tabContainer = tabContainer;
    this.selectionState = {
      selectedTabIds: new Set(),
      selectedGroupIds: new Set(),
      isSelecting: false,
      isKbdMode: false,
      inDialog: false,
    };
    this.windowMover = new WindowMover(this.selectionState, this.prompts, () => this.pruneSelection());
  }

  /**
   * Handles tab and group selection for grouping when clicking or using Enter key.
   * @param e - The triggering event (MouseEvent or KeyboardEvent).
   */
  private selectTabForGroup(e: KeyboardEvent | MouseEvent): void {
    const target = e.target as HTMLElement;

    // Check if it's a group header
    const groupHeader = target.closest('.tab-group-header') as HTMLElement | null;
    if (groupHeader) {
      const groupContainer = groupHeader.closest('.tab-group-container') as HTMLElement | null;
      if (groupContainer && groupContainer.dataset['groupId']) {
        const groupId = groupContainer.dataset['groupId'];

        // Prevent group expansion/collapse during selection
        e.preventDefault();
        e.stopPropagation();

        if (!this.selectionState.selectedGroupIds.has(groupId)) {
          this.selectionState.selectedGroupIds.add(groupId);
          groupHeader.classList.add('selected');
        } else {
          this.selectionState.selectedGroupIds.delete(groupId);
          groupHeader.classList.remove('selected');
        }
        return;
      }
    }

    // Handle tab selection (existing logic)
    const tabLine = target.closest('.data-container') as HTMLElement | null;
    if (!tabLine || tabLine.dataset['tabId'] === undefined) {
      return;
    }

    const tabId = tabLine.dataset['tabId'];
    if (!this.selectionState.selectedTabIds.has(tabId)) {
      this.selectionState.selectedTabIds.add(tabId);
      tabLine.classList.add('selected');
    } else {
      this.selectionState.selectedTabIds.delete(tabId);
      tabLine.classList.remove('selected');
    }
  }

  /**
   * Sets up tab selection mode using Shift + click or 's' key to select and group tabs.
   */
  public setupTabSelection() {
    // One owner for all listeners: a second call replaces the first instead of doubling it.
    this.listeners?.abort();
    this.listeners = new AbortController();
    const { signal } = this.listeners;

    // Who owns an Enter press is decided on its key-down, before the listeners that act on it run (capture phase on
    // the document comes first): a favicon, an action button or a keyboard drag takes it, and the key-up selects nothing.
    document.addEventListener(
      'keydown',
      (e: KeyboardEvent) => {
        // An auto-repeat belongs to the press that started it: it never decides again who owns the key (C1).
        if (e.key !== 'Enter' || e.repeat) return;
        const target = e.target instanceof Element ? e.target : null;
        this.enterUsedElsewhere =
          isDragActive() || isModalOpen() || !!target?.closest('.options-container, .favicon-container-image');
      },
      { signal, capture: true },
    );

    // Event listeners for keyboard selection with Enter
    this.tabContainer.addEventListener(
      'keyup',
      (e: KeyboardEvent) => {
        if (e.key !== 'Enter') return;
        const usedElsewhere = this.enterUsedElsewhere;
        this.enterUsedElsewhere = false;
        if (usedElsewhere || !this.selectionState.isKbdMode || !this.selectionState.isSelecting) return;
        if (hasCommandModifier(e)) return;
        this.selectTabForGroup(e);
      },
      { signal },
    );

    // Event listeners for mouse selection with Shift + Click
    this.tabContainer.addEventListener(
      'click',
      (e: MouseEvent) => {
        if (!this.selectionState.isSelecting || !e.shiftKey) return;
        // A click on a favicon switches to that tab (TabManager.setupFaviconActions); it is not a selection.
        if (e.target instanceof Element && e.target.closest('.favicon-container-image')) return;
        this.selectTabForGroup(e);
      },
      { signal },
    );

    // Start selection with Shift press or 's' key
    document.addEventListener(
      'keydown',
      (e: KeyboardEvent) => {
        const letter = shortcutKey(e);
        if (isModalOpen() || isDragActive()) return;
        if (letter === 's' && !this.selectionState.isSelecting) {
          this.selectionState.isKbdMode = true;
          this.selectionState.isSelecting = true;
          this.setSelectionStyle();
        } else if (letter === 's' && this.selectionState.isSelecting) {
          this.selectionState.isKbdMode = false;
          this.selectionState.isSelecting = false;
          this.endSelection().catch((err) => logError(E_TYPE, 'Failed to end selection', err));
        } else if (
          e.key === 'Shift' &&
          !this.selectionState.isKbdMode &&
          !this.selectionState.isSelecting &&
          !this.selectionState.inDialog
        ) {
          this.selectionState.selectedTabIds.clear();
          this.selectionState.selectedGroupIds.clear();
          this.selectionState.isSelecting = true;
          this.setSelectionStyle(false);
        } else if (e.key === 'Escape' && !e.repeat && this.selectionState.isSelecting) {
          // Escape is handled on the key press only, so the key-up of the Escape that closed a popup (the popup
          // was open on the key-down) cannot also cancel the selection, nor can an auto-repeat of that press that
          // arrives after the popup has gone.
          this.cancelSelection();
        }
      },
      { signal },
    );

    // Detect Shift release for mouse mode
    document.addEventListener(
      'keyup',
      (e: KeyboardEvent) => {
        if (this.selectionState.inDialog) {
          return;
        }
        if (e.key === 'Shift' && this.selectionState.isSelecting && !this.selectionState.isKbdMode) {
          if (isModalOpen()) {
            // A popup is open: no second dialog on top of it. The selection is dropped.
            this.cancelSelection();
            return;
          }
          this.selectionState.isSelecting = false;
          this.endSelection().catch((err) => logError(E_TYPE, 'Failed to end selection', err));
        }
      },
      { signal },
    );

    // Ensure Shift release triggers dialog even if focus shifts
    this.tabContainer.addEventListener(
      'mousedown',
      (e: MouseEvent) => {
        if (e.shiftKey && !this.selectionState.isSelecting) {
          this.selectionState.isSelecting = true;
          this.selectionState.selectedTabIds.clear();
          this.selectionState.selectedGroupIds.clear();
          this.setSelectionStyle(false);
        }
      },
      { signal },
    );

    // The Shift key-up goes to another tab when the user switches tabs with Shift held (Ctrl+Shift+Tab,
    // Cmd+Shift+[ ]): without this, mouse selection mode would stay on and header clicks would be ignored.
    window.addEventListener('blur', () => this.cancelMouseSelection(), { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'hidden') this.cancelMouseSelection();
      },
      { signal },
    );
  }

  /** Ends mouse selection mode (Shift held) without a dialog. Keyboard selection mode (`s`) is not touched. */
  private cancelMouseSelection(): void {
    const state = this.selectionState;
    if (!state.isSelecting || state.isKbdMode || state.inDialog) return;
    this.cancelSelection();
  }

  /** Leaves selection mode, keyboard or mouse, and drops what was selected. */
  private cancelSelection(): void {
    this.selectionState.isSelecting = false;
    this.selectionState.isKbdMode = false;
    this.clearSelection();
  }

  /**
   * Drops selected tabs and groups that are no longer in the list (a selected tab may have been closed meanwhile),
   * so no Chrome call is made for them.
   */
  private pruneSelection(): void {
    for (const id of [...this.selectionState.selectedTabIds]) {
      if (!this.tabContainer.querySelector(`[data-tab-id="${id}"]`)) this.selectionState.selectedTabIds.delete(id);
    }
    for (const id of [...this.selectionState.selectedGroupIds]) {
      if (!this.tabContainer.querySelector(`[data-group-id="${id}"]`)) this.selectionState.selectedGroupIds.delete(id);
    }
  }

  /**
   * The selected tabs that are still in the list, asked for after the last dialog and right before the Chrome call: a
   * tab that left the window while a dialog was open (its line is gone) must not be moved or grouped from here.
   * `chrome.tabs.group` types `tabIds` as a non-empty tuple, so an empty selection gives `null`.
   * Remaining interval: a tab that left whose `onDetached` has not reached the page yet (its line is still shown).
   */
  private stillSelectedTabs(): [number, ...number[]] | null {
    this.pruneSelection();
    const [firstId, ...otherIds] = Array.from(this.selectionState.selectedTabIds).map((id) => parseInt(id, 10));
    return firstId === undefined ? null : [firstId, ...otherIds];
  }

  /**
   * Ends the selection process, showing the action dialog if tabs are selected.
   */
  private async endSelection(): Promise<void> {
    this.removeSelectionStyle();
    this.pruneSelection();
    if (this.selectionState.selectedTabIds.size === 0 && this.selectionState.selectedGroupIds.size === 0) {
      this.selectionState.selectedTabIds.clear();
      this.selectionState.selectedGroupIds.clear();
      return;
    }
    this.selectionState.inDialog = true;
    try {
      await this.processSelectedTabs();
    } finally {
      // N6: a failing dialog must not leave Shift and the shortcuts blocked, or the tabs marked as selected.
      this.selectionState.inDialog = false;
      this.clearSelection();
    }
  }

  /**
   * Applies visual styles to indicate selection mode.
   * @param setBorder - Whether to apply a rolling border (default: true).
   */
  private setSelectionStyle(setBorder = true): void {
    this.tabContainer.classList.add('no-select');
    if (setBorder) this.tabContainer.classList.add('rolling-border');
  }

  /**
   * Removes selection mode visual styles.
   */
  private removeSelectionStyle(): void {
    this.tabContainer.classList.remove('no-select');
    this.tabContainer.classList.remove('rolling-border');
  }

  /**
   * Processes selected tabs and groups based on user action choice.
   */
  private async processSelectedTabs(): Promise<void> {
    const hasGroups = this.selectionState.selectedGroupIds.size > 0;
    const hasTabs = this.selectionState.selectedTabIds.size > 0;

    const actionChoice = await this.prompts.showActionDialog(hasGroups, hasTabs);
    if (!actionChoice) {
      return;
    }

    const choice = actionChoice.trim().toLowerCase();

    if (choice === 'window') {
      await this.windowMover.moveToOtherWindow();
      return;
    }

    if (choice === 'new-window') {
      await this.windowMover.moveToNewWindow();
      return;
    }

    if (!hasGroups && hasTabs) {
      // Only tabs selected, handle existing functionality
      if (choice !== 'create' && choice !== 'move') {
        alert('Invalid choice. Please select a valid option.');
        return;
      }

      // Nothing left to group (it was cleared, or every tab left): no second dialog. Checked again after it.
      if (!this.stillSelectedTabs()) return;
      if (choice === 'create') {
        const groupName = await this.prompts.showNameDialog();
        if (!groupName || groupName.trim() === '') {
          return;
        }
        const tabIds = this.stillSelectedTabs();
        if (!tabIds) return;
        chrome.tabs
          .group({ tabIds })
          .then((groupId) => chrome.tabGroups.update(groupId, { title: groupName }))
          .catch((err) => logError(E_TYPE, 'Failed to create a group from the selected tabs', err));
      } else if (choice === 'move') {
        const groupIdStr = await this.prompts.showGroupNameDialog();
        if (!groupIdStr) {
          return;
        }
        const groupId = parseInt(groupIdStr, 10);
        const tabIds = this.stillSelectedTabs();
        if (!tabIds) return;
        if (!isNaN(groupId)) {
          chrome.tabs
            .group({ tabIds, groupId })
            .catch((err) => logError(E_TYPE, `Failed to move tabs into group ${groupId}`, err));
        } else {
          logError(E_TYPE, 'Invalid group ID selected.');
        }
      }
    }
  }

  /**
   * Clears the selection state of tabs and groups.
   */
  private clearSelection(): void {
    this.selectionState.selectedTabIds.forEach((id) => {
      const el = this.tabContainer.querySelector(`[data-tab-id="${id}"]`) as HTMLElement | null;
      if (el) el.classList.remove('selected');
    });
    this.selectionState.selectedGroupIds.forEach((id) => {
      const el = this.tabContainer.querySelector(`[data-group-id="${id}"] .tab-group-header`) as HTMLElement | null;
      if (el) el.classList.remove('selected');
    });
    this.selectionState.selectedTabIds.clear();
    this.selectionState.selectedGroupIds.clear();
    this.removeSelectionStyle();
  }
  /**
   * Returns whether the dialog manager is currently in selection mode.
   * @returns True if in selection mode, false otherwise.
   */
  public isSelecting(): boolean {
    return this.selectionState.isSelecting;
  }
}
