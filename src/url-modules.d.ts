/**
 * Parcel's `data-url:` scheme inlines the imported file into the bundle as a `data:` URL.
 * Use it, not `url:`: with `url:` Parcel 2.16 adds an inline `<script type="importmap">` to the HTML page,
 * and the default extension CSP blocks inline scripts
 * (https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy).
 * https://parceljs.org/features/bundle-inlining/
 */
declare module 'data-url:*' {
  const dataUrl: string;
  export default dataUrl;
}
