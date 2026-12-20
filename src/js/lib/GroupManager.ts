/**
 * Tab groups in the list: group containers and headers, folding, the fold state saved in `storage.session`, and
 * putting tab lines into their group.
 * Does not react to `chrome.tabGroups` events (see GroupEventHandlers) and does not place ungrouped lines (see TabPlacement).
 */
import { hexToRGBA, updateDomIndices } from './utils';
import type { Options } from './constants';
import { DEBUG, logError, logInfo } from './logging';
import { COLOR_MAP } from './colors';
import { DialogManager } from './DialogManager';
import { isPlainEnter } from './shortcuts';

const E_TYPE = 'GroupManager';

/** Name of the Web Lock that serializes every read, change and write of the stored fold state, across pages. */
const FOLD_LOCK = 'tablist-group-states';

interface GroupStates {
  [key: number]: boolean;
}

/** Whether a storage key is the canonical form of a safe, non-negative integer (a group id): "7", not "07" or "1e3". */
function isGroupIdKey(key: string): boolean {
  return /^(0|[1-9]\d*)$/.test(key) && Number.isSafeInteger(Number(key));
}

/**
 * Reads the fold state saved in `chrome.storage.session['groupStates']` (docs/design.md §3.3): a map from group id
 * to `true` (collapsed) or `false`. Anything else, and every entry that is not such a pair (a key that is not the
 * canonical form of a safe integer id), is dropped.
 * @param raw - What storage returned for the key; anything.
 * @returns A new, valid map (empty when `raw` is not an object).
 */
export function parseGroupStates(raw: unknown): GroupStates {
  const states: GroupStates = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return states;
  for (const [key, value] of Object.entries(raw)) {
    if (isGroupIdKey(key) && typeof value === 'boolean') states[Number(key)] = value;
  }
  return states;
}

interface GroupContainerData {
  container: HTMLElement;
  header: HTMLElement;
  content: HTMLElement;
}

/**
 * Manages browser tab groups and their display in the Chrome extension's tab list.
 * This class handles the creation, organization, and collapsing/expanding of tab groups,
 * ensuring tab lines are correctly grouped and styled.
 */
export class GroupManager {
  /** Whether each group, by id, is folded in this page; filled from the saved state and Chrome, changed by folds. */
  public groupStates: GroupStates;
  private groupContainers: { [key: string]: GroupContainerData } = {};
  /** Folds this page asked Chrome for whose `tabGroups.onUpdated` echo has not arrived, by group id. */
  private foldEchoes = new Map<number, boolean>();
  private tabContainer: HTMLElement;
  private options: Options;
  private dialogManager: DialogManager | null = null;

  /**
   * Creates a new GroupManager instance.
   * @param tabContainer - The HTML element that contains the tab list.
   * @param options - Configuration options for group behavior and styling.
   */
  constructor(tabContainer: HTMLElement, groupStates: GroupStates, options: Options) {
    this.tabContainer = tabContainer;
    this.options = options;
    this.groupStates = groupStates || {};
  }
  /**
   * Sets the DialogManager reference to check selection state.
   * @param dialogManager - The DialogManager instance.
   */
  public setDialogManager(dialogManager: any): void {
    this.dialogManager = dialogManager;
  }

  /**
   * Resets the group containers, clearing all existing group data.
   */
  public resetGroupContainers(): void {
    this.groupContainers = {};
  }

  /**
   * Takes a group's box out of the list when the group has no tab line left, and forgets it, without redrawing the list.
   * Called when Chrome says the group is gone (https://developer.chrome.com/docs/extensions/reference/api/tabGroups#event-onRemoved):
   * a group that has no tab has nothing else on the page to be wrong, and a full redraw would replace the line that has
   * the keyboard focus. A box that still holds a line (the page has not heard of the tab's move yet), or no box at all, is
   * left alone: the caller redraws then. Every box in the map is in the list: a render builds its boxes and adds them in
   * one synchronous step, and empties the map when it empties the list.
   * @param groupId - The removed group.
   * @returns Whether the box was there, empty, and has been taken out.
   */
  public removeEmptyGroup(groupId: number): boolean {
    const key = String(groupId);
    const entry = this.groupContainers[key];
    if (!entry || entry.content.querySelector('.data-container')) return false;
    entry.container.remove();
    delete this.groupContainers[key];
    return true;
  }

