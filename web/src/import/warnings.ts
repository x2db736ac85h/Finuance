// The import preview's warnings (task 30.16). The server writes each one in English with a code. In
// English its words are shown as they are; in another language the web app says it from the
// preview's own numbers, and where it has none (the text of a currency nobody knows) the code's
// sentence with the server's words on a second line, as an error is (lib/errors). A code this app
// doesn't know keeps the server's words.

import type { ImportPreview } from '../api/hooks/imports';
import { t, tn } from '../i18n/core';
import { english } from '../lib/errors';
import { fmtList } from '../lib/format';

type Warning = ImportPreview['warnings'][number];

/** How many currencies the sentence about rows left out names before it counts the rest together. */
const SHOWN = 3;

/** A warning of the preview, in the language in force. */
export function warningText(w: Warning, p: ImportPreview): string {
  if (english()) return w.message;
  const s = p.stats;
  switch (w.code) {
    case 'other_currencies': {
      const other = s.otherCurrencies ?? [];
      if (!other.length) break;
      const parts = other
        .slice(0, SHOWN)
        .map((c) => tn(c.rows, '{n} row in {currency}', '{n} rows in {currency}', { currency: c.currency }));
      const rest = other.slice(SHOWN).reduce((n, c) => n + c.rows, 0);
      if (rest) parts.push(tn(rest, '{n} row in other currencies', '{n} rows in other currencies'));
      const total = other.reduce((n, c) => n + c.rows, 0);
      return tn(
        total,
        '{list} was left out: this import is in {currency}. Import the file into an account of the other currency to get it.',
        '{list} were left out: this import is in {currency}. Import the file into an account of the other currency to get them.',
        { list: fmtList(parts), currency: p.currency },
      );
    }
    case 'ambiguous_currency_sign': {
      const signs = s.ambiguousSigns ?? [];
      if (!signs.length) break;
      return tn(
        signs.reduce((n, c) => n + c.rows, 0),
        '{n} row carries a sign that several currencies share ({signs}): it was read as {currency}. Check that the file belongs in this account.',
        '{n} rows carry a sign that several currencies share ({signs}): they were read as {currency}. Check that the file belongs in this account.',
        { signs: fmtList(signs.map((c) => c.sign)), currency: p.currency },
      );
    }
    case 'unknown_currency':
      return `${t("The currency column has a value that isn't a currency Finuance knows.")}\n${w.message}`;
    case 'row_errors':
      return tn(
        s.errors,
        "{n} of {rows} rows can't be imported (see the errors).",
        "{n} of {rows} rows can't be imported (see the errors).",
        { rows: s.rows },
      );
    case 'rows_dropped':
      return tn(s.dropped, '{n} short summary row was left out.', '{n} short summary rows were left out.');
    case 'mapping_incomplete':
      return t('Map the required columns before importing.');
  }
  return w.message;
}
