// Column meanings for the import preview (legacy MAP_ROLES, PLAN §4.3). A mapping assigns each
// canonical role at most one column; debit and credit live in the options (amountMode
// debit_credit), and "ignore" may hold many columns.

import type { ColRef, ImportOptions, Mapping } from '../api/hooks/imports';
import { t, tx } from '../i18n/core';

export type SingleRole = Exclude<keyof Mapping, 'ignore'>;
export type Role = SingleRole | 'debit' | 'credit' | 'ignore';

/** Menu order, as in the legacy role menu. */
const ORDER: readonly Role[] = [
  'bookedOn',
  'valueOn',
  'amount',
  'debit',
  'credit',
  'payee',
  'description',
  'category',
  'currency',
  'reference',
  'txType',
  'counterpartyAccount',
  'ownAccount',
  'balance',
  'ignore',
];

/** The payee's column, named alike in the role list and in the footer's checks. */
const payeeName = () => tx('a column of a bank file: who was paid, or who paid', 'Name');

/**
 * What a role is called in the role menu and the column meanings (`label`) and under a column's
 * name (`short`), in the language in force. Every role has its names (the compiler checks).
 */
function names(role: Role): { label: string; short: string } {
  switch (role) {
    case 'bookedOn':
      return { label: t('Date'), short: t('Date') };
    case 'valueOn':
      return { label: t('Value date'), short: t('Value date') };
    case 'amount':
      return { label: t('Amount (signed)'), short: t('Amount') };
    case 'debit':
      return { label: t('Amount — outflow / debit'), short: tx('a column of a bank file: money out', 'Debit') };
    case 'credit':
      return { label: t('Amount — inflow / credit'), short: tx('a column of a bank file: money in', 'Credit') };
    case 'payee':
      return { label: t('Name — payee / merchant'), short: payeeName() };
    case 'description':
      return { label: t('Description / title'), short: t('Description') };
    case 'category':
      return { label: t('Category'), short: t('Category') };
    case 'currency':
      return { label: t('Currency'), short: t('Currency') };
    case 'reference':
      return { label: t('Reference / transaction ID'), short: t('Reference') };
    case 'txType':
      return { label: t('Operation type'), short: tx('a column of a bank file: the kind of operation', 'Type') };
    case 'counterpartyAccount':
      return { label: t('Counterparty account'), short: t('Counterparty') };
    case 'ownAccount':
      return { label: t('Own account'), short: t('Account') };
    case 'balance':
      return { label: t('Balance after operation'), short: t('Balance') };
    case 'ignore':
      return { label: t("Ignore — don't import"), short: t('Ignored') };
  }
}

/** The roles in menu order with their names, in the language in force. */
export function roles(): { role: Role; label: string; short: string }[] {
  return ORDER.map((role) => ({ role, ...names(role) }));
}

/** A role's short name, as a column shows it ("→ Description"). */
export const roleLabel = (r: Role) => names(r).short;

/** A column's kind of values, as the server names it ("text", "number", "date"), in words. */
export function columnType(kind: string | undefined): string {
  if (kind === 'number') return tx("a column's kind of values", 'number');
  if (kind === 'date') return tx("a column's kind of values", 'date');
  return tx("a column's kind of values", 'text');
}

const SINGLE: SingleRole[] = ORDER.filter((r): r is SingleRole => r !== 'debit' && r !== 'credit' && r !== 'ignore');

/** The role column j has in this mapping, or null. */
export function roleOf(m: Mapping, o: ImportOptions, j: number): Role | null {
  if (o.amountMode === 'debit_credit') {
    if (o.debitColumn?.index === j) return 'debit';
    if (o.creditColumn?.index === j) return 'credit';
  }
  for (const r of SINGLE) if (m[r]?.index === j) return r;
  if (m.ignore?.some((c) => c.index === j)) return 'ignore';
  return null;
}

/**
 * Gives column `col` the role `role` (null: not mapped), taking the role away from any other
 * column (each meaning once, legacy rule). Debit/credit switch the amount mode on; a signed amount
 * switches it off.
 */
export function assignRole(
  m: Mapping,
  o: ImportOptions,
  col: ColRef,
  role: Role | null,
): { mapping: Mapping; options: ImportOptions } {
  // the column loses whatever role it had
  const mapping: Mapping = { ignore: (m.ignore ?? []).filter((c) => c.index !== col.index) };
  for (const r of SINGLE) {
    const c = m[r];
    if (c && c.index !== col.index) mapping[r] = c;
  }
  const options: ImportOptions = { ...o };
  if (options.debitColumn?.index === col.index) delete options.debitColumn;
  if (options.creditColumn?.index === col.index) delete options.creditColumn;
  if (role === 'ignore') mapping.ignore = [...(mapping.ignore ?? []), col];
  else if (role === 'debit' || role === 'credit') {
    options.amountMode = 'debit_credit';
    options[role === 'debit' ? 'debitColumn' : 'creditColumn'] = col;
    delete mapping.amount;
  } else if (role) {
    mapping[role] = col;
    if (role === 'amount') {
      options.amountMode = 'single';
      delete options.debitColumn;
      delete options.creditColumn;
    }
  }
  if (options.amountMode === 'debit_credit' && !options.debitColumn && !options.creditColumn)
    options.amountMode = 'single';
  return { mapping, options };
}

/**
 * Legacy "Use detected meanings": every column detection recognised gets its role, unless the
 * column already has one or the role is taken.
 */
export function applyDetected(m: Mapping, o: ImportOptions, detected: Mapping, headers: readonly string[]) {
  let cur = { mapping: m, options: o };
  for (const r of SINGLE) {
    const d = detected[r];
    if (!d || d.index >= headers.length) continue;
    if (cur.mapping[r] || roleOf(cur.mapping, cur.options, d.index)) continue;
    if (r === 'amount' && cur.options.amountMode === 'debit_credit') continue;
    cur = assignRole(cur.mapping, cur.options, d, r);
  }
  return cur;
}

/** The detection's role for column j (the "auto" hint), or null. */
export function detectedRole(detected: Mapping | null, j: number): SingleRole | null {
  if (!detected) return null;
  return SINGLE.find((r) => detected[r]?.index === j) ?? null;
}

/**
 * Legacy required-fields footer: Date, Amount, Name, Description with ✓ or !, in the language in
 * force. With `account` (whether the import has its account: one chosen, or a new one named) the
 * account comes first: an import needs it as much as its date and amount (task 30.30).
 */
export function requiredChecks(
  m: Mapping,
  o: ImportOptions,
  account?: boolean,
): { label: string; ok: boolean; required: boolean }[] {
  const amount = !!m.amount || (o.amountMode === 'debit_credit' && !!o.debitColumn && !!o.creditColumn);
  return [
    ...(account === undefined ? [] : [{ label: t('Account'), ok: account, required: true }]),
    { label: t('Date'), ok: !!m.bookedOn, required: true },
    { label: t('Amount'), ok: amount, required: true },
    { label: payeeName(), ok: !!m.payee, required: false },
    { label: t('Description'), ok: !!m.description, required: false },
  ];
}
