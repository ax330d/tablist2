/**
 * Where a drop goes, decided from one complete read of Chrome's strip when the drop is made, against the whole list as the
 * page showed it. The page's list lags Chrome by an awaited window lookup per event, so it can show a group that has grown,
 * a tab that closed, a gap that now lies inside a group or a pin that is not drawn yet; the drop is therefore made only if
 * the strip is as the list shows it where it matters (the dragged tabs and the two tabs the box is between), else it is
 * cancelled and the list is read again (`decideDrop`).
 * Does not touch the DOM, does not send a move and does not render (see DropHandler).
 */
import { logError } from './logging';

const E_TYPE = 'DropTarget';

/** `tab.groupId` of a tab in no group. https://developer.chrome.com/docs/extensions/reference/api/tabGroups#property-TAB_GROUP_ID_NONE */
export const NO_GROUP = -1;

/** One row of the list as the page shows it: the tab, the group its row is in (`NO_GROUP` at the top level) and its pin. */
export interface ListRow {
  tabId: number;
  groupId: number;
  pinned: boolean;
}

/** What the page knew of a drop when the row was put in the list; every row is named by its tab id. */
export interface DropRequest {
  kind: 'tab' | 'group';
  /** The dragged tab's id, or the dragged group's id. */
  id: number;
  /** The rows of the dragged block in list order, as the list showed them before the drop: the tab itself, or the members of the group. */
  block: ListRow[];
  /** Every other row of the list, hidden TabList rows included, in list order. */
  rows: ListRow[];
  /** The block goes right before `rows[at]`, at the end of the list when `at` is `rows.length`. */
  at: number;
  /** The group whose content the box is in, `NO_GROUP` for the list. */
  destGroupId: number;
}

/** What the drop does. `source` is Chrome's copy of the block's first tab, read just now. */
export type DropPlan =
  | { action: 'cancel'; reason: string }
  | { action: 'stay'; source: chrome.tabs.Tab }
  | { action: 'move'; target: number; source: chrome.tabs.Tab };

const cancel = (reason: string): DropPlan => ({ action: 'cancel', reason });

/**
 * One `tabs.query` of the page's window: every tab of it, sorted by `index` (the documentation does not promise an order).
 * A failed read is logged and is `null`. https://developer.chrome.com/docs/extensions/reference/api/tabs#method-query
 */
async function readStrip(): Promise<chrome.tabs.Tab[] | null> {
  try {
    return (await chrome.tabs.query({ currentWindow: true })).sort((a, b) => a.index - b.index);
  } catch (err) {
    logError(E_TYPE, 'Cannot read the tabs for the drop:', err);
    return null;
  }
}

/**
 * Decides a drop from Chrome's strip: one read (about 12 ms at 1,000 tabs), once per drop, in the background after the row
 * has moved on screen. Chrome has no call that moves a tab only if its neighbours are unchanged, so a change between this
 * read and the move call is not seen.
 * @param request - The drop, from the page.
 * @returns What to do: move to `target` (the index that `tabs.move` or `tabGroups.move` takes), stay (the block is
 *   already there: send nothing), or cancel.
 */
export async function planDrop(request: DropRequest): Promise<DropPlan> {
  const strip = await readStrip();
  return strip ? decideDrop(request, strip) : cancel('the tabs cannot be read');
}

/**
 * The decision, from the list as the page showed it and the strip as Chrome has it. The drop is made only if all of this holds:
 * 1. The block is as the list shows it: every dragged tab is in the strip, in the group and with the pin the list shows;
 *    for a group, the strip's members of that group are exactly the dragged tabs, in that order, side by side.
 * 2. The gap is as the list shows it: on each side take the nearest listed row whose tab is still in the strip (a closed
 *    tab does not count); each has the group and pin the list shows, and with the block taken out the two are side by side.
 *    No surviving row before the gap means the strip's start, none after it its end; another tab there cancels.
 * 3. The destination fits: a drop into a group needs one of those two tabs to be in that group; a drop in the list must
 *    not have both of them in one group.
 * 4. Chrome takes it: a pinned tab goes only among the pinned tabs and never into a group; any other tab, and a group,
 *    only after them. Chrome keeps pinned tabs first and puts a tab dropped on the wrong side of that boundary at it
 *    (observed in Chrome for Testing 159, not stated on developer.chrome.com; the rule is in Chromium's tab_strip_model.cc:
 *    https://chromium.googlesource.com/chromium/src/+/5369596de2bbd4cb130284f1aa271f1f0a12b75a/chrome/browser/ui/tabs/tab_strip_model.cc).
 * The target is the position of the gap in the strip without the block, which is the index `tabs.move` and
 * `tabGroups.move` take. https://developer.chrome.com/docs/extensions/reference/api/tabs#method-move
 * https://developer.chrome.com/docs/extensions/reference/api/tabGroups#method-move
 * @param request - The drop, from the page.
 * @param strip - Every tab of the window, sorted by `index`.
 */
