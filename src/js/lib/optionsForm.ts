/**
 * Reading and writing the options form: id and key naming, the value of each input type, radio groups, slider
 * tooltips and the theme CSS variables.
 * Does not own the options or talk to Chrome storage (see optionsPage.ts).
 */
import { type Options, DEFAULT_OPTIONS } from './constants';
import { logError } from './logging';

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

/**
 * The settings key of a form element id (`show-full-url` becomes `show_full_url`).
 * @param elementId - The id of the input.
 * @returns The key, with underscores.
 */
export function convertIdToKey(elementId: string): string {
  return elementId.replace(/-/g, '_');
}

/**
 * The element id of a settings key (the reverse of `convertIdToKey`).
 * @param text - A settings key.
 * @returns The text with hyphens.
 */
export function convertUnderscoresToHyphens(text: string): string {
  return text.replace(/_/g, '-');
}

/**
 * Checks the radio button of a group whose value matches, and unchecks the others.
 * @param radioName - The `name` of the radio group.
 * @param value - The value to check.
 */
export function setRadioCheckedByValue(radioName: string, value: string): void {
  const radios = document.getElementsByName(radioName) as NodeListOf<HTMLInputElement>;
  for (const radio of radios) {
    radio.checked = radio.value === value;
  }
}

/**
 * Shows a stored value in its input: `checked` for a checkbox, the number or text as the value otherwise.
 * Logs an unknown id or input type and changes nothing.
 * @param elementId - The id of the input.
 * @param value - The setting's value.
 */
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

/**
 * Shows the current value of a range input next to the pointer while it is over the slider.
 * @param elementId - The id of the range input; an unknown id is logged and ignored.
 */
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

/**
 * Reads the value of an options input as the setting's type; a missing element, an unknown input type or a number
 * that is not finite gives the default and is logged where it is a fault.
 * @param elementId - The id of the input (its settings key with hyphens).
 * @returns The value, or the setting's default.
 */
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
