// The project's own selectors in eslint.rules.js (the i18n ones have src/i18n/lint.test.ts), run
// over small pieces of code: what they must refuse and what they must leave alone.

import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

import { CLIPBOARD, ERROR_TOAST } from '../../eslint.rules.js';

const eslint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: [
    {
      files: ['**/*.tsx'],
      languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
      rules: { 'no-restricted-syntax': ['error', ...ERROR_TOAST, ...CLIPBOARD] },
    },
  ],
});

async function refused(code: string): Promise<number> {
  const [result] = await eslint.lintText(`export const x = () => ${code};\n`, { filePath: 'piece.tsx' });
  return result?.errorCount ?? -1;
}

describe('the clipboard only through lib/clipboard.ts', () => {
  it.each([
    ["navigator.clipboard.writeText('x')"],
    ["void navigator.clipboard.writeText(code).then(() => { toast(t('Copied')); })"],
    ['navigator.clipboard.readText()'],
    ['navigator.clipboard'],
  ])('is refused: %s', async (code) => {
    expect(await refused(code)).toBeGreaterThan(0);
  });
  it.each([["copyAndSay(code, t('Copied the code'))"], ['copyText(text)'], ['other.clipboard.writeText(x)']])(
    'is left alone: %s',
    async (code) => {
      expect(await refused(code)).toBe(0);
    },
  );
});

describe("an error keeps its details for Show error details' (i)", () => {
  it.each([
    ['toast(errorMessage(e))'],
    ["toast(t('Failed: {e}', { e: errorMessage(e) }))"],
    ['<p>{errorMessage(e)}</p>'],
    ["<p>{failed ? errorMessage(e) : ''}</p>"],
    ['<p>{failed && errorMessage(e)}</p>'],
    ['setError(errorMessage(e))'],
  ])('is refused: %s', async (code) => {
    expect(await refused(code)).toBeGreaterThan(0);
  });
  it.each([
    ['errorToast(e)'],
    ['<ErrorText error={e} />'],
    ['<Bubble text={errorMessage(e)} />'],
    ["<p title={failed ? errorMessage(e) : ''}>x</p>"],
    ['setError(e)'],
  ])('is left alone: %s', async (code) => {
    expect(await refused(code)).toBe(0);
  });
});
