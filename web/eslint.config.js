// @ts-check
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

import { I18N_SYNTAX } from './eslint.i18n.js';

// XSS by construction (PLAN §7.1): no HTML strings anywhere.
const NO_HTML = [
  {
    selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    message: 'No dangerouslySetInnerHTML (PLAN §7.1).',
  },
  { selector: "MemberExpression[property.name='innerHTML']", message: 'No innerHTML (PLAN §7.1).' },
  { selector: "MemberExpression[property.name='outerHTML']", message: 'No outerHTML (PLAN §7.1).' },
];

/**
 * The folders whose texts all go through src/i18n (ADR 0053): plain text in a screen is an error
 * there. A folder is added when its texts have been moved (task 30.15).
 */
const TRANSLATED = [
  'src/i18n/**/*.tsx',
  // (a) the shell, sign-in and the shared components
  'src/*.tsx',
  'src/shell/**/*.tsx',
  'src/auth/**/*.tsx',
  'src/ui/**/*.tsx',
  // (b) the table and its filters (its .ts files raise toasts too)
  'src/table/**/*.tsx',
  'src/table/**/*.ts',
  // (c) the import: the window, its queue's toasts and the column meanings
  'src/import/**/*.tsx',
  'src/import/**/*.ts',
  // (d) the overview and goals
  'src/overview/**/*.tsx',
  'src/api/hooks/overview.ts',
  // (e) the charts
  'src/charts/**/*.tsx',
  'src/insights/**/*.tsx',
  // (f) settings: every section, the quick appearance controls, the theme file's and the picture's messages
  'src/settings/**/*.tsx',
  'src/settings/**/*.ts',
  'src/styles/themeFile.ts',
  'src/lib/avatar.ts',
  // (g) administration (its .ts files hold the providers' words)
  'src/admin/**/*.tsx',
  'src/admin/**/*.ts',
  // (h) the assistant: the panel, its settings and proposals, and the toasts of its .ts files
  'src/assistant/**/*.tsx',
  'src/assistant/**/*.ts',
  'src/api/hooks/assistant.ts',
  // (i) shared groups and friends (its .ts files hold the hints' sentences)
  'src/shared/**/*.tsx',
  'src/shared/**/*.ts',
  // (j) rules, groups, duplicates, cash
  'src/rules/**/*.tsx',
  'src/groups/**/*.tsx',
  'src/groups/**/*.ts',
  'src/duplicates/**/*.tsx',
  'src/duplicates/**/*.ts',
  'src/cash/**/*.tsx',
  'src/cash/**/*.ts',
];

export default defineConfig(
  {
    ignores: [
      'dist',
      'dist-sim',
      'node_modules',
      'src/api/schema.d.ts',
      'sim/src/api/schema.d.ts',
      'playwright-report',
      'test-results',
    ],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['eslint.config.js', 'eslint.i18n.js', 'scripts/*.mjs'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      'no-restricted-syntax': ['error', ...NO_HTML],
    },
  },
  {
    files: TRANSLATED,
    // the gallery of the components is a page for developers, never built for production
    ignores: ['**/*.test.tsx', 'src/ui/Gallery.tsx'],
    // a later entry replaces the rule's options, so the HTML selectors are repeated
    rules: { 'no-restricted-syntax': ['error', ...NO_HTML, ...I18N_SYNTAX] },
  },
  // The config files and the build scripts are plain JS: no type-aware rules.
  { files: ['eslint.config.js', 'eslint.i18n.js', 'scripts/*.mjs'], ...tseslint.configs.disableTypeChecked },
);
