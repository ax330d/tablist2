/**
 * The options page entry point: a change of one control writes that one key and nothing else (M3 review finding 1,
 * docs/design.md §3.1: nothing the user did not change is ever written to `chrome.storage.sync`); the form follows
 * changes from other pages; Restore Defaults wires nothing twice (finding 12); the theme mirror in `localStorage`
 * only ever holds a value that sync confirmed (finding 15, docs/design.md §3.2). The markup is the real page.
 */
import { installFakeMatchMedia, setSystemDark } from '../helpers/fakeMatchMedia';
import { DEFAULT_OPTIONS } from '../../src/js/lib/constants';
import { installFakeChrome } from '../helpers/fakeChrome';
import { loadOptionsDom } from '../helpers/optionsDom';
import { deferred, flushPromises } from '../helpers/deferred';
import { installDialogPolyfill } from '../helpers/dialogPolyfill';
import { logError } from '../../src/js/lib/logging';

jest.mock('../../src/js/lib/logging', () => jest.requireActual('../helpers/loggingMock').loggingMock());

beforeAll(() => {
  installDialogPolyfill();
});

type Fake = ReturnType<typeof installFakeChrome>;
const sync = () => chrome.storage.sync as unknown as { set: jest.Mock; get: jest.Mock };

/** Starts the page the way Chrome does: the module registers a DOMContentLoaded handler, which the test runs. */
async function startPage(
  stored: Record<string, unknown> = {},
  opts: { failRead?: boolean; holdRead?: Promise<unknown> } = {},
) {
  const fake = installFakeChrome();
  await chrome.storage.sync.clear();
  await chrome.storage.sync.set(stored);
  loadOptionsDom();
  if (opts.failRead) sync().get.mockRejectedValueOnce(new Error('sync is unavailable'));
  if (opts.holdRead) sync().get.mockImplementationOnce(() => opts.holdRead);
  sync().set.mockClear();
  const add = jest.spyOn(document, 'addEventListener');
  await jest.isolateModulesAsync(async () => {
    await import('../../src/js/optionsPage');
  });
  const entry = add.mock.calls.find((c) => c[0] === 'DOMContentLoaded')?.[1] as EventListener;
  add.mockRestore();
  entry(new Event('DOMContentLoaded'));
  await flushPromises(300);
  return fake;
}

const el = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const stored = async () => (await chrome.storage.sync.get(null)) as Record<string, unknown>;

/** The user sets a field and leaves it: `input` while typing, `change` on commit. */
async function edit(id: string, value: string) {
  const input = el(id);
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await flushPromises(50);
}
async function toggle(id: string) {
  const input = el(id);
  input.checked = !input.checked;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await flushPromises(50);
}
async function choose(id: string) {
  const input = el(id);
  input.checked = true;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await flushPromises(50);
}
/** A change that another page or device made: the storage changes, then the event arrives. */
async function external(fake: Fake, changes: Record<string, unknown>) {
  await chrome.storage.sync.set(changes);
  sync().set.mockClear();
  const event = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, { newValue: v }]));
  fake.emit.storageChanged.emit(event as Record<string, chrome.storage.StorageChange>, 'sync');
  await flushPromises(50);
}

beforeEach(() => {
  localStorage.clear();
});

