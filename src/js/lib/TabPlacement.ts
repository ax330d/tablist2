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
   * A line that is already in its right parent and slot is left alone: taking it out and putting it back would drop
   * the focus (a drop into or out of a group puts the row there before the event arrives).
   * A line that has to move keeps the focus if it held it, without a scroll to it, and nothing else loses it. Into a folded
   * group the line cannot hold the focus (its content is `inert`), so the group's header takes it.
   * @param tabLine - The line to place.
   * @param tab - The tab with its current group and index.
   * @param order - Strip index of every tab, when the other lines may be stale (a created tab); else the lines'
   *   `data-tab-index` is used.
   */
  public place(tabLine: HTMLElement, tab: chrome.tabs.Tab, order?: TabOrder): void {
    const indexOf = (row: HTMLElement): number =>
      (order?.get(parseInt(row.dataset['tabId']!, 10)) ?? parseInt(row.dataset['tabIndex']!, 10)) || 0;
    const next = (rows: Iterable<HTMLElement>): HTMLElement | undefined =>
      [...rows].find((row) => row !== tabLine && indexOf(row) > tab.index);

    const group =
      tab.groupId !== undefined && tab.groupId >= 0
        ? this.tabContainer.querySelector<HTMLElement>(`.tab-group-container[data-group-id="${tab.groupId}"]`)
        : null;
    let parent: HTMLElement;
    let before: Element | null;
    if (group) {
      parent = group.querySelector<HTMLElement>('.tab-group-content') ?? group;
      before = next(parent.querySelectorAll<HTMLElement>('.data-container')) ?? null;
    } else {
      parent = this.tabContainer;
      before = this.topLevelSuccessor(
        next(this.tabContainer.querySelectorAll<HTMLElement>('.data-container')),
        tabLine,
      );
    }
    if (before === tabLine) before = tabLine.nextElementSibling;
    if (tabLine.parentElement !== parent || tabLine.nextElementSibling !== before) {
      const focused = tabLine.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
      parent.insertBefore(tabLine, before);
      if (focused && document.activeElement !== focused) this.restoreFocus(focused, group);
    }
    updateDomIndices(this.tabContainer);
  }

  /**
   * Gives the focus back after a move: to `focused`, or, when the line joined a folded group, to that group's header.
   * A folded group's content is `inert` (set by GroupManager.collapseGroup), so nothing in it can be focused; without the
   * header the focus would fall to the page body and the keyboard shortcuts would stop working.
   * https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/inert
   */
  private restoreFocus(focused: HTMLElement, group: HTMLElement | null): void {
    const target = group?.classList.contains('collapsed')
      ? group.querySelector<HTMLElement>('.tab-group-header')
      : null;
    (target ?? focused).focus({ preventScroll: true });
  }

  /**
   * The top-level element a line goes before when `anchor` is the first line that follows it in the strip, null for the end.
   * A line inside a group cannot be a neighbour of a top-level line: the line goes before that group when the anchor is its
   * first line, else behind the group. The line being placed is not counted, wherever it is now.
   */
  private topLevelSuccessor(anchor: HTMLElement | undefined, tabLine: HTMLElement): Element | null {
    if (!anchor) return null;
    const group = anchor.closest<HTMLElement>('.tab-group-container');
    if (!group) return anchor;
    const first = [...group.querySelectorAll<HTMLElement>('.data-container')].find((row) => row !== tabLine);
    return first === anchor ? group : group.nextElementSibling;
  }
}
