// The system's one rule, max-lines at 800 lines of code; rt-max-lines.mjs runs it against its ratchet baseline.
// Inline configuration is off, so no comment can lift the limit. Imports only the helper: ESLint is the app's.
import { stripTypes } from './lib/strip-types.mjs';

/** One Espree block per typed file: its type-only lines read as blank, so they are not lines of code. */
export const typed = {
  files: ['**/*.{ts,mts}'],
  processor: {
    preprocess: (/** @type {string} */ text, /** @type {string} */ file) => [{ text: stripTypes(text, file), filename: '0.js' }],
    postprocess: (/** @type {any[][]} */ messages) => messages.flat(),
  },
};

export default [
  typed,
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: { ecmaVersion: 'latest' },
    // The system's disable comments name rules this config does not turn on: reporting them would be noise.
    linterOptions: { reportUnusedDisableDirectives: 'off', noInlineConfig: true },
    rules: {
      'max-lines': ['warn', { max: 800, skipBlankLines: true, skipComments: true }],
    },
  },
];
