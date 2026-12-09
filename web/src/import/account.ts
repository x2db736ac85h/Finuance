// The import's account (task 30.30): the name proposed for a first account, and what an import
// still needs of its account before it can be committed. A new account is made when Import is
// pressed, so a window that is cancelled leaves none behind.

import { t } from '../i18n/core';

/** The longest name proposed (the server takes 80 characters; a name is read in menus). */
const MAX_NAME = 40;

/**
 * A name for a new account from the statement's file name: "sample-bank-de.csv" gives "Sample bank
 * de". The folder, the extension of a file the import takes and a browser's "(2)" go; "_", "+",
 * and "-" or "." outside a date or a number become spaces; the first letter is a capital; a long
 * name ends at a word. '' when nothing a person could read is left.
 */
export function accountNameFromFile(filename: string): string {
  const words = filename
    .replace(/^.*[\\/]/u, '')
    .replace(/\.(csv|tsv|txt)$/iu, '')
    .replace(/\s*\(\d+\)$/u, '')
    .replace(/[\s_+]+/gu, ' ')
    // "2026-12-01" and "1.5" stay whole: a hyphen or a dot goes where a side of it is no digit
    .replace(/(\D)[-.]+/gu, '$1 ')
    .replace(/[-.]+(?=\D)/gu, ' ')
    .replace(/^[-.\s]+|[-.\s]+$/gu, '')
    .replace(/\s+/gu, ' ');
  if (!/[\p{L}\p{N}]/u.test(words)) return '';
  let points = Array.from(words);
  if (points.length > MAX_NAME) {
    // the cut falls inside a word unless a space follows it: then the name ends at the word before
    const whole = points[MAX_NAME] === ' ';
    points = points.slice(0, MAX_NAME);
    const space = points.lastIndexOf(' ');
    if (!whole && space >= MAX_NAME / 2) points = points.slice(0, space);
  }
  const [first = '', ...rest] = points;
  return (first.toLocaleUpperCase() + rest.join('')).trim();
}

/**
 * The name a first account is offered with: the server's (from the account number the file
 * names), else one made from the file's name, else the word "Account".
 */
export function proposedAccountName(suggested: string | undefined, filename: string): string {
  return suggested?.trim() || accountNameFromFile(filename) || t('Account');
}

/**
 * What an import still needs of its account. `choose`: none is chosen in the list. `name`: the new
 * account, made when Import is pressed, has no name yet. `create`: a new account is being named
 * over a chosen one, and is made by its own Create button.
 */
export type AccountNeed = 'choose' | 'name' | 'create';

/** The need as the line under the account field says it. */
export function accountNeedLine(need: AccountNeed): string {
  switch (need) {
    case 'choose':
      return t('Choose an account or create a new one.');
    case 'name':
      return t('Give the new account a name.');
    case 'create':
      return t('Create this account, or pick an existing one.');
  }
}

/** The need as the reason beside the Import button says it. */
export function accountNeedReason(need: AccountNeed): string {
  switch (need) {
    case 'choose':
      return t('Choose or create an account first');
    case 'name':
      return t('Name the new account first');
    case 'create':
      return t('Create the new account or pick an existing one first');
  }
}
