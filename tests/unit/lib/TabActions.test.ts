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
    // The check before the close finds the tab gone: no close is attempted, the line goes.
    expect(page.fake.tabs.remove).not.toHaveBeenCalled();
    expect(page.line.isConnected).toBe(false);
  });

  it('logs both errors when the close fails and the tab cannot be read either', async () => {
    const page = await setup();
    const tab = await chrome.tabs.get(1);
    (page.fake.tabs.remove as jest.Mock).mockRejectedValueOnce(new Error('close failed'));
    // Two presence checks (before the animation, before the close) succeed; the read after the failed close does not.
    (page.fake.tabs.get as jest.Mock)
      .mockResolvedValueOnce(tab)
      .mockResolvedValueOnce(tab)
      .mockRejectedValueOnce(new Error('get failed'));
    page.close();
    await page.settle();
    expect(page.line.isConnected).toBe(false);
    const messages = (logError as jest.Mock).mock.calls.map((c) => (c[2] as Error).message);
    expect(messages).toEqual(['close failed', 'get failed']);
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

describe('the other tab actions from the line buttons (docs/milestones/M3.md item 12)', () => {
  const click = (el: Element) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const button = (page: Awaited<ReturnType<typeof setup>>, name: string) =>
    page.line.querySelector(`.options-container-${name}`) as HTMLElement;

  it('switches to the tab when its favicon is clicked, and logs when the tab is gone', async () => {
    const page = await setup();
    click(page.line.querySelector('.favicon-container-image')!);
    await page.settle();
    expect(page.fake.tabs.update).toHaveBeenCalledWith(1, { active: true });
    expect(page.fake.state.tabs.get(1)!.active).toBe(true);

    page.fake.vanish(1);
    click(page.line.querySelector('.favicon-container-image')!);
    await page.settle();
    expect(logError).toHaveBeenCalledWith('TabActions', expect.stringContaining('1'), expect.any(Error));
  });

  it('does not switch to the tab while a dialog or popup is open (click or Enter on its favicon)', async () => {
    const page = await setup();
    document.getElementById('menu-help')!.setAttribute('open', '');
    const favicon = page.line.querySelector('.favicon-container-image')!;
    click(favicon);
    favicon.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await page.settle();
    expect(page.fake.tabs.update).not.toHaveBeenCalled();
  });

  it.each([
    ['pin', 'pinned', { pinned: true }, { pinned: true }],
    ['mute', 'muted', { mutedInfo: { muted: true } }, { muted: false }],
  ])('%s: toggles the state Chrome reports now, and logs when the tab is gone', async (name, _prop, tabProps, off) => {
    const page = await setup();
    click(button(page, name));
    await page.settle();
    const first = (page.fake.tabs.update as jest.Mock).mock.calls.at(-1)!;
    expect(first[0]).toBe(1);
    expect(Object.values(first[1])[0]).toBe(true);

    Object.assign(page.fake.state.tabs.get(1)!, tabProps);
    click(button(page, name));
    await page.settle();
    expect((page.fake.tabs.update as jest.Mock).mock.calls.at(-1)![1]).toEqual(
      name === 'pin' ? { pinned: false } : off,
    );

    page.fake.vanish(1);
    (logError as jest.Mock).mockClear();
    click(button(page, name));
    await page.settle();
    expect(logError).toHaveBeenCalledWith('TabActions', expect.stringContaining('1'), expect.any(Error));
  });

  it('discards the tab, and logs when the tab is gone', async () => {
    const page = await setup();
    click(button(page, 'discard'));
    await page.settle();
    expect(page.fake.state.tabs.get(1)!.discarded).toBe(true);

    page.fake.vanish(1);
    (page.fake.tabs.discard as jest.Mock).mockClear();
    click(button(page, 'discard'));
    await page.settle();
    expect(page.fake.tabs.discard).not.toHaveBeenCalled();
    expect(page.line.isConnected).toBe(false);
    expect(logError).toHaveBeenCalledWith('TabActions', expect.stringContaining('1'), expect.any(Error));
  });

  it('reloads the tab and marks the line, and logs when the tab is gone', async () => {
    const page = await setup();
    click(button(page, 'reload'));
    await page.settle();
    expect(page.fake.tabs.reload).toHaveBeenCalledWith(1);
    expect(page.line.classList.contains('reload')).toBe(true);

    page.fake.vanish(1);
    (page.fake.tabs.reload as jest.Mock).mockClear();
    click(button(page, 'reload'));
    await page.settle();
    expect(page.fake.tabs.reload).not.toHaveBeenCalled();
    expect(page.line.isConnected).toBe(false);
    expect(logError).toHaveBeenCalledWith('TabActions', expect.stringContaining('1'), expect.any(Error));
  });
});
