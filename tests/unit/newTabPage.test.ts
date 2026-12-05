import { DEFAULT_OPTIONS } from '../../src/js/lib/constants';
import { installFakeChrome } from '../helpers/fakeChrome';
import { loadPageDom } from '../helpers/dom';
import { flushPromises } from '../helpers/deferred';

jest.mock('../../src/js/lib/logging', () => jest.requireActual('../helpers/loggingMock').loggingMock());
jest.mock('../../src/js/lib/Favicons', () => jest.requireActual('../helpers/faviconsMock').faviconsMock());

const defaultsBefore = JSON.stringify(DEFAULT_OPTIONS);

/** Loads the page entry point, which starts itself (`main()` runs on import). */
async function startPage() {
  let defaults = DEFAULT_OPTIONS;
  await jest.isolateModulesAsync(async () => {
    await import('../../src/js/newTabPage');
    // The page's own copy of the module (the registry is fresh per call), which is the one the page may mutate.
    defaults = (await import('../../src/js/lib/constants')).DEFAULT_OPTIONS;
  });
  await flushPromises(300);
  return { defaults };
}

beforeEach(async () => {
  await chrome.storage.sync.clear();
  await chrome.storage.session.clear();
});

// Not jest.restoreAllMocks() or mockRestore(): they also strip the implementations that jest-webextension-mock
// gives its jest.fn()s. Use `mockRejectedValueOnce` on those mocks instead.
afterEach(() => {
  expect(JSON.stringify(DEFAULT_OPTIONS)).toBe(defaultsBefore);
});

describe('the theme mirror when the new tab page starts (finding 15)', () => {
  beforeEach(() => localStorage.clear());

  it('copies the stored theme', async () => {
    installFakeChrome([{ id: 1 }]);
    loadPageDom();
    await chrome.storage.sync.set({ theme_switch: 'dark_mode' });
    await startPage();
    expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
  });

  it('is left alone when the settings cannot be read', async () => {
    installFakeChrome([{ id: 1 }]);
    loadPageDom();
    localStorage.setItem('theme_switch', 'dark_mode');
    (chrome.storage.sync.get as jest.Mock).mockRejectedValueOnce(new Error('sync is unavailable'));
    await startPage();
    expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
  });
});

describe('the new tab page starts with bad stored data', () => {
  it('renders the tabs when storage.session cannot be read', async () => {
    const fake = installFakeChrome([{ id: 1 }, { id: 2 }]);
    const container = loadPageDom();
    (chrome.storage.session.get as jest.Mock).mockRejectedValueOnce(new Error('session storage is gone'));

    await startPage();

    expect(container.querySelectorAll('.data-container')).toHaveLength(2);
    expect(fake.tabs.query).toHaveBeenCalled();
  });

  it('uses the default for settings of the wrong type and does not write them back', async () => {
    installFakeChrome([{ id: 1 }]);
    const container = loadPageDom();
    await chrome.storage.sync.set({
      title_font_size: 'big',
      light_from_color: null,
      theme_switch: 'neon',
      show_full_url: 'yes',
    });
    const set = chrome.storage.sync.set as jest.Mock;
    set.mockClear();

    await startPage();

    expect(document.documentElement.style.getPropertyValue('--dynamic-font-size-title')).toBe('1.10rem');
    expect(document.documentElement.getAttribute('color-mode')).toBe('light');
    expect(container.querySelectorAll('.data-container')).toHaveLength(1);
    expect(set).not.toHaveBeenCalled();
  });

  it('does not change DEFAULT_OPTIONS when storage.sync cannot be read and a setting changes later', async () => {
    const fake = installFakeChrome([{ id: 1 }]);
    loadPageDom();
    (chrome.storage.sync.get as jest.Mock).mockRejectedValueOnce(new Error('sync is gone'));

    const { defaults } = await startPage();
    fake.emit.storageChanged.emit(
      { show_full_url: { newValue: true } } as Record<string, chrome.storage.StorageChange>,
      'sync',
    );

    expect(defaults.show_full_url).toBe(false);
  });

  it.each([
    ['a string', 'oops'],
    ['an array', [true]],
    ['values that are not booleans', { 5: 'yes' }],
  ])('renders a group when the saved fold state is %s', async (_name, groupStates) => {
    const fake = installFakeChrome([{ id: 1, groupId: 5 }]);
    fake.addGroup({ id: 5, title: 'G' });
    const container = loadPageDom();
    await chrome.storage.session.set({ groupStates });

    await startPage();

    expect(container.querySelectorAll('.tab-group-container')).toHaveLength(1);
    expect(container.querySelectorAll('.data-container')).toHaveLength(1);
  });
});
