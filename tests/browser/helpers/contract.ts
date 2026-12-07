/**
 * The stored settings as docs/design.md §3.1 lists them: 21 keys with their defaults. Written out here by hand, not
 * imported from src/, so renaming, retyping or dropping a key in the code fails a test instead of following it.
 */
export const STORED_DEFAULTS = {
  show_full_url: false,
  show_full_title: false,
  hide_tablist: false,
  keep_one_tablist: false,
  sync_group_folding: false,
  title_font_size: 1.1,
  info_font_size: 0.9,
  light_radius: 45,
  light_from_color: '#b53232',
  light_to_color: '#3f85d7',
  dark_radius: 45,
  dark_from_color: '#1F3D5C',
  dark_to_color: '#665C5C',
  selected_style: 'square_style',
  theme_switch: 'light_mode',
  show_group_tab_count: false,
  discard_old_tabs: 0,
  compact_view: false,
  invert_favicons: false,
  focus_color: '#ee1fbe',
  timestamp_format: 'dd/mm/yyy',
} as const;