  /**
   * Writes the fold state of one group to `chrome.storage.session['groupStates']` (docs/design.md §3.3): the stored
   * map is read, only this group's entry is changed, and the map is written back, so folds made on another new tab
   * page are not overwritten by this page's older copy. The whole read, change and write runs under one exclusive Web
   * Lock that every new tab page asks for by the same name, so two pages cannot both read the old map: queued
   * requests are granted in the order they were made (https://w3c.github.io/web-locks/#algorithm-request-lock),
   * so this page's folds are written in order too. A failed read, or a lock that cannot be had, writes nothing.
   * https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API (Chrome 69+; available in extension pages)
   * https://developer.chrome.com/docs/extensions/reference/api/storage#property-session
   * @param groupId - The group.
   * @param collapsed - The new state, or `null` to remove the group's entry (the group is gone).
   */
  public persistFold(groupId: number, collapsed: boolean | null): void {
    const run = async (): Promise<void> => {
      let states: GroupStates;
      try {
        states = parseGroupStates((await chrome.storage.session.get('groupStates'))['groupStates']);
      } catch (err) {
        logError(E_TYPE, `Failed to read the group states to save group ${groupId}`, err);
        return;
      }
      if (collapsed === null) {
        if (!(groupId in states)) return;
        delete states[groupId];
      } else {
        states[groupId] = collapsed;
      }
      try {
        await chrome.storage.session.set({ groupStates: states });
      } catch (err) {
        logError(E_TYPE, `Failed to save the fold state of group ${groupId}`, err);
      }
    };
    navigator.locks
      .request(FOLD_LOCK, run)
      .catch((err: unknown) => logError(E_TYPE, `Failed to get the lock to save group ${groupId}`, err));
  }

  /**
   * Applies fold states that another page saved (`chrome.storage.onChanged`, area `session`). Without sync folding
   * only; with it Chrome's own group state is the truth and arrives by `tabGroups.onUpdated`.
   * @param raw - The new value of `groupStates`; anything.
   */
  public applyStoredStates(raw: unknown): void {
    if (this.options.sync_group_folding) return;
    for (const [key, collapsed] of Object.entries(parseGroupStates(raw))) {
      const groupId = Number(key);
      if (this.groupStates[groupId] === collapsed) continue;
      const container = this.groupContainers[key]?.container;
      if (!container) this.groupStates[groupId] = collapsed;
      else if (collapsed) this.collapseGroup(container, groupId);
      else this.expandGroup(container, groupId);
    }
  }

  /**
   * Tells whether a group's `onUpdated` is the echo of this page's own fold of that group, and uses it up. A change
   * to the other value (someone else folded it meanwhile) is not an echo and is applied.
   * @param groupId - The group.
   * @param collapsed - Its collapsed state in the event.
   * @returns `true` if the event only repeats what this page did.
   */
  public consumeFoldEcho(groupId: number, collapsed: boolean): boolean {
    const expected = this.foldEchoes.get(groupId);
    if (expected === undefined) return false;
    this.foldEchoes.delete(groupId);
    return expected === collapsed;
  }

  /**
   * Appends a tab line to its corresponding group container.
   * @param tab - The Chrome tab to append.
   * @param tabLine - The tab line element representing the tab.
   * @param container - The parent container for the group.
   */
  public appendToGroup(tab: chrome.tabs.Tab, tabLine: HTMLElement, container: HTMLElement | DocumentFragment): void {
    if (tab.groupId === undefined || tab.groupId === -1) return;
    const groupIdStr = String(tab.groupId);

    if (!this.groupContainers[groupIdStr]) {
      this.createGroupContainer(groupIdStr, container, tab.groupId);
    }

    if (!this.groupContainers[groupIdStr]) {
      throw new Error('Unexpected!');
    }
    const groupContent = this.groupContainers[groupIdStr].content;
    this.insertTabInGroup(tab, tabLine, groupContent);
  }

