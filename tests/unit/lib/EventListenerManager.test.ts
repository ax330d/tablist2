import { DEFAULT_OPTIONS } from '../../../src/js/lib/constants';
import { buildPage } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';
import { WINDOW_ID } from '../../helpers/fakeChrome';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

import { logError } from '../../../src/js/lib/logging';

const defaultsBefore = JSON.stringify(DEFAULT_OPTIONS);

afterEach(() => {
  expect(JSON.stringify(DEFAULT_OPTIONS)).toBe(defaultsBefore);
  jest.clearAllMocks();
});

describe('tabGroups.onRemoved', () => {
  it('forgets the fold state of the removed group, in the stored map too (A10)', async () => {
    const page = buildPage({ groupStates: { 5: true, 6: false } });
    await chrome.storage.session.set({ groupStates: { 5: true, 6: false } });
    const save = chrome.storage.session.set as jest.Mock;

    page.fake.emit.groupRemoved.emit({ id: 5, windowId: WINDOW_ID } as chrome.tabGroups.TabGroup);
    await flushPromises();

    expect(page.groupManager.groupStates).toEqual({ 6: false });
    expect(save).toHaveBeenCalledWith({ groupStates: { 6: false } });
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('ignores a group of another window', async () => {
    const page = buildPage({ groupStates: { 5: true } });
    page.fake.emit.groupRemoved.emit({ id: 5, windowId: 99 } as chrome.tabGroups.TabGroup);
    await flushPromises();
    expect(page.groupManager.groupStates).toEqual({ 5: true });
  });
});

describe('storage.onChanged for sync settings', () => {
  const change = (changes: Record<string, Partial<chrome.storage.StorageChange>>) => {
    return changes as Record<string, chrome.storage.StorageChange>;
  };

  it('applies a known key and re-renders', () => {
    const page = buildPage();
    page.fake.emit.storageChanged.emit(change({ show_full_url: { newValue: true } }), 'sync');
    expect(page.options.show_full_url).toBe(true);
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('skips an unknown key and still applies the keys after it (A11)', () => {
    const page = buildPage();
    page.fake.emit.storageChanged.emit(
      change({ not_an_option: { newValue: 1 }, show_full_title: { newValue: true } }),
      'sync',
    );
    expect(page.options.show_full_title).toBe(true);
    expect(logError).toHaveBeenCalledWith('EventListenerManager', expect.stringContaining('not_an_option'));
  });

  it('does not re-render when only unknown keys changed', () => {
    const page = buildPage();
    page.fake.emit.storageChanged.emit(change({ not_an_option: { newValue: 1 } }), 'sync');
    expect(page.debounceRender).not.toHaveBeenCalled();
  });

  it('resets a removed key to its default instead of throwing', () => {
    const page = buildPage({ options: { title_font_size: 2 } });
    expect(() =>
      page.fake.emit.storageChanged.emit(change({ title_font_size: { oldValue: 2 } }), 'sync'),
    ).not.toThrow();
    expect(page.options.title_font_size).toBe(DEFAULT_OPTIONS.title_font_size);
  });

  it('falls back to the default for a value of the wrong type', () => {
    const page = buildPage();
    page.fake.emit.storageChanged.emit(
      change({ title_font_size: { newValue: 'big' }, light_from_color: { newValue: null } }),
      'sync',
    );
    expect(page.options.title_font_size).toBe(DEFAULT_OPTIONS.title_font_size);
    expect(page.options.light_from_color).toBe(DEFAULT_OPTIONS.light_from_color);
  });

  it('ignores other storage areas', () => {
    const page = buildPage();
    page.fake.emit.storageChanged.emit(change({ show_full_url: { newValue: true } }), 'local');
    expect(page.options.show_full_url).toBe(false);
    expect(page.debounceRender).not.toHaveBeenCalled();
  });
});

describe('UIManager theme change', () => {
  it('uses the default theme when the stored value is bad', () => {
    const page = buildPage({ options: { theme_switch: 'dark_mode' } });
    page.fake.emit.storageChanged.emit(
      { theme_switch: { newValue: 42 } } as Record<string, chrome.storage.StorageChange>,
      'sync',
    );
    expect(page.options.theme_switch).toBe(DEFAULT_OPTIONS.theme_switch);
  });
});

describe("N10: the echo of this page's own theme save", () => {
  function pageWithThemeRadio() {
    const page = buildPage();
    document.body.insertAdjacentHTML(
      'beforeend',
      '<input type="radio" name="theme_switch" id="dark_mode" value="dark_mode" />',
    );
    page.uiManager.initializeToggleButton();
    const radio = document.getElementById('dark_mode') as HTMLInputElement;
    const choose = () => {
      radio.checked = true;
      radio.dispatchEvent(new Event('change'));
    };
    const foreign = () =>
      page.fake.emit.storageChanged.emit(
        { show_full_url: { newValue: true } } as Record<string, chrome.storage.StorageChange>,
        'sync',
      );
    return { page, choose, foreign };
  }

  it('does not re-render for its own theme save, and only once', async () => {
    const { page, choose } = pageWithThemeRadio();
    choose();
    await flushPromises();
    const echo = { theme_switch: { newValue: 'dark_mode' } } as Record<string, chrome.storage.StorageChange>;
    page.fake.emit.storageChanged.emit(echo, 'sync');
    expect(page.debounceRender).not.toHaveBeenCalled();
    page.fake.emit.storageChanged.emit(echo, 'sync');
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('still applies a change from another page when the save failed', async () => {
    const { page, choose, foreign } = pageWithThemeRadio();
    (chrome.storage.sync.set as jest.Mock).mockRejectedValueOnce(new Error('quota'));
    choose();
    await flushPromises();
    foreign();
    expect(page.options.show_full_url).toBe(true);
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('applies a theme change from another page after the save failed', async () => {
    const { page, choose } = pageWithThemeRadio();
    (chrome.storage.sync.set as jest.Mock).mockRejectedValueOnce(new Error('quota'));
    choose();
    await flushPromises();
    page.fake.emit.storageChanged.emit(
      { theme_switch: { newValue: 'dark_mode' } } as Record<string, chrome.storage.StorageChange>,
      'sync',
    );
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });

  it('still applies a change from another page when the save changed nothing (no echo)', async () => {
    const { page, choose, foreign } = pageWithThemeRadio();
    choose();
    await flushPromises();
    foreign();
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
  });
});

describe('N10: a save that changed nothing leaves no echo waiting (finding 20)', () => {
  it('a later foreign change to the same theme is applied, after a foreign change to another one', async () => {
    const page = buildPage();
    document.body.insertAdjacentHTML(
      'beforeend',
      '<input type="radio" name="theme_switch" id="dark_mode" value="dark_mode" />',
    );
    page.uiManager.initializeToggleButton();
    const radio = document.getElementById('dark_mode') as HTMLInputElement;
    radio.checked = true;
    radio.dispatchEvent(new Event('change'));
    await flushPromises(); // the stored theme was dark already: Chrome sends no event for this save

    const themeEvent = (theme: string) =>
      page.fake.emit.storageChanged.emit(
        { theme_switch: { newValue: theme } } as Record<string, chrome.storage.StorageChange>,
        'sync',
      );
    themeEvent('light_mode');
    expect(page.debounceRender).toHaveBeenCalledTimes(1);
    themeEvent('dark_mode');
    expect(page.debounceRender).toHaveBeenCalledTimes(2);
  });
});

describe('the theme mirror in localStorage on the new tab page (finding 15, docs/design.md §3.2)', () => {
  beforeEach(() => localStorage.clear());

  function pageWithThemeRadio() {
    const page = buildPage();
    document.body.insertAdjacentHTML(
      'beforeend',
      '<input type="radio" name="theme_switch" id="dark_mode" value="dark_mode" />',
    );
    page.uiManager.initializeToggleButton();
    const radio = document.getElementById('dark_mode') as HTMLInputElement;
    const choose = async () => {
      radio.checked = true;
      radio.dispatchEvent(new Event('change'));
      await flushPromises();
    };
    return { page, choose };
  }

  it('is written once the save was accepted', async () => {
    const { choose } = pageWithThemeRadio();
    await choose();
    expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
  });

  it('is left at the confirmed value when the save is rejected', async () => {
    localStorage.setItem('theme_switch', 'light_mode');
    const { choose } = pageWithThemeRadio();
    (chrome.storage.sync.set as jest.Mock).mockRejectedValueOnce(new Error('quota'));
    await choose();
    expect(localStorage.getItem('theme_switch')).toBe('light_mode');
  });

  it('follows a theme change from another page', () => {
    const page = buildPage();
    page.fake.emit.storageChanged.emit(
      { theme_switch: { newValue: 'dark_mode' } } as Record<string, chrome.storage.StorageChange>,
      'sync',
    );
    expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
  });
});
