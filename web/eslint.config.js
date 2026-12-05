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

/** An error's toast keeps the error, for the (i) of Show error details (30.20). */
const ERROR_TOAST = [
  {
    selector: "CallExpression[callee.name=/^(toast|aiToast)$/] CallExpression[callee.name='errorMessage']",
    message: "An error's toast is errorToast(e) or errorToast(e, sentence), which keeps the error for its (i).",
  },
  // …and an error drawn in place keeps it too: <ErrorText error={e} />, or useErrorState() in a form
  ...['', 'ConditionalExpression > ', 'LogicalExpression > '].map((via) => ({
    selector: `:matches(JSXElement, JSXFragment) > JSXExpressionContainer > ${via}CallExpression[callee.name='errorMessage']`,
    message: 'An error drawn in place is <ErrorText error={e} />, which keeps the error for its (i).',
  })),
  {
    selector: "CallExpression[callee.name=/^set[A-Z]/] > CallExpression[callee.name='errorMessage']",
    message: "A form's error is useErrorState()'s setError(e), which keeps the error for its (i).",
  },
];

/**
 * Every text of the web app goes through src/i18n (ADR 0053): plain text in a screen is an error.
 * Since task 30.15 moved the last area this covers every file, so a new folder starts guarded. Left
 * out below: the component tests, the gallery (a page for developers) and the old backup wizard
 * (`src/legacy/`, English until it goes in Phase 31).
 */
const TRANSLATED = ['src/**/*.tsx', 'src/**/*.ts'];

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
      'no-restricted-syntax': ['error', ...NO_HTML, ...ERROR_TOAST],
    },
  },
  {
    files: TRANSLATED,
    ignores: ['**/*.test.tsx', 'src/legacy/**', 'src/ui/Gallery.tsx'],
    // a later entry replaces the rule's options, so the HTML selectors are repeated
    rules: { 'no-restricted-syntax': ['error', ...NO_HTML, ...ERROR_TOAST, ...I18N_SYNTAX] },
  },
  // The config files and the build scripts are plain JS: no type-aware rules.
  { files: ['eslint.config.js', 'eslint.i18n.js', 'scripts/*.mjs'], ...tseslint.configs.disableTypeChecked },
);
