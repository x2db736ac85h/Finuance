// The quick bar (legacy #qbar, renderQbar): while rows are selected it floats at the bottom of the
// content area with the count, the Σ of their amounts (one per currency, never added together,
// ADR 0054), the groups as dots (add to a group), +
// (new group, then add), Ungroup when any selected row has a group, Category and Transfer menus
// (Phase 15), and close. Toasts move up while it is shown.

import { useEffect, useState } from 'react';

import { useAssignGroup, useGroups, type Group } from '../api/hooks/groups';
import { useBulkClassify, type BulkAction } from '../api/hooks/rules';
import { useCategories } from '../api/hooks/transactions';
import { t, tn, tx } from '../i18n/core';
import { Counted } from '../i18n/T';
import { errorMessage } from '../lib/errors';
import { fmtMoney } from '../lib/format';
import { selectedIn, useSelection } from '../stores/selectionStore';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Menu, MenuItem } from '../ui/Menu';
import { usePopover } from '../ui/Popover';
import { toast } from '../ui/toastStore';
import { GroupDots } from './GroupDots';
import { GroupForm } from './GroupForm';

type Props = { viewId: string };

export function QuickBar({ viewId }: Props) {
  const rows = useSelection((s) => selectedIn(s, viewId));
  const loading = useSelection((s) => s.viewId === viewId && s.loading);
  const groups = useGroups().data ?? [];
  const assign = useAssignGroup();
  const [form, setForm] = useState<HTMLElement | null>(null);
  const classify = useBulkClassify();
  const cats = useCategories().data ?? [];
  const catMenu = usePopover();
  const xferMenu = usePopover();
  const shown = rows.size > 0;

  useEffect(() => {
    document.body.classList.toggle('has-qbar', shown);
    return () => {
      document.body.classList.remove('has-qbar');
    };
  }, [shown]);

  if (!shown) return null;
  const sums = new Map<string, number>(); // in the order the currencies were picked
  let grouped = false;
  for (const r of rows.values()) {
    sums.set(r.currency, (sums.get(r.currency) ?? 0) + r.amountMinor);
    grouped ||= r.grouped;
  }

  const apply = (g: Group | null) => {
    const ids = [...rows.keys()];
    assign.mutate(
      { ids, groupId: g?.id ?? null },
      {
        onSuccess: () => {
          useSelection.getState().clear(viewId);
          toast(
            g
              ? tn(ids.length, '{n} transaction added to “{group}”', '{n} transactions added to “{group}”', {
                  group: g.name,
                })
              : tn(ids.length, '{n} transaction removed from its group', '{n} transactions removed from their group'),
          );
        },
        onError: (e) => {
          toast(errorMessage(e), { kind: 'error' });
        },
      },
    );
  };

  /** Applies `action` to the selection; `done` says what happened to how many rows. */
  const run = (action: BulkAction, done: (n: number) => string) => {
    catMenu.close();
    xferMenu.close();
    const ids = [...rows.keys()];
    classify.mutate(
      { ids, ...action },
      {
        onSuccess: (r) => {
          useSelection.getState().clear(viewId);
          toast(done(r.updated));
        },
        onError: (e) => {
          toast(errorMessage(e), { kind: 'error' });
        },
      },
    );
  };
  const busy = loading || assign.isPending || classify.isPending;

  return (
    <div className="qbar" role="toolbar" aria-label={t('Selected transactions')}>
      <span className="qn" aria-live="polite">
        <Counted n={rows.size} text={tn(rows.size, '{n} selected', '{n} selected')} />
        {[...sums].map(([currency, sum]) => (
          <span key={currency}>
            {' · '}
            <span className={sum < 0 ? 'neg' : undefined}>
              {fmtMoney({ amountMinor: sum, currency }, { currency: sums.size > 1 })}
            </span>
          </span>
        ))}
      </span>
      <span className="qsep" />
      <span className="ql">{t('Add to group')}</span>
      <GroupDots
        groups={groups}
        small
        disabled={loading || assign.isPending}
        onPick={apply}
        onNew={(anchor) => {
          setForm(anchor);
        }}
      />
      {grouped && (
        <>
          <span className="qsep" />
          <Button
            size="sm"
            variant="ghost"
            title={t('Remove the selected transactions from their group')}
            disabled={loading || assign.isPending}
            onClick={() => {
              apply(null);
            }}
          >
            {t('Ungroup')}
          </Button>
        </>
      )}
      <span className="qsep" />
      <Button
        size="sm"
        variant="ghost"
        icon="tag"
        disabled={busy}
        onClick={catMenu.toggle}
        aria-expanded={catMenu.open}
      >
        {t('Category…')}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        icon="right"
        disabled={busy}
        onClick={xferMenu.toggle}
        aria-expanded={xferMenu.open}
      >
        {t('Transfer…')}
      </Button>
      <Menu open={catMenu.open} anchor={catMenu.anchor} onClose={catMenu.close} label={t('Set category')} width={240}>
        {cats.map((c) => (
          <MenuItem
            key={c.id}
            onSelect={() => {
              run({ category: { id: c.id } }, (n) =>
                tn(n, '{n} transaction set to “{category}”', '{n} transactions set to “{category}”', {
                  category: c.name,
                }),
              );
            }}
          >
            {c.name}
          </MenuItem>
        ))}
        <MenuItem
          icon="left"
          onSelect={() => {
            run({ category: { reset: true } }, (n) =>
              tn(n, "{n} transaction back to the bank's category", "{n} transactions back to the bank's category"),
            );
          }}
        >
          {t("Use the bank's category")}
        </MenuItem>
      </Menu>
      <Menu open={xferMenu.open} anchor={xferMenu.anchor} onClose={xferMenu.close} label={t('Transfer')} width={240}>
        <MenuItem
          onSelect={() => {
            run({ transfer: 'yes' }, (n) =>
              tn(n, '{n} transaction marked as a transfer', '{n} transactions marked as transfers'),
            );
          }}
        >
          {t('Mark as transfer')}
        </MenuItem>
        <MenuItem
          onSelect={() => {
            run({ transfer: 'no' }, (n) =>
              tn(n, '{n} transaction marked as not a transfer', '{n} transactions marked as not transfers'),
            );
          }}
        >
          {t('Not a transfer')}
        </MenuItem>
        <MenuItem
          onSelect={() => {
            run({ transfer: 'auto' }, (n) =>
              tn(n, '{n} transaction back to automatic', '{n} transactions back to automatic'),
            );
          }}
        >
          {tx('hands the transfer decision back to the rules and the detection', 'Automatic')}
        </MenuItem>
      </Menu>
      <span className="qsep" />
      <IconButton
        icon="x"
        size="sm"
        title={t('Clear selection (Esc)')}
        onClick={() => {
          useSelection.getState().clear(viewId);
        }}
      />
      {form && (
        <GroupForm
          anchor={form}
          onClose={() => {
            setForm(null);
          }}
          onDone={apply}
        />
      )}
    </div>
  );
}
