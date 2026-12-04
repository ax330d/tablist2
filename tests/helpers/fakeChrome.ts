/**
 * A stateful in-memory fake of the parts of `chrome.tabs`, `chrome.tabGroups`, `chrome.windows` and
 * `chrome.storage.onChanged` that TabList uses, in the promise form. `jest-webextension-mock` has no `tabGroups`
 * or `windows`, and its `tabs` API only works with callbacks.
 *
 * Calls on a tab or group that does not exist reject, as Chrome does. The message text
 * ("No tab with id: N.", "No group with id: N.") is copied from memory of Chromium and is UNVERIFIED: the
 * documentation does not list it, so no production code may match on it.
 * https://developer.chrome.com/docs/extensions/reference/api/tabs
 * https://developer.chrome.com/docs/extensions/reference/api/tabGroups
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
}

/** Adds a tab to the fake window with sensible defaults. */
function makeTab(partial: Partial<chrome.tabs.Tab> & { id: number }): chrome.tabs.Tab {
  return {
    index: partial.id,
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
  const state: FakeChromeState = { tabs: new Map(), groups: new Map(), windowIds: [WINDOW_ID] };
  initialTabs.forEach((t) => state.tabs.set(t.id, makeTab(t)));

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
  const sorted = () => [...state.tabs.values()].sort((a, b) => a.index - b.index);
  const asyncFn = <A extends unknown[], R>(fn: (...args: A) => R) =>
    jest.fn(async (...args: A): Promise<R> => fn(...args));

  const tabs = {
    get: asyncFn((id: number) => getTab(id)),
    query: asyncFn((q: chrome.tabs.QueryInfo = {}) =>
      sorted().filter(
        (t) =>
          (q.windowId === undefined || t.windowId === q.windowId) && (q.active === undefined || t.active === q.active),
      ),
    ),
    update: asyncFn((id: number, props: chrome.tabs.UpdateProperties) => {
      const tab = getTab(id);
      if (props.pinned !== undefined) tab.pinned = props.pinned;
      if (props.active !== undefined) tab.active = props.active;
      if (props.muted !== undefined) tab.mutedInfo = { muted: props.muted };
      return tab;
    }),
    remove: asyncFn((ids: number | number[]) => {
      const list = Array.isArray(ids) ? ids : [ids];
      list.forEach(getTab);
      list.forEach((id) => state.tabs.delete(id));
    }),
    discard: asyncFn((id?: number) => {
      const tab = getTab(id as number);
      tab.discarded = true;
      return tab;
    }),
    reload: asyncFn((id: number) => {
      getTab(id);
    }),
    move: asyncFn((ids: number | number[], props: chrome.tabs.MoveProperties) => {
      const list = Array.isArray(ids) ? ids : [ids];
      const moved = list.map((id) => {
        const tab = getTab(id);
        tab.index = props.index;
        if (props.windowId !== undefined) tab.windowId = props.windowId;
        return tab;
      });
      return Array.isArray(ids) ? moved : moved[0];
    }),
    group: asyncFn((opts: { tabIds: number | number[]; groupId?: number }) => {
      const list = Array.isArray(opts.tabIds) ? opts.tabIds : [opts.tabIds];
      list.forEach(getTab);
      if (opts.groupId !== undefined) getGroup(opts.groupId);
      const groupId = opts.groupId ?? Math.max(0, ...state.groups.keys()) + 1;
      if (!state.groups.has(groupId)) {
        state.groups.set(groupId, {
          id: groupId,
          windowId: WINDOW_ID,
          collapsed: false,
          color: 'blue',
          title: '',
          shared: false,
        });
      }
      list.forEach((id) => (getTab(id).groupId = groupId));
      return groupId;
    }),
    ungroup: asyncFn((ids: number | number[]) => {
      const list = Array.isArray(ids) ? ids : [ids];
      list.forEach(getTab);
      list.forEach((id) => (getTab(id).groupId = -1));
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
    get: asyncFn((id: number) => getGroup(id)),
    query: asyncFn((q: { windowId?: number } = {}) =>
      [...state.groups.values()].filter((g) => q.windowId === undefined || g.windowId === q.windowId),
    ),
    update: asyncFn((id: number, props: { title?: string; collapsed?: boolean }) => {
      const group = getGroup(id);
      if (props.title !== undefined) group.title = props.title;
      if (props.collapsed !== undefined) group.collapsed = props.collapsed;
      return group;
    }),
    move: asyncFn((id: number, props: { index: number; windowId?: number }) => {
      const group = getGroup(id);
      if (props.windowId !== undefined) group.windowId = props.windowId;
      return group;
    }),
    onCreated: emit.groupCreated,
    onMoved: emit.groupMoved,
    onUpdated: emit.groupUpdated,
    onRemoved: emit.groupRemoved,
  };

  const windows = {
    getCurrent: asyncFn(() => ({ id: WINDOW_ID }) as chrome.windows.Window),
    getAll: asyncFn(
      () =>
        state.windowIds.map((id) => ({
          id,
          incognito: false,
          tabs: sorted().filter((t) => t.windowId === id),
        })) as chrome.windows.Window[],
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
      const tab = makeTab(t);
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