  /**
   * Expands a group, making its tab lines visible. Changes the view and this page's map only; nothing is saved.
   * @param groupContainer - The group container element.
   * @param groupId - The ID of the group.
   */
  public expandGroup(groupContainer: HTMLElement, groupId: number): void {
    this.groupStates[groupId] = false;
    const content = groupContainer.querySelector('.tab-group-content') as HTMLElement;
    content.style.maxHeight = `${content.scrollHeight + 100}px`;
    groupContainer.classList.remove('collapsed');
    content.removeAttribute('inert');
    if (DEBUG) logInfo(E_TYPE, 'Expanded group:', groupId);
  }

  /**
   * Collapses a group, hiding its tab lines. Changes the view and this page's map only; nothing is saved.
   * @param groupContainer - The group container element.
   * @param groupId - The ID of the group.
   */
  public collapseGroup(groupContainer: HTMLElement, groupId: number): void {
    this.groupStates[groupId] = true;
    const content = groupContainer.querySelector('.tab-group-content') as HTMLElement;
    if (!content.style.maxHeight || content.style.maxHeight === 'none') {
      content.style.maxHeight = `${content.scrollHeight}px`;
      content.offsetHeight; // Force reflow
    }
    groupContainer.classList.add('collapsed');
    // `inert` makes every descendant, also a line moved in later, unfocusable, unclickable and out of the tab order
    // (Chrome 102+; minimum here is 132): https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/inert
    // Focus inside the content would fall to <body>; it goes to the header, which stays visible.
    if (content.contains(document.activeElement)) {
      groupContainer.querySelector<HTMLElement>('.tab-group-header')?.focus();
    }
    content.setAttribute('inert', '');
    if (DEBUG) logInfo(E_TYPE, 'Collapsed group:', groupId);
  }

  /**
   * Adjusts the height of a group container based on its current content.
   * @param content - The group content element.
   * @param groupId - The ID of the group.
   */
  public adjustGroupHeight(content: HTMLElement): void {
    // Temporarily remove max-height to get accurate scrollHeight
    content.style.maxHeight = 'none';
    content.style.maxHeight = `${content.scrollHeight + 100}px`;
    // Force reflow to ensure scrollHeight updates with new content
    void content.offsetHeight;
  }

  /**
   * Creates a group container for a tab group and sets up its header and content.
   * @param groupId - The string representation of the group ID.
   * @param container - The parent container to append the group to.
   * @param tabGroupId - The numeric ID of the tab group.
   * @private
   */
  private createGroupContainer(groupId: string, container: HTMLElement | DocumentFragment, tabGroupId: number): void {
    const template = document.querySelector('#group-template') as HTMLTemplateElement | null;
    if (!template) {
      logError(E_TYPE, 'Template not found');
      return;
    }

    const groupContainer = template.content.firstElementChild!.cloneNode(true) as HTMLDivElement;
    groupContainer.dataset['groupId'] = groupId;
    const groupHeader = groupContainer.querySelector('.tab-group-header') as HTMLDivElement;
    if (!groupHeader) {
      logError(E_TYPE, 'Group header not found');
      return;
    }
    const groupHeaderTitle = groupHeader.querySelector('.tab-group-header-title') as HTMLSpanElement | null;
    if (!groupHeaderTitle) {
      logError(E_TYPE, 'Group header title not found');
      return;
    }

    groupHeaderTitle.textContent = `Group ${groupId}`;
    const groupContent = groupContainer.querySelector('.tab-group-content') as HTMLDivElement;

    this.groupContainers[groupId] = { container: groupContainer, header: groupHeader, content: groupContent };
    container.appendChild(groupContainer);

    groupHeader.addEventListener('click', (e: MouseEvent) => {
      if (e.shiftKey || (this.dialogManager && this.dialogManager.isSelecting())) {
        // Don't toggle collapse during selection mode
        return;
      }
      this.toggleGroupCollapse(groupContainer, tabGroupId);
    });

    groupHeader.addEventListener('keydown', (e: KeyboardEvent) => {
      if (isPlainEnter(e)) groupHeader.click();
    });

    // https://developer.chrome.com/docs/extensions/reference/api/tabGroups#method-get
    chrome.tabGroups
      .get(tabGroupId)
      .then((group) => {
        this.updateInfo(group, groupContainer);
        if (this.groupStates[group.id] === undefined) {
          this.groupStates[group.id] = group.collapsed;
        }
        return this.firstToggleGroupCollapse(groupContainer, group.id);
      })
      .catch((err: unknown) => logError(E_TYPE, `Failed to read group ${tabGroupId}:`, err));
  }

