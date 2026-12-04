/**
 * Jest transform for imported static files (png): the module value is `/<file name>`, which stands in for
 * the hashed public URL Parcel gives it in a real build.
 * https://jestjs.io/docs/webpack#handling-static-assets
 */
const path = require('node:path');

module.exports = {
  process(_source, sourcePath) {
    return { code: `module.exports = ${JSON.stringify('/' + path.basename(sourcePath))};` };
  },
};
