/**
 * The manifest fields that decide what users must accept and what a web page can reach, as approved by the owner
 * (docs/design.md §4 "Permissions and manifest"). `check-dist.mjs` compares the built `manifest.json` with this
 * object, field by field; a field that is absent here must be absent in the build.
 * Changing this file is the owner's approval of a widening: a new permission makes Chrome disable the extension for
 * every user until they accept the warning
 * (https://developer.chrome.com/docs/extensions/develop/concepts/permission-warnings).
 * Does not hold the page names or the version (see check-dist.mjs and check-version.mjs).
 */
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
