/**
 * Entry point of the options page: reads the settings, shows them in the form, and saves a setting when the user
 * changes its control. A change writes that one key and no other (docs/design.md §3.1: nothing the user did not
 * change is ever written to `chrome.storage.sync`); only Restore Defaults, after the user confirms, writes the whole
 * object. The form also follows changes made on other pages. The form helpers are in lib/optionsForm.ts.
 * Does not render the tab list and does not validate the form's values beyond lib/settings.ts.
 */
import { normalizeHexRGB } from './lib/utils';
import { type Options, type SelectedStyle, DEFAULT_OPTIONS, KEY_OPTIONS, RESTRICTED_KEYS } from './lib/constants';
import { applyOptionChanges, isOptionKey, OptionRevisions, parseOptions, validOption } from './lib/settings';
import { showPopup } from './lib/popup';
import { mirrorTheme } from './lib/themeMirror';
import { systemPrefersDark, watchSystemTheme } from './lib/systemTheme';
import { logError } from './lib/logging';

import {
  convertIdToKey,
  convertUnderscoresToHyphens,
  createSliderTooltip,
  getOptionValue,
  setChecked,
  setRadioCheckedByValue,
  setThemeStyles,
} from './lib/optionsForm';

const E_TYPE = 'OptionsManager';

const FOOTER_POPUPS = [
  { id: 'footer-help', popup: 'menu-help' },
  { id: 'footer-about', popup: 'menu-about' },
];

/** The settings with a control of their own, written one at a time. */
const isControlKey = (key: string): key is keyof Options => isOptionKey(key) && RESTRICTED_KEYS.includes(key);

class OptionsManager {
  /** What `chrome.storage.sync` holds, as far as this page knows: read at load, changed by saves and by sync events. */
  private options: Options = { ...DEFAULT_OPTIONS };

  /** Which value of each setting this page saw last, so that an older read or save never replaces a newer value. */
  private revisions = new OptionRevisions();
  /** Whether the form has been filled once; until then a change from another page only updates `options`. */
  private ready = false;

  constructor() {
    this.initialize().catch((err) => logError(E_TYPE, 'Failed to initialise the options page', err));
  }

  private async initialize(): Promise<void> {
    // Listening starts before the first read: a change that arrives while the read is under way is kept, and the
    // older read does not replace it (docs/design.md §3.1; M3 re-check item 4).
    chrome.storage.onChanged.addListener((changes, areaName) => this.onStorageChanged(changes, areaName));
    try {
      this.revisions.mergeRead(this.options, parseOptions(await chrome.storage.sync.get(KEY_OPTIONS)));
      if (!this.revisions.wasObserved('theme_switch')) mirrorTheme(this.options.theme_switch);
    } catch (error) {
      // The form shows the defaults. Nothing is written until the user changes a control, and then only that key.
      logError(E_TYPE, 'Error loading options:', error);
    }

    try {
      this.wireOnce();
      // "Follow OS" follows the system while the page is open; the preview colours of the form stay.
      watchSystemTheme(() => {
        if (this.ready && this.options.theme_switch === 'follow_os') this.checkUserTheme(this.previewOptions());
      });
      this.populateForm();
      this.checkUserTheme(this.options);
      this.ready = true;
    } finally {
      // The page is hidden and ignores the mouse until `preload` is removed (options.css). If the set-up above fails,
      // a visible page with a logged error (the constructor logs it) is better than a page nobody can use.
      document.body.classList.remove('preload');
    }
  }

  /** A change made on any page, this one included (its own writes come back here as echoes). */
  private onStorageChanged(changes: { [key: string]: chrome.storage.StorageChange }, areaName: string): void {
    if (areaName !== 'sync') return;
    const { applied } = applyOptionChanges(this.options, changes);
    if (applied.length === 0) return;
    this.revisions.observe(applied);
    if (applied.includes('theme_switch')) mirrorTheme(this.options.theme_switch);
    if (!this.ready) return;
    this.populateForm(applied);
    this.applyStyles();
  }

