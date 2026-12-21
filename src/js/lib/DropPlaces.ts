/**
 * The places where a dragged tab or group can land, read from the page as it is at the moment of the call: the drop
 * place for a pointer height (`placeAt`), every place in order (`listPlaces`, for the keyboard drag, read at every key
 * press) and the place of the drop placeholder itself (`placeOf`). A place is "in this list, before this row" (`Place`).
 * Does not draw the placeholder, listen to events, schedule frames or talk to Chrome (see DragPlaceholder, DragDropManager
 * and DropHandler), and keeps nothing between calls: no row is stored, so a row that closes, hides, folds or is pinned
 * between two calls is seen by the next one (docs/design.md §5, docs/milestones/M6.md).
 */

/**
 * A place in the list: the dragged row goes into `parent` right before `before`, or at the end of `parent` when
 * `before` is null. `parent` is the list itself or the content of an open group. `before` is always a row that is
 * shown (never a hidden row, never the placeholder), so the same gap between two rows has one name whoever asks.
 */
export interface Place {
  parent: HTMLElement;
  before: HTMLElement | null;
}

/** What the places depend on. */
export interface PlaceContext {
  /** The list (`#tabs-container`). */
  container: HTMLElement;
  /** The drop placeholder when it is in the page: it takes space in the list, but it is not a row and not a place. */
  marker: Element | null;
  /** The drag is of a whole group: only places among the top-level rows exist. */
  isGroupDrag: boolean;
  /** The row or group being dragged; its `data-pinned` decides which side of the pinned boundary is legal. */
  source: HTMLElement | null;
}

/**
 * Whether a row takes part: it is not hidden by TabList (Hide TabList, `.hidden`). A hidden row has a zero box, so it
 * must not be searched, and a keyboard drag of it ends (KeyboardDrag).
 */
export const isShown = (e: Element): boolean => !e.classList.contains('hidden');
const isPinned = (e: Element | null | undefined): boolean =>
  (e as HTMLElement | null | undefined)?.dataset['pinned'] === 'true';
const isOpenGroup = (e: Element): boolean =>
  e.classList.contains('tab-group-container') && !e.classList.contains('collapsed');

/** The vertical translation in a resolved `transform` value (`matrix(a, b, c, d, e, f)` or `matrix3d(...)`), 0 for none. */
const MATRIX = /^matrix(3d)?\(([^)]*)\)$/;
function translateY(e: Element): number {
  const match = MATRIX.exec(getComputedStyle(e).transform);
  if (!match) return 0;
  const values = (match[2] ?? '').split(',').map(Number);
  const ty = values[match[1] ? 13 : 5];
  return ty !== undefined && Number.isFinite(ty) ? ty : 0;
}

/**
 * The top of a box in document coordinates, from the layout: the drawn box minus the translation that a glide has put on
 * the element (rows glide with a `transform`, which moves what is drawn and not where the row is). Only the element's own
 * translation is taken off: the glides of this page run on rows and group headers, never on a group that holds rows.
 * The computed `transform` is `none` or serializes as one `matrix()`, or one `matrix3d()` when the transform is 3-D
 * (https://www.w3.org/TR/css-transforms-2/#serialization-of-the-computed-value), its values separated by commas
 * (`translateY` is the sixth value of `matrix()`, the fourteenth of `matrix3d()`:
 * https://www.w3.org/TR/geometry-1/#dommatrixreadonly-stringification-behavior).
 * https://developer.mozilla.org/en-US/docs/Web/CSS/transform
 * `getBoundingClientRect`: https://developer.mozilla.org/en-US/docs/Web/API/Element/getBoundingClientRect
 */
export function layoutTop(e: Element): number {
  return e.getBoundingClientRect().top + window.scrollY - translateY(e);
}

interface Box {
  top: number;
  bottom: number;
}
function boxOf(e: Element): Box {
  const r = e.getBoundingClientRect();
  const top = r.top + window.scrollY - translateY(e);
  return { top, bottom: top + r.height };
}

