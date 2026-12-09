// The settings bar of the import window (legacy #impBar): account, encoding, delimiter, header row,
// skip rows, date order, decimal mark, amount mode and the three switches. "Automatic" names what
// the server worked out for this file, where the preview says it.

import { useState } from 'react';

import { useAccounts, useCreateAccount } from '../api/hooks/accounts';
import type { ImportChanges, ImportOptions, ImportPreview } from '../api/hooks/imports';
import { t, tx } from '../i18n/core';
import { T } from '../i18n/T';
import { currencyOptions } from '../lib/currencies';

import { Button } from '../ui/Button';
import { Checkbox, Select, TextInput, type Option } from '../ui/inputs';
import { SearchSelect } from '../ui/SearchSelect';
import { errorToast } from '../ui/toastStore';
import type { Effective } from './editor';

type Props = {
  preview: ImportPreview;
  eff: Effective;
  /** The account can't change (a committed import keeps its account). */
  lockAccount?: boolean;
  /** Nothing can change (a failed import: only Try again or Cancel). */
  readOnly?: boolean;
  /**
   * A currency the person asked a new account for ("Import into a new USD account"): the account
   * control asks for the new account's name, and the import is then read in that currency.
   */
  createIn?: string | null;
  /** The new account was made, or the person went back to the existing ones. */
  onCreateEnd?: () => void;
  onChange: (ch: ImportChanges) => void;
};

type Enc = NonNullable<ImportOptions['encoding']>;
type Delim = NonNullable<ImportOptions['delimiter']>;

/** The encodings; a standard's own name (UTF-8, ISO-8859-2) is the same in every language. */
function encodings(): Option<Enc>[] {
  return [
    { value: 'auto', label: t('Automatic') },
    { value: 'utf-8', label: 'UTF-8' },
    { value: 'windows-1250', label: t('Windows-1250 (Central EU)') },
    { value: 'iso-8859-2', label: 'ISO-8859-2' },
    { value: 'windows-1252', label: t('Windows-1252 (Western)') },
    { value: 'windows-1251', label: t('Windows-1251 (Cyrillic)') },
    { value: 'windows-1254', label: t('Windows-1254 (Turkish)') },
  ];
}

type DateOrder = NonNullable<ImportOptions['dateOrder']>;
type DecimalMark = NonNullable<ImportOptions['decimalMark']>;

/** The date orders, "Automatic" saying which one the file was read with. */
export function dateOrders(read: ImportPreview['dateOrder']): Option<DateOrder>[] {
  return [
    { value: 'auto', label: read === 'mdy' ? t('Automatic — month first') : t('Automatic — day first') },
    { value: 'dmy', label: t('Day first — 31.12.2025') },
    { value: 'mdy', label: t('Month first — 12/31/2025') },
  ];
}

/** The decimal marks, "Automatic" saying which one the amounts were read with (when the file says). */
export function decimalMarks(read: ImportPreview['decimalMark']): Option<DecimalMark>[] {
  const auto =
    read === 'comma' ? t('Automatic — 1.234,56') : read === 'dot' ? t('Automatic — 1,234.56') : t('Automatic');
  return [
    { value: 'auto', label: auto },
    { value: 'comma', label: t('Comma — 1.234,56') },
    { value: 'dot', label: t('Point — 1,234.56') },
  ];
}

function delimiters(): Option<Delim>[] {
  return [
    { value: 'auto', label: t('Auto-detect') },
    { value: ';', label: t('Semicolon ;') },
    { value: ',', label: t('Comma ,') },
    { value: '\\t', label: tx('the tab character, which separates the columns of a file', 'Tab') },
    { value: '|', label: t('Pipe |') },
  ];
}

/** "Semicolon ;" for a delimiter as the API names it (";", "\t" …). */
export function delimiterLabel(d: string): string {
  return delimiters().find((o) => o.value === d || (d === '\t' && o.value === '\\t'))?.label ?? d;
}

