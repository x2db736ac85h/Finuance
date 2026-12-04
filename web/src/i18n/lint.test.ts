// The selectors of eslint.i18n.js, run over small pieces of code: what they must refuse and what
// they must leave alone.

import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

import { I18N_SYNTAX } from '../../eslint.i18n.js';

const eslint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: [
    {
      files: ['**/*.tsx'],
      languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
      rules: { 'no-restricted-syntax': ['error', ...I18N_SYNTAX] },
    },
  ],
});

async function refused(code: string): Promise<number> {
  const [result] = await eslint.lintText(`export const x = () => ${code};\n`, { filePath: 'piece.tsx' });
  return result?.errorCount ?? -1;
}

describe('plain text in a screen', () => {
  it.each([
    ['<p>Plain words</p>'],
    ["<p>{'Plain words'}</p>"],
    ['<p>{`${String(n)} rows`}</p>'],
    ['<>Loose words</>'],
    ['<button title="Remove the row" />'],
    ["<input placeholder={'Search'} />"],
    ['<img alt={`Avatar of ${name}`} />'],
    ['<Field label="Amount" hint="In the account\'s currency" />'],
    ['<button aria-label="Close" />'],
    ["toast('Saved')"],
    ['toast(`Saved ${String(n)} rows`, { kind: "error" })'],
  ])('is refused: %s', async (code) => {
    expect(await refused(code)).toBeGreaterThan(0);
  });

  it.each([
    ["<p>{t('Plain words')}</p>"],
    ['<p>{tn(n, "{n} row", "{n} rows")}</p>'],
    ['<p><T text="No file? <a>Try one</a>." a={<a href="/x" />} /></p>'],
    ["<button title={t('Remove the row')} />"],
    ["toast(t('Saved'))"],
    // not words: punctuation, a number, one letter, an icon's name, a class, a test id
    ['<p>{count} · {total}</p>'],
    ['<p>—</p>'],
    ['<kbd>K</kbd>'],
    ['<Icon name="terminal" className="big" data-testid="icon" />'],
    ['<input type="text" name="email" autoComplete="username" />'],
    ['<p>{money}</p>'],
  ])('is left alone: %s', async (code) => {
    expect(await refused(code)).toBe(0);
  });
});
