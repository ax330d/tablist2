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

The pin and mute buttons are named for what they do now: "Pin tab" or "Unpin tab", "Mute tab" or "Unmute tab" (name and tooltip). Close, discard, reload, pin and mute (key or button) act only after Chrome confirms the tab still exists in this page's window; otherwise nothing happens to the tab. A line whose tab is in another window is removed. A line whose tab Chrome cannot read is removed and one list refresh is requested, so a tab that still exists comes back; if Chrome cannot say which window the page is in, the line stays and the error is logged. Lines inside a folded group cannot be focused or clicked (Arthur, 2026-12-06, M3 R6). When the focused line joins a folded group, the focus goes to that group's header, as when its group folds (Arthur, 2026-12-21, M6 decision 22).

The check runs right before the Chrome call: the page's window is read first, then the tab, and the call follows at once if the tab is still in this window and its line is still in the list. A selection's action (new group, existing group, another window, new window) checks its tabs again after each of its dialogs and acts only on those still in this window; a move to another window also checks again before each group is moved and before the tabs are moved. If none is left, it does nothing and creates no window; when they all leave while Chrome is creating the new window, that window stays. A mouse drag ends when the line it started from leaves the list, and a drag the page did not start (selected text, a file, a favicon) is ignored. Keep one TabList closes another new tab only if, read again just before closing, it is still an inactive new tab page in this page's window with no navigation pending, the tab it keeps is still one and still in that window, and the setting is still on; otherwise it closes nothing. A new tab's line follows a group change that arrives while the line is being built, also when other updates of the tab (title, load, mute) arrive meanwhile. Chrome has no call that acts only if a tab is still in a window, so a change in the moment between the last check and the call is not seen (Arthur, 2026-12-10, M4 release review fixes).

**Drag and drop** (Arthur, 2026-12-12 to 2026-12-17, M6 Drag, decisions 1 to 18 in `docs/milestones/M6.md`):

