/**
 * Listeners have an owner and are registered once: not per render, per drag, per favicon update or per popup open
 * (docs/milestones/M3.md item 5, P2, P10, P9, P12).
 */
import { DragDropManager } from '../../../src/js/lib/DragDropManager';
import { FaviconHandler } from '../../../src/js/lib/Favicons';
import { logError } from '../../../src/js/lib/logging';
import { buildPage } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
  document.body.innerHTML = '';
});

async function render(page: ReturnType<typeof buildPage>) {
  await page.tabManager.renderTabs(await chrome.tabs.query({ currentWindow: true }), page.groupManager);
}

describe('P2: keyboard navigation is registered once, not per render', () => {
  it('adds no container keydown or document focusin listener on later renders', async () => {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }] });
    const containerAdd = jest.spyOn(page.container, 'addEventListener');
    const documentAdd = jest.spyOn(document, 'addEventListener');

    await render(page);
    await render(page);
    await render(page);

    const registered = (spy: jest.SpyInstance, type: string) => spy.mock.calls.filter((c) => c[0] === type).length;
    expect(registered(containerAdd, 'keydown')).toBe(0);
    expect(registered(documentAdd, 'focusin')).toBe(0);
    containerAdd.mockRestore();
    documentAdd.mockRestore();
  });

  it('one ArrowRight is handled once after several renders, with no duplicate-event workaround', async () => {
    const page = buildPage({ tabs: [{ id: 1 }, { id: 2 }] });
    await render(page);
    await render(page);
    await render(page);
    const line = page.container.querySelector('.data-container') as HTMLElement;
    line.focus();

    line.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));

    expect(line.querySelector('.options-container')!.classList.contains('options-open')).toBe(true);
    expect(logError).not.toHaveBeenCalledWith('TabKeyboardNavigation', 'Duplicate event', expect.anything());
  });
});

describe('P10: the drag listener is registered once', () => {
  it('runs the drag handler once per drag event after three drag starts', async () => {
    const handleDrag = jest.spyOn(DragDropManager.prototype as unknown as { handleDrag(): void }, 'handleDrag');
    const page = buildPage({ tabs: [{ id: 1 }] });
    await render(page);
    const line = page.container.querySelector('.data-container') as HTMLElement;
    const handle = line.querySelector('.drag-handle') as HTMLElement;
    const fire = (type: string, extra: object = {}) => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(e, { dataTransfer: { setData: jest.fn(), setDragImage: jest.fn() }, clientY: 100 }, extra);
      handle.dispatchEvent(e);
    };

    for (let i = 0; i < 3; i++) {
      fire('dragstart');
      fire('dragend');
    }
    fire('dragstart');
    handleDrag.mockClear();
    fire('drag');

    expect(handleDrag).toHaveBeenCalledTimes(1);
    handleDrag.mockRestore();
  });
});

describe('P9: favicon click is one listener however often the favicon changes', () => {
  it('activates the tab once after the favicon was updated three times', async () => {
    const page = buildPage({ tabs: [{ id: 1, url: 'https://example.com/' }] });
    await render(page);
    const line = page.container.querySelector('.data-container') as HTMLElement;
    const favicon = line.querySelector('.favicon-container-image') as HTMLImageElement;
    const handler = (FaviconHandler as jest.Mock).mock.results.at(-1)!.value as { faviconURL: jest.Mock };
    const tab = page.fake.state.tabs.get(1)!;

    for (const n of [1, 2, 3]) {
      handler.faviconURL.mockResolvedValueOnce(`https://favicons.test/${n}.png`);
      await page.tabManager.updateTabContent(line, tab);
    }
    expect(favicon.src).toBe('https://favicons.test/3.png');
    (page.fake.tabs.update as jest.Mock).mockClear();

    favicon.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();

    expect(page.fake.tabs.update).toHaveBeenCalledTimes(1);
    expect(page.fake.tabs.update).toHaveBeenCalledWith(1, { active: true });
  });

  it('activates the tab once on Enter on the favicon', async () => {
    const page = buildPage({ tabs: [{ id: 1 }] });
    await render(page);
    const favicon = page.container.querySelector('.favicon-container-image') as HTMLElement;
    favicon.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushPromises();
    expect(page.fake.tabs.update).toHaveBeenCalledTimes(1);
  });
});
