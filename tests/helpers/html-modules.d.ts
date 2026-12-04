/** Test-only: an imported `.html` file is its text (see tests/helpers/textTransform.cjs and jest.config.js). */
declare module '*.html' {
  const text: string;
  export default text;
}
