/**
 * The `onMoved` echo of a drop this page made (M3 review finding 11): only the moved tab's own event is skipped, once;
 * the event of any other tab is a foreign move and renders; a drop that Chrome rejected leaves no echo to wait for
 * and asks for a render of the real order.
 */
import { buildPage } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';
import { WINDOW_ID } from '../../helpers/fakeChrome';
import { logError } from '../../../src/js/lib/logging';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

const moved = { windowId: WINDOW_ID, fromIndex: 0, toIndex: 1 };

/** Three tabs; a mouse drop of tab 1 is played through the manager's own drop handler. */
async function setup() {
  const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }, { id: 3 }] });
  await page.tabManager.renderTabs(await chrome.tabs.query({ currentWindow: true }), page.groupManager);
  const dropHandler = (
    page.dragDropManager as unknown as {
      dropHandler: { handleDropLogic(el: HTMLElement, target: HTMLElement): void };
    }
  ).dropHandler;
  const line = (id: number) => page.container.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)!;
  const drop = async (id: number) => {
    dropHandler.handleDropLogic(line(id), page.container);
    await flushPromises();
  };
  const emitMoved = async (id: number) => {
    await Promise.all(page.fake.emit.tabMoved.emit(id, moved));
    await flushPromises();
  };
  return { ...page, drop, emitMoved };
}

describe("the echo of this page's own drop", () => {
  it('is skipped for the dropped tab, once', async () => {
    const page = await setup();
    await page.drop(1);
    await page.emitMoved(1);
    expect(page.debounceRender).not.toHaveBeenCalled();
    await page.emitMoved(1); // a second move of the same tab is somebody else's
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('is skipped when it arrives before the move call has answered', async () => {
    const page = await setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const original = (page.fake.tabs.move as jest.Mock).getMockImplementation()!;
    (page.fake.tabs.move as jest.Mock).mockImplementationOnce(async (...args: unknown[]) => {
      await gate;
      return original(...args);
    });
    await page.drop(1);
    await page.emitMoved(1);
    release();
    await flushPromises();
    expect(page.debounceRender).not.toHaveBeenCalled();
  });

  it('does not hide a move of another tab (a foreign move right after the drop)', async () => {
    const page = await setup();
    await page.drop(1);
    await page.emitMoved(3);
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('is only expected for 500 ms', async () => {
    const page = await setup();
    await page.drop(1);
    await jest.advanceTimersByTimeAsync(500);
    await page.emitMoved(1);
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });
});

describe('a drop that Chrome rejected', () => {
  it('waits for no echo and renders the real order', async () => {
    const page = await setup();
    (page.fake.tabs.move as jest.Mock).mockRejectedValueOnce(new Error('Tabs cannot be edited right now.'));
    await page.drop(1);
    expect(logError).toHaveBeenCalledWith('DropHandler', expect.any(String), expect.any(Error));
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
    await page.emitMoved(1); // a move of tab 1 by somebody else is not swallowed
    expect(page.debounceRender).toHaveBeenCalledTimes(2);
  });

  it('a failed ungroup renders too', async () => {
    const page = await setup();
    page.fake.state.tabs.get(1)!.groupId = 5;
    (page.fake.tabs.ungroup as jest.Mock).mockRejectedValueOnce(new Error('No tab with id: 1.'));
    await page.drop(1);
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });
});
