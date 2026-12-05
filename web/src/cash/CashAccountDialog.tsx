// "New cash account" (ADR 0029): a wallet whose transactions are typed by hand instead of
// imported. The kind can't change later, so the dialog says what it is for.

import { useState } from 'react';
import { useNavigate } from 'react-router';

import { useCreateCashAccount } from '../api/hooks/accounts';
import { useMainCurrency } from '../api/hooks/currency';
import { t, tx } from '../i18n/core';
import { currencyOptions } from '../lib/currencies';
import { Button } from '../ui/Button';
import { TextInput } from '../ui/inputs';
import { Modal } from '../ui/Modal';
import { SearchSelect } from '../ui/SearchSelect';
import { toast } from '../ui/toastStore';
import { useCashDialogs } from './store';
import { txPath } from '../lib/paths';
import { ErrorInfo } from '../ui/ErrorInfo';
import { useErrorState } from '../ui/ErrorText';

export function CashAccountDialog() {
  const open = useCashDialogs((s) => s.newAccount);
  const close = useCashDialogs((s) => s.close);
  if (!open) return null;
  return <Form onClose={close} />;
}

function Form({ onClose }: { onClose: () => void }) {
  // a name to start from, in the person's language; once saved it is the account's name (data)
  const [name, setName] = useState(() => tx('the name a new cash account starts with', 'Cash'));
  // the person's main currency until they choose another here
  const main = useMainCurrency();
  const [chosen, setChosen] = useState<string | null>(null);
  const currency = chosen ?? main;
  const [error, setError, errorInfo] = useErrorState();
  const create = useCreateCashAccount();
  const navigate = useNavigate();
  const submit = () => {
    if (!name.trim()) return;
    create.mutate(
      { name: name.trim(), currency },
      {
        onSuccess: (a) => {
          toast(t('Created the cash account {name}', { name: a.name }));
          onClose();
          void navigate(txPath(a.id));
        },
        onError: (e) => {
          setError(e);
        },
      },
    );
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={t('New cash account')}
      size="sm"
      actions={
        <>
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" disabled={!name.trim() || create.isPending} onClick={submit}>
            {t('Create')}
          </Button>
        </>
      }
    >
      <form
        className="adm-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <p className="hint">
          {t(
            'For money that never reaches a bank file: you add its expenses by hand. Bank statements go into a bank account.',
          )}
        </p>
        <label className="st-col">
          {t('Name')}
          <TextInput
            value={name}
            maxLength={80}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </label>
        <div className="st-col">
          <label htmlFor="cash-currency">{t('Currency')}</label>
          <SearchSelect
            id="cash-currency"
            value={currency}
            options={currencyOptions()}
            label={t('Currency')}
            empty={t('No currency matches')}
            onChange={setChosen}
          />
          <span className="hint">{t('It can change until the account has its first transaction.')}</span>
        </div>
        <p className="set-err" role="alert">
          {error}
          <ErrorInfo details={errorInfo} />
        </p>
      </form>
    </Modal>
  );
}