export function decideDrop(request: DropRequest, strip: chrome.tabs.Tab[]): DropPlan {
  const place = new Map(strip.map((tab, i) => [tab.id as number, i]));
  const block = blockTabs(request, strip, place);
  if (!block) return cancel('the dragged tabs are not as the list shows them');
  const from = place.get(request.block[0]!.tabId)!;
  const inBlock = new Set(request.block.map((row) => row.tabId));
  const rest = strip.filter((tab) => !inBlock.has(tab.id as number));
  const restPlace = new Map(rest.map((tab, i) => [tab.id as number, i]));

  const before = nearestStanding(request.rows, request.at - 1, -1, restPlace);
  const after = nearestStanding(request.rows, request.at, 1, restPlace);
  for (const row of [before, after]) {
    const tab = row && rest[restPlace.get(row.tabId)!];
    if (tab && row && (tab.groupId !== row.groupId || tab.pinned !== row.pinned))
      return cancel('a tab next to the box is not as the list shows it');
  }
  const left = before ? restPlace.get(before.tabId)! + 1 : 0;
  const right = after ? restPlace.get(after.tabId)! : rest.length;
  if (left !== right) return cancel('the tabs next to the box are not next to each other');

  if (!destinationFits(request.destGroupId, before, after)) return cancel('the place is not in the group of the box');
  const pinned = rest.filter((tab) => tab.pinned).length;
  if (request.kind === 'tab' && block[0]!.pinned) {
    if (request.destGroupId !== NO_GROUP || left > pinned) return cancel('the place is not allowed for a pinned tab');
  } else if (left < pinned) {
    return cancel('the place is among the pinned tabs');
  }
  const source = block[0]!;
  return left === from ? { action: 'stay', source } : { action: 'move', target: left, source };
}

/**
 * The strip's tabs of the dragged block, or null when they are not as the list shows them (rule 1 of `decideDrop`).
 * @param place - The position in the strip of each tab id.
 */
function blockTabs(
  request: DropRequest,
  strip: chrome.tabs.Tab[],
  place: Map<number, number>,
): chrome.tabs.Tab[] | null {
  const tabs: chrome.tabs.Tab[] = [];
  const first = place.get(request.block[0]!.tabId);
  for (const [i, row] of request.block.entries()) {
    const at = place.get(row.tabId);
    const tab = at === undefined ? undefined : strip[at];
    if (!tab || at !== (first as number) + i || tab.groupId !== row.groupId || tab.pinned !== row.pinned) return null;
    tabs.push(tab);
  }
  if (request.kind === 'group' && strip.filter((tab) => tab.groupId === request.id).length !== tabs.length) return null;
  return tabs;
}

/** The nearest row from `start` in direction `step` whose tab is still in the strip (`restPlace`), or null past the list's end. */
function nearestStanding(rows: ListRow[], start: number, step: -1 | 1, restPlace: Map<number, number>): ListRow | null {
  for (let i = start; i >= 0 && i < rows.length; i += step) if (restPlace.has(rows[i]!.tabId)) return rows[i]!;
  return null;
}

/** Rule 3 of `decideDrop`: the place is in the group the box was in, or at the top level not between two tabs of one group. */
function destinationFits(destGroupId: number, before: ListRow | null, after: ListRow | null): boolean {
  if (destGroupId !== NO_GROUP) return before?.groupId === destGroupId || after?.groupId === destGroupId;
  return !(before && after && before.groupId !== NO_GROUP && before.groupId === after.groupId);
}

/**
 * Whether a dropped tab is still where the drop has it, read again just before its group or ungroup call: an older drop
 * must not undo a newer edit (a pin, a move, a group change or a close made by someone else since). It asks `decideDrop`
 * again, with the tab as the drop knows it: every rule must still hold and the tab must stand in the gap already. The
 * tab's index is not compared, so a tab opening elsewhere in the window does not cancel the change. A failed read counts
 * as changed.
 * @param request - The drop of one tab.
 * @param current - The tab as `tabs.move` returned it, or as `planDrop` read it when no move was needed.
 */
export async function isStillPlaced(request: DropRequest, current: chrome.tabs.Tab): Promise<boolean> {
  const strip = await readStrip();
  if (!strip) return false;
  const block = [{ tabId: request.id, groupId: current.groupId, pinned: current.pinned }];
  return decideDrop({ ...request, block }, strip).action === 'stay';
}
