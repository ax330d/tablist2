import { buildPage } from '../../helpers/page';
import { deferred, flushPromises } from '../../helpers/deferred';
import { logError } from '../../../src/js/lib/logging';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

async function setup() {
  const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }] });
  await page.tabManager.renderTabs(await chrome.tabs.query({ currentWindow: true }), page.groupManager);
  const line = page.container.querySelector('.data-container[data-tab-id="1"]') as HTMLElement;
  const close = () =>
    line.querySelector('.options-container-close')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const settle = async () => {
    await flushPromises();
    await jest.advanceTimersByTimeAsync(500);
    await flushPromises();
  };
  return { ...page, line, close, settle };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

describe('closing a tab from its line', () => {
  it('keeps the line until Chrome has closed the tab', async () => {
    const page = await setup();
    const closing = deferred<void>();
    (page.fake.tabs.remove as jest.Mock).mockReturnValueOnce(closing.promise);

    page.close();
    await page.settle();
    expect(page.line.isConnected).toBe(true);
    expect(page.line.classList.contains('disintegrate')).toBe(true);

    closing.resolve();
    await flushPromises();
    expect(page.line.isConnected).toBe(false);
  });

  it('removes the line when Chrome says the tab is already gone', async () => {
    const page = await setup();
    page.fake.vanish(1);
    page.close();
    await page.settle();
    expect(page.fake.tabs.remove).toHaveBeenCalledWith(1);
    expect(page.line.isConnected).toBe(false);
  });

  it('restores the line and logs when the close fails but the tab still exists', async () => {
    const page = await setup();
    (page.fake.tabs.remove as jest.Mock).mockRejectedValueOnce(new Error('Tabs cannot be edited right now.'));
    page.close();
    await page.settle();
    expect(page.line.isConnected).toBe(true);
    expect(page.line.classList.contains('disintegrate')).toBe(false);
    expect(logError).toHaveBeenCalledWith('TabActions', 'Failed to close tab 1', expect.any(Error));
  });
});
