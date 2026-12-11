/**
 * How a tab's row is named and found (TabRow): the id and `data-tab-id` always name the same tab, no two rows share an
 * id, and every event that looks a row up (created, updated, replaced, removed) finds it by that id.
 */
import { buildPage, renderList } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';
import { WINDOW_ID } from '../../helpers/fakeChrome';
import { findRow, rowIdOf, setRowTabId } from '../../../src/js/lib/TabRow';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

/** Tabs 1, 2 (ungrouped) and 3, 4 (group 5), rendered. */
async function setup() {
  const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }, { id: 3, groupId: 5 }, { id: 4, groupId: 5 }] });
  page.fake.addGroup({ id: 5, title: 'Reading' });
  await renderList(page);
  await flushPromises();
  const rows = () => [...page.container.querySelectorAll<HTMLElement>('.data-container')];
  const title = (id: number) => findRow(id)?.querySelector('.text-container-title')?.textContent;
  return { ...page, rows, title };
}

/** The two names of every row must agree, and each id must be used once. */
function expectRowsConsistent(rows: HTMLElement[]): void {
  expect(rows.map((r) => r.id)).toEqual(rows.map((r) => `tab-${r.dataset['tabId']}`));
  expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  expect(document.querySelectorAll('[id^="tab-"]')).toHaveLength(rows.length);
}

describe('setRowTabId and findRow', () => {
  it('names a row after its tab in both places and finds it only while it is in the document', () => {
    const row = document.createElement('div');
    setRowTabId(row, 7);
    expect(row.id).toBe(rowIdOf(7));
    expect(row.dataset['tabId']).toBe('7');
    expect(findRow(7)).toBeNull(); // not in the document yet
    document.body.append(row);
    expect(findRow(7)).toBe(row);
    row.remove();
    expect(findRow(7)).toBeNull();
  });

  it('looks a row up by its id, not by scanning the attribute', () => {
    const row = document.createElement('div');
    row.dataset['tabId'] = '7'; // no id: not a row TabRow named
    document.body.append(row);
    expect(findRow(7)).toBeNull();
    row.remove();
  });

  it('renames a row without leaving the old name behind', () => {
    const row = document.createElement('div');
    document.body.append(row);
    setRowTabId(row, 7);
    setRowTabId(row, 8);
    expect(findRow(7)).toBeNull();
    expect(findRow(8)).toBe(row);
    expect(row.dataset['tabId']).toBe('8');
    row.remove();
  });

  it('uses an id that no other id of the page has the form of', () => {
    expect(rowIdOf(12)).toBe('tab-12');
    expect(rowIdOf(12)).not.toMatch(/^(menu|group|window)-/);
  });
});

describe('the rows of a rendered list', () => {
  it('have an id that matches their tab, each used once, grouped rows too', async () => {
    const page = await setup();
    expect(page.rows()).toHaveLength(4);
    expectRowsConsistent(page.rows());
    for (const id of [1, 2, 3, 4]) expect(findRow(id)?.dataset['tabId']).toBe(String(id));
  });

  it('stay consistent after a second render (the old rows are gone, not duplicated)', async () => {
    const page = await setup();
    await renderList(page);
    await flushPromises();
    expect(page.rows()).toHaveLength(4);
    expectRowsConsistent(page.rows());
  });
});

describe('events find the row by id', () => {
  it('a created tab gets a row that is found, in the list and in a group', async () => {
    const page = await setup();
    await Promise.all(page.fake.emit.tabCreated.emit(page.fake.addTab({ id: 6, index: 1 })));
    await Promise.all(page.fake.emit.tabCreated.emit(page.fake.addTab({ id: 7, index: 4, groupId: 5 })));
    await flushPromises();
    expect(findRow(6)).not.toBeNull();
    expect(findRow(7)?.closest('.tab-group-container')?.getAttribute('data-group-id')).toBe('5');
    expectRowsConsistent(page.rows());
  });

  it('an updated tab reaches its row, and an update for a tab without a row changes nothing', async () => {
    const page = await setup();
    const tab = { ...page.fake.state.tabs.get(2)!, title: 'Changed' };
    await Promise.all(page.fake.emit.tabUpdated.emit(2, { title: 'Changed' }, tab));
    expect(page.title(2)).toBe('Changed');
    const stranger = { ...tab, id: 99, title: 'Stranger' };
    await Promise.all(page.fake.emit.tabUpdated.emit(99, { title: 'Stranger' }, stranger));
    expect(page.rows()).toHaveLength(4);
    expect(findRow(99)).toBeNull();
  });

  it('a removed tab loses its row and its id', async () => {
    const page = await setup();
    page.fake.vanish(2);
    await Promise.all(page.fake.emit.tabRemoved.emit(2, { windowId: WINDOW_ID, isWindowClosing: false }));
    await flushPromises();
    expect(findRow(2)).toBeNull();
    expect(document.getElementById('tab-2')).toBeNull();
    expectRowsConsistent(page.rows());
  });
});

describe('a replaced tab', () => {
  it('moves its row to the new id: the old id is gone, both names agree, no row is added', async () => {
    const page = await setup();
    const row = findRow(2)!;
    page.fake.addTab({ id: 20, index: 1, title: 'Prerendered' });
    page.fake.vanish(2);
    page.fake.emit.tabReplaced.emit(20, 2);
    await flushPromises();
    expect(findRow(2)).toBeNull();
    expect(findRow(20)).toBe(row);
    expect(row.dataset['tabId']).toBe('20');
    expect(page.title(20)).toBe('Prerendered');
    expect(page.rows()).toHaveLength(4);
    expectRowsConsistent(page.rows());
  });

  it('receives the updates of the new id, and ignores those of the old id', async () => {
    const page = await setup();
    page.fake.addTab({ id: 20, index: 1, title: 'Prerendered' });
    page.fake.vanish(2);
    page.fake.emit.tabReplaced.emit(20, 2);
    await flushPromises();
    const fresh = { ...page.fake.state.tabs.get(20)!, title: 'Loaded' };
    await Promise.all(page.fake.emit.tabUpdated.emit(20, { title: 'Loaded' }, fresh));
    expect(page.title(20)).toBe('Loaded');
    const stale = { ...fresh, id: 2, title: 'Old tab' };
    await Promise.all(page.fake.emit.tabUpdated.emit(2, { title: 'Old tab' }, stale));
    expect(page.title(20)).toBe('Loaded');
    expect(findRow(2)).toBeNull();
  });
});
