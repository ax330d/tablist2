/**
 * The manifest fields that decide what users must accept and what a web page can reach, as approved by the owner
 * (docs/design.md §4 "Permissions and manifest"). `check-dist.mjs` compares the built `manifest.json` with this
 * object, field by field; a field that is absent here must be absent in the build. It also allows only the
 * top-level keys in `APPROVED_MANIFEST_KEYS`: a key that is not listed (for example `chrome_settings_overrides`)
 * fails the check even though `APPROVED_MANIFEST` has no entry for it.
 * Changing this file is the owner's approval of a widening: a new permission makes Chrome disable the extension for
 * every user until they accept the warning
 * (https://developer.chrome.com/docs/extensions/develop/concepts/permission-warnings).
 * Does not hold the page names or the version (see check-dist.mjs and check-version.mjs).
 */
/** The top-level keys the built manifest may have; any other key needs the owner's approval, by being listed here. */
export const APPROVED_MANIFEST_KEYS = [
  'manifest_version',
  'name',
  'version',
  'description',
  'minimum_chrome_version',
  'chrome_url_overrides',
  'icons',
  'options_page',
  'permissions',
  'incognito',
];

/** The approved value of each manifest field that widens what users accept or what a page can reach. */
export const APPROVED_MANIFEST = {
  permissions: ['tabs', 'tabGroups', 'storage', 'favicon'],
  host_permissions: undefined,
  optional_permissions: undefined,
  optional_host_permissions: undefined,
  web_accessible_resources: undefined,
  externally_connectable: undefined,
  content_scripts: undefined,
  incognito: 'split',
  content_security_policy: undefined,
};