  /** Puts stored values into the controls: all of them, or only the controls of `keys`. Adds no listener. */
  private populateForm(keys: Array<keyof Options> = KEY_OPTIONS as Array<keyof Options>): void {
    for (const key of keys) {
      const value = this.options[key];
      if (key === 'selected_style') {
        setRadioCheckedByValue('style_option', value as string);
      } else if (key === 'theme_switch') {
        setRadioCheckedByValue('theme_switch', value as string);
      } else if (isControlKey(key)) {
        const id = convertUnderscoresToHyphens(key);
        setChecked(id, value);
        if (document.getElementById(`${id}-hex`)) setChecked(`${id}-hex`, (value as string).toUpperCase());
      }
    }
  }

  /** Adds every listener of the page and the slider tooltips. Called once; refilling the form never calls it. */
  private wireOnce(): void {
    const form = document.getElementById('main-content');
    form?.addEventListener('input', (e) => this.onInput(e));
    form?.addEventListener('change', (e) => this.onChange(e));
    form?.addEventListener('click', (e) => {
      if ((e.target as Element).closest('#restore-defaults')) {
        this.restoreDefaults().catch((err) => logError(E_TYPE, 'Failed to restore defaults', err));
      }
    });

    document.querySelectorAll<HTMLInputElement>('input[name="theme_switch"]').forEach((radio) =>
      radio.addEventListener('change', () => {
        if (radio.checked) this.saveTheme(radio.value);
      }),
    );

    createSliderTooltip('light-radius');
    createSliderTooltip('dark-radius');

    FOOTER_POPUPS.forEach(({ id, popup }) => {
      const btn = document.getElementById(id);
      btn?.addEventListener('keyup', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          showPopup(popup, btn);
        }
      });
      btn?.addEventListener('click', (e) => {
        e.preventDefault();
        showPopup(popup, btn);
      });
    });
  }

  /** `input` event: live preview while a control is dragged or typed in. Writes nothing. */
  private onInput(e: Event): void {
    const input = e.target as HTMLInputElement;
    if (input.classList.contains('hex-input')) {
      const colorElem = document.getElementById(input.id.replace(/-hex$/, '')) as HTMLInputElement | null;
      if (!colorElem) return;
      try {
        colorElem.value = normalizeHexRGB(input.value);
        input.parentElement?.classList.remove('error');
      } catch {
        input.parentElement?.classList.add('error');
      }
    } else if (['number', 'color', 'range'].includes(input.type)) {
      const preview = this.previewOptions();
      this.checkUserTheme(preview);
      RESTRICTED_KEYS.filter((k) => document.getElementById(`${convertUnderscoresToHyphens(k)}-hex`)).forEach((k) =>
        setChecked(`${convertUnderscoresToHyphens(k)}-hex`, (preview[k as keyof Options] as string).toUpperCase()),
      );
    }
  }

  /** `change` event: the user committed a value. Saves the one setting of that control. */
  private onChange(e: Event): void {
    const input = e.target as HTMLInputElement;
    if (input.name === 'style_option') {
      if (input.checked) this.saveKey('selected_style', input.value);
      return;
    }
    if (input.classList.contains('hex-input')) {
      if (input.parentElement?.classList.contains('error')) return; // not a colour: nothing to save
      const colorId = input.id.replace(/-hex$/, '');
      const key = convertIdToKey(colorId);
      if (isControlKey(key)) this.saveKey(key, getOptionValue(colorId));
      return;
    }
    const key = convertIdToKey(input.id);
    if (isControlKey(key)) this.saveKey(key, getOptionValue(input.id));
  }

  /**
   * Writes one setting, checked first, and nothing else. When the write is done, or has failed, the control and the
   * preview show the value this page now holds, which is the stored one: the accepted value if the write went
   * through and nothing newer arrived meanwhile, else the newer one.
   */
  private saveKey(key: keyof Options, raw: unknown): void {
    const value = validOption(key, raw);
    const token = this.revisions.begin(key);
    this.settle(key, async () => {
      await chrome.storage.sync.set({ [key]: value });
      if (this.revisions.isCurrent(key, token)) (this.options[key] as Options[typeof key]) = value;
    }).catch((err) => logError(E_TYPE, `Failed to show ${key}`, err));
  }

  /** Saves the theme choice; the mirror and the page follow the confirmed value only, and not over a newer one. */
  private saveTheme(raw: string): void {
    const theme = validOption('theme_switch', raw);
    const token = this.revisions.begin('theme_switch');
    this.settle('theme_switch', async () => {
      await chrome.storage.sync.set({ theme_switch: theme });
      if (!this.revisions.isCurrent('theme_switch', token)) return;
      this.options.theme_switch = theme;
      mirrorTheme(theme);
    }).catch((err) => logError(E_TYPE, 'Failed to show the theme', err));
  }

  /** Runs a save; a failure is logged. Either way the control and the preview then show what the page holds. */
  private async settle(key: keyof Options, save: () => Promise<void>): Promise<void> {
    try {
      await save();
    } catch (err) {
      logError(E_TYPE, `Failed to save ${key}`, err);
    }
    this.showAccepted([key]);
  }

  /** Shows what this page holds for `keys` in their controls and in the preview (rolls back what was not accepted). */
  private showAccepted(keys: Array<keyof Options>): void {
    this.populateForm(keys);
    this.applyStyles();
  }

  /** Writes the default options and shows them, after the user confirms. The only whole-object write. */
  private async restoreDefaults(): Promise<void> {
    if (!confirm('Are you sure you want to restore default settings?')) return;
    const keys = KEY_OPTIONS as Array<keyof Options>;
    const tokens = new Map(keys.map((key) => [key, this.revisions.begin(key)]));
    try {
      await chrome.storage.sync.set(DEFAULT_OPTIONS);
    } catch (error) {
      logError(E_TYPE, 'Error restoring defaults:', error);
      return;
    }
    // A key that changed on another page while the write was under way keeps that newer value.
    for (const key of keys) {
      if (this.revisions.isCurrent(key, tokens.get(key) as number)) {
        (this.options[key] as Options[typeof key]) = DEFAULT_OPTIONS[key];
      }
    }
    mirrorTheme(this.options.theme_switch);
    this.showAccepted(keys);
  }

  /** The stored settings with the form's colours and angles on top, for the live preview only. Never saved. */
  private previewOptions(): Options {
    const preview = { ...this.options };
    RESTRICTED_KEYS.forEach((key) => {
      (preview[key as keyof Options] as string | number | boolean) = getOptionValue(convertUnderscoresToHyphens(key));
    });
    return preview;
  }

  /** Applies the theme to the page for `opts` (colours, angles) and marks the chosen theme button. */
  private checkUserTheme(opts: Options): void {
    const themeSwitch = this.options.theme_switch;
    const dark = themeSwitch === 'dark_mode' || (themeSwitch === 'follow_os' && systemPrefersDark());
    if (dark) setThemeStyles(opts.dark_from_color, opts.dark_to_color, opts.dark_radius, 'dark');
    else setThemeStyles(opts.light_from_color, opts.light_to_color, opts.light_radius, 'light');

    document.querySelectorAll('.mode-item').forEach((label) => label.classList.remove('selected'));
    document.querySelector(`label[for="${themeSwitch}"]`)?.classList.add('selected');
    document.body.classList.remove('preload');
  }

  /** Applies the page's settings: font sizes, interface style, compact view and the theme. */
  private applyStyles(): void {
    const root = document.documentElement;
    root.style.setProperty('--dynamic-font-size-title', `${this.options.title_font_size.toFixed(2)}rem`);
    root.style.setProperty('--dynamic-font-size-info', `${this.options.info_font_size.toFixed(2)}rem`);

    const style: SelectedStyle = this.options.selected_style;
    root.setAttribute('ui-style', style);
    this.options.compact_view ? root.setAttribute('ui-view', 'compact') : root.removeAttribute('ui-view');
    this.checkUserTheme(this.options);
  }
}

// Initialize on DOM load
document.addEventListener('DOMContentLoaded', () => new OptionsManager());
