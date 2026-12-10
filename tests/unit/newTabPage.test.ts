import { DEFAULT_OPTIONS } from '../../src/js/lib/constants';
import { parseOptions } from '../../src/js/lib/settings';
import { installFakeChrome } from '../helpers/fakeChrome';
import { loadPageDom } from '../helpers/dom';
import { deferred, flushPromises } from '../helpers/deferred';
import { UIManager } from '../../src/js/lib/UIManager';
import { StorageFeed } from '../../src/js/lib/StorageFeed';
import { setSystemDark } from '../helpers/fakeMatchMedia';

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

describe('the theme mirror and an older read or save (M3 re-check item 4, D2)', () => {
  beforeEach(() => localStorage.clear());

  it('a theme change that arrives while the first read is under way is kept, and so is its mirror', async () => {
    const fake = installFakeChrome([{ id: 1 }]);
    loadPageDom();
    await chrome.storage.sync.set({ theme_switch: 'light_mode' });
    const read = deferred<Record<string, unknown>>();
    (chrome.storage.sync.get as jest.Mock).mockImplementationOnce(() => read.promise);
    await startPage(); // the read is held

    fake.emit.storageChanged.emit({ theme_switch: { newValue: 'dark_mode' } }, 'sync');
    read.resolve({ theme_switch: 'light_mode' }); // older than the change
    await flushPromises(300);

    expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
    expect(document.documentElement.getAttribute('color-mode')).toBe('dark');
  });

  describe('a theme choice made on the page itself', () => {
    function setupRadios() {
      const fake = installFakeChrome([{ id: 1 }]);
      document.body.innerHTML =
        '<input type="radio" name="theme_switch" value="dark_mode" id="dark_mode" />' +
        '<input type="radio" name="theme_switch" value="light_mode" id="light_mode" />';
      const options = parseOptions(undefined);
      const ui = new UIManager(options, new StorageFeed(options));
      ui.initializeToggleButton();
      const choose = (id: string) => {
        const radio = document.getElementById(id) as HTMLInputElement;
        radio.checked = true;
        radio.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const real = (chrome.storage.sync.set as jest.Mock).getMockImplementation()!;
      const gate = deferred<void>();
      (chrome.storage.sync.set as jest.Mock).mockImplementationOnce(async (...args: unknown[]) => {
        await gate.promise;
        return real(...args);
      });
      return { fake, choose, gate };
    }

    it('is not mirrored over a newer theme from another page when its save finishes late', async () => {
      const { fake, choose, gate } = setupRadios();
      choose('dark_mode');
      fake.emit.storageChanged.emit({ theme_switch: { newValue: 'light_mode' } }, 'sync');
      expect(localStorage.getItem('theme_switch')).toBe('light_mode');
      gate.resolve();
      await flushPromises(50);
      expect(localStorage.getItem('theme_switch')).toBe('light_mode');
    });

    it('is mirrored when its save finishes and nothing newer arrived', async () => {
      const { choose, gate } = setupRadios();
      choose('dark_mode');
      gate.resolve();
      await flushPromises(50);
      expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
    });

    it('is mirrored once whether the echo comes before or after the completion', async () => {
      const { fake, choose, gate } = setupRadios();
      choose('dark_mode');
      fake.emit.storageChanged.emit({ theme_switch: { newValue: 'dark_mode' } }, 'sync'); // echo first
      gate.resolve();
      await flushPromises(50);
      expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
    });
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

/**
 * M4 release review, findings 3 and 7: a change that reaches the starting page while one of its first reads is under
 * way must win over the older answer, and must be applied before the first render and before the keep-one cleanup.
 * The starting page's `StorageFeed` listens from before the first read.
 */
describe('a storage change that arrives while a first read is under way (findings 3 and 7)', () => {
  const NEWTAB = 'chrome://newtab/';

  it('a setting changed during the session read is used by the first render', async () => {
    const fake = installFakeChrome([{ id: 1 }]);
    loadPageDom();
    const read = deferred<Record<string, unknown>>();
    (chrome.storage.session.get as jest.Mock).mockImplementationOnce(() => read.promise);
    await startPage(); // the session read is held

    fake.emit.storageChanged.emit({ title_font_size: { newValue: 1.75 } } as never, 'sync');
    read.resolve({});
    await flushPromises(300);

    expect(document.documentElement.style.getPropertyValue('--dynamic-font-size-title')).toBe('1.75rem');
  });

  it('a setting changed during the sync read is not replaced by the older read', async () => {
    const fake = installFakeChrome([{ id: 1 }]);
    loadPageDom();
    const read = deferred<Record<string, unknown>>();
    (chrome.storage.sync.get as jest.Mock).mockImplementationOnce(() => read.promise);
    await startPage();

    fake.emit.storageChanged.emit({ title_font_size: { newValue: 1.75 } } as never, 'sync');
    read.resolve({ title_font_size: 1.2 });
    await flushPromises(300);

    expect(document.documentElement.style.getPropertyValue('--dynamic-font-size-title')).toBe('1.75rem');
  });

  it('keep-one switched off during the read closes nothing', async () => {
    const fake = installFakeChrome([
      { id: 1, index: 0, url: NEWTAB },
      { id: 2, index: 1, url: NEWTAB },
    ]);
    loadPageDom();
    await chrome.storage.sync.set({ keep_one_tablist: true });
    const read = deferred<Record<string, unknown>>();
    (chrome.storage.session.get as jest.Mock).mockImplementationOnce(() => read.promise);
    await startPage();

    fake.emit.storageChanged.emit({ keep_one_tablist: { oldValue: true, newValue: false } } as never, 'sync');
    read.resolve({});
    await flushPromises(300);

    expect(fake.tabs.remove).not.toHaveBeenCalled();
  });

  it('a fold saved by another page during the session read is shown, not the older answer', async () => {
    const fake = installFakeChrome([{ id: 1, groupId: 5 }]);
    fake.addGroup({ id: 5, title: 'G' });
    const container = loadPageDom();
    const read = deferred<Record<string, unknown>>();
    (chrome.storage.session.get as jest.Mock).mockImplementationOnce(() => read.promise);
    await startPage();

    fake.emit.storageChanged.emit({ groupStates: { newValue: { 5: true } } } as never, 'session');
    read.resolve({ groupStates: { 5: false } });
    await flushPromises(300);

    expect(container.querySelector('.tab-group-container')!.classList.contains('collapsed')).toBe(true);
  });
});

/**
 * M4 release review, finding 15: the theme radio shows the applied theme, and "Follow OS" follows a change of the
 * system colour scheme while the page is open.
 */
describe('the theme radios and the system colour scheme on the new tab page (finding 15)', () => {
  function setupTheme(theme: 'follow_os' | 'dark_mode' | 'light_mode') {
    const fake = installFakeChrome([{ id: 1 }]);
    document.body.innerHTML = ['dark_mode', 'light_mode', 'follow_os']
      .map(
        (id) =>
          `<label for="${id}" class="mode-item"><input type="radio" name="theme_switch" value="${id}" id="${id}" /></label>`,
      )
      .join('');
    const options = { ...parseOptions(undefined), theme_switch: theme };
    const ui = new UIManager(options, new StorageFeed(options));
    ui.initializeToggleButton();
    const radio = (id: string) => document.getElementById(id) as HTMLInputElement;
    return { fake, ui, radio, options };
  }

  it('checks the radio of the applied theme, whatever the markup says', () => {
    const { ui, radio } = setupTheme('dark_mode');
    ui.checkStyles();
    ui.checkUserTheme();
    expect([radio('dark_mode').checked, radio('light_mode').checked, radio('follow_os').checked]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('puts the radio back on the stored theme when a save fails', async () => {
    const { ui, radio } = setupTheme('light_mode');
    ui.checkUserTheme();
    (chrome.storage.sync.set as jest.Mock).mockRejectedValueOnce(new Error('quota'));
    radio('dark_mode').checked = true;
    radio('dark_mode').dispatchEvent(new Event('change', { bubbles: true }));
    await flushPromises(50);
    expect(radio('light_mode').checked).toBe(true);
    expect(radio('dark_mode').checked).toBe(false);
  });

  it('re-applies the theme when the system switches, under "Follow OS" only', () => {
    const { ui } = setupTheme('follow_os');
    ui.checkStyles();
    expect(document.documentElement.getAttribute('color-mode')).toBe('light');
    setSystemDark(true);
    expect(document.documentElement.getAttribute('color-mode')).toBe('dark');
    setSystemDark(false);
    expect(document.documentElement.getAttribute('color-mode')).toBe('light');
  });

  it.each(['dark_mode', 'light_mode'] as const)('ignores a system change under %s', (theme) => {
    const { ui } = setupTheme(theme);
    ui.checkStyles();
    const before = document.documentElement.getAttribute('color-mode');
    const restyle = jest.spyOn(ui, 'checkStyles'); // re-applying would give the same result: count the calls
    setSystemDark(true);
    expect(restyle).not.toHaveBeenCalled();
    expect(document.documentElement.getAttribute('color-mode')).toBe(before);
  });
});
