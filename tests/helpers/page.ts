/**
 * Builds the managers of the new tab page around a fake Chrome and the real markup, as `NewTabPage` does,
 * without rendering. A test file must mock `logging` and `Favicons` itself (see loggingMock.ts, faviconsMock.ts).
 */
import { DEFAULT_OPTIONS, type Options } from '../../src/js/lib/constants';
import { TabManager } from '../../src/js/lib/TabManager';
import { GroupManager } from '../../src/js/lib/GroupManager';
import { DragDropManager } from '../../src/js/lib/DragDropManager';
import { EventListenerManager } from '../../src/js/lib/EventListenerManager';
import { UIManager } from '../../src/js/lib/UIManager';
import { installFakeChrome } from './fakeChrome';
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
  const tabManager = new TabManager(container, options);
  const groupManager = new GroupManager(container, opts.groupStates ?? {}, options);
  const dragDropManager = new DragDropManager(container, groupManager);
  const uiManager = new UIManager(options);
  const debounceRender = jest.fn();
  new EventListenerManager(container, tabManager, groupManager, dragDropManager, uiManager, options, debounceRender);
  return { fake, container, options, tabManager, groupManager, dragDropManager, uiManager, debounceRender };
}
