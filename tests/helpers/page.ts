/**
 * Builds the managers of the new tab page around a fake Chrome and the real markup, as `NewTabPage` does,
 * without rendering. A test file must mock `logging` and `Favicons` itself (see loggingMock.ts, faviconsMock.ts).
 */
import { DEFAULT_OPTIONS, type Options } from '../../src/js/lib/constants';
import { TabManager } from '../../src/js/lib/TabManager';
import { GroupManager } from '../../src/js/lib/GroupManager';
import { DragDropManager } from '../../src/js/lib/DragDropManager';
import { EventListenerManager } from '../../src/js/lib/EventListenerManager';
import { StorageFeed } from '../../src/js/lib/StorageFeed';
import { UIManager } from '../../src/js/lib/UIManager';
import { installFakeChrome, WINDOW_ID } from './fakeChrome';
import { loadPageDom } from './dom';

/** Creates the page. `tabs` are put into the fake window; `groupStates` is the session fold state. */
export function buildPage(
  opts: {
    options?: Partial<Options>;
    tabs?: Array<Partial<chrome.tabs.Tab> & { id: number }>;
    groupStates?: Record<number, boolean>;
  } = {},
) {
  const fake = installFakeChrome(opts.tabs ?? []);
  const container = loadPageDom();
  const options: Options = { ...DEFAULT_OPTIONS, ...opts.options };
  const debounceRender = jest.fn();
  const tabManager = new TabManager(container, options, debounceRender);
  const groupManager = new GroupManager(container, opts.groupStates ?? {}, options);
  const dragDropManager = new DragDropManager(container, groupManager);
  const feed = new StorageFeed(options);
  const uiManager = new UIManager(options, feed);
  new EventListenerManager(
    container,
    tabManager,
    groupManager,
    dragDropManager,
    uiManager,
    options,
    debounceRender,
    feed,
  );
  return { fake, feed, container, options, tabManager, groupManager, dragDropManager, uiManager, debounceRender };
}

/**
 * Renders the list as the page does: the stale-snapshot mark is taken first, then the tabs are asked for.
 * @param page - The managers from `buildPage`.
 * @param tabs - The tabs to render; by default all tabs of the fake window.
 * @returns How the render ended.
 */
export async function renderList(
  page: Pick<ReturnType<typeof buildPage>, 'tabManager' | 'groupManager'>,
  tabs?: chrome.tabs.Tab[],
) {
  const mark = { revision: page.tabManager.currentRevision(), windowId: WINDOW_ID };
  return page.tabManager.renderTabs(
    tabs ?? (await chrome.tabs.query({ currentWindow: true })),
    page.groupManager,
    mark,
  );
}
