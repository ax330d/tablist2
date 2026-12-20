/**
 * A stateful in-memory fake of the parts of `chrome.tabs`, `chrome.tabGroups`, `chrome.windows` and
 * `chrome.storage.onChanged` that TabList uses, in the promise form. `jest-webextension-mock` has no `tabGroups`
 * or `windows`, and its `tabs` API only works with callbacks.
 *
 * Calls on a tab or group that does not exist reject, as Chrome does. The message text
 * ("No tab with id: N.", "No group with id: N.") was verified in Chrome 158.0.8127.108 by the M3 review
 * (notes/2026-12-05-M3-review-report.md, "API facts"). The documentation does not promise these strings, so no
 * production code may match on them.
 * https://developer.chrome.com/docs/extensions/reference/api/tabs
 * https://developer.chrome.com/docs/extensions/reference/api/tabGroups
 *
 * What the fake models, and where it comes from:
 * - `tabs.query`: `currentWindow` is the window in `state.currentWindowId`; `windowId` filters by window
 *   (https://developer.chrome.com/docs/extensions/reference/api/tabs#method-query). Results are ordered by
 *   window, then strip index.
 * - `tabs.move`: within a window the neighbours shift and indexes stay 0..n-1; `index: -1` means "end of the
 *   window"; with `windowId` the tab goes to that window
 *   (https://developer.chrome.com/docs/extensions/reference/api/tabs#method-move, "index: The position to move
 *   the window to. Use -1 to place the tab at the end of the window").
 * - Returned objects are snapshots. Chrome returns structured copies across the extension boundary, so a test
 *   that keeps a result must not see later changes through it.
 * - `tab.groupId` is -1 (`chrome.tabGroups.TAB_GROUP_ID_NONE`) when ungrouped; a group with no tab left is
 *   removed from the model (https://developer.chrome.com/docs/extensions/reference/api/tabGroups#event-onRemoved:
 *   "... automatically because it contained zero tabs"). UNVERIFIED in the docs: a tab moved to another window
 *   leaves its group (the code under test never relies on the opposite).
 *
 * NOT modelled (unverified: not found on the developer.chrome.com pages above; real Chrome may differ, so no test
 * may rely on the fake for these):
 * - Chrome keeps a group's tabs together. Moving a tab into the middle of a group may add it to the group,
 *   moving one out may ungroup it, and `tabs.group` may move its tabs next to each other. The fake does none of
 *   this: `tabs.move` never changes `groupId` (except on a cross-window move), and `tabs.group` only sets it.
 * - Pinned tabs and their strip region, window types, incognito, `windows.create` options, `tab.active` changes
 *   caused by closing or moving. (`tabs.update({ active: true })` does leave one active tab per window.)
 *
 * Events are not fired by the fake's own calls; a test fires the event it wants with `emit.*`, in the order it
 * wants (Chrome's order across contexts is not guaranteed).
 */

/** An event with `addListener` and a test-only `emit`. */
export class FakeEvent<A extends unknown[]> {
  readonly listeners: Array<(...args: A) => unknown> = [];
  addListener = jest.fn((fn: (...args: A) => unknown) => {
    this.listeners.push(fn);
  });
  removeListener = jest.fn((fn: (...args: A) => unknown) => {
    const i = this.listeners.indexOf(fn);
    if (i !== -1) this.listeners.splice(i, 1);
  });
  hasListener = jest.fn((fn: (...args: A) => unknown) => this.listeners.includes(fn));
  /** Calls every listener; returns their results so a test can await the handlers. */
  emit(...args: A): unknown[] {
    return this.listeners.map((fn) => fn(...args));
  }
}

export const WINDOW_ID = 1;

export interface FakeChromeState {
  tabs: Map<number, chrome.tabs.Tab>;
  groups: Map<number, chrome.tabGroups.TabGroup>;
  windowIds: number[];
  /** The window `chrome.tabs.query({ currentWindow: true })` and `windows.getCurrent()` refer to. */
  currentWindowId: number;
}

/** A tab with sensible defaults; the caller says its index, which is a position in a window. */
function makeTab(partial: Partial<chrome.tabs.Tab> & { id: number; index: number }): chrome.tabs.Tab {
  return {
    windowId: WINDOW_ID,
    groupId: -1,
    active: false,
    pinned: false,
    highlighted: false,
    incognito: false,
    discarded: false,
    autoDiscardable: true,
    title: `Tab ${partial.id}`,
    url: `https://example.com/${partial.id}`,
    ...partial,
  } as chrome.tabs.Tab;
}

const noTab = (id: unknown) => new Error(`No tab with id: ${String(id)}.`);
const noGroup = (id: unknown) => new Error(`No group with id: ${String(id)}.`);