describe('one change writes one key (finding 1)', () => {
  it('keeps a value that another page changed while this page was open', async () => {
    const fake = await startPage();
    await external(fake, { show_full_url: true });
    expect(el('show-full-url').checked).toBe(true); // the form follows

    await edit('dark-radius', '0');

    expect(sync().set.mock.calls).toEqual([[{ dark_radius: 0 }]]);
    expect((await stored())['show_full_url']).toBe(true);
  });

  it('keeps stored angles the controls cannot show (45.5 and 400)', async () => {
    await startPage({ light_radius: 45.5, dark_radius: 400 });

    await edit('title-font-size', '2');

    expect(sync().set.mock.calls).toEqual([[{ title_font_size: 2 }]]);
    expect(await stored()).toMatchObject({ light_radius: 45.5, dark_radius: 400 });
  });

  it('keeps a malformed stored colour through an unrelated change', async () => {
    await startPage({ light_from_color: 'odd' });

    await edit('dark-radius', '10');

    expect((await stored())['light_from_color']).toBe('odd');
    expect(sync().set.mock.calls).toEqual([[{ dark_radius: 10 }]]);
  });

  it('does not store settings the user did not touch', async () => {
    await startPage({ info_font_size: 1.5 });
    await toggle('hide-tablist');
    expect(await stored()).toEqual({ info_font_size: 1.5, hide_tablist: true });
  });

  it('after a failed first read, a change writes only its key (no defaults over stored values)', async () => {
    await startPage({ title_font_size: 3, light_radius: 90 }, { failRead: true });
    expect(el('title-font-size').value).toBe(String(DEFAULT_OPTIONS.title_font_size)); // the form shows defaults

    await edit('info-font-size', '1.2');

    expect(sync().set.mock.calls).toEqual([[{ info_font_size: 1.2 }]]);
    expect(await stored()).toMatchObject({ title_font_size: 3, light_radius: 90 });
  });

  it.each([
    ['a number field', 'title-font-size', '2.5', { title_font_size: 2.5 }],
    ['a slider', 'light-radius', '120', { light_radius: 120 }],
    ['a colour picker', 'dark-to-color', '#123456', { dark_to_color: '#123456' }],
    ['a hex field', 'light-to-color-hex', '#abc', { light_to_color: '#aabbcc' }],
  ])('%s writes only its own key', async (_name, id, value, expected) => {
    await startPage();
    await edit(id, value);
    expect(sync().set.mock.calls).toEqual([[expected]]);
  });

  it('a wrong hex text writes nothing and marks the field', async () => {
    await startPage();
    await edit('light-to-color-hex', 'zzz');
    expect(sync().set).not.toHaveBeenCalled();
    expect(el('light-to-color-hex').parentElement!.classList.contains('error')).toBe(true);
  });

  it('the style radios write only selected_style', async () => {
    await startPage();
    await choose('round_style');
    expect(sync().set.mock.calls).toEqual([[{ selected_style: 'round_style' }]]);
  });

  it('a rejected write is logged and the next change still writes only its key', async () => {
    await startPage();
    sync().set.mockRejectedValueOnce(new Error('quota'));
    await toggle('hide-tablist');
    await toggle('keep-one-tablist');
    expect(sync().set.mock.calls).toEqual([[{ hide_tablist: true }], [{ keep_one_tablist: true }]]);
  });
});

describe('the form follows other pages', () => {
  it('shows a changed number, colour, switch and style', async () => {
    const fake = await startPage();
    await external(fake, {
      title_font_size: 2.5,
      dark_from_color: '#112233',
      hide_tablist: true,
      selected_style: 'round_style',
    });
    expect(el('title-font-size').value).toBe('2.5');
    expect(el('dark-from-color').value).toBe('#112233');
    expect(el('dark-from-color-hex').value).toBe('#112233'.toUpperCase());
    expect(el('hide-tablist').checked).toBe(true);
    expect(el('round_style').checked).toBe(true);
    expect(sync().set).not.toHaveBeenCalled(); // reflecting is not saving
  });

  it('ignores changes of other storage areas', async () => {
    const fake = await startPage();
    fake.emit.storageChanged.emit({ hide_tablist: { newValue: true } }, 'local');
    expect(el('hide-tablist').checked).toBe(false);
  });
});

describe('Restore Defaults (finding 12)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('writes the whole default object once, after the user confirms', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    await startPage({ hide_tablist: true, title_font_size: 3 });
    el('restore-defaults').click();
    await flushPromises(100);
    expect(sync().set.mock.calls).toEqual([[DEFAULT_OPTIONS]]);
    expect(el('title-font-size').value).toBe(String(DEFAULT_OPTIONS.title_font_size));
    expect(el('hide-tablist').checked).toBe(false);
  });

  it('writes nothing when the user says no', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(false);
    await startPage({ hide_tablist: true });
    el('restore-defaults').click();
    await flushPromises(100);
    expect(sync().set).not.toHaveBeenCalled();
  });

  it('wires nothing twice: after three restores one change is one write, two tooltips exist', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    await startPage();
    const tooltips = () => document.querySelectorAll('.slider-tooltip').length;
    const before = tooltips();
    for (let i = 0; i < 3; i++) {
      el('restore-defaults').click();
      await flushPromises(100);
    }
    expect(tooltips()).toBe(before);

    sync().set.mockClear();
    await edit('dark-radius', '5');
    expect(sync().set.mock.calls).toEqual([[{ dark_radius: 5 }]]);

    sync().set.mockClear();
    el('restore-defaults').click();
    await flushPromises(100);
    expect(sync().set).toHaveBeenCalledTimes(1);
  });
});

