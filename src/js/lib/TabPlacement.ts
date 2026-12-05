/**
 * Places tab lines in the tab list when a tab is created, ungrouped or moved into a group.
 * Does not talk to Chrome except to read the tab order, and does not decide when a tab changed (see TabEventHandlers).
 */
import { updateDomIndices } from './utils';
import { DEBUG, logInfo } from './logging';

const E_TYPE = 'TabPlacement';

/** DOM placement of tab lines inside the tabs container. */
export class TabPlacement {
  /**
   * @param {HTMLElement} tabContainer - Holds reference to the tab container element.
   */
  constructor(private tabContainer: HTMLElement) {}

  /**
   * Handles ungrouping a tab from a group, repositioning it in the main container.
   * @param {HTMLElement} tabLine - The tab element to ungroup.
   * @param {chrome.tabs.Tab} tab - The tab data.
   */
  public handleUngroup(tabLine: HTMLElement, tab: chrome.tabs.Tab): void {
    const groupContainer = tabLine.closest('.tab-group-container') as HTMLElement | null;
    if (groupContainer) {
      const groupContent = groupContainer.querySelector('.tab-group-content') || groupContainer;
      const groupTabs = Array.from(groupContent.querySelectorAll('.data-container'));
      groupContent.removeChild(tabLine);

      const mainContainer = this.tabContainer;
      if (groupTabs.length > 0) {
        if (groupTabs[0] === tabLine) {
          mainContainer.insertBefore(tabLine, groupContainer);
        } else if (groupTabs[groupTabs.length - 1] === tabLine) {
          mainContainer.insertBefore(tabLine, groupContainer.nextSibling);
        } else {
          this.insertTabInOrder(tabLine, tab.index, mainContainer);
        }
      } else {
        this.insertTabInOrder(tabLine, tab.index, mainContainer);
      }
    }
  }

  /**
   * Handles a tab’s group change, moving it to the appropriate group container.
   * @param {HTMLElement} tabLine - The tab element to regroup.
   * @param {chrome.tabs.Tab} tab - The tab data with updated group info.
   */
  public handleGroupChange(tabLine: HTMLElement, tab: chrome.tabs.Tab): void {
    const currentGroup = tabLine.closest('.tab-group-container') as HTMLElement | null;
    if (!currentGroup) {
      const mainContainer = this.tabContainer;
      const targetGroup = mainContainer.querySelector(
        `.tab-group-container[data-group-id="${tab.groupId}"]`,
      ) as HTMLElement | null;
      if (targetGroup) {
        const groupContent = targetGroup.querySelector('.tab-group-content') || targetGroup;
        const children = Array.from(mainContainer.children);
        const tabLineIndex = children.indexOf(tabLine);
        const groupContainerIndex = children.indexOf(targetGroup);
        if (tabLineIndex < groupContainerIndex) {
          groupContent.insertBefore(tabLine, groupContent.firstChild);
        } else {
          groupContent.appendChild(tabLine);
        }
      } else {
        this.insertTabInOrder(tabLine, tab.index, mainContainer);
      }
    }
  }

  /**
   * Inserts a tab into the main container in order based on its index.
   * @param {HTMLElement} tabLine - The tab element to insert.
   * @param {number} tabIndex - The tab’s index in the window.
   * @param {HTMLElement} container - The main container to insert into.
   */
  public insertTabInOrder(tabLine: HTMLElement, tabIndex: number, container: HTMLElement): void {
    // Only lines directly in the list: a line inside a group cannot be a neighbour of a line outside it, and
    // `insertBefore` on it throws (NotFoundError), which lost the line of a tab ungrouped from the middle of a group.
    const children = Array.from(container.children).filter((el) =>
      el.classList.contains('data-container'),
    ) as HTMLElement[];
    let inserted = false;
    for (const child of children) {
      const childIndex = parseInt(child.dataset['tabIndex']!, 10);
      if (!isNaN(childIndex) && childIndex > tabIndex) {
        container.insertBefore(tabLine, child);
        inserted = true;
        break;
      }
    }
    if (!inserted) container.appendChild(tabLine);
    updateDomIndices(this.tabContainer);
  }

  /**
   * Inserts a new tab into the main container, respecting group and tab order.
   * @param {HTMLElement} tabLine - The new tab element to insert.
   * @param {chrome.tabs.Tab} tab - The tab data.
   * @param {HTMLElement} container - The main container to insert into.
   * @returns {Promise<void>} Resolves when insertion is complete.
   */
  public async insertTabInOrderNew(tabLine: HTMLElement, tab: chrome.tabs.Tab, container: HTMLElement): Promise<void> {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    tabs.sort((a, b) => a.index - b.index);
    const newTabIndex = tabs.findIndex((t) => t.id === tab.id);
    if (DEBUG) logInfo(E_TYPE, `Inserting tab ${tab.id} at index ${newTabIndex}, groupId: ${tab.groupId || 'none'}`);

    const allChildren = Array.from(container.children) as HTMLElement[];
    let inserted = false;

    for (const child of allChildren) {
      if (child.classList.contains('data-container')) {
        const childTabId = parseInt(child.dataset['tabId']!, 10);
        const childTab = tabs.find((t) => t.id === childTabId);
        if (childTab && tabs.findIndex((t) => t.id === childTab.id) > newTabIndex) {
          container.insertBefore(tabLine, child);
          inserted = true;
          break;
        }
      } else if (child.classList.contains('tab-group-container')) {
        const firstTab = child.querySelector('.data-container') as HTMLElement | null;
        if (firstTab) {
          const firstTabId = parseInt(firstTab.dataset['tabId']!, 10);
          const firstTabInGroup = tabs.find((t) => t.id === firstTabId);
          if (firstTabInGroup && tabs.findIndex((t) => t.id === firstTabInGroup.id) > newTabIndex) {
            container.insertBefore(tabLine, child);
            inserted = true;
            break;
          }
        }
      }
    }

    if (!inserted) {
      container.appendChild(tabLine);
    }
  }
}