export function ImportBar({ preview, eff, lockAccount, readOnly, createIn, onCreateEnd, onChange }: Props) {
  const o = eff.options;
  const opt = (options: ImportOptions) => {
    onChange({ options });
  };
  const locked = !!readOnly;
  const header =
    o.headerRow === 'none' ? '0' : o.headerRow === 'auto' || o.headerRow === undefined ? '' : String(o.headerRow);
  return (
    <div className="imp-bar">
      <AccountPicker
        value={eff.accountId}
        suggested={preview.suggestedAccount}
        disabled={!!readOnly || !!lockAccount}
        createIn={createIn ?? null}
        onCreateEnd={() => onCreateEnd?.()}
        onChange={(accountId, currency) => {
          // a new account made for a currency: the import is read in it, for this import only
          onChange(currency ? { accountId, options: { currencyFallback: currency } } : { accountId });
        }}
      />
      <CurrencyPicker
        preview={preview}
        chosen={o.currencyFallback}
        disabled={locked}
        onChange={(currencyFallback) => {
          opt({ currencyFallback });
        }}
      />
      <label>
        {t('Encoding')}
        <Select<Enc>
          value={o.encoding ?? 'auto'}
          options={encodings()}
          disabled={locked}
          onChange={(encoding) => {
            opt({ encoding });
          }}
        />
      </label>
      <label>
        {t('Delimiter')}
        <Select<Delim>
          value={o.delimiter ?? 'auto'}
          options={delimiters()}
          disabled={locked}
          onChange={(delimiter) => {
            opt({ delimiter });
          }}
        />
      </label>
      <label>
        {t('Header row')}
        <TextInput
          mono
          type="number"
          min={0}
          step={1}
          placeholder={t('auto')}
          value={header}
          disabled={locked}
          title={t('Row number of the column names. Empty = automatic, 0 = the file has no header row')}
          onChange={(e) => {
            const v = e.target.value.trim();
            const n = Number(v);
            if (v === '') opt({ headerRow: 'auto' });
            else if (n === 0) opt({ headerRow: 'none', skipRows: Math.max(1, o.skipRows ?? 1) });
            else if (Number.isInteger(n) && n > 0) opt({ headerRow: n });
          }}
        />
      </label>
      {o.headerRow === 'none' && (
        <label>
          {t('Data starts at row')}
          <TextInput
            mono
            type="number"
            min={1}
            step={1}
            value={String(Math.max(1, o.skipRows ?? 1))}
            disabled={locked}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isInteger(n) && n >= 1) opt({ skipRows: n });
            }}
          />
        </label>
      )}
      <label>
        {t('Dates')}
        <Select<DateOrder>
          value={o.dateOrder ?? 'auto'}
          options={dateOrders(preview.dateOrder)}
          disabled={locked}
          title={t('How 03/04/2026 is read. Automatic: day first, unless the file has a date like 12/31/2026')}
          onChange={(dateOrder) => {
            opt({ dateOrder });
          }}
        />
      </label>
      <label>
        {t('Decimal mark')}
        <Select<DecimalMark>
          value={o.decimalMark ?? 'auto'}
          options={decimalMarks(preview.decimalMark)}
          disabled={locked}
          title={t(
            'Only for amounts like 1,234 that can be read both ways; every other amount is read as it is written',
          )}
          onChange={(decimalMark) => {
            opt({ decimalMark });
          }}
        />
      </label>
      <label>
        {t('Amount')}
        <Select
          value={o.amountMode ?? 'single'}
          options={[
            { value: 'single', label: t('One signed column') },
            { value: 'debit_credit', label: t('Debit and credit columns') },
          ]}
          disabled={locked}
          onChange={(amountMode) => {
            opt({ amountMode });
          }}
        />
      </label>
      <div className="imp-chk">
        <Checkbox
          checked={!!o.invertSign}
          disabled={locked}
          onChange={(invertSign) => {
            opt({ invertSign });
          }}
          label={
            <T
              text="Invert amount sign <muted>(bank exports expenses as positive)</muted>"
              muted={<span className="muted" />}
            />
          }
        />
        <Checkbox
          checked={o.dropShort !== false}
          disabled={locked}
          onChange={(dropShort) => {
            opt({ dropShort });
          }}
          label={t('Skip summary / footer rows')}
        />
        <Checkbox
          checked={o.stripQuote !== false}
          disabled={locked}
          onChange={(stripQuote) => {
            opt({ stripQuote });
          }}
          label={<T text="Strip leading <code>'</code> (Excel text marker)" code={<code />} />}
        />
      </div>
    </div>
  );
}

/**
 * What "Automatic" is called for this preview: the currency the import takes while nobody chooses
 * one, and whether the file says it. With a currency chosen, only the file's own is known.
 */
