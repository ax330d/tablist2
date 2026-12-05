/**
 * Reading and writing the options form: id and key naming, the value of each input type, radio groups, slider
 * tooltips and the theme CSS variables.
 * Does not own the options or talk to Chrome storage (see optionsPage.ts).
 */
import { type Options, type SelectedStyle, type ThemeSwitch, DEFAULT_OPTIONS } from './constants';
import { logError } from './logging';

export const CHECKBOX_KEYS = [
  'show-full-url',
  'show-full-title',
  'hide-tablist',
  'keep-one-tablist',
  'sync-group-folding',
] as const;

export type CheckboxKey = (typeof CHECKBOX_KEYS)[number];

type BooleanKeys = 'show_full_url' | 'show_full_title' | 'hide_tablist' | 'keep_one_tablist' | 'sync_group_folding';

/**
 * Sets the theme styles on the document's root element by applying CSS variables and a color mode.
 * @param fromColor - The starting color of the background gradient.
 * @param toColor - The ending color of the background gradient.
 * @param radius - The angle of the gradient in degrees.
 * @param colorMode - The color mode to set ('light' or 'dark').
 */
export function setThemeStyles(fromColor: string, toColor: string, radius: number, colorMode: 'light' | 'dark'): void {
  const root = document.documentElement;
  root.style.setProperty('--bg-gradient-start', fromColor);
  root.style.setProperty('--bg-gradient-end', toColor);
  root.style.setProperty('--bg-gradient-deg', `${radius}deg`);
  root.setAttribute('color-mode', colorMode);
}

export function convertIdToKey(elementId: string): string {
  return elementId.replace(/-/g, '_');
}

export function convertUnderscoresToHyphens(text: string): string {
  return text.replace(/_/g, '-');
}

export function isBooleanKey(key: keyof Options): key is BooleanKeys {
  const booleanKeys: BooleanKeys[] = CHECKBOX_KEYS.map((k) => convertIdToKey(k) as BooleanKeys);
  return booleanKeys.includes(key as BooleanKeys);
}

export function getSelectedRadioValue(radioName: string): SelectedStyle | ThemeSwitch | null {
  const radios = document.getElementsByName(radioName) as NodeListOf<HTMLInputElement>;
  for (const radio of radios) {
    if (radio.checked) return radio.value as SelectedStyle | ThemeSwitch;
  }
  return null;
}

export function setRadioCheckedByValue(radioName: string, value: string): void {
  const radios = document.getElementsByName(radioName) as NodeListOf<HTMLInputElement>;
  for (const radio of radios) {
    radio.checked = radio.value === value;
  }
}

export function setChecked(elementId: string, value: any): void {
  const element = document.getElementById(elementId) as HTMLInputElement | null;
  if (!element) {
    logError('[setChecked]', `Element with ID ${elementId} does not exist!`);
    return;
  }
  switch (element.type) {
    case 'checkbox':
      element.checked = !!value;
      break;
    case 'number':
    case 'range':
      element.value = parseFloat(value).toString();
      break;
    case 'color':
    case 'text':
      element.value = value.toString();
      break;
    default:
      logError('[setChecked]', `Unhandled input type: ${element.type}!`);
      break;
  }
}

export function createSliderTooltip(elementId: string): void {
  const slider = document.getElementById(elementId) as HTMLInputElement | null;
  if (!slider) {
    logError('[createSliderTooltip]', 'Element does not exist!');
    return;
  }
  const tooltip = document.createElement('div');
  tooltip.className = 'slider-tooltip';
  tooltip.style.position = 'absolute';
  tooltip.style.display = 'none';
  document.body.appendChild(tooltip);

  slider.addEventListener('mousemove', (e: MouseEvent) => {
    tooltip.textContent = slider.value;
    tooltip.style.left = `${e.pageX + 10}px`;
    tooltip.style.top = `${e.pageY + 10}px`;
    tooltip.style.display = 'block';
  });
  slider.addEventListener('mouseleave', () => (tooltip.style.display = 'none'));
  slider.addEventListener('input', (e: Event) => {
    tooltip.textContent = (e.target as HTMLInputElement).value;
  });
}

export function getOptionValue<K extends keyof Options>(elementId: string): Options[K] {
  const key = convertIdToKey(elementId) as K;
  const elem = document.getElementById(elementId) as HTMLInputElement | null;
  if (!elem) {
    logError('[getOptionValue]', `Element with ID ${elementId} does not exist!`);
    return DEFAULT_OPTIONS[key];
  }
  switch (elem.type) {
    case 'checkbox':
      return elem.checked as Options[K];
    case 'number':
    case 'range':
      return (Number.isFinite(parseFloat(elem.value)) ? parseFloat(elem.value) : DEFAULT_OPTIONS[key]) as Options[K];
    case 'color':
    case 'text':
    case 'radio':
      return (elem.value || DEFAULT_OPTIONS[key]) as Options[K];
    default:
      logError('[getOptionValue]', `Unhandled input type for ${elementId}: ${elem.type}`);
      return DEFAULT_OPTIONS[key];
  }
}