/** The first child at or after `i` that is shown (the placeholder counts: it has a box); `kids.length` when none. */
export function shownFrom(kids: HTMLCollection, i: number): number {
  while (i < kids.length && !isShown(kids[i]!)) i++;
  return i;
}
function shownBefore(kids: HTMLCollection, i: number): number {
  while (i >= 0 && !isShown(kids[i]!)) i--;
  return i;
}

/** The first shown child whose bottom is below `y`, by binary search (boxes are in document order); `kids.length` when none. */
export function firstBelow(kids: HTMLCollection, y: number): number {
  let lo = 0;
  let hi = kids.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const j = shownFrom(kids, mid);
    if (j >= hi) hi = mid;
    else if (boxOf(kids[j]!).bottom > y) hi = mid;
    else lo = j + 1;
  }
  return shownFrom(kids, lo);
}

/** The next row after `e`: shown and not the placeholder. Null at the end. */
function nextRow(e: Element, marker: Element | null): HTMLElement | null {
  let n = e.nextElementSibling;
  while (n && ((marker !== null && n === marker) || !isShown(n))) n = n.nextElementSibling;
  return n as HTMLElement | null;
}

/** The first row of `parent`: shown and not the placeholder. Null when there is none. */
function firstRow(parent: Element, marker: Element | null): HTMLElement | null {
  let n = parent.firstElementChild;
  while (n && ((marker !== null && n === marker) || !isShown(n))) n = n.nextElementSibling;
  return n as HTMLElement | null;
}

const before = (row: HTMLElement): Place => ({ parent: row.parentElement as HTMLElement, before: row });
/**
 * The place right after `row`: before the next row that is shown, or the end of the row's parent. The keyboard drag
 * starts here.
 * @param row - A row or a group.
 * @param marker - The drop placeholder when it is in the page (it is not a row).
 */
export const placeAfter = (row: HTMLElement, marker: Element | null): Place => ({
  parent: row.parentElement as HTMLElement,
  before: nextRow(row, marker),
});

/** Whether two places are the same gap. */
export function samePlace(a: Place | null, b: Place | null): boolean {
  return a === b || (a !== null && b !== null && a.parent === b.parent && a.before === b.before);
}

/**
 * Where the placeholder stands now, named like any other place, or null when it is not in a list.
 * @param marker - The drop placeholder.
 */
export function placeOf(marker: Element): Place | null {
  const parent = marker.parentElement;
  return parent ? { parent, before: nextRow(marker, marker) } : null;
}

/**
 * The place for height `y` among the children of `parent`, or null to keep the place that is shown.
 * Over a row: its nearer half (`enter` may answer for rows that hold places of their own). Over the placeholder, or in a
 * gap next to it: null. In any other gap, and above the first row or below the last: the nearer side.
 */
function inList(
  ctx: PlaceContext,
  parent: HTMLElement,
  y: number,
  enter: (row: HTMLElement) => Place | null | undefined,
): Place | null {
  const { marker } = ctx;
  const kids = parent.children;
  const i = firstBelow(kids, y);
  const next = i < kids.length ? (kids[i] as HTMLElement) : null;
  const pi = shownBefore(kids, (next ? i : kids.length) - 1);
  const prev = pi >= 0 ? (kids[pi] as HTMLElement) : null;
  if (next && boxOf(next).top <= y) {
    if (marker !== null && next === marker) return null;
    const inner = enter(next);
    if (inner !== undefined) return inner;
    const box = boxOf(next);
    return y < (box.top + box.bottom) / 2 ? before(next) : placeAfter(next, marker);
  }
  if (marker !== null && (prev === marker || next === marker)) return null;
  if (!next && !prev) return null;
  if (!next) return placeAfter(prev!, marker);
  if (!prev) return before(next);
  const middle = (boxOf(prev).bottom + boxOf(next).top) / 2;
  return y < middle ? placeAfter(prev, marker) : before(next);
}

/** What a group offers to a pointer over it: before it, first in it, or null for the places among its rows. */
function overGroup(ctx: PlaceContext, group: HTMLElement, y: number): Place | null | undefined {
  if (ctx.isGroupDrag || group.classList.contains('collapsed')) return undefined;
  const header = group.querySelector<HTMLElement>('.tab-group-header');
  const content = group.querySelector<HTMLElement>('.tab-group-content');
  if (!header || !content) return undefined;
  const h = boxOf(header);
  if (y < h.bottom) {
    if (y < (h.top + h.bottom) / 2) return before(group);
    return { parent: content, before: firstRow(content, ctx.marker) };
  }
  return inList(ctx, content, y, () => undefined);
}

