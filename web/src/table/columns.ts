// The grid's columns (PLAN §7.7): one fixed type per column, the cell text, the default width in
// logical pixels (× the interface size on screen) and the sort labels. Ids are the backend's
// FilterColumn names, so filters, sort and export use them directly.
//
// A column's label is English in the registry (msg) and shown with tm() (ADR 0053): what is copied
// as JSON keeps the English names, as the export's headers do (ADR 0014).

import type { Schemas } from '../api/client';
import { msg, tx, type Msg } from '../i18n/core';
import { fmtDay } from '../lib/dates';
import { fmtMoney } from '../lib/format';

export type ColumnId = Schemas['FilterColumn'];
export type ColumnType = 'date' | 'number' | 'text';
export type Row = Schemas['TransactionRow'];

export type ColumnDef = {
  id: ColumnId;
  /** The column's name: English here, shown with tm(). */
  label: Msg;
  type: ColumnType;
  width: number;
  /** The text shown (and copied, and searched for highlights); Copy as JSON writes it as it is. */
  text: (r: Row) => string;
  /** A value of the column on the screen, when the server sends a word of its own (the Source). */
  shown?: (value: string) => string;
  /** Sign of a number cell, for `.neg`. */
  negative?: (r: Row) => boolean;
};

const money = (m: Row['amount'] | undefined) => (m ? fmtMoney(m) : '');

export const COLUMNS: readonly ColumnDef[] = [
  { id: 'bookedOn', label: msg('Date'), type: 'date', width: 104, text: (r) => fmtDay(r.bookedOn) },
  { id: 'valueOn', label: msg('Value date'), type: 'date', width: 104, text: (r) => fmtDay(r.valueOn) },
  { id: 'payee', label: msg('Payee'), type: 'text', width: 240, text: (r) => r.payee },
  { id: 'description', label: msg('Description'), type: 'text', width: 300, text: (r) => r.description },
  {
    id: 'amount',
    label: msg('Amount'),
    type: 'number',
    width: 120,
    text: (r) => money(r.amount),
    negative: (r) => r.amount.amountMinor < 0,
  },
  {
    id: 'balanceAfter',
    label: msg('Balance after'),
    type: 'number',
    width: 120,
    text: (r) => money(r.balanceAfter),
    negative: (r) => (r.balanceAfter?.amountMinor ?? 0) < 0,
  },
  { id: 'currency', label: msg('Currency'), type: 'text', width: 80, text: (r) => r.amount.currency },
  { id: 'category', label: msg('Category'), type: 'text', width: 170, text: (r) => r.category?.name ?? '' },
  { id: 'bankCategory', label: msg('Bank category'), type: 'text', width: 170, text: (r) => r.bankCategory },
  { id: 'txType', label: msg('Type'), type: 'text', width: 150, text: (r) => r.txType },
  { id: 'reference', label: msg('Reference'), type: 'text', width: 170, text: (r) => r.reference },
  {
    id: 'counterpartyAccount',
    label: msg('Counterparty account'),
    type: 'text',
    width: 200,
    text: (r) => r.counterpartyAccount,
  },
  { id: 'account', label: msg('Account'), type: 'text', width: 150, text: (r) => r.accountName },
  { id: 'note', label: msg('Note'), type: 'text', width: 200, text: (r) => r.note },
  { id: 'group', label: msg('Group'), type: 'text', width: 140, text: (r) => r.group?.name ?? '' },
  // Bank, Manual or Assistant (a row the assistant added; ADR 0030)
  { id: 'source', label: msg('Source'), type: 'text', width: 100, text: (r) => r.source, shown: sourceName },
];

export const columnById = (id: ColumnId): ColumnDef | undefined => COLUMNS.find((c) => c.id === id);

/** Sort entry labels per type (legacy column menu). */
export const SORT_LABELS: Record<ColumnType, [asc: Msg, desc: Msg]> = {
  text: [msg('A → Z'), msg('Z → A')],
  number: [msg('1 → 9'), msg('9 → 1')],
  date: [msg('Oldest first'), msg('Newest first')],
};

/** A column type's name, as the column menu shows it beside the column's own. */
export function typeName(type: ColumnType): string {
  if (type === 'number') return tx('the kind of values in a column', 'number');
  if (type === 'date') return tx('the kind of values in a column', 'date');
  return tx('the kind of values in a column', 'text');
}

/** The mark of a column of text beside its name ("#" marks numbers, a calendar dates). */
export const textMark = (): string => tx('the mark of a column of text, beside its name', 'Aa');

/** The example word in HELP's codes, shown as exampleWord() in the language in force. */
export const EXAMPLE = 'abc';
export const exampleWord = (): string => tx('an example word in a condition: contains abc, excludes !abc', 'abc');

/**
 * Condition help per type (legacy HELP): groups shown as "codes text", joined with " · ". The codes
 * are the conditions' own syntax; only their example word follows the language.
 */
export const HELP: Record<ColumnType, { codes: string[]; text?: Msg }[]> = {
  text: [
    { codes: [EXAMPLE], text: msg('contains') },
    { codes: [`!${EXAMPLE}`], text: msg('excludes') },
    { codes: [`=${EXAMPLE}`], text: msg('exact') },
    { codes: ['='], text: msg('empty') },
    { codes: ['!='], text: msg('not empty') },
  ],
  number: [{ codes: ['>100', '<=0', '-50..50', '=44,98', '!=0'] }, { codes: [], text: msg('plain text = contains') }],
  date: [{ codes: ['>=01.03.2025', '2025-03', '2024', '01.2025..03.2025', '<2025'] }],
};

/** Whether a view's rows carry balances (Balance after is offered only then, legacy rule). */
export function hasBalance(rows: readonly Row[] | undefined): boolean {
  return !!rows?.some((r) => r.balanceAfter !== undefined);
}

export type Availability = { groups: boolean; balance: boolean };

/**
 * The columns a view can show: the Group column once the user has a group, Balance after when the
 * view's rows carry balances (legacy rule).
 */
export function availableColumns(a: Availability): ColumnDef[] {
  return COLUMNS.filter((c) => (c.id !== 'group' || a.groups) && (c.id !== 'balanceAfter' || a.balance));
}

/** Width of the row-number gutter for `total` rows (legacy gutterW), in logical pixels. */
export function gutterWidth(total: number): number {
  return Math.max(44, String(Math.max(1, total)).length * 7.5 + 22);
}

/**
 * Where a row came from, as the screen names it: the server sends Bank, Manual or Assistant in
 * English (task 30.16), which stays the filter's value and what Copy as JSON writes.
 */
export function sourceName(source: string): string {
  switch (source) {
    case 'Bank':
      return tx("where a row came from: a bank's file", 'Bank');
    case 'Manual':
      return tx('where a row came from: added by hand', 'Manual');
    case 'Assistant':
      return tx('where a row came from: the assistant', 'Assistant');
  }
  return source;
}
