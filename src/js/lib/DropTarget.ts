/**
 * Where a drop goes, decided from Chrome's strip as it is when the drop is made. The page's list lags Chrome by an
 * awaited window lookup per event, so a row can still show a tab that closed or left the window; the drop therefore
 * reads the window, then the dragged tab (a group: its first and last tab) and the two tabs the box is between, and
 * takes the index from them, or cancels.
 * Does not touch the DOM, does not send a move and does not render (see DropHandler).
 */
import { logError } from './logging';

const E_TYPE = 'DropTarget';

/** `tab.groupId` of a tab in no group. https://developer.chrome.com/docs/extensions/reference/api/tabGroups#property-TAB_GROUP_ID_NONE */
export const NO_GROUP = -1;

/** What the page knew of a drop when the row was put in the list; every row is named by its tab id. */
export interface DropRequest {
  kind: 'tab' | 'group';
  /** The dragged tab's id, or the dragged group's id. */
  id: number;
  /** The tabs of the dragged block in list order: the tab itself, or the members of the group. */
  tabIds: number[];
  /** The tab right before and right after the block in the list (hidden TabList tabs count); null at an end. */
  prevTabId: number | null;
  nextTabId: number | null;
  /** The group whose content the box is in, `-1` for the list. */
  destGroupId: number;
}

/** What the drop does. `source` is Chrome's copy of the block's first tab, read just now. */
export type DropPlan =
  | { action: 'cancel'; reason: string }
  | { action: 'stay'; source: chrome.tabs.Tab }
  | { action: 'move'; target: number; source: chrome.tabs.Tab };

const cancel = (reason: string): DropPlan => ({ action: 'cancel', reason });

/**
 * One `tabs.get`. A tab that is gone, or a read that fails, is `null`: the drop goes on without it or cancels, and the
 * failure is logged. https://developer.chrome.com/docs/extensions/reference/api/tabs#method-get
 */
async function readTab(tabId: number): Promise<chrome.tabs.Tab | null> {
  try {
    return await chrome.tabs.get(tabId);
  } catch (err) {
    logError(E_TYPE, `Cannot read tab ${tabId} for the drop:`, err);
    return null;
  }
}

/**
 * Decides a drop from Chrome's strip.
 *
 * Order of the reads: the window first, then the tabs, in one parallel step (a tab of another window counts as gone, so
 * the window must be known before the tabs are judged). Three or four small `tabs.get`, never `tabs.query`: a query of
 * a window returns every tab of it. Chrome has no call that moves a tab only if its neighbours are unchanged, so a
 * change between the last read and the move call is not seen.
 *
 * With the dragged block taken out of the strip, a neighbour at Chrome index `i` is at `adj(i)`: `i` minus the block's
 * size when it was after the block. The box is between the neighbours, so the block goes to `adj(prev) + 1`, which
 * is also `adj(next)` while they are next to each other. A neighbour that is gone or in another window is not used;
 * the other one decides alone. The pinned flags are Chrome's: Chrome keeps pinned tabs first and a tab dropped on the wrong
 * side of that boundary is put at it (observed in Chrome for Testing 159, not stated on developer.chrome.com; the rule
 * is in Chromium's tab_strip_model.cc: https://chromium.googlesource.com/chromium/src/+/5369596de2bbd4cb130284f1aa271f1f0a12b75a/chrome/browser/ui/tabs/tab_strip_model.cc),
 * so a drop Chrome would put elsewhere is cancelled.
 * @param request - The drop, from the page.
 * @returns What to do: move to `target` (the index that `tabs.move` or `tabGroups.move` takes), stay (the block is
 *   already there: send nothing), or cancel.
 */
export async function planDrop(request: DropRequest): Promise<DropPlan> {
  // https://developer.chrome.com/docs/extensions/reference/api/windows#method-getCurrent
  let windowId: number | undefined;
  try {
    windowId = (await chrome.windows.getCurrent()).id;
  } catch (err) {
    logError(E_TYPE, 'Cannot read the window for the drop:', err);
    return cancel('the window cannot be read');
  }
  const { tabIds, prevTabId, nextTabId } = request;
  const firstId = tabIds[0] as number;
  const lastId = tabIds[tabIds.length - 1] as number;
  const [first, last, prevRead, nextRead] = await Promise.all([
    readTab(firstId),
    lastId === firstId ? null : readTab(lastId),
    prevTabId === null ? null : readTab(prevTabId),
    nextTabId === null ? null : readTab(nextTabId),
  ]);
  const here = (tab: chrome.tabs.Tab | null): chrome.tabs.Tab | null => (tab?.windowId === windowId ? tab : null);
  const source = here(first);
  const end = lastId === firstId ? source : here(last);
  if (!source || !end) return cancel('the dragged tab is gone or in another window');
  if (request.kind === 'group' && !blockIsTogether(request, source, end)) return cancel('the group has changed');
  const prev = here(prevRead);
  const next = here(nextRead);

  const size = tabIds.length;
  const from = source.index;
  const adj = (index: number): number => (index > from ? index - size : index);
  let target: number;
  if (prev && next) {
    if (adj(next.index) !== adj(prev.index) + 1) return cancel('the tabs next to the box are not next to each other');
    target = adj(prev.index) + 1;
  } else if (prev) {
    target = adj(prev.index) + 1;
  } else if (next) {
    target = adj(next.index);
  } else if (prevTabId === null && nextTabId === null) {
    target = from;
  } else {
    return cancel('no tab next to the box is left');
  }

  if (!pinnedRulesHold(request, source, prev, next)) return cancel('the place is not allowed for pinned tabs');
  return target === from ? { action: 'stay', source } : { action: 'move', target, source };
}

/** The group's first and last tab are in the group and as far apart as the group has tabs. */
function blockIsTogether(request: DropRequest, first: chrome.tabs.Tab, last: chrome.tabs.Tab): boolean {
  return (
    first.groupId === request.id &&
    last.groupId === request.id &&
    last.index - first.index === request.tabIds.length - 1
  );
}

/**
 * Chrome's pinned rule, from Chrome's flags: a pinned tab goes after a pinned tab or to the top and never into a group; any
 * other tab, and a group, goes before no pinned tab.
 * https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab (`pinned`)
 */
function pinnedRulesHold(
  request: DropRequest,
  source: chrome.tabs.Tab,
  prev: chrome.tabs.Tab | null,
  next: chrome.tabs.Tab | null,
): boolean {
  if (request.kind === 'tab' && source.pinned) return request.destGroupId === NO_GROUP && (!prev || prev.pinned);
  return !next?.pinned;
}

/**
 * Whether a tab is still in the window and the group that its move returned, read again just before a group or ungroup
 * call that was decided from that result. A tab the user put in another group in between must not be ungrouped by an
 * older drop. A failed read counts as changed.
 * @param moved - The tab as `tabs.move` (or the drop's own read, when no move was needed) returned it.
 */
export async function tabIsAsMoved(moved: chrome.tabs.Tab): Promise<boolean> {
  const now = await readTab(moved.id as number);
  return now !== null && now.windowId === moved.windowId && now.groupId === moved.groupId;
}