  /**
   * Shows a group's title and colour in its header and content.
   * @param group - The group as Chrome has it.
   * @param groupContainer - The group's container element.
   */
  public updateInfo(group: chrome.tabGroups.TabGroup, groupContainer: HTMLDivElement) {
    if (!group.color || !groupContainer) {
      return;
    }
    const baseColor = COLOR_MAP[group.color] || group.color;
    const groupHeader = groupContainer.querySelector('.tab-group-header') as HTMLDivElement | null;
    if (!groupHeader) {
      logError(E_TYPE, 'Group header not found');
      return;
    }
    const groupHeaderTitle = groupHeader.querySelector('.tab-group-header-title') as HTMLSpanElement | null;
    if (!groupHeaderTitle) {
      logError(E_TYPE, 'Group header title not found');
      return;
    }
    const groupContent = groupContainer.querySelector('.tab-group-content') as HTMLDivElement | null;
    if (!groupContent) {
      logError(E_TYPE, 'Group content not found');
      return;
    }
    groupHeaderTitle.textContent = group.title || `Group ${group.id}`;
    const initColor = hexToRGBA(baseColor, 0.4);
    groupHeader.style.backgroundColor = initColor;
    const secondColor = hexToRGBA(baseColor, 0.7);
    groupContent.style.background = `linear-gradient(${initColor}, ${secondColor})`;
  }

  /**
   * Inserts a tab line into a group, maintaining the correct order based on tab index.
   * @param tab - The Chrome tab to insert.
   * @param tabLine - The tab line element to insert.
   * @param groupContent - The group content element to insert into.
   * @private
   */
  private insertTabInGroup(tab: chrome.tabs.Tab, tabLine: HTMLElement, groupContent: HTMLElement): void {
    const replaceAbleElem = groupContent.querySelector(`[data-tab-index="${tab.index}"]`) as HTMLElement | null;
    tabLine.dataset['tabIndex'] = tab.index.toString();

    if (replaceAbleElem) {
      replaceAbleElem.dataset['tabIndex'] = (tab.index + 1).toString();
      groupContent.insertBefore(tabLine, replaceAbleElem);
    } else {
      groupContent.appendChild(tabLine);
    }

    this.adjustGroupHeight(groupContent);
    updateDomIndices(this.tabContainer);
    return;
  }

  /**
   * Toggles the collapse state of a group, syncing with Chrome's tab group state if configured.
   * @param groupContainer - The group container element.
   * @param groupId - The ID of the group.
   * @private
   */
  private toggleGroupCollapse(groupContainer: HTMLElement, groupId: number): void {
    const collapse = !this.groupStates[groupId];
    if (collapse) this.collapseGroup(groupContainer, groupId);
    else this.expandGroup(groupContainer, groupId);
    this.persistFold(groupId, collapse);
    if (!this.options.sync_group_folding) return;
    this.foldEchoes.set(groupId, collapse);
    // https://developer.chrome.com/docs/extensions/reference/api/tabGroups#method-update
    chrome.tabGroups.update(groupId, { collapsed: collapse }).catch((err) => {
      // No echo will come; it must not swallow a later, foreign change of this group.
      if (this.foldEchoes.get(groupId) === collapse) this.foldEchoes.delete(groupId);
      logError(E_TYPE, `Failed to ${collapse ? 'collapse' : 'expand'} group ${groupId}`, err);
    });
  }

  /**
   * Performs the initial collapse/expand toggle for a group based on its saved state or Chrome's tab group state.
   * @param groupContainer - The group container element.
   * @param groupId - The ID of the group.
   * @private
   */
  private async firstToggleGroupCollapse(groupContainer: HTMLElement, groupId: number): Promise<void> {
    if (this.options.sync_group_folding) {
      // A group closed since the first lookup rejects; the caller logs it.
      const tabGroup = await chrome.tabGroups.get(groupId);
      tabGroup.collapsed ? this.collapseGroup(groupContainer, groupId) : this.expandGroup(groupContainer, groupId);
    } else {
      this.groupStates[groupId]
        ? this.collapseGroup(groupContainer, groupId)
        : this.expandGroup(groupContainer, groupId);
    }
  }
}
