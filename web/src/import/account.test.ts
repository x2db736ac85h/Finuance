import { describe, expect, it } from 'vitest';

import { accountNameFromFile, accountNeedLine, accountNeedReason, proposedAccountName } from './account';

describe('accountNameFromFile', () => {
  it.each([
    // the sample statements, and what a bank's export is called
    ['sample-bank-de.csv', 'Sample bank de'],
    ['united-kingdom-hollyhock-bank.csv', 'United kingdom hollyhock bank'],
    ['wyciag.csv', 'Wyciag'],
    ['A_jan-mar.csv', 'A jan mar'],
    ['Statement+March.TXT', 'Statement March'],
    ['history.tsv', 'History'],
    // the extension of a file the import takes goes; another one is part of the name
    ['export.dat', 'Export dat'],
    ['two.currencies.csv', 'Two currencies'],
    // a date and a number stay whole
    ['statement_2026-12-01.csv', 'Statement 2026-12-01'],
    ['2026-12-01-current.csv', '2026-12-01 current'],
    ['card 1.5 limit.csv', 'Card 1.5 limit'],
    // the folder some browsers send, and the "(2)" of a second download
    ['C:\\Users\\me\\Downloads\\bank.csv', 'Bank'],
    ['exports/2026/bank.csv', 'Bank'],
    ['bank (2).csv', 'Bank'],
    // capitals stay as written, and a first letter of any alphabet gets one
    ['HBK_konto.csv', 'HBK konto'],
    ['żółw-bank.csv', 'Żółw bank'],
    ['виписка-грудень.csv', 'Виписка грудень'],
    ['  --spaced__out--  .csv', 'Spaced out'],
  ])('%s gives %s', (file, name) => {
    expect(accountNameFromFile(file)).toBe(name);
  });

  it('gives nothing for a name with no letter or digit', () => {
    for (const file of ['', '.csv', '_.csv', '---.txt', ' ( ) .csv']) expect(accountNameFromFile(file)).toBe('');
  });

  it('ends a long name at a word, within 40 characters', () => {
    const long = accountNameFromFile('current-account-statement-for-the-fourth-quarter-of-the-year.csv');
    expect(long).toBe('Current account statement for the fourth');
    expect(Array.from(long).length).toBeLessThanOrEqual(40);
    // one long word is cut where the room ends
    expect(accountNameFromFile(`${'x'.repeat(60)}.csv`)).toBe(`X${'x'.repeat(39)}`);
    // counted in characters, not in the pieces of one
    expect(Array.from(accountNameFromFile(`${'😀'.repeat(50)}a.csv`))).toHaveLength(40);
  });
});

describe('proposedAccountName', () => {
  it("takes the server's name, else the file's, else the word Account", () => {
    expect(proposedAccountName('Account ••0001', 'bank.csv')).toBe('Account ••0001');
    expect(proposedAccountName(undefined, 'sample-bank-de.csv')).toBe('Sample bank de');
    expect(proposedAccountName('  ', 'sample-bank-de.csv')).toBe('Sample bank de');
    expect(proposedAccountName(undefined, '_.csv')).toBe('Account');
  });
});

describe('what an import needs of its account', () => {
  it('is said as a line under the control and as a reason beside the button', () => {
    expect(accountNeedLine('choose')).toBe('Choose an account or create a new one.');
    expect(accountNeedLine('name')).toBe('Give the new account a name.');
    expect(accountNeedLine('create')).toBe('Create this account, or pick an existing one.');
    expect(accountNeedReason('choose')).toBe('Choose or create an account first');
    expect(accountNeedReason('name')).toBe('Name the new account first');
    expect(accountNeedReason('create')).toBe('Create the new account or pick an existing one first');
  });
});
