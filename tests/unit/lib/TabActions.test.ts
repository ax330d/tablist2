import { buildPage, renderList } from '../../helpers/page';
import { deferred, flushPromises } from '../../helpers/deferred';
import { logError } from '../../../src/js/lib/logging';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

async function setup() {
  const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }] });
  await renderList(page);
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

/**
 * M4 release review, finding 1: the tab moves to another window after Chrome answered one of the two reads and before
 * the action is sent. The page learns of the move by `onDetached`, which takes the line out of the list
 * (`removeTabLine`); the action must then not be sent. Chrome has no "act only if still in window W" call, so what is
 * checked is the last moment before the call, not the call itself.
 */
describe('an action does not reach a tab that left the window while it was being confirmed (finding 1)', () => {
  const CALLS: Array<[string, () => jest.Mock]> = [
    ['close', () => chrome.tabs.remove as jest.Mock],
    ['pin', () => chrome.tabs.update as jest.Mock],
    ['mute', () => chrome.tabs.update as jest.Mock],
    ['discard', () => chrome.tabs.discard as jest.Mock],
    ['reload', () => chrome.tabs.reload as jest.Mock],
  ];

  /** Holds the answer of one Chrome call (`after`: Chrome has answered, the page has not yet received it). */
  function holdAnswer(fn: jest.Mock, skip = 0) {
    const gate = deferred<void>();
    const real = fn.getMockImplementation()!;
    let seen = 0;
    fn.mockImplementation(async (...args: unknown[]) => {
      const answer = await real(...args);
      if (seen++ === skip) await gate.promise;
      return answer;
    });
    return gate;
  }

  const lastRead = (name: string) => (name === 'close' ? 1 : 0); // a close reads twice: before and after the animation

  it.each(CALLS)('%s: the tab read says window A, then it moves and its line goes', async (name, call) => {
    const page = await setup();
    const gate = holdAnswer(page.fake.tabs.get as jest.Mock, lastRead(name));
    page.line.querySelector(`.options-container-${name}`)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await page.settle();
    page.fake.state.tabs.get(1)!.windowId = 9;
    page.tabManager.removeTabLine(1);
    gate.resolve();
    await page.settle();
    expect(call()).not.toHaveBeenCalled();
  });

  it.each(CALLS)('%s: the window lookup is still pending when the tab moves', async (name, call) => {
    const page = await setup();
    const getCurrent = page.fake.windows.getCurrent as jest.Mock;
    const real = getCurrent.getMockImplementation()!;
    const gate = deferred<void>();
    let seen = 0;
    getCurrent.mockImplementation(async (...args: unknown[]) => {
      // The window lookup of a close after its animation is the second one; the others are the first.
      const answer = await real(...args);
      if (seen++ === lastRead(name)) await gate.promise;
      return answer;
    });
    page.line.querySelector(`.options-container-${name}`)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await page.settle();
    page.fake.state.tabs.get(1)!.windowId = 9;
    page.tabManager.removeTabLine(1);
    gate.resolve();
    await page.settle();
    expect(call()).not.toHaveBeenCalled();
  });

  it.each(CALLS)(
    '%s: a tab that Chrome reports in another window is not acted on, though its line is still shown',
    async (name, call) => {
      const page = await setup();
      page.fake.state.tabs.get(1)!.windowId = 9; // the move is known to Chrome, `onDetached` has not reached the page
      page.line.querySelector(`.options-container-${name}`)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await page.settle();
      expect(call()).not.toHaveBeenCalled();
      expect(page.line.isConnected).toBe(false);
    },
  );

  it('still closes a tab that stayed (the control)', async () => {
    const page = await setup();
    page.close();
    await page.settle();
    expect(page.fake.tabs.remove).toHaveBeenCalledWith(1);
  });

  // docs/design.md §5: the window is read first, then the tab. When Chrome moves the tab while the window read is
  // pending, the tab read that follows shows the new window even though the page has not handled `onDetached` (its
  // line is still shown). With the opposite order the stale window answer would pass the check.
  it.each(['pin', 'mute', 'discard', 'reload'] as const)(
    '%s: the tab moves while the window read is pending and its line is still shown',
    async (name) => {
      const page = await setup();
      const getCurrent = page.fake.windows.getCurrent as jest.Mock;
      const real = getCurrent.getMockImplementation()!;
      const gate = deferred<void>();
      let held = false;
      getCurrent.mockImplementation(async (...args: unknown[]) => {
        const answer = await real(...args);
        if (!held) {
          held = true;
          await gate.promise;
        }
        return answer;
      });
      const call =
        name === 'discard' ? page.fake.tabs.discard : name === 'reload' ? page.fake.tabs.reload : page.fake.tabs.update;
      page.line.querySelector(`.options-container-${name}`)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await flushPromises();
      page.fake.state.tabs.get(1)!.windowId = 9;
      gate.resolve();
      await page.settle();
      expect(call).not.toHaveBeenCalled();
    },
  );
});