/**
 * The first row of the list that is not pinned, or null when every row is, and whether any shown row is pinned. Chrome
 * keeps pinned tabs first, so the pinned rows are a prefix of the shown rows and a binary search finds the end of it. A
 * pinned row that has not yet been moved to the front (Chrome's `onMoved` arrives a moment after the pin) only moves the
 * boundary, never throws. Read at every call, so a tab pinned during the drag counts.
 */
function pinnedBoundary(ctx: PlaceContext): { any: boolean; firstLoose: HTMLElement | null } {
  const { container, marker } = ctx;
  const kids = container.children;
  const isRowAt = (k: Element): boolean => isShown(k) && !(marker !== null && k === marker);
  const rowFrom = (i: number): number => {
    while (i < kids.length && !isRowAt(kids[i]!)) i++;
    return i;
  };
  const first = rowFrom(0);
  if (first >= kids.length || !isPinned(kids[first])) return { any: false, firstLoose: firstRow(container, marker) };
  let lo = first + 1;
  let hi = kids.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const j = rowFrom(mid);
    if (j >= hi) hi = mid;
    else if (isPinned(kids[j])) lo = j + 1;
    else hi = mid;
  }
  const loose = rowFrom(lo);
  return { any: true, firstLoose: loose < kids.length ? (kids[loose] as HTMLElement) : null };
}

/**
 * Whether Chrome takes a place. Chrome keeps pinned tabs before the others and puts a tab dropped on the wrong side of the
 * boundary at it (observed in Chrome for Testing 159, not stated on developer.chrome.com; the rule is in Chromium's
 * tab_strip_model.cc: https://chromium.googlesource.com/chromium/src/+/5369596de2bbd4cb130284f1aa271f1f0a12b75a/chrome/browser/ui/tabs/tab_strip_model.cc).
 * A pinned tab has the places among the pinned rows and the one before the first row that is not pinned; any other tab, and
 * a group, has the places from that one on, and every place inside a group (a pinned tab is never in a group).
 */
function isLegal(ctx: PlaceContext, place: Place, firstLoose: HTMLElement | null): boolean {
  const inGroup = place.parent !== ctx.container;
  if (sourceIsPinned(ctx))
    return (
      !inGroup && (place.before === null ? firstLoose === null : isPinned(place.before) || place.before === firstLoose)
    );
  return inGroup || place.before === null || !isPinned(place.before);
}

const sourceIsPinned = (ctx: PlaceContext): boolean => !ctx.isGroupDrag && isPinned(ctx.source);

/**
 * Whether `place` is on the right side of the pinned boundary, read from the page now. The boundary is only looked for when
 * a row is pinned, or the dragged row is: a pinned row that Chrome has not yet moved to the front (its `onMoved` comes a
 * moment after the pin) is not in the pinned prefix, and is still a pinned row with only the places before the first row.
 */
function isLegalNow(ctx: PlaceContext, place: Place): boolean {
  const { any, firstLoose } = pinnedBoundary(ctx);
  return (!any && !sourceIsPinned(ctx)) || isLegal(ctx, place, firstLoose);
}

/**
 * The nearest legal place to `place`: itself when Chrome takes it, else the one before the first row that is not pinned.
 * @param ctx - What the places depend on.
 * @param place - A place from `placeAt`'s search.
 */
function legalize(ctx: PlaceContext, place: Place): Place {
  if (isLegalNow(ctx, place)) return place;
  return { parent: ctx.container, before: pinnedBoundary(ctx).firstLoose };
}

