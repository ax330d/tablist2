/**
 * Jest transform for imported HTML files: the module value is the file's text. Lets a test read a real
 * template without Node APIs (`node:fs`), which tsconfig.json keeps out of the type-checked program.
 * https://jestjs.io/docs/code-transformation
 */
module.exports = {
  process(source) {
    return { code: `module.exports = ${JSON.stringify(source)};` };
  },
};
