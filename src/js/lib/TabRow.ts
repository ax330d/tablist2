/**
 * The identity of a tab's row in the list: how a row is named after its tab and how it is found again.
 * Does not build or place rows (see TabManager, TabPlacement) and does not know what a row shows.
 *
 * Invariant: while a row is in the document, its `id` is `tab-<id>` and its `data-tab-id` is `<id>`, the same tab, and
 * no other element has that id. Both are written together by `setRowTabId`, and only there. The `data-tab-id`
 * attribute stays for the drag code and for selectors over many rows; the `id` is how one row is found: a
 * `[data-tab-id="…"]` search matches against every element of the list, rows and their children, on every tab event,
 * and the lookup by id was measured faster at 1,000 tabs (M5 step 3; no document promises its complexity). The prefix keeps the id clear of the page's other ids (`menu-…`,
 * `group-…`, `window-…`).
 * https://developer.mozilla.org/en-US/docs/Web/API/Document/getElementById
 */

/** The `id` attribute of the row of a tab. */
export function rowIdOf(tabId: number): string {
  return `tab-${tabId}`;
}

/** Names a row after its tab: sets `data-tab-id` and `id` together. Also used when a tab is replaced by another id. */
export function setRowTabId(row: HTMLElement, tabId: number): void {
  row.dataset['tabId'] = String(tabId);
  row.id = rowIdOf(tabId);
}

/**
 * The row of a tab that is in the document, or `null`: the tab has no row, or its row is not (or no longer) in the
 * list. A tab can vanish at any moment, so callers handle `null`.
 */
export function findRow(tabId: number): HTMLElement | null {
  return document.getElementById(rowIdOf(tabId));
}
