/**
 * Parcel's `url:` pipeline turns an import into the public URL of the bundled file, so Parcel copies,
 * hashes and renames the file and the code gets the right path.
 * https://parceljs.org/features/dependency-resolution/#url-scheme
 */
declare module 'url:*' {
  const publicUrl: string;
  export default publicUrl;
}
