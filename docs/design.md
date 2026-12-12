# TabList: contract (spec)

**Status: approved 2026-12-03 by the owner.** Written by the coordinator from the code at commit `515ac77`. Agents propose changes; they don't edit this file.

This file records what is hard to change once users have it: what is stored on their machines, what permissions they granted, and the behaviour they learned. Implementation details live in the code and `DEVELOPMENT.md`.

## 1. Goals

- Show every open tab and tab group of the current window as a list on the new tab page, and let the user act on them (switch, close, discard, reload, pin, mute, group, move) by mouse or keyboard.
- Stay fast with hundreds of tabs (target: 1,000 tabs in one window). Numeric budgets are set in M5 Performance from measurements.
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
| `show_group_tab_count` | boolean | `false` | options page code only (reserved, owner 2026-12-03) |
| `discard_old_tabs` | number (days; 0 = off) | `0` | tab list (reserved, owner 2026-12-03) |
| `compact_view` | boolean | `false` | UI (reserved, owner 2026-12-03) |
| `invert_favicons` | boolean | `false` | tab list (reserved, owner 2026-12-03) |
| `focus_color` | string `#rrggbb` | `#ee1fbe` | not used anywhere (reserved, owner 2026-12-03) |
| `timestamp_format` | string | `'dd/mm/yyy'` | not used anywhere (reserved, owner 2026-12-03) |

