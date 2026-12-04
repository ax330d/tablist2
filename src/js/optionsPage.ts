/**
 * Entry point of the options page: loads the settings, fills the form, saves a setting when the user changes it.
 * The form helpers are in lib/optionsForm.ts.
 */
import { normalizeHexRGB } from './lib/utils';
import {
  type Options,
  type SelectedStyle,
  type ThemeSwitch,
  DEFAULT_OPTIONS,
  KEY_OPTIONS,
  RESTRICTED_KEYS,
} from './lib/constants';
import { parseOptions, validOption } from './lib/settings';
import { showPopup } from './lib/popup';
import { logError } from './lib/logging';

import {
  CHECKBOX_KEYS,
  type CheckboxKey,
  convertIdToKey,
  convertUnderscoresToHyphens,
  createSliderTooltip,
  getOptionValue,
  getSelectedRadioValue,
  isBooleanKey,
  setChecked,
  setRadioCheckedByValue,
  setThemeStyles,
} from './lib/optionsForm';

const E_TYPE = 'OptionsManager';

const HEX_KEYS = ['light-from-color-hex', 'light-to-color-hex', 'dark-from-color-hex', 'dark-to-color-hex'] as const;

class OptionsManager {
  private options: Options;

  constructor() {
    this.options = { ...DEFAULT_OPTIONS }; // Initialize with defaults
    this.initialize().catch((err) => logError(E_TYPE, 'Failed to initialise the options page', err));
  }

  /**
   * Gets the current options from the form.
   */
  public getCurrentOptions(): Options {
    const opts: Partial<Options> = {
      selected_style: (getSelectedRadioValue('style_option') || DEFAULT_OPTIONS.selected_style) as SelectedStyle,
      // Not using theme_switch on this page
      theme_switch: (this.options.theme_switch || DEFAULT_OPTIONS.theme_switch) as ThemeSwitch,
      discard_old_tabs: this.options.discard_old_tabs || 0,
      compact_view: this.options.compact_view || false,
      show_group_tab_count: this.options.show_group_tab_count || false,
    };

    RESTRICTED_KEYS.forEach((key) => {
      (opts[key as keyof Options] as string | number | boolean) = getOptionValue(convertUnderscoresToHyphens(key));
    });

    return opts as Options;
  }

  /**
   * Saves the current options to Chrome storage.
   */
  public async saveOptions(): Promise<void> {
    const opts = this.getCurrentOptions();
    try {
      await chrome.storage.sync.set(opts);
      this.options = opts; // Update local state
    } catch (error) {
      logError(E_TYPE, 'Error saving options:', error);
    }
  }

  /**
   * Applies the user-selected theme.
   */
  public checkUserTheme(opts: Options): void {
    const themeSwitch: ThemeSwitch = this.options.theme_switch;
    if (themeSwitch === 'follow_os') {
      if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
        this.enableDarkTheme(opts);
      } else {
        this.enableLightTheme(opts);
      }
    } else if (themeSwitch === 'dark_mode') {
      this.enableDarkTheme(opts);
    } else {
      this.enableLightTheme(opts);
    }

