// @ts-check
import { stripTypeScriptTypes } from 'node:module';

export const TYPED = /\.m?ts$/;

/**
 * A `.ts`/`.mts` file's text as JavaScript, its types blanked so every line and column holds; any other file's unchanged.
 * @param {string} text @param {string} file
 * @returns {string}
 */
export function stripTypes(text, file) {
  if (!TYPED.test(file)) return text;
  const emit = process.emitWarning;
  process.emitWarning = (/** @type {any} */ warning, /** @type {any[]} */ ...rest) => {
    if (!String(warning?.message ?? warning).includes('stripTypeScriptTypes')) emit.call(process, warning, ...rest);
  };
  try {
    return stripTypeScriptTypes(text);
  } catch (error) {
    throw new Error(`${file}: Node cannot strip its types: ${/** @type {Error} */ (error).message}`, { cause: error });
  } finally {
    process.emitWarning = emit;
  }
}