21 keys. Reserved keys keep their names and types for the features in `TODO.md`; a reserved name is never reused with a different meaning. The sync storage write quotas (per minute and per hour, see https://developer.chrome.com/docs/extensions/reference/api/storage) apply; settings are written on `change`, not on every keystroke.

### 3.2 Theme mirror: `localStorage['theme_switch']`

A copy of `theme_switch`, read synchronously by `theme-preload.ts` so the page paints in the right theme before `chrome.storage` answers. Same values as 3.1.

With `theme_switch` set to `'follow_os'`, an open new tab or options page follows a change of the system's colour scheme (Arthur, 2026-12-10, M4 release review fixes).

### 3.3 Group fold state: `chrome.storage.session['groupStates']`

Map from tab group id to `true`/`false` (collapsed in the TabList view). Lost when the browser closes, by design. Not a compatibility contract, but its shape must stay readable by all open TabList pages of one version.

Every write (a fold, or removing a closed group's entry) reads the stored map, changes one entry and writes it back, under the exclusive Web Lock `tablist-group-states` that all TabList pages share, so two pages cannot overwrite each other's folds (Arthur, 2026-12-06, M3 R6).

A new tab page listens for changes to settings (3.1) and to this map before it first reads them, so a change made in another TabList page while it starts is applied, and the older read never replaces it; that includes a fold made meanwhile (Arthur, 2026-12-10, M4 release review fixes).

## 4. Permissions and manifest

- **Top-level keys:** `manifest_version`, `name`, `version`, `description`, `minimum_chrome_version`, `chrome_url_overrides`, `icons`, `options_page`, `permissions`, `incognito`. Any other key needs the owner's approval; `check:dist` fails on a key not listed in `scripts/approved-manifest.mjs` (Arthur, 2026-12-10, M4 release review fixes).
- `permissions`: `tabs`, `tabGroups`, `storage`, `favicon`. **Rule:** adding a permission needs the owner's approval: Chrome disables an updated extension until the user accepts new permission warnings.
- `incognito: "split"`: incognito windows get their own instance and see only incognito tabs.
- `chrome_url_overrides.newtab`: `newtab.html`; `options_page`: `options.html`.
- `web_accessible_resources`: none. The `_favicon/*` entry was removed in M2 Modern setup; the extension's own pages load favicons without it (owner, 2026-12-03).
- `minimum_chrome_version`: 132 (`tabs.Tab.frozen`, the newest API used; raised from 121 after the M2 review, owner, 2026-12-04; links in `docs/milestones/M2.md`). Raising it needs the owner's approval: users on older Chrome stop getting updates.
- Page names are fixed: the build must ship `newtab.html` and `options.html` under these names, because users can bookmark them or set them as start pages (owner, 2026-12-04).

## 5. Keyboard shortcuts (user-facing behaviour)

As documented in `README.md` and the in-app shortcuts page (`src/html/newtab-a11y.html`). Changing one is a user-visible change and updates both.

| Action | Key | Where focus must be |
|---|---|---|
| Move between tabs | `Shift`+`↑`/`↓`, or `Tab` | tab list |
| Switch to tab | `←` then `Enter` (`Enter` on the favicon switches only; it never also selects the tab) | tab line |
| Open tab options | `→` | tab line |
| Close tab | `x` | tab line |
| Discard tab | `m` | tab line |
| Reload tab | `r` | tab line |
| Pin / unpin tab | `p` | tab line |
| Mute / unmute tab | `a` | tab line |
| Fold / unfold group | `Enter` | group header |
| Keyboard drag | `d`, then `↑`/`↓`, `Enter` to drop, `Esc` to cancel | `d`: tab line or group header. `↑`/`↓`, `Enter` and `Esc` of a running drag: anywhere on the page, except in a text field and with `Ctrl`, `Cmd` or `Alt` held |
| Multi-select mode | `s` to start, `s` again to finish and choose an action, `Esc` to cancel; also `Shift`+click | page |
| Close a dialog or popup | `Esc` (closes only that dialog or popup. Closing Help, About or Shortcuts keeps a running selection; cancelling an action dialog ends the selection, as its action was the selection's end) | dialog |

The pin and mute buttons are named for what they do now: "Pin tab" or "Unpin tab", "Mute tab" or "Unmute tab" (name and tooltip). Close, discard, reload, pin and mute (key or button) act only after Chrome confirms the tab still exists in this page's window; otherwise nothing happens to the tab. A line whose tab is in another window is removed. A line whose tab Chrome cannot read is removed and one list refresh is requested, so a tab that still exists comes back; if Chrome cannot say which window the page is in, the line stays and the error is logged. Lines inside a folded group cannot be focused or clicked (Arthur, 2026-12-06, M3 R6).

The check runs right before the Chrome call: the page's window is read first, then the tab, and the call follows at once if the tab is still in this window and its line is still in the list. A selection's action (new group, existing group, another window, new window) checks its tabs again after each of its dialogs and acts only on those still in this window; a move to another window also checks again before each group is moved and before the tabs are moved. If none is left, it does nothing and creates no window; when they all leave while Chrome is creating the new window, that window stays. A mouse drag ends when the line it started from leaves the list, and a drag the page did not start (selected text, a file, a favicon) is ignored. Keep one TabList closes another new tab only if, read again just before closing, it is still an inactive new tab page in this page's window with no navigation pending, the tab it keeps is still one and still in that window, and the setting is still on; otherwise it closes nothing. A new tab's line follows a group change that arrives while the line is being built, also when other updates of the tab (title, load, mute) arrive meanwhile. Chrome has no call that acts only if a tab is still in a window, so a change in the moment between the last check and the call is not seen (Arthur, 2026-12-10, M4 release review fixes).

While a tab or group is dragged with the mouse, the drop place is chosen from the positions of the rows when the drag started, the pointer's place in the page and the marker as it is shown. The marker takes space (measured when it is shown: 59 px at the default spacing, 46 px at the very first place) and pushes the rows after it down, so the rule uses the rows as they are shown: the nearest edge to the pointer wins, with the edges after the marker taken that much lower and the marker's own edge standing for the stretch it occupies. Going down, the marker moves to the next place when the pointer passes the middle between the end of the marker and the bottom of the next row as shown; going up, when it passes the middle between the rows above. The same pointer height can therefore give two places, one coming from above and one from below; once the marker has moved, the same pointer gives the same place again, the marker matches what is shown and the drop lands at the marker. When no marker is shown (the pointer left the list), the nearest place at the drag start wins. The top fifth of a row, as it is shown, means "before it" (Arthur, 2026-12-11, M5 step 4; rows as shown: Arthur, 2026-12-12, M5 decision 20). A drop place is a row that is still in the list and on the dragged row's side of the pinned boundary: Chrome keeps pinned tabs before the others, so a pinned tab is offered only places among the pinned tabs, and a tab that is not pinned or a group only places after the last pinned tab. The keyboard drag offers the same places. A row that leaves the list during the drag is not a drop place: the marker moves to the nearest place still there, and when none is left, or the marker is not in the list at the drop, the drop is cancelled and nothing is sent to Chrome. When Chrome puts a dropped tab at another index than the list shows, the list is read again from Chrome (Arthur, 2026-12-12, M5 step 5).

## 6. Supported browsers

Chrome stable is primary. Edge and Brave are best effort: no API is used that their docs say differs, but they are not tested before each release.

## 7. Decisions (owner, 2026-12-03)

1. The six settings keys without options UI or without a reader stay reserved for planned features (`TODO.md`). Removing a key from `DEFAULT_OPTIONS` would be safe for users; reusing a name later with a different meaning is not.
2. Remove the `_favicon/*` web-accessible entry if nothing breaks. The favicon docs say it is only needed for content scripts (TabList has none); removing it narrows exposure and causes no permission warning.
3. Set `minimum_chrome_version` (M2 Modern setup). The CSS may need a version later than 102 (unverified; checked in M2 Modern setup).
4. Keep `x` as the close shortcut, since it is what users were told; fix the code (M3 Correctness).
