// The factory's lint (RT_ESLINT_CONFIG): the first product's measured set, each a warning the ratchet holds. Its own
// file because eslint.config.mjs is rt-max-lines', which counts every finding of its config (#880).
import sonarjs from 'eslint-plugin-sonarjs';
import { typed } from './eslint.config.mjs';

export default [
  // Every file's, a typed one's too: ESLint checks an override's rules against the file before its processor runs.
  { plugins: { sonarjs } },
  typed,
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: { ecmaVersion: 'latest' },
    linterOptions: { reportUnusedDisableDirectives: 'off', noInlineConfig: true },
    rules: {
      'sonarjs/cognitive-complexity': ['warn', 15],
      complexity: ['warn', 20],
      'sonarjs/no-identical-functions': 'warn',
      'sonarjs/no-duplicated-branches': 'warn',
      'sonarjs/no-all-duplicated-branches': 'warn',
      'sonarjs/no-collapsible-if': 'warn',
      'sonarjs/no-redundant-jump': 'warn',
      'sonarjs/prefer-immediate-return': 'warn',
      'sonarjs/no-commented-code': 'warn',
      // #1164: docs/designs/elegant-objects.md
      'max-params': ['warn', 4],
      'no-restricted-syntax': ['warn', 'ClassDeclaration', 'ClassExpression', 'ThisExpression'],
    },
  },
];