export function automaticCurrency(preview: ImportPreview, chosen: string): string {
  const file = preview.fileCurrency;
  const auto = chosen ? file : preview.currency;
  if (!auto) return t('Automatic');
  return file && auto === file
    ? t('Automatic ({currency}, from the file)', { currency: auto })
    : t('Automatic ({currency})', { currency: auto });
}

/**
 * The one currency the import is read in (ADR 0054). "Automatic" is the server's choice (what the
 * file says, else the account's, else the person's main currency) and the person can choose
 * another for this import, until the account has payments: then it is the account's, the control
 * only shows it and a line below says why.
 */
function CurrencyPicker({
  preview,
  chosen,
  disabled,
  onChange,
}: {
  preview: ImportPreview;
  chosen: string | undefined;
  disabled: boolean;
  onChange: (code: string) => void;
}) {
  const fixed = preview.currencyFixed;
  const set = chosen?.toUpperCase() ?? '';
  const options = currencyOptions({
    value: '',
    label: automaticCurrency(preview, set),
    words: 'automatic default',
  });
  return (
    <div
      className="imp-cur"
      title={fixed ? undefined : t('The currency of this file. An account without transactions takes it.')}
    >
      <label htmlFor="imp-currency">{t('Currency')}</label>
      <SearchSelect
        id="imp-currency"
        value={fixed ? preview.currency : set}
        options={options}
        label={t('Currency')}
        empty={t('No currency matches')}
        disabled={disabled || fixed}
        onChange={onChange}
      />
      {fixed && (
        <span className="imp-cur-note">
          {t('This account has transactions in {currency}: its currency can no longer change.', {
            currency: preview.currency,
          })}
        </span>
      )}
    </div>
  );
}

const NEW = '__new';

function AccountPicker({
  value,
  suggested,
  disabled,
  createIn,
  onCreateEnd,
  onChange,
}: {
  value: string | undefined;
  suggested: ImportPreview['suggestedAccount'];
  disabled: boolean;
  /** The currency a new account was asked for; null when the person chose "New account" here. */
  createIn: string | null;
  onCreateEnd: () => void;
  /** currency: the one the account was made for, which the import is then read in. */
  onChange: (id: string, currency?: string) => void;
}) {
  const accounts = useAccounts();
  const create = useCreateAccount();
  const [creating, setCreating] = useState(!value && !!suggested.createName);
  const [name, setName] = useState(suggested.createName ?? '');
  if ((creating || createIn) && !disabled) {
    const submit = () => {
      const n = name.trim();
      if (!n) return;
      const currency = createIn ?? undefined;
      create.mutate(currency ? { name: n, currency } : { name: n }, {
        onSuccess: (a) => {
          onChange(a.id, currency);
          setCreating(false);
          onCreateEnd();
        },
        onError: (e) => {
          errorToast(e);
        },
      });
    };
    return (
      <label className="imp-acc">
        {createIn ? t('New {currency} account', { currency: createIn }) : t('New account')}
        <span className="row2">
          <TextInput
            value={name}
            placeholder={t('Account name')}
            aria-label={t('New account name')}
            autoFocus
            onChange={(e) => {
              setName(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            }}
          />
          <Button size="sm" variant="primary" disabled={!name.trim() || create.isPending} onClick={submit}>
            {t('Create')}
          </Button>
          {(accounts.data?.length ?? 0) > 0 && (
            <button
              type="button"
              className="link"
              onClick={() => {
                setCreating(false);
                onCreateEnd();
              }}
            >
              {t('Pick existing')}
            </button>
          )}
        </span>
      </label>
    );
  }
  const options: Option<string>[] = [
    ...(value ? [] : [{ value: '', label: t('Choose an account…') }]),
    ...(accounts.data ?? []).map((a) => ({
      value: a.id,
      label: a.id === suggested.id ? t('{name} (matches the file)', { name: a.name }) : a.name,
    })),
    { value: NEW, label: t('New account…') },
  ];
  return (
    <label className="imp-acc">
      {t('Account')}
      <Select
        value={value ?? ''}
        options={options}
        disabled={disabled}
        onChange={(v) => {
          if (v === NEW) setCreating(true);
          else if (v) onChange(v);
        }}
      />
    </label>
  );
}
