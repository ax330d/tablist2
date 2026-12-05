/**
 * Places tab lines in the tab list when a tab is created, ungrouped or moved into a group.
 * Does not talk to Chrome except to read the tab order, and does not decide when a tab changed (see TabEventHandlers).
 */
import { updateDomIndices } from './utils';

/** Strip index of each tab of the window, by tab id. */
export type TabOrder = Map<number, number>;

/** DOM placement of tab lines inside the tabs container. */
export class TabPlacement {
  /**
   * @param {HTMLElement} tabContainer - Holds reference to the tab container element.
   */
  constructor(private tabContainer: HTMLElement) {}

  /**
   * Reads the strip index of every tab of the current window. A created tab is placed against this, not against the
   * `data-tab-index` of the lines (which count lines, not tabs, and are stale while a render is under way).
   * https://developer.chrome.com/docs/extensions/reference/api/tabs#method-query
   * @returns The index of each tab id.
   */
  public async readOrder(): Promise<TabOrder> {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    return new Map(tabs.flatMap((t) => (t.id === undefined ? [] : [[t.id, t.index] as [number, number]])));
  }

  /**
   * Puts the line of a tab where the tab now is in the strip: inside the list of its group, or between the
   * top-level lines and groups. Synchronous, so the position is worked out and used in the same task.
   * @param tabLine - The line to place; it is taken out of its current place first.
   * @param tab - The tab with its current group and index.
   * @param order - Strip index of every tab, when the other lines may be stale (a created tab); else the lines'
   *   `data-tab-index` is used.
   */
  public place(tabLine: HTMLElement, tab: chrome.tabs.Tab, order?: TabOrder): void {
    tabLine.remove();
    const indexOf = (row: HTMLElement): number =>
      (order?.get(parseInt(row.dataset['tabId']!, 10)) ?? parseInt(row.dataset['tabIndex']!, 10)) || 0;
    const next = (rows: Iterable<HTMLElement>): HTMLElement | undefined =>
      [...rows].find((row) => indexOf(row) > tab.index);

    const group =
      tab.groupId !== undefined && tab.groupId >= 0
        ? this.tabContainer.querySelector<HTMLElement>(`.tab-group-container[data-group-id="${tab.groupId}"]`)
        : null;
    if (group) {
      const content = group.querySelector<HTMLElement>('.tab-group-content') ?? group;
      const anchor = next(content.querySelectorAll<HTMLElement>('.data-container'));
      if (anchor) anchor.before(tabLine);
      else content.appendChild(tabLine);
    } else {
      this.placeTopLevel(tabLine, next(this.tabContainer.querySelectorAll<HTMLElement>('.data-container')));
    }
    updateDomIndices(this.tabContainer);
  }

  /**
   * Puts a line in the top level before `anchor`, the first line that follows it in the strip. A line inside a group
   * cannot be a neighbour of a top-level line: the line goes before that group when the anchor is its first line,
   * else behind the group.
   */
  private placeTopLevel(tabLine: HTMLElement, anchor: HTMLElement | undefined): void {
    if (!anchor) {
      this.tabContainer.appendChild(tabLine);
      return;
    }
    const group = anchor.closest<HTMLElement>('.tab-group-container');
    if (!group) {
      anchor.before(tabLine);
    } else if (group.querySelector('.data-container') === anchor) {
      group.before(tabLine);
    } else {
      group.after(tabLine);
    }
  }
}
