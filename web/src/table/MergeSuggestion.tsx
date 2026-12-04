// The merge card under the toolbar (Phase 20, ADR 0032): a card payment typed into a bank account
// before its file was imported, and the bank's own row that arrived since. Merge keeps the bank's
// row with the typed row's category, note, group and shared copy; Keep both remembers the pair.
// One suggestion at a time, in the view of its account (or All accounts).

import { useViewScope } from '../api/hooks/currency';
import { useMergeSuggestions, useMergeTransaction } from '../api/hooks/transactions';
import { t } from '../i18n/core';
import { T } from '../i18n/T';
import { fmtDay } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { fmtMoney } from '../lib/format';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { toast } from '../ui/toastStore';

export function MergeSuggestionCard({ viewId }: { viewId: string }) {
  const list = useMergeSuggestions().data;
  const merge = useMergeTransaction();
  const inView = useViewScope(viewId).accounts;
  // in "All accounts" of a currency: a suggestion about one of its accounts
  const s = list?.find((x) => inView.some((a) => a.id === x.account.id));
  if (!s) return null;
  const run = (keepApart: boolean) => {
    merge.mutate(
      { s, keepApart },
      {
        onSuccess: () => {
          toast(keepApart ? t('Kept both') : t("Merged into the bank's {date} row", { date: fmtDay(s.importedOn) }));
        },
        onError: (e) => {
          toast(errorMessage(e), { kind: 'error' });
        },
      },
    );
  };
  return (
    <div className="rule-hint" role="region" aria-label={t('Merge suggestion')}>
      <Icon name="layers" />
      <span>
        <T
          text="You typed <b>{typed}</b> ({typedOn}, {amount}) into {account}; the bank's file now has <b>{imported}</b> on {importedOn}. The same payment?"
          params={{
            typed: s.typedPayee,
            typedOn: fmtDay(s.typedOn),
            amount: fmtMoney({ ...s.amount, amountMinor: Math.abs(s.amount.amountMinor) }),
            account: s.account.name,
            imported: s.importedPayee,
            importedOn: fmtDay(s.importedOn),
          }}
          b={<b />}
        />
      </span>
      <Button
        size="sm"
        variant="primary"
        disabled={merge.isPending}
        title={t("Keep the bank's row with the category, note, group and sharing of the typed one")}
        onClick={() => {
          run(false);
        }}
      >
        {t('Merge')}
      </Button>
      <Button
        size="sm"
        disabled={merge.isPending}
        onClick={() => {
          run(true);
        }}
      >
        {t('Keep both')}
      </Button>
    </div>
  );
}
