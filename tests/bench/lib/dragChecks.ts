/**
 * What the drag cases of the benchmark check about the end of a drag, read from the page's layout and from Chrome and
 * never from the extension's own code: where the drop placeholder is against the pointer, and where a drop at that
 * place must leave the tabs. Does not drive a drag (see scenarios.ts) and does not time anything.
 */
import type { Page } from 'puppeteer';
import type { Session } from '../../browser/helpers/session';
import { waitForValue } from '../../browser/helpers/wait';

/** A tab of the driver's window as Chrome has it. */
export interface WindowTab {
  id: number;
  index: number;
  groupId: number;
}

/** The window's tabs in Chrome's order. https://developer.chrome.com/docs/extensions/reference/api/tabs#method-query */
export function windowTabs(s: Session): Promise<WindowTab[]> {
  return s.run(async () =>
    (await chrome.tabs.query({ currentWindow: true }))
      .sort((a, b) => a.index - b.index)
      .map((t) => ({ id: t.id as number, index: t.index, groupId: t.groupId })),
  );
}

/** What the layout says about the placeholder for a pointer held at one height. */
export interface PlaceReport {
  /** Whether the list has a drop placeholder. */
  shown: boolean;
  /** Distance from the pointer to the placeholder's box, in px (0: the pointer is over it). */
  awayPx: number;
  /** The distance between the tops of two neighbouring rows, in px. */
  pitchPx: number;
  /** The tab rows before the placeholder in the document, without the dragged one, in order. */
  idsBefore: number[];
  /** The group the placeholder is in (`-1`: none, the top level of the list). */
  groupId: number;
}

/**
 * Reads the placeholder against the rows' boxes, with the page at rest. Runs in the page, uses only the DOM:
 * `#tabs-container .drop-placeholder`, `.data-container[data-tab-id]` and `.tab-group-container[data-group-id]`.
 * https://developer.mozilla.org/en-US/docs/Web/API/Element/getBoundingClientRect
 */
export function readPlace(page: Page, sourceId: number, pointerY: number): Promise<PlaceReport> {
  return page.evaluate(
    (sourceId, y) => {
      const list = document.getElementById('tabs-container') as HTMLElement;
      const placeholder = list.querySelector('.drop-placeholder');
      const rows = Array.from(list.querySelectorAll<HTMLElement>('.data-container[data-tab-id]'));
      const tops: number[] = [];
      for (const row of rows) {
        const next = row.nextElementSibling;
        if (tops.length < 12 && next instanceof HTMLElement && next.dataset['tabId'] !== undefined) {
          const a = row.getBoundingClientRect();
          const b = next.getBoundingClientRect();
          if (a.height > 0 && b.height > 0) tops.push(b.top - a.top);
        }
      }
      tops.sort((a, b) => a - b);
      const pitchPx = tops[Math.floor(tops.length / 2)] ?? 0;
      if (!placeholder) return { shown: false, awayPx: Infinity, pitchPx, idsBefore: [], groupId: -1 };
      const box = placeholder.getBoundingClientRect();
      const awayPx = y < box.top ? box.top - y : y > box.bottom ? y - box.bottom : 0;
      const idsBefore = rows
        .filter(
          (r) =>
            r.dataset['tabId'] !== String(sourceId) &&
            placeholder.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_PRECEDING,
        )
        .map((r) => Number(r.dataset['tabId']));
      const group = placeholder.closest<HTMLElement>('.tab-group-container');
      return { shown: true, awayPx, pitchPx, idsBefore, groupId: group ? Number(group.dataset['groupId']) : -1 };
    },
    sourceId,
    pointerY,
  );
}

/**
 * Throws unless the placeholder is shown and within one row's pitch of the pointer: the place under the pointer, with
 * the one row of lag the placeholder has by design (it moves on when the pointer is a gap further, docs/design.md §5).
 * A placeholder left where it was before the page scrolled or tabs closed is rows away.
 */
export function assertPlaceUnderPointer(what: string, place: PlaceReport): void {
  if (!place.shown) throw new Error(`${what}: no drop placeholder at the end; the run is invalid`);
  if (!(place.pitchPx > 0)) throw new Error(`${what}: the rows have no pitch to measure the placeholder against`);
  if (place.awayPx > place.pitchPx)
    throw new Error(
      `${what}: the placeholder is ${Math.round(place.awayPx)} px from the pointer, more than a row (${Math.round(place.pitchPx)} px); the run is invalid`,
    );
}

/**
 * What a drop at the placeholder must leave: the tabs without the dragged one keep their order and groups, the dragged
 * one is put after `place.idsBefore` and takes the group the placeholder is in.
 */
export function expectedAfterDrop(before: WindowTab[], sourceId: number, place: PlaceReport): WindowTab[] {
  const others = before.filter((t) => t.id !== sourceId);
  const k = place.idsBefore.length;
  if (others.slice(0, k).some((t, i) => t.id !== place.idsBefore[i]))
    throw new Error('the rows before the placeholder are not the first tabs of Chrome, in order');
  const source = { id: sourceId, index: 0, groupId: place.groupId };
  return [...others.slice(0, k), source, ...others.slice(k)].map((t, index) => ({ ...t, index }));
}

const show = (tabs: WindowTab[]): string[] => tabs.map((t) => `${t.id}@${t.index}/group ${t.groupId}`);

/** Waits until Chrome's tabs are exactly `expected` (order, positions, groups), or throws with both. */
export async function expectWindow(s: Session, what: string, expected: WindowTab[]): Promise<void> {
  try {
    await waitForValue(async () => show(await windowTabs(s)), show(expected));
  } catch (err) {
    const actual = await windowTabs(s);
    const wrong = show(actual).filter((t, i) => t !== show(expected)[i]);
    throw new Error(
      `${what}: Chrome's tabs are not as expected (${wrong.length} differ, first ${wrong[0]}; ${actual.length} tabs, ${expected.length} expected): ${String(err).slice(0, 200)}`,
    );
  }
}

/** Puts the dragged tab back where it was (out of any group, at its index) and waits until the window is as `before`. */
export async function restoreWindow(s: Session, what: string, before: WindowTab[], sourceId: number): Promise<void> {
  const home = before.find((t) => t.id === sourceId) as WindowTab;
  await s.run(
    async (id, index) => {
      await chrome.tabs.ungroup(id); // https://developer.chrome.com/docs/extensions/reference/api/tabs#method-ungroup
      await chrome.tabs.move(id, { index });
    },
    sourceId,
    home.index,
  );
  await expectWindow(s, `${what}, after putting the dragged tab back`, before);
}