    document.querySelectorAll('.mode-item').forEach((label) => label.classList.remove('selected'));
    const label = document.querySelector(`label[for="${this.options.theme_switch}"]`) as HTMLElement | null;
    if (label) label.classList.add('selected');
    document.body.classList.remove('preload');
  }

  private async initialize(): Promise<void> {
    // Load saved options
    try {
      this.options = parseOptions(await chrome.storage.sync.get(KEY_OPTIONS));
    } catch (error) {
      logError(E_TYPE, 'Error loading options:', error);
    }

    // Initialize UI
    this.setupUI();
    this.initializeToggleButton();
    this.checkUserTheme(this.options);

    // Listen for storage changes
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'sync' && changes['theme_switch']) {
        this.options.theme_switch = validOption('theme_switch', changes['theme_switch'].newValue);
        this.checkStyles();
        this.checkUserTheme(this.options);
      }
    });
  }

  public checkStyles(): void {
    const root = document.documentElement;
    root.style.setProperty('--dynamic-font-size-title', `${this.options.title_font_size.toFixed(2)}rem`);
    root.style.setProperty('--dynamic-font-size-info', `${this.options.info_font_size.toFixed(2)}rem`);

    switch (this.options.theme_switch) {
      case 'follow_os':
        window.matchMedia('(prefers-color-scheme: dark)').matches
          ? this.enableDarkTheme(this.options)
          : this.enableLightTheme(this.options);
        break;
      case 'dark_mode':
        this.enableDarkTheme(this.options);
        break;
      default:
        this.enableLightTheme(this.options);
    }

    const style = this.options.selected_style;
    if (style === 'square_style' || style === 'round_style') {
      root.setAttribute('ui-style', style);
    } else {
      logError(E_TYPE, `No such style: ${style}!`);
    }

    this.options.compact_view ? root.setAttribute('ui-view', 'compact') : root.removeAttribute('ui-view');
  }

  private setupUI(): void {
    // Set initial values
    RESTRICTED_KEYS.forEach((optName) => {
      setChecked(convertUnderscoresToHyphens(optName), this.options[optName as keyof Options]);
    });

    this.setupColorPickers(this.options);

    createSliderTooltip('light-radius');
    createSliderTooltip('dark-radius');
    setRadioCheckedByValue('style_option', this.options.selected_style);

    // Event listeners
    this.setupEventListeners();

    const footerButtons = [
      { id: 'footer-help', popup: 'menu-help' },
      { id: 'footer-about', popup: 'menu-about' },
    ];
    footerButtons.forEach(({ id, popup }) => {
      const btn = document.getElementById(id) as HTMLElement | null;
      btn?.addEventListener('keyup', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          showPopup(popup, btn);
        }
      });
      btn?.addEventListener('click', (e: Event) => {
        e.preventDefault();
        showPopup(popup, btn);
      });
    });
  }

  public initializeToggleButton(): void {
    document.querySelectorAll<HTMLInputElement>('input[name="theme_switch"]').forEach((radio) =>
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        // the onChanged handler will pick this up and re-apply styles/UI
        chrome.storage.sync
          .set({ theme_switch: radio.value })
          .catch((err) => logError(E_TYPE, 'Failed to save the theme', err));
        //this.localChange = true;
        localStorage.setItem('theme_switch', radio.value);
      }),
    );
  }

  private setupColorPickers(opts: Options) {
    HEX_KEYS.forEach((optName) => {
      const uk = convertIdToKey(optName).substring(0, optName.length - 4) as keyof Options;
      setChecked(optName, (opts[uk] as string).toUpperCase());
    });
  }

  private setupEventListeners(): void {
    const restoreBtn = document.getElementById('restore-defaults') as HTMLButtonElement | null;
    restoreBtn?.addEventListener('click', () => {
      this.restoreDefaults().catch((err) => logError(E_TYPE, 'Failed to restore defaults', err));
    });

    document
      .querySelectorAll<HTMLInputElement>("input[type='number'], input[type='color'], input[type='range']")
      .forEach((input) => {
        input.addEventListener('input', () => {
          const currOpts = this.getCurrentOptions();
          this.checkUserTheme(currOpts);
          this.setupColorPickers(currOpts);
        });
        input.addEventListener('change', () => {
          this.saveOptions().catch((err) => logError(E_TYPE, 'Failed to save options', err));
        });
      });

    document.querySelectorAll<HTMLInputElement>("input[type='text']").forEach((input) => {
      input.addEventListener('input', () => {
        if (input.id.endsWith('-hex')) {
          const colorId = input.id.substring(0, input.id.length - 4);
          const colorElem = document.getElementById(colorId) as HTMLInputElement | null;
          if (colorElem) {
            try {
              colorElem.value = normalizeHexRGB(input.value);
              input.parentElement!.classList.remove('error');
            } catch {
              input.parentElement!.classList.add('error');
            }
          }
        }
      });
      input.addEventListener('change', () => {
        this.saveOptions().catch((err) => logError(E_TYPE, 'Failed to save options', err));
      });
    });

    CHECKBOX_KEYS.forEach((key: CheckboxKey) => {
      const elem = document.getElementById(key) as HTMLInputElement | null;
      elem?.addEventListener('click', () => {
        this.saveCheckbox(key).catch((err) => logError(E_TYPE, `Failed to update ${key}`, err));
      });
    });

    const radios = document.querySelectorAll<HTMLInputElement>(
      'input[name="style_option"]',
    ) as NodeListOf<HTMLInputElement>;
    radios.forEach((radio) => {
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        chrome.storage.sync
          .set({ selected_style: radio.value })
          .then(() => {
            this.options.selected_style = radio.value as SelectedStyle;
          })
          .catch((err) => logError(E_TYPE, 'Failed to save the selected style', err));
      });
    });
  }

  /** Writes the default options to storage and re-applies them to the page. */
  private async restoreDefaults(): Promise<void> {
    if (!confirm('Are you sure you want to restore default settings?')) return;
    try {
      await chrome.storage.sync.set(DEFAULT_OPTIONS);
      this.options = { ...DEFAULT_OPTIONS };
      this.setupUI();
      this.checkUserTheme(this.options);
    } catch (error) {
      logError(E_TYPE, 'Error restoring defaults:', error);
    }
  }

  /** Saves one checkbox option to storage and mirrors it in `this.options`. */
  private async saveCheckbox(key: CheckboxKey): Promise<void> {
    try {
      const value = getOptionValue(key);
      const keyConverted = convertIdToKey(key) as keyof Options;
      await chrome.storage.sync.set({ [keyConverted]: value });
      if (isBooleanKey(keyConverted)) {
        this.options[keyConverted] = value as boolean; // TypeScript knows this is boolean
      } else {
        throw new Error(`Unexpected non-boolean key: ${keyConverted}`);
      }
    } catch (error) {
      logError(E_TYPE, `Error updating ${key}:`, error);
    }
  }

  /**
   * Enables the light theme by setting CSS variables and the color mode attribute.
   * @private
   */
  private enableLightTheme(opts: Options): void {
    setThemeStyles(opts.light_from_color, opts.light_to_color, opts.light_radius, 'light');
  }

  /**
   * Enables the dark theme by setting CSS variables and the color mode attribute.
   * @private
   */
  private enableDarkTheme(opts: Options): void {
    setThemeStyles(opts.dark_from_color, opts.dark_to_color, opts.dark_radius, 'dark');
  }
}

// Initialize on DOM load
document.addEventListener('DOMContentLoaded', () => new OptionsManager());
