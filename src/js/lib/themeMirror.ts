/**
 * The theme mirror, `localStorage['theme_switch']` (docs/design.md §3.2): a copy of the `theme_switch` setting that
 * `theme-preload.ts` reads synchronously, so a page paints in the right theme before `chrome.storage` answers.
 * The mirror only ever holds a value that `chrome.storage.sync` confirmed: callers pass a value they have read from
 * sync, received from a sync change, or had accepted by a sync write. Does not read the mirror and does not
 * touch sync.
 */
import type { ThemeSwitch } from './constants';
import { logError } from './logging';

const E_TYPE = 'themeMirror';

/**
 * Copies a confirmed theme into the mirror. A failure (storage blocked or full) is logged and the page goes on:
 * the mirror is only an optimisation of the first paint.
 * @param theme - A validated `theme_switch` value that sync holds.
 */
export function mirrorTheme(theme: ThemeSwitch): void {
  try {
    localStorage.setItem('theme_switch', theme);
  } catch (err) {
    logError(E_TYPE, 'Failed to mirror the theme', err);
  }
}
