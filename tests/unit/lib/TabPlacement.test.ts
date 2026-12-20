/**
 * Where a tab line goes in the list, on the DOM alone (the events that call it are covered in placementOrders.test.ts).
 * Round 6, R7 (Astra's re-review): a line that is already in its place is not taken out and put back, because that drops the
 * focus; a line that has to move keeps the focus if it held it, and nothing else loses it.
 */
import { TabPlacement } from '../../../src/js/lib/TabPlacement';

/** Rows 1, [2, 3] in a group 5, and 4, with indexes 0 to 3. */
function build() {
  document.body.innerHTML = `
    <div id="list">
      <div class="data-container" data-tab-id="1" data-tab-index="0" tabindex="-1"></div>
      <div class="tab-group-container" data-group-id="5"><div class="tab-group-content">
        <div class="data-container" data-tab-id="2" data-tab-index="1" tabindex="-1"></div>
        <div class="data-container" data-tab-id="3" data-tab-index="2" tabindex="-1"></div>
      </div></div>
      <div class="data-container" data-tab-id="4" data-tab-index="3" tabindex="-1"></div>
    </div>
    <button id="other"></button>`;
  const list = document.getElementById('list')!;
  const line = (id: number) => list.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)!;
  const groupManager = { adjustGroupHeight: jest.fn() };
  const placement = new TabPlacement(list, groupManager);
  const tab = (id: number, index: number, groupId = -1) => ({ id, index, groupId }) as chrome.tabs.Tab;
  const order = () => [...list.querySelectorAll('.data-container')].map((l) => (l as HTMLElement).dataset['tabId']);
  return { list, line, placement, tab, order, groupManager };
}

describe('a line that is in its place is left alone (R7)', () => {
  it('a line inside its group, in its slot: no node is moved and the focus stays', async () => {
    const { list, line, placement, tab } = build();
    line(3).focus();
    const seen = new MutationObserver(() => undefined);
    seen.observe(list, { childList: true, subtree: true });
    placement.place(line(3), tab(3, 2, 5));
    expect(seen.takeRecords()).toEqual([]);
    expect(document.activeElement).toBe(line(3));
  });

  it.each([
    ['at the end of the list', 4, 3, -1],
    ['at the top of the list', 1, 0, -1],
    ['first in its group', 2, 1, 5],
  ])('a top-level or group line %s: no node is moved', (_name, id, index, groupId) => {
    const { list, line, placement, tab } = build();
    const seen = new MutationObserver(() => undefined);
    seen.observe(list, { childList: true, subtree: true });
    placement.place(line(id), tab(id, index, groupId));
    expect(seen.takeRecords()).toEqual([]);
  });
});

describe('a line that has to move (R7)', () => {
  it('into a group: it goes there, and keeps the focus it held', () => {
    const { line, placement, tab, order } = build();
    line(1).focus();
    const focus = jest.spyOn(line(1), 'focus');
    placement.place(line(1), tab(1, 2, 5)); // after 3 in group 5
    expect(focus).toHaveBeenCalledWith({ preventScroll: true }); // the page does not jump to a line that something else moved
    expect(line(1).parentElement?.classList.contains('tab-group-content')).toBe(true);
    expect(order()).toEqual(['2', '3', '1', '4']);
    expect(document.activeElement).toBe(line(1));
  });

  it('out of a group: it goes to the top level behind the group', () => {
    const { line, placement, tab, order } = build();
    line(3).focus();
    placement.place(line(3), tab(3, 2)); // out of the group, before 4
    expect(line(3).parentElement?.id).toBe('list');
    expect(order()).toEqual(['1', '2', '3', '4']);
    expect(document.activeElement).toBe(line(3));
  });

  it('a line that did not hold the focus does not take it from the element that has it', () => {
    const { line, placement, tab } = build();
    const other = document.getElementById('other')!;
    other.focus();
    placement.place(line(1), tab(1, 2, 5));
    expect(document.activeElement).toBe(other);
  });

  it('a line that holds the focus in a child gives it back to that child', () => {
    const { line, placement, tab } = build();
    const button = document.createElement('button');
    line(1).append(button);
    button.focus();
    placement.place(line(1), tab(1, 2, 5));
    expect(document.activeElement).toBe(button);
  });
});

describe('the height limit of a group box that gets a line (round 8, A)', () => {
  it('measures the open box the line moved into', () => {
    const { line, placement, tab, groupManager } = build();
    placement.place(line(1), tab(1, 2, 5));
    expect(groupManager.adjustGroupHeight).toHaveBeenCalledTimes(1);
    expect(groupManager.adjustGroupHeight).toHaveBeenCalledWith(line(1).parentElement);
  });

  it('does not measure a folded group', () => {
    const { list, line, placement, tab, groupManager } = build();
    list.querySelector('.tab-group-container')!.classList.add('collapsed');
    placement.place(line(1), tab(1, 2, 5));
    expect(groupManager.adjustGroupHeight).not.toHaveBeenCalled();
  });

  it('does not measure when the line stays, or when it leaves a box', () => {
    const { line, placement, tab, groupManager } = build();
    placement.place(line(3), tab(3, 2, 5));
    placement.place(line(2), tab(2, 3, -1));
    expect(groupManager.adjustGroupHeight).not.toHaveBeenCalled();
  });
});
