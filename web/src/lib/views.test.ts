// What a view is (ADR 0054, task 30.7): an account, or "All accounts" of one currency.
import { describe, expect, it } from 'vitest';

import {
  allViewCurrency,
  allViewId,
  isAllView,
  namedCurrency,
  viewAccountIds,
  viewAccounts,
  viewCurrencies,
} from './views';

const acc = (id: string, currency: string) => ({ id, currency });
const EUR1 = acc('e1', 'EUR');
const USD1 = acc('u1', 'USD');
const USD2 = acc('u2', 'USD');
const CHF1 = acc('c1', 'CHF');

describe('the currencies of the accounts, in the menu’s order', () => {
  it('puts the main currency first when an account has it, then the most accounts, then the code', () => {
    expect(viewCurrencies([EUR1, USD1, USD2, CHF1], 'EUR')).toEqual(['EUR', 'USD', 'CHF']);
    expect(viewCurrencies([EUR1, USD1, USD2, CHF1], 'CHF')).toEqual(['CHF', 'USD', 'EUR']);
    // a main currency no account has changes nothing: the server takes the most common one too
    expect(viewCurrencies([EUR1, USD1, USD2, CHF1], 'PLN')).toEqual(['USD', 'CHF', 'EUR']);
    expect(viewCurrencies([], 'EUR')).toEqual([]);
  });
});

describe('the ids of “All accounts”', () => {
  it('is "all" for the first currency and names the others', () => {
    const currencies = ['EUR', 'USD'];
    expect(allViewId('EUR', currencies)).toBe('all');
    expect(allViewId('USD', currencies)).toBe('all-USD');
    // one currency: there is only "all"
    expect(allViewId('USD', ['USD'])).toBe('all');
    expect(isAllView('all')).toBe(true);
    expect(isAllView('all-USD')).toBe(true);
    expect(isAllView('u1')).toBe(false);
    expect(namedCurrency('all')).toBeUndefined();
    expect(namedCurrency('all-USD')).toBe('USD');
    expect(namedCurrency('u1')).toBeUndefined();
    expect(allViewCurrency('all', currencies)).toBe('EUR');
    expect(allViewCurrency('all-USD', currencies)).toBe('USD');
    expect(allViewCurrency('u1', currencies)).toBeUndefined();
  });
});

describe('the accounts of a view', () => {
  const accounts = [EUR1, USD1, USD2];
  it('is the account, or the accounts of the view’s currency', () => {
    expect(viewAccounts('u1', accounts, 'EUR')).toEqual([USD1]);
    expect(viewAccounts('all', accounts, 'EUR')).toEqual([EUR1]);
    expect(viewAccounts('all-USD', accounts, 'EUR')).toEqual([USD1, USD2]);
    // nobody chose: dollars are first, so "all" is the dollar accounts
    expect(viewAccounts('all', accounts, 'PLN')).toEqual([USD1, USD2]);
    expect(viewAccounts('all', [USD1, USD2], 'EUR')).toEqual([USD1, USD2]);
    expect(viewAccounts('gone', accounts, 'EUR')).toEqual([]);
    expect(viewAccounts('all-CHF', accounts, 'EUR')).toEqual([]);
  });

  it('names accounts in a request only where “All accounts” is not all of them', () => {
    expect(viewAccountIds('u1', accounts, 'EUR')).toEqual(['u1']);
    expect(viewAccountIds('all', accounts, 'EUR')).toEqual(['e1']);
    expect(viewAccountIds('all-USD', accounts, 'EUR')).toEqual(['u1', 'u2']);
    expect(viewAccountIds('all', [USD1, USD2], 'EUR')).toBeUndefined();
  });
});