/** Installs the fake on `globalThis.chrome` and returns the model and the event emitters. */
export function installFakeChrome(initialTabs: Array<Partial<chrome.tabs.Tab> & { id: number }> = []) {
  const state: FakeChromeState = {
    tabs: new Map(),
    groups: new Map(),
    windowIds: [WINDOW_ID],
    currentWindowId: WINDOW_ID,
  };
  // A tab's default index is its position in its window, from 0 in the order given, as in Chrome; ids are not indexes.
  const given = new Map<number, number>();
  initialTabs.forEach((t) => {
    const windowId = t.windowId ?? WINDOW_ID;
    const position = given.get(windowId) ?? 0;
    given.set(windowId, position + 1);
    state.tabs.set(t.id, makeTab({ index: position, ...t }));
  });

  const emit = {
    tabCreated: new FakeEvent<[chrome.tabs.Tab]>(),
    tabUpdated: new FakeEvent<[number, chrome.tabs.OnUpdatedInfo, chrome.tabs.Tab]>(),
    tabRemoved: new FakeEvent<[number, chrome.tabs.OnRemovedInfo]>(),
    tabMoved: new FakeEvent<[number, chrome.tabs.OnMovedInfo]>(),
    tabAttached: new FakeEvent<[number, chrome.tabs.OnAttachedInfo]>(),
    tabDetached: new FakeEvent<[number, chrome.tabs.OnDetachedInfo]>(),
    tabReplaced: new FakeEvent<[number, number]>(),
    groupCreated: new FakeEvent<[chrome.tabGroups.TabGroup]>(),
    groupMoved: new FakeEvent<[chrome.tabGroups.TabGroup]>(),
    groupUpdated: new FakeEvent<[chrome.tabGroups.TabGroup]>(),
    groupRemoved: new FakeEvent<[chrome.tabGroups.TabGroup]>(),
    storageChanged: new FakeEvent<[Record<string, chrome.storage.StorageChange>, string]>(),
  };

  const getTab = (id: number) => {
    const tab = state.tabs.get(id);
    if (!tab) throw noTab(id);
    return tab;
  };
  const getGroup = (id: number) => {
    const group = state.groups.get(id);
    if (!group) throw noGroup(id);
    return group;
  };
  const sorted = () => [...state.tabs.values()].sort((a, b) => a.windowId - b.windowId || a.index - b.index);
  /** A copy, as Chrome hands out; tabs, groups and windows are plain JSON-like data. */
  const snap = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const inWindow = (windowId: number) => sorted().filter((t) => t.windowId === windowId);
  /** Renumbers the tabs of a window 0..n-1 in their current order. */
  const reindex = (windowId: number) => inWindow(windowId).forEach((t, i) => (t.index = i));
  /** Chrome closes a group when its last tab leaves it. */
  const dropEmptyGroups = () =>
    [...state.groups.keys()].forEach((id) => {
      if (![...state.tabs.values()].some((t) => t.groupId === id)) state.groups.delete(id);
    });
  /** Places `moving` (already in `windowId`'s order, minus themselves) at `index`; -1 is the end. */
  const placeAt = (windowId: number, moving: chrome.tabs.Tab[], index: number) => {
    const rest = inWindow(windowId).filter((t) => !moving.includes(t));
    const at = index < 0 || index > rest.length ? rest.length : index;
    rest.splice(at, 0, ...moving);
    rest.forEach((t, i) => {
      t.windowId = windowId;
      t.index = i;
    });
  };
  const asyncFn = <A extends unknown[], R>(fn: (...args: A) => R) =>
    jest.fn(async (...args: A): Promise<R> => fn(...args));

  const tabs = {
    get: asyncFn((id: number) => snap(getTab(id))),
    query: asyncFn((q: chrome.tabs.QueryInfo = {}) =>
      snap(
        sorted().filter(
          (t) =>
            (q.windowId === undefined || t.windowId === q.windowId) &&
            (q.currentWindow === undefined || (t.windowId === state.currentWindowId) === q.currentWindow) &&
            (q.active === undefined || t.active === q.active) &&
            (q.groupId === undefined || t.groupId === q.groupId),
        ),
      ),
    ),
    update: asyncFn((id: number, props: chrome.tabs.UpdateProperties) => {
      const tab = getTab(id);
      if (props.pinned !== undefined) tab.pinned = props.pinned;
      if (props.active !== undefined) {
        // One active tab per window: activating this one deactivates the others of its window
        // (https://developer.chrome.com/docs/extensions/reference/api/tabs#property-Tab-active).
        if (props.active) inWindow(tab.windowId).forEach((t) => (t.active = false));
        tab.active = props.active;
      }
      if (props.muted !== undefined) tab.mutedInfo = { muted: props.muted };
      return snap(tab);
    }),
    remove: asyncFn((ids: number | number[]) => {
      const list = Array.isArray(ids) ? ids : [ids];
      list.forEach(getTab);
      const windows = new Set(list.map((id) => getTab(id).windowId));
      list.forEach((id) => state.tabs.delete(id));
      windows.forEach(reindex);
      dropEmptyGroups();
    }),
    discard: asyncFn((id?: number) => {
      const tab = getTab(id as number);
      tab.discarded = true;
      return snap(tab);
    }),
    reload: asyncFn((id: number) => {
      getTab(id);
    }),
    move: asyncFn((ids: number | number[], props: chrome.tabs.MoveProperties) => {
      const list = Array.isArray(ids) ? ids : [ids];
      const moving = list.map(getTab);
      const targetWindow = props.windowId ?? moving[0]?.windowId ?? state.currentWindowId;
      const sources = new Set(moving.map((t) => t.windowId));
      moving.forEach((t) => {
        if (t.windowId !== targetWindow) t.groupId = -1;
      });
      placeAt(targetWindow, moving, props.index);
      sources.forEach((w) => w !== targetWindow && reindex(w));
      dropEmptyGroups();
      const result = snap(moving);
      return Array.isArray(ids) ? result : result[0];
    }),
    group: asyncFn((opts: { tabIds: number | number[]; groupId?: number }) => {
      const list = Array.isArray(opts.tabIds) ? opts.tabIds : [opts.tabIds];
      list.forEach(getTab);
      if (opts.groupId !== undefined) getGroup(opts.groupId);
      const groupId = opts.groupId ?? Math.max(0, ...state.groups.keys()) + 1;
      if (!state.groups.has(groupId)) {
        state.groups.set(groupId, {
          id: groupId,
          windowId: getTab(list[0] as number).windowId,
          collapsed: false,
          color: 'blue',
          title: '',
          shared: false,
        });
      }
      list.forEach((id) => (getTab(id).groupId = groupId));
      dropEmptyGroups();
      return groupId;
    }),
    ungroup: asyncFn((ids: number | number[]) => {
      const list = Array.isArray(ids) ? ids : [ids];
      list.forEach(getTab);
      list.forEach((id) => (getTab(id).groupId = -1));
      dropEmptyGroups();
    }),
    onCreated: emit.tabCreated,
    onUpdated: emit.tabUpdated,
    onRemoved: emit.tabRemoved,
    onMoved: emit.tabMoved,
    onAttached: emit.tabAttached,
    onDetached: emit.tabDetached,
    onReplaced: emit.tabReplaced,
  };

  const tabGroups = {
    get: asyncFn((id: number) => snap(getGroup(id))),
    query: asyncFn((q: { windowId?: number } = {}) =>
      snap([...state.groups.values()].filter((g) => q.windowId === undefined || g.windowId === q.windowId)),
    ),
    update: asyncFn((id: number, props: { title?: string; collapsed?: boolean }) => {
      const group = getGroup(id);
      if (props.title !== undefined) group.title = props.title;
      if (props.collapsed !== undefined) group.collapsed = props.collapsed;
      return snap(group);
    }),
    move: asyncFn((id: number, props: { index: number; windowId?: number }) => {
      const group = getGroup(id);
      const members = sorted().filter((t) => t.groupId === id);
      const sources = new Set(members.map((t) => t.windowId));
      const targetWindow = props.windowId ?? group.windowId;
      group.windowId = targetWindow;
      placeAt(targetWindow, members, props.index);
      sources.forEach((w) => w !== targetWindow && reindex(w));
      return snap(group);
    }),
    onCreated: emit.groupCreated,
    onMoved: emit.groupMoved,
    onUpdated: emit.groupUpdated,
    onRemoved: emit.groupRemoved,
  };

  const windows = {
    getCurrent: asyncFn(() => ({ id: state.currentWindowId }) as chrome.windows.Window),
    getAll: asyncFn(
      () =>
        snap(
          state.windowIds.map((id) => ({
            id,
            incognito: false,
            tabs: inWindow(id),
          })),
        ) as chrome.windows.Window[],
    ),
    create: asyncFn(() => {
      const id = Math.max(...state.windowIds) + 1;
      state.windowIds.push(id);
      return { id } as chrome.windows.Window;
    }),
  };

  const c = chrome as unknown as Record<string, unknown>;
  Object.assign(c['tabs'] as object, tabs);
  c['tabGroups'] = tabGroups;
  c['windows'] = windows;
  (c['storage'] as Record<string, unknown>)['onChanged'] = emit.storageChanged;

  return {
    state,
    emit,
    tabs,
    tabGroups,
    windows,
    addTab: (t: Partial<chrome.tabs.Tab> & { id: number }) => {
      const windowId = t.windowId ?? WINDOW_ID;
      const tab = makeTab({ index: [...state.tabs.values()].filter((o) => o.windowId === windowId).length, ...t });
      state.tabs.set(tab.id as number, tab);
      return tab;
    },
    addGroup: (g: Partial<chrome.tabGroups.TabGroup> & { id: number }) => {
      const group = {
        windowId: WINDOW_ID,
        collapsed: false,
        color: 'blue',
        title: '',
        ...g,
      } as chrome.tabGroups.TabGroup;
      state.groups.set(group.id, group);
      return group;
    },
    /** Removes a tab from the model (as if Chrome closed it) without firing any event. */
    vanish: (id: number) => state.tabs.delete(id),
  };
}

export type FakeChrome = ReturnType<typeof installFakeChrome>;
