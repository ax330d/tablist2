# TabList: contract (spec)

**Status: DRAFT, not approved.** Written 2026-12-03 by the coordinator from the code at commit `515ac77`. Nothing here is binding until the owner approves its wording. Agents propose changes; they don't edit this file.

This file records what is hard to change once users have it: what is stored on their machines, what permissions they granted, and the behaviour they learned. Implementation details live in the code and `DEVELOPMENT.md`.

## 1. Goals

- Show every open tab and tab group of the current window as a list on the new tab page, and let the user act on them (switch, close, discard, reload, pin, mute, group, move) by mouse or keyboard.
- Stay fast with hundreds of tabs (target: 1,000 tabs in one window). Numeric budgets are set in M2 from measurements.
- Never lose or corrupt the user's tabs, groups or settings.

## 2. Non-goals (for now)

- Firefox and Safari. Other Chromium browsers (Edge, Brave) are best effort.
- Any server, account, analytics or network service of TabList's own.
- Remote code of any kind (Chrome Web Store MV3 policy).

## 3. Stored data

### 3.1 Settings: `chrome.storage.sync`

Synced across the user's Chrome profiles; written by the options page and the theme switch. Defaults are `DEFAULT_OPTIONS` in `src/js/lib/constants.ts`. **Rule:** a key is never renamed, retyped or removed without a migration that reads the old value; new keys get a default so old stored data keeps working.

| Key | Type | Default | Used by |
|---|---|---|---|
| `show_full_url` | boolean | `false` | options UI, tab list |
| `show_full_title` | boolean | `false` | options UI, tab list |
| `hide_tablist` | boolean | `false` | options UI, tab list |
| `keep_one_tablist` | boolean | `false` | options UI, tab list |
| `sync_group_folding` | boolean | `false` | options UI, groups |
| `title_font_size` | number (rem) | `1.1` | options UI, page style |
| `info_font_size` | number (rem) | `0.9` | options UI, page style |
| `light_radius` | number (degrees) | `45` | options UI, light background |
| `light_from_color` | string `#rrggbb` | `#b53232` | options UI, light background |
| `light_to_color` | string `#rrggbb` | `#3f85d7` | options UI, light background |
| `dark_radius` | number (degrees) | `45` | options UI, dark background |
| `dark_from_color` | string `#rrggbb` | `#1F3D5C` | options UI, dark background |
| `dark_to_color` | string `#rrggbb` | `#665C5C` | options UI, dark background |
| `selected_style` | `'square_style'` \| `'round_style'` | `'square_style'` | options UI, page style |
| `theme_switch` | `'follow_os'` \| `'dark_mode'` \| `'light_mode'` | `'light_mode'` | options UI, theme button |
| `show_group_tab_count` | boolean | `false` | options page code only (open question 1) |
| `discard_old_tabs` | number (days; 0 = off) | `0` | tab list (open question 1) |
| `compact_view` | boolean | `false` | UI (open question 1) |
| `invert_favicons` | boolean | `false` | tab list (open question 1) |
| `focus_color` | string `#rrggbb` | `#ee1fbe` | not used anywhere (open question 1) |
| `timestamp_format` | string | `'dd/mm/yyy'` | not used anywhere (open question 1) |

21 keys. The sync storage write quotas (per minute and per hour, see https://developer.chrome.com/docs/extensions/reference/api/storage) apply; settings are written on `change`, not on every keystroke.

### 3.2 Theme mirror: `localStorage['theme_switch']`

A copy of `theme_switch`, read synchronously by `theme-preload.ts` so the page paints in the right theme before `chrome.storage` answers. Same values as 3.1.

### 3.3 Group fold state: `chrome.storage.session['groupStates']`

Map from tab group id to `true`/`false` (collapsed in the TabList view). Lost when the browser closes, by design. Not a compatibility contract, but its shape must stay readable by all open TabList pages of one version.

## 4. Permissions and manifest

- `permissions`: `tabs`, `tabGroups`, `storage`, `favicon`. **Rule:** adding a permission needs the owner's approval: Chrome disables an updated extension until the user accepts new permission warnings.
- `incognito: "split"`: incognito windows get their own instance and see only incognito tabs.
- `chrome_url_overrides.newtab`: `newtab.html`; `options_page`: `options.html`.
- `web_accessible_resources`: `_favicon/*` for `<all_urls>` (open question 2).
- Minimum Chrome version: not set in the manifest (open question 3).

## 5. Keyboard shortcuts (user-facing behaviour)

As documented in `README.md` and the in-app shortcuts page (`src/html/newtab-a11y.html`). Changing one is a user-visible change and updates both.

| Action | Key | Where focus must be |
|---|---|---|
| Move between tabs | `Shift`+`↑`/`↓`, or `Tab` | tab list |
| Switch to tab | `←` then `Enter` | tab line |
| Open tab options | `→` | tab line |
| Close tab | `x` (open question 4) | tab line |
| Discard tab | `m` | tab line |
| Reload tab | `r` | tab line |
| Pin / unpin tab | `p` | tab line |
| Mute / unmute tab | `a` | tab line |
| Fold / unfold group | `Enter` | group header |
| Keyboard drag | `d`, then `↑`/`↓`, `Enter` to drop, `Esc` to cancel | tab line |
| Multi-select mode | `s` (again or `Esc` to leave) | page |
| Close a dialog or popup | `Esc` | dialog |

## 6. Supported browsers

Chrome stable is primary. Edge and Brave are best effort: no API is used that their docs say differs, but they are not tested before each release.

## 7. Open questions (owner decides)

1. Six settings keys are stored and have defaults but have no control on the options page, or no reader at all (`focus_color`, `timestamp_format`). Keep them reserved for planned features (`TODO.md`), or stop writing them? Removing a key from `DEFAULT_OPTIONS` is safe for users; reusing a name later with a different meaning is not.
2. `_favicon/*` is exposed to every website, which the favicon docs say is only needed for content scripts (TabList has none). Remove it in a release? This narrows exposure and causes no permission warning.
3. Set `minimum_chrome_version`? The code needs at least Chrome 102 (`chrome.storage.session`) according to the docs; the CSS may need a later version (unverified, checked in M2).
4. `x` to close a tab is documented but does not work (handler expects `c`). Keep `x` (fix the code), or switch to `c` (fix the docs)? Recommended: keep `x`, since it is what users were told.