describe('the theme mirror in localStorage holds only confirmed values (finding 15)', () => {
  it('mirrors the stored theme when the page loads', async () => {
    await startPage({ theme_switch: 'dark_mode' });
    expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
  });

  it('leaves the mirror alone when the first read failed', async () => {
    localStorage.setItem('theme_switch', 'dark_mode');
    await startPage({ theme_switch: 'light_mode' }, { failRead: true });
    expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
  });

  it('mirrors a saved choice only once sync accepted it', async () => {
    await startPage({ theme_switch: 'light_mode' });
    await choose('dark_mode');
    expect(sync().set.mock.calls).toEqual([[{ theme_switch: 'dark_mode' }]]);
    expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
  });

  it('keeps the old mirror when the save is rejected', async () => {
    await startPage({ theme_switch: 'light_mode' });
    sync().set.mockRejectedValueOnce(new Error('quota'));
    await choose('dark_mode');
    expect(localStorage.getItem('theme_switch')).toBe('light_mode');
  });

  it('follows a change from another page, and a removed key means the default', async () => {
    const fake = await startPage({ theme_switch: 'light_mode' });
    await external(fake, { theme_switch: 'follow_os' });
    expect(localStorage.getItem('theme_switch')).toBe('follow_os');
    fake.emit.storageChanged.emit({ theme_switch: { oldValue: 'follow_os' } }, 'sync');
    expect(localStorage.getItem('theme_switch')).toBe(DEFAULT_OPTIONS.theme_switch);
  });

  it('ignores a value of the wrong type from storage', async () => {
    const fake = await startPage({ theme_switch: 'dark_mode' });
    await external(fake, { theme_switch: 42 });
    expect(localStorage.getItem('theme_switch')).toBe(DEFAULT_OPTIONS.theme_switch);
  });

  it('Restore Defaults mirrors the default theme', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    await startPage({ theme_switch: 'dark_mode' });
    el('restore-defaults').click();
    await flushPromises(100);
    expect(localStorage.getItem('theme_switch')).toBe(DEFAULT_OPTIONS.theme_switch);
    jest.restoreAllMocks();
  });

  it('a rejected Restore Defaults leaves the mirror', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    await startPage({ theme_switch: 'dark_mode' });
    sync().set.mockRejectedValueOnce(new Error('quota'));
    el('restore-defaults').click();
    await flushPromises(100);
    expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
    jest.restoreAllMocks();
  });
});

describe('Help and About popups on the options page', () => {
  it('opens Help as a modal dialog from the footer', async () => {
    await startPage();
    jest.useFakeTimers();
    el('footer-help').click();
    await jest.advanceTimersByTimeAsync(400);
    expect((document.getElementById('menu-help') as HTMLDialogElement).open).toBe(true);
    jest.useRealTimers();
  });
});

/** Holds the next `sync.set`; it writes when the gate opens, as a slow answer from Chrome would. */
function holdNextSet() {
  const gate = deferred<void>();
  const real = sync().set.getMockImplementation()!;
  sync().set.mockImplementationOnce(async (...args: unknown[]) => {
    await gate.promise;
    return real(...args);
  });
  return gate;
}
const gradientAngle = () => document.documentElement.style.getPropertyValue('--bg-gradient-deg');
/** The echo of a write, or the event of another page's write: `onChanged` with the new value. */
const emitChange = (fake: Fake, changes: Record<string, unknown>) =>
  fake.emit.storageChanged.emit(
    Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, { newValue: v }])) as Record<
      string,
      chrome.storage.StorageChange
    >,
    'sync',
  );

