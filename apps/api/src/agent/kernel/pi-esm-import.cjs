"use strict";

/**
 * Native ESM dynamic import helper kept as CommonJS (.cjs) so TypeScript's
 * CommonJS compiler does not downlevel `import()` into `require()`.
 */
module.exports = function importEsm(specifier) {
  return import(specifier);
};