/**
 * The place for a pointer at `y`, a height in document coordinates (`clientY + scrollY`), on the page as it is now.
 * - Over a row, the nearer half decides: the upper half is before it, the lower half (and the middle) after it.
 * - Over a group's header the upper half is before the group, the lower half is the first place in the group. A collapsed
 *   group, and every group when the drag is of a group, is one row: before or after it, never inside.
 * - Over the placeholder, or in a gap next to it, the place does not change (null). Any other gap gives its nearer side;
 *   above the first row and below the last it is the first and the last place.
 * - Hidden rows are skipped; boxes come from the layout, not from the glide that may be running (`layoutTop`).
 * - A place Chrome would not take (across the pinned boundary) is replaced by the nearest one it takes.
 * The placeholder pushes the rows after it, so a pointer in the band the placeholder occupies has two stable places by the
 * way it came; the caller shows the place it gets and the drop lands where the placeholder is shown.
 * @param ctx - What the places depend on.
 * @param y - Pointer height in document coordinates.
 * @returns The place, or null to keep the place that is shown (also for a list with no row).
 */
export function placeAt(ctx: PlaceContext, y: number): Place | null {
  const found = inList(ctx, ctx.container, y, (row) => (isOpenGroup(row) ? overGroup(ctx, row, y) : undefined));
  return found ? legalize(ctx, found) : null;
}

/**
 * Every place the dragged row can take, in the order of the list: before each row, inside each open group before each of
 * its rows and after the last one, and after the last row. A hidden row and the placeholder are not places. Places Chrome
 * would not take (across the pinned boundary) are left out. Same set as `placeAt` can return, so the keyboard drag and the
 * mouse drag offer the same places, with one exception: a list with no row shown (empty, or every row hidden) has the end
 * of the list as its one place here, and `placeAt` returns null for it (there is no row to point at). O(rows): called when
 * a key is pressed, not per frame.
 * @param ctx - What the places depend on.
 */
export function listPlaces(ctx: PlaceContext): Place[] {
  const { container, marker } = ctx;
  const places: Place[] = [];
  const boundary = pinnedBoundary(ctx);
  const add = (place: Place): void => {
    if ((!boundary.any && !sourceIsPinned(ctx)) || isLegal(ctx, place, boundary.firstLoose)) places.push(place);
  };
  for (let row = firstRow(container, marker); row; row = nextRow(row, marker)) {
    add(before(row));
    const content = isOpenGroup(row) && !ctx.isGroupDrag ? row.querySelector<HTMLElement>('.tab-group-content') : null;
    if (!content) continue;
    for (let tab = firstRow(content, marker); tab; tab = nextRow(tab, marker)) add(before(tab));
    add({ parent: content, before: null });
  }
  add({ parent: container, before: null });
  return places;
}

/** What a drop at the box does: nothing is offered there any more (`refused`), it leaves the row where it is (`stays`), or moves it. */
export type DropVerdict = 'refused' | 'stays' | 'moves';

/**
 * What a release or `Enter` does with the box where it stands now (M6 decisions 11 and 13). The box keeps its place until
 * the pointer or a key moves it, so the page can have changed under it: the group it is in folded, a tab beside it was
 * pinned, the row it was next to went. A box at a place that is not offered now is `refused`: the drag is cancelled and
 * nothing is sent to Chrome, the box is not moved to the nearest place. A box at the dragged row's own gap, right before
 * the row or right before the next shown row (hidden rows lie between them without changing the gap), is `stays`: the
 * row is not moved, so a hidden row next to it is not passed. Reads the page now; keeps nothing.
 * @param ctx - What the places depend on; `marker` is the box and `source` the dragged row or group.
 */
export function dropVerdict(ctx: PlaceContext): DropVerdict {
  const { marker, container, source } = ctx;
  if (!marker || !container.contains(marker) || !source?.isConnected) return 'refused';
  const place = placeOf(marker);
  if (!place || !isOffered(ctx, place)) return 'refused';
  const ownGap =
    place.parent === source.parentElement && (place.before === source || place.before === nextRow(source, marker));
  return ownGap ? 'stays' : 'moves';
}

/** Whether the page offers `place` now: in the list, or in an open group (never for a group drag), on the legal side of the pinned boundary. */
function isOffered(ctx: PlaceContext, place: Place): boolean {
  if (place.parent !== ctx.container) {
    const group = place.parent.parentElement;
    const inOpenGroup = place.parent.classList.contains('tab-group-content') && group !== null && isOpenGroup(group);
    if (ctx.isGroupDrag || !inOpenGroup) return false;
  }
  return isLegalNow(ctx, place);
}