describe('an older read or save never replaces a newer value (M3 re-check item 4, D2)', () => {
  it('a change that arrives while the first read is under way is kept', async () => {
    const read = deferred<Record<string, unknown>>();
    const fake = await startPage({}, { holdRead: read.promise });
    emitChange(fake, { show_full_url: true, theme_switch: 'dark_mode' });
    read.resolve({}); // the snapshot is older than the change
    await flushPromises(100);

    expect(el('show-full-url').checked).toBe(true);
    expect(el<HTMLInputElement>('dark_mode').checked).toBe(true);
    expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
  });

  it('keys the event did not touch still come from the read', async () => {
    const read = deferred<Record<string, unknown>>();
    const fake = await startPage({}, { holdRead: read.promise });
    emitChange(fake, { show_full_url: true });
    read.resolve({ hide_tablist: true });
    await flushPromises(100);
    expect(el('hide-tablist').checked).toBe(true);
    expect(el('show-full-url').checked).toBe(true);
  });

  it('a theme save that finishes after another page chose a theme leaves that theme (an older completion after a newer change)', async () => {
    const fake = await startPage({ theme_switch: 'follow_os' });
    const gate = holdNextSet();
    await choose('dark_mode'); // the write is held
    await external(fake, { theme_switch: 'light_mode' }); // another page, later
    expect(el('light_mode').checked).toBe(true);
    gate.resolve(); // the older write finishes now
    await flushPromises(100);

    expect(el('light_mode').checked).toBe(true);
    expect(localStorage.getItem('theme_switch')).toBe('light_mode');
    expect(document.documentElement.getAttribute('color-mode')).toBe('light');
  });

  it('own echo, then completion: the page ends on the saved theme', async () => {
    const fake = await startPage({ theme_switch: 'follow_os' });
    const gate = holdNextSet();
    await choose('dark_mode');
    emitChange(fake, { theme_switch: 'dark_mode' }); // the echo comes first
    await flushPromises(20);
    gate.resolve();
    await flushPromises(100);
    expect(el('dark_mode').checked).toBe(true);
    expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
  });

  it('own completion, then echo: the page ends on the saved theme', async () => {
    const fake = await startPage({ theme_switch: 'follow_os' });
    await choose('dark_mode'); // completes
    expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
    emitChange(fake, { theme_switch: 'dark_mode' });
    await flushPromises(20);
    expect(el('dark_mode').checked).toBe(true);
    expect(localStorage.getItem('theme_switch')).toBe('dark_mode');
  });

  it('an angle save that finishes after another page set one leaves that one, also after a rejected edit', async () => {
    const fake = await startPage({ light_radius: 45 });
    const gate = holdNextSet();
    await edit('light-radius', '123'); // held
    await external(fake, { light_radius: 83 });
    expect(el('light-radius').value).toBe('83');
    gate.resolve();
    await flushPromises(100);
    expect(el('light-radius').value).toBe('83');

    sync().set.mockRejectedValueOnce(new Error('quota'));
    await edit('light-radius', '200');
    expect(el('light-radius').value).toBe('83'); // not rolled back to the older 123
    expect(gradientAngle()).toBe('83deg');
  });

  it('Restore Defaults keeps what another page changed while it was writing', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    const fake = await startPage({ hide_tablist: true, show_full_url: false });
    const gate = holdNextSet();
    el('restore-defaults').click();
    await flushPromises(20);
    emitChange(fake, { show_full_url: true }); // another page, meanwhile
    gate.resolve();
    await flushPromises(100);
    expect(el('hide-tablist').checked).toBe(false); // restored
    expect(el('show-full-url').checked).toBe(true); // newer than the restore's snapshot
    jest.restoreAllMocks();
  });
});

describe('after a rejected or normalised edit the control and the preview show the accepted value (D3)', () => {
  it('a rejected angle goes back, and so does the gradient', async () => {
    await startPage({ light_radius: 81 });
    expect(gradientAngle()).toBe('81deg');
    sync().set.mockRejectedValueOnce(new Error('quota'));
    await edit('light-radius', '11');
    expect(el('light-radius').value).toBe('81');
    expect(gradientAngle()).toBe('81deg');
  });

  it('a cleared numeric field shows the stored value again, also when the write changes nothing', async () => {
    await startPage({});
    const stored = String(DEFAULT_OPTIONS.title_font_size);
    await edit('title-font-size', '');
    expect(el('title-font-size').value).toBe(stored);
  });
});

describe('the page is shown even when its set-up fails after the settings were read', () => {
  afterEach(() => installFakeMatchMedia());

  it('removes `preload` and logs the error', async () => {
    document.body.classList.add('preload'); // options.html has it on <body>; loadOptionsDom replaces only the content
    // "Follow the OS" asks matchMedia for the theme; a throw there is a failure after the read, before the usual removal.
    window.matchMedia = jest.fn().mockImplementation(() => {
      throw new Error('matchMedia is unavailable');
    });
    (logError as jest.Mock).mockClear();

    await startPage({ theme_switch: 'follow_os' });

    expect(document.body.classList.contains('preload')).toBe(false);
    expect(logError).toHaveBeenCalledWith('OptionsManager', 'Failed to initialise the options page', expect.any(Error));
  });
});

/** M4 release review, finding 15: "Follow OS" follows a change of the system colour scheme while the page is open. */
describe('the options page follows the system colour scheme (finding 15)', () => {
  it('re-applies the theme when the system switches, under "Follow OS"', async () => {
    await startPage({ theme_switch: 'follow_os' });
    expect(document.documentElement.getAttribute('color-mode')).toBe('light');
    setSystemDark(true);
    expect(document.documentElement.getAttribute('color-mode')).toBe('dark');
    setSystemDark(false);
    expect(document.documentElement.getAttribute('color-mode')).toBe('light');
  });

  it.each(['dark_mode', 'light_mode'])('ignores a system change under %s', async (theme) => {
    await startPage({ theme_switch: theme });
    const before = document.documentElement.getAttribute('color-mode');
    // Re-applying would give the same result, so the test counts the style writes instead.
    const write = jest.spyOn(CSSStyleDeclaration.prototype, 'setProperty');
    setSystemDark(true);
    expect(write).not.toHaveBeenCalled();
    write.mockRestore();
    expect(document.documentElement.getAttribute('color-mode')).toBe(before);
  });
});