- **Where the place comes from.** The drop place is read from the page as it is at that moment, never from a picture taken when the drag started. A mouse drag reads it once per screen frame after the pointer moves, after the page scrolls (Chrome scrolls the page by itself while the pointer is held near its top or bottom edge, with no drag event), and after the list changes (a row closes, appears, hides, folds or is pinned). Rows count at their place in the layout, not where a glide draws them, so a release while rows are still gliding lands where they are going.
- **The marker.** The drop place is shown by the 2.0.3 box, in the flow of the list: it is half as tall as the list's first tab row was the first time the page showed it (40 px if that row was hidden), and pushes the rows after it down. It keeps that height until the page is opened again, also when the font sizes change. The dragged row stays where it was, dimmed. There is no highlight after the drop.
- **The rule.** Over a row the nearer half decides: the upper half is before it, the lower half after it. Over a group's header the upper half is before the group, the lower half the first place in the group. A collapsed group is one row (before or after it, never into it, and the drag does not open it). When a group is dragged, every group is one row, header and tabs together, so the nearer half of the whole group decides; a group never lands inside another. Over the marker, or in the gap next to it, the place stays. As the marker pushes the rows, a pointer in the band it takes can have two stable places, by the way the pointer came; the drop always lands where the marker is shown.
- **Edges.** Above the list, the marker is taken out and a release moves nothing. Right below the list, a band one row tall is the end of the list (one group header tall when no tab row is shown, as with only folded groups, or with Hide TabList on and every tab in a group a hidden TabList page); further below, the marker is taken out and a release moves nothing. When the pointer leaves the browser window the marker is taken out until it comes back.
- **Places that are not offered.** A hidden row (TabList's own tabs, with the "Hide TabList" setting on) is not a place. A drop place is on the dragged row's side of the pinned boundary: Chrome keeps pinned tabs before the others, so a pinned tab is offered only places among the pinned tabs, and a tab that is not pinned or a group only places after the last pinned tab; a tab pinned during the drag counts from then on. A pinned tab dropped after the last pinned tab goes before the hidden TabList rows behind it that are not pinned.
- **The end of a drag.** A mouse drag ends at the drop, when the browser ends it (`Esc`, a release outside the page), when the page is hidden, and when the row it started from leaves the list. It stops following the pointer at the drop itself, so no marker comes back between the drop and the end of the drag. A release with no marker shown moves nothing and sends nothing to Chrome. When Chrome puts a dropped tab at another index than the list shows, the list is read again from Chrome (Arthur, 2026-12-12, M5 step 5).
- **The drop is checked when it is made** (decisions 11, 13, 14 and 18, after Astra's reviews of M6). At the release or `Enter`, the page looks at the marker as the page is then. A marker at a place that is no longer offered (its group has folded, a tab beside it has been pinned, a group drag's marker inside a group) cancels the drag: nothing is sent to Chrome and the row is shown again. The drop is not moved to the nearest place. With the mouse, when the list changes under a still pointer, the marker itself moves to the place under the pointer at the next screen frame, and a release lands there; with the keyboard the marker stays where it is until the next arrow. A marker at the dragged row's own place, right before the row or right before the next row that is shown (hidden rows between them are not counted), leaves the row where it is, in the list and in Chrome, for the mouse and the keyboard.
- **The drop goes where Chrome's tabs are now** (decisions 16 and 18, after Astra's two reviews of M6). The list can lag Chrome for a moment: something else has closed, opened, moved, pinned or grouped a tab and the list is not drawn again yet. So at the drop the page reads every tab of its window from Chrome once, and makes the drop only if both of these are still as the list shows them, group and pinned state included: the dragged tab (a group: exactly its listed tabs, in that order, side by side), and the two tabs next to the marker, which must still be next to each other. A tab next to the marker that has closed is left out and the next one in the list counts. In any other case, and when the place is on the wrong side of the pinned tabs, the drop is cancelled, nothing is sent and the list is read again from Chrome. A tab that opens, closes or moves elsewhere in the window does not stop a drop. A drop where the tab or group already is in Chrome sends no move.
- **On the way to Chrome.** Drops go to Chrome one after the other, in the order they were made. Before a dropped tab is put into a group or taken out of one, whether it had to be moved first or not, the window's tabs are read again by the same rules; if the tab is no longer where the drop has it, or was pinned or grouped meanwhile, its group is left alone and the list is read again. The same happens when Chrome put the tab at another index than asked. If the list was drawn again while a drop was on its way, it is read again when the drop is done. If the group a tab was to join disappears after the move, the tab stays where the move put it. A failed read is logged as an error and cancels. Chrome has no call that moves a tab only if its neighbours are unchanged, so a change in the moment between the last read and the call is not seen.
- **Motion.** When the marker moves, the rows near the screen glide to their new place (170 ms, ease-out). At the drop the tab or group slides into its place from where the drag image was drawn (a keyboard drop: from the marker), and the rows around close the gap at the same pace (240 ms). With the system setting for reduced motion on, nothing glides, slides or fades in; every move still happens, and turning the setting on during a glide ends it at once. When the marker is taken out (Escape, the pointer leaving the list or the window, the end of the drag), the rows it pushed are at their place at once; a drop's own slide still runs.
- **Keyboard drag.** `d` shows the marker right after the dragged row (a drop there moves nothing). Each `↑` or `↓` moves it to the previous or next place, read from the page at that key press: the same places, by the same rules, as the mouse. The rows glide and the drop slides as with the mouse. If the group the marker is in closes or folds during the drag, the next key press starts again from the place right after the dragged row, or right after its group when the dragged row is inside a folded group (M6 decision 22). A keyboard drag ends when its row leaves the list, or when Hide TabList hides it because its tab opened a TabList page: the marker goes, nothing moves and the focus stays where it is (M6 decision 24). After a keyboard drop or Escape, the focus is on the dragged row, or on the group's header for a group or when the dragged row is inside a folded group (M6 decision 23), so `d` starts the next drag at once.
- **One drag at a time** (decisions 15 and 18). A mouse drag that starts during a keyboard drag takes over: the keyboard drag is cancelled without moving anything, its row is shown again and the focus stays where it is. The keyboard drag's marker is not a drop place for the mouse drag: until the pointer has been followed for a frame, a release moves nothing. If the pointer is then on the keyboard drag's marker, that marker stays and counts: the tab lands where the user sees it. A group moved in Chrome by something else during a group drag makes the list read again; the drag stays a group drag.

## 6. Supported browsers

Chrome stable is primary. Edge and Brave are best effort: no API is used that their docs say differs, but they are not tested before each release.

## 7. Decisions (owner, 2026-12-03)

1. The six settings keys without options UI or without a reader stay reserved for planned features (`TODO.md`). Removing a key from `DEFAULT_OPTIONS` would be safe for users; reusing a name later with a different meaning is not.
2. Remove the `_favicon/*` web-accessible entry if nothing breaks. The favicon docs say it is only needed for content scripts (TabList has none); removing it narrows exposure and causes no permission warning.
3. Set `minimum_chrome_version` (M2 Modern setup). The CSS may need a version later than 102 (unverified; checked in M2 Modern setup).
4. Keep `x` as the close shortcut, since it is what users were told; fix the code (M3 Correctness).
