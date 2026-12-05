// New / edit group (legacy openGroupForm): a name (unique, at most 40 characters), one of eight
// colours and an optional budget (PLAN 15.9, e.g. for a trip); Enter submits. Renaming moves view
// filters to the new name.

import { useState } from 'react';

import { useMainCurrency } from '../api/hooks/currency';
import { useCreateGroup, useGroups, useUpdateGroup, type Group } from '../api/hooks/groups';
import { t } from '../i18n/core';
import { errorMessage } from '../lib/errors';
import { parseMoneyInput } from '../lib/format';
import { inputText } from '../overview/Budgets';
import { norm } from '../lib/text';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { TextInput } from '../ui/inputs';
import { Popover } from '../ui/Popover';
import { toast } from '../ui/toastStore';
import { nextColor } from './colors';
import { ColorSwatches } from './ColorSwatches';
import { renameGroupFilters } from './filters';

type Props = {
  anchor: Element | null;
  /** The group to edit; none creates one. */
  group?: Group;
  onClose: () => void;
  /** After a successful save, with the saved group (e.g. to assign it). */
  onDone?: (g: Group) => void;
};

export function GroupForm({ anchor, group, onClose, onDone }: Props) {
  const groups = useGroups().data ?? [];
  const create = useCreateGroup();
  const update = useUpdateGroup();
  const [name, setName] = useState(group?.name ?? '');
  const [color, setColor] = useState(() => group?.color ?? nextColor(groups.map((g) => g.color)));
  // the budget is in one currency (ADR 0054): its own; else the one most of the group's
  // transactions are in; for a new group the person's main currency. A group with transactions
  // in several currencies can have it in any of them.
  const main = useMainCurrency();
  const currencies = [
    ...new Set([
      ...(group?.budgetCurrency ? [group.budgetCurrency] : []),
      ...(group?.totals ?? []).map((x) => x.spent.currency),
    ]),
  ];
  const [chosen, setChosen] = useState<string>();
  const cur = chosen ?? group?.budgetCurrency ?? group?.spent.currency ?? main;
  const [budget, setBudget] = useState(group?.budgetMinor ? inputText(group.budgetMinor, cur) : '');
  const busy = create.isPending || update.isPending;

  const submit = () => {
    const clean = name.trim().replace(/\s+/g, ' ');
    if (!clean) {
      toast(t('Enter a group name'));
      return;
    }
    if (groups.some((g) => g.id !== group?.id && norm(g.name) === norm(clean))) {
      toast(t('A group with this name already exists'));
      return;
    }
    // empty: no budget (removes one the group had); otherwise a positive amount
    const parsed = budget.trim() ? parseMoneyInput(budget, cur) : 0;
    if (parsed === null || parsed < 0) {
      toast(t('Enter the budget as an amount, e.g. 2500, or leave it empty'));
      return;
    }
    const budgetMinor =
      parsed || group?.budgetMinor ? { budgetMinor: parsed, ...(parsed ? { budgetCurrency: cur } : {}) } : {};
    const done = (g: Group) => {
      if (group && group.name !== g.name) renameGroupFilters(group.name, g.name);
      onClose();
      onDone?.(g);
    };
    const fail = (e: unknown) => {
      toast(errorMessage(e), { kind: 'error' });
    };
    if (group) update.mutate({ id: group.id, name: clean, color, ...budgetMinor }, { onSuccess: done, onError: fail });
    else create.mutate({ name: clean, color, ...budgetMinor }, { onSuccess: done, onError: fail });
  };

  return (
    <Popover
      open
      anchor={anchor}
      onClose={onClose}
      label={group ? t('Edit group') : t('New group')}
      width={270}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submit();
        }
      }}
    >
      <div className="pop-h">
        <Icon name="tag" />
        <b>{group ? t('Edit group') : t('New group')}</b>
      </div>
      <div className="pop-s">
        <TextInput
          aria-label={t('Group name')}
          placeholder={t('Name, e.g. Italy trip 2025')}
          value={name}
          maxLength={40}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          onFocus={(e) => {
            e.currentTarget.select();
          }}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
        <ColorSwatches value={color} onChange={setColor} />
        <div className="gbud">
          <label htmlFor="group-budget">{t('Budget ({currency})', { currency: cur })}</label>
          <span className="gbud-row">
            <TextInput
              id="group-budget"
              aria-label={t('Group budget')}
              placeholder={t('optional, e.g. 2500')}
              inputMode="decimal"
              value={budget}
              onChange={(e) => {
                setBudget(e.target.value);
              }}
            />
            {currencies.length > 1 && (
              <select
                className="sel"
                aria-label={t('Budget currency')}
                title={t('The budget is compared with what the group spent in this currency.')}
                value={cur}
                onChange={(e) => {
                  setChosen(e.target.value);
                }}
              >
                {currencies.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            )}
          </span>
        </div>
      </div>
      <div className="pop-f">
        <span className="hint">
          {group ? t('Renaming keeps all its transactions.') : t('Pick a name and a colour.')}
        </span>
        <Button size="sm" variant="primary" disabled={busy} onClick={submit}>
          {group ? t('Save') : t('Create')}
        </Button>
      </div>
    </Popover>
  );
}
