import { afterEach, describe, expect, it } from 'vitest';

import { ApiError, type Problem } from '../api/client';
import { setCatalog } from '../i18n/core';
import { detailsText, errorDetails, errorMessage } from './errors';

const problem = (p: Partial<Problem>): Problem => ({
  type: '/problems/internal',
  title: 'Internal error',
  status: 500,
  code: 'internal',
  ...p,
});

describe('errorMessage', () => {
  it('adds the request id to a failure on the server’s side, so there is something to quote', () => {
    expect(errorMessage(new ApiError(problem({ requestId: 'cf0ff0a89c6f68dd' })))).toBe(
      'Internal error (Reference: cf0ff0a89c6f68dd)',
    );
    expect(
      errorMessage(
        new ApiError(problem({ status: 503, code: 'timeout', detail: 'The server is busy.', requestId: 'abc' })),
      ),
    ).toBe('The server is busy. (Reference: abc)');
  });
  it('keeps the message plain for what the person can fix, and when there is no id', () => {
    expect(
      errorMessage(
        new ApiError(
          problem({
            status: 422,
            code: 'validation_failed',
            title: 'Invalid',
            detail: 'The name is too long.',
            requestId: 'abc',
          }),
        ),
      ),
    ).toBe('The name is too long.');
    expect(errorMessage(new ApiError(problem({})))).toBe('Internal error');
  });
  it('explains a request that never reached the server', () => {
    expect(errorMessage(new TypeError('Failed to fetch'))).toMatch(/Can't reach the Finuance server/);
  });
  it('says whose limit it is: the account’s, or a connection’s budget for everyone (26.4)', () => {
    const limit = (name: string, value: number) =>
      errorMessage(
        new ApiError(
          problem({
            status: 422,
            code: 'limit_reached',
            title: 'A limit of your account was reached',
            limit: { name, value },
          }),
        ),
      );
    expect(limit('maxAccounts', 3)).toBe('Your account allows 3 accounts. Ask an administrator if you need more.');
    expect(limit('connectionTokensPerDay', 2000000)).toBe(
      "This connection's budget for today (2,000,000 tokens, for everyone) is used up. It starts again tomorrow (UTC); another connection may still answer. An administrator sets it under Administration → Assistant, in the connection's models.",
    );
    // the person's own daily tokens: a different limit, changed in a different place (Phase 28)
    expect(limit('assistantTokensPerDay', 200000)).toBe(
      'You have used your assistant tokens for today (your limit is 200,000 a day, on every connection together). It starts again tomorrow (UTC). An administrator can raise it under Administration → Users, on your account, or for everyone under Defaults and features.',
    );
  });
});

describe('errorMessage in a translated interface (task 30.16)', () => {
  const pl = {
    'This clashes with something that already exists.': 'To koliduje z czymś, co już istnieje.',
    'Something went wrong on the server.': 'Coś poszło nie tak na serwerze.',
    'Wrong email or password.': 'Zły e-mail lub hasło.',
    '{message} (Reference: {id})': '{message} (numer: {id})',
    'Your account allows {n} account. Ask an administrator if you need more.': {
      one: 'Twoje konto pozwala na {n} konto.',
      few: 'Twoje konto pozwala na {n} konta.',
      many: 'Twoje konto pozwala na {n} kont.',
      other: 'Twoje konto pozwala na {n} konta.',
    },
  };
  afterEach(() => {
    setCatalog('en', {});
  });

  it("says the code's sentence, with the server's English words on a second line", () => {
    setCatalog('pl', pl);
    const conflict = new ApiError(
      problem({ status: 409, code: 'conflict', title: 'Conflict', detail: 'an account named Travel already exists' }),
    );
    expect(errorMessage(conflict)).toBe(
      'To koliduje z czymś, co już istnieje.\nan account named Travel already exists',
    );
  });

  it('gives the details people meet most a sentence of their own', () => {
    setCatalog('pl', pl);
    const login = new ApiError(
      problem({ status: 401, code: 'unauthenticated', detail: 'invalid email or password: authentication required' }),
    );
    expect(errorMessage(login)).toBe('Zły e-mail lub hasło.');
  });

  it("leaves out the server's title, which says no more than the code, and keeps the reference", () => {
    setCatalog('pl', pl);
    expect(errorMessage(new ApiError(problem({ requestId: 'abc' })))).toBe(
      'Coś poszło nie tak na serwerze. (numer: abc)',
    );
  });

  it("says a limit in the language, with the language's plural forms", () => {
    setCatalog('pl', pl);
    const limit = new ApiError(
      problem({ status: 422, code: 'limit_reached', title: 'A limit', limit: { name: 'maxAccounts', value: 5 } }),
    );
    expect(errorMessage(limit)).toBe('Twoje konto pozwala na 5 kont.');
  });

  it("keeps the server's words for a code this app doesn't know (a newer server)", () => {
    setCatalog('pl', pl);
    const code = 'a_newer_code' as Problem['code'];
    expect(errorMessage(new ApiError(problem({ status: 422, code, detail: 'the file has no rows' })))).toBe(
      'the file has no rows',
    );
    expect(errorMessage(new ApiError(problem({ status: 422, code, title: 'No rows' })))).toBe('No rows');
  });

  it('falls back to English for a sentence the language file lacks', () => {
    setCatalog('pl', {});
    const busy = new ApiError(problem({ status: 409, code: 'account_busy', detail: 'another change is running' }));
    expect(errorMessage(busy)).toBe(
      'Another change to this account is still running, such as an import. Try again in a moment.\nanother change is running',
    );
  });
});

describe('errorDetails (30.20)', () => {
  it("gives an answer's code, status, request id, time, path and the server's words", () => {
    const e = new ApiError({
      type: '/problems/stale_version',
      title: 'Stale version',
      status: 409,
      code: 'stale_version',
      detail: 'the preferences changed in another window',
      instance: '/api/v1/preferences',
      requestId: 'abc123',
    });
    const d = errorDetails(e);
    expect(d).toEqual({
      code: 'stale_version',
      status: 409,
      requestId: 'abc123',
      detail: 'the preferences changed in another window',
      where: '/api/v1/preferences',
      at: e.at,
    });
    expect(detailsText(d ?? { at: e.at }).split('\n')).toEqual([
      'Code: stale_version',
      'Status: 409',
      'Request id: abc123',
      `Time: ${e.at.toISOString()}`,
      'Where: /api/v1/preferences',
      'Detail: the preferences changed in another window',
    ]);
  });

  it("gives a request that got no answer the browser's words, and a sentence of the app's own nothing", () => {
    expect(errorDetails(new TypeError('Failed to fetch'))?.detail).toBe('TypeError: Failed to fetch');
    expect(errorDetails('Choose a file first.')).toBeNull();
  });
});
