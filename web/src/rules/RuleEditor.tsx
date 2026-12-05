// The rule window (PLAN task 15.2): a name, what the rule matches (a search and column filters in
// the table's filter language) and what it does (set a category, mark as transfer), with a live
// preview of the transactions it matches now. Used by Settings → Rules and by the toolbar's
// "Save filters as rule…".

import { useState } from 'react';

import type { Schemas } from '../api/client';
import { useCategories } from '../api/hooks/transactions';
import {
  matchesSomething,
  useCreateRule,
  useRulePreview,
  useUpdateRule,
  type Rule,
  type RuleMatch,
} from '../api/hooks/rules';
import { t, tm, tn, tx } from '../i18n/core';
import { useDebounced } from '../lib/useDebounced';
import { fmtDay } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { fmtMoney } from '../lib/format';
import { Bold } from '../overview/data';
import { COLUMNS } from '../table/columns';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Checkbox, Select, TextInput } from '../ui/inputs';
import { Modal } from '../ui/Modal';
import { toast } from '../ui/toastStore';

type Filter = { column: Schemas['FilterColumn']; cond: string; excluded: string[] };

export type RuleDraft = {
  name: string;
  enabled: boolean;
  search: string;
  filters: Filter[];
  setCategoryId: string;
  markTransfer: boolean;
};

export const emptyDraft = (): RuleDraft => ({
  name: '',
  enabled: true,
  search: '',
  filters: [{ column: 'payee', cond: '', excluded: [] }],
  setCategoryId: '',
  markTransfer: false,
});

export function draftOf(r: Rule): RuleDraft {
  return {
    name: r.name,
    enabled: r.enabled,
    search: r.match.search ?? '',
    filters: (r.match.filters ?? []).map((f) => ({ column: f.column, cond: f.cond ?? '', excluded: f.excluded ?? [] })),
    setCategoryId: r.setCategory?.id ?? '',
    markTransfer: r.markTransfer,
  };
}

export function matchOf(d: Pick<RuleDraft, 'search' | 'filters'>): RuleMatch {
  const filters = d.filters
    .filter((f) => f.cond.trim() || f.excluded.length)
    .map((f) => ({
      column: f.column,
      ...(f.cond.trim() ? { cond: f.cond.trim() } : {}),
      ...(f.excluded.length ? { excluded: f.excluded } : {}),
    }));
  return { ...(d.search.trim() ? { search: d.search.trim() } : {}), ...(filters.length ? { filters } : {}) };
}

/** A column's name in the language in force (the registry keeps it English, ADR 0053). */
function labelOf(id: string): string {
  const label = COLUMNS.find((c) => c.id === id)?.label;
  return label ? tm(label) : id;
}

/**
 * An example of conditions as a person types them in the table's filter language: data, written
 * the same in every language of the interface.
 */
const CONDITION_EXAMPLE = 'coffee, =CORNER MARKET, <-100, 2025-03 …';

/**
 * One line for a rule's match and actions: "Payee coffee · search “card” → Coffee, transfer". A
 * column's name is followed by its condition as it was typed (the filter language is data).
 */
export function ruleSummary(r: Pick<Rule, 'match' | 'setCategory' | 'markTransfer'>): string {
  const parts: string[] = [];
  if (r.match.search) parts.push(t('search “{text}”', { text: r.match.search }));
  for (const f of r.match.filters ?? []) {
    if (f.cond) parts.push(`${labelOf(f.column)} ${f.cond}`);
    if (f.excluded?.length)
      parts.push(tn(f.excluded.length, '{column} −{n} value', '{column} −{n} values', { column: labelOf(f.column) }));
  }
  const acts = [
    r.setCategory ? r.setCategory.name : null,
    r.markTransfer ? tx('what a rule does: mark the rows as transfers', 'transfer') : null,
  ].filter(Boolean);
  const matched = parts.join(' · ') || tx('what a rule without a condition matches', 'nothing');
  return `${matched} → ${acts.join(', ') || t('no action')}`;
}

type Props = {
  title: string;
  initial: RuleDraft;
  rule?: Rule;
  onClose: () => void;
  /** After a successful save (before onClose). */
  onSaved?: (r: Rule) => void;
};

export function RuleEditor({ title, initial, rule, onClose, onSaved }: Props) {
  const [d, setD] = useState(initial);
  const cats = useCategories();
  const create = useCreateRule();
  const update = useUpdateRule();
  const match = matchOf(d);
  const preview = useRulePreview(useDebounced(match, 300));
  const set = (change: Partial<RuleDraft>) => {
    setD((x) => ({ ...x, ...change }));
  };
  const setFilter = (i: number, change: Partial<Filter>) => {
    set({ filters: d.filters.map((f, j) => (j === i ? { ...f, ...change } : f)) });
  };
  const hasMatch = matchesSomething(match);
  const hasAction = !!d.setCategoryId || d.markTransfer;
  const busy = create.isPending || update.isPending;
  const save = () => {
    const body = {
      name: d.name.trim(),
      enabled: d.enabled,
      match,
      ...(d.setCategoryId ? { setCategoryId: d.setCategoryId } : {}),
      markTransfer: d.markTransfer,
    };
    const done = {
      onSuccess: (r: Rule) => {
        toast(
          rule
            ? t('Rule “{name}” saved · applying…', { name: body.name })
            : t('Rule “{name}” created · applying…', { name: body.name }),
        );
        onSaved?.(r);
        onClose();
      },
      onError: (e: unknown) => {
        toast(errorMessage(e), { kind: 'error' });
      },
    };
    if (rule) update.mutate({ id: rule.id, ...body }, done);
    else create.mutate(body, done);
  };
  const p = preview.data;
  return (
    <Modal open onClose={onClose} title={title} size="md">
      <form
        className="modal-form rule-form"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <label className="rule-fld">
          <span>{t('Name')}</span>
          <TextInput
            aria-label={t('Rule name')}
            maxLength={80}
            value={d.name}
            placeholder={t('e.g. Coffee shops')}
            onChange={(e) => {
              set({ name: e.target.value });
            }}
          />
        </label>
        <fieldset className="rule-fld">
          <legend>{t('Matches transactions where')}</legend>
          <TextInput
            aria-label={t('Search all columns')}
            placeholder={t('all of these words appear anywhere (optional)')}
            value={d.search}
            onChange={(e) => {
              set({ search: e.target.value });
            }}
          />
          {d.filters.map((f, i) => (
            <div className="rule-filter" key={i}>
              <Select
                aria-label={t('Column of condition {number}', { number: i + 1 })}
                value={f.column}
                options={COLUMNS.map((c) => ({ value: c.id, label: tm(c.label) }))}
                onChange={(column) => {
                  setFilter(i, { column });
                }}
              />
              <TextInput
                mono
                aria-label={t('Condition {number}', { number: i + 1 })}
                placeholder={CONDITION_EXAMPLE}
                value={f.cond}
                onChange={(e) => {
                  setFilter(i, { cond: e.target.value });
                }}
              />
              {f.excluded.length > 0 && (
                <span className="hint">{tn(f.excluded.length, '−{n} value', '−{n} values')}</span>
              )}
              <IconButton
                icon="x"
                size="sm"
                title={t('Remove condition {number}', { number: i + 1 })}
                onClick={() => {
                  set({ filters: d.filters.filter((_, j) => j !== i) });
                }}
              />
            </div>
          ))}
          <Button
            size="sm"
            icon="plus"
            disabled={d.filters.length >= 20}
            onClick={() => {
              set({ filters: [...d.filters, { column: 'payee', cond: '', excluded: [] }] });
            }}
          >
            {t('Add condition')}
          </Button>
        </fieldset>
        <fieldset className="rule-fld">
          <legend>{tx('heads what a rule does, after what it matches', 'Then')}</legend>
          <label className="rule-act">
            <span>{t('Set category')}</span>
            <Select
              aria-label={t('Category to set')}
              value={d.setCategoryId}
              options={[
                { value: '', label: t('— keep the category —') },
                ...(cats.data ?? []).map((c) => ({ value: c.id, label: c.name })),
              ]}
              onChange={(setCategoryId) => {
                set({ setCategoryId });
              }}
            />
          </label>
          <Checkbox
            label={t('Mark as transfer (left out of charts and the overview)')}
            checked={d.markTransfer}
            onChange={(markTransfer) => {
              set({ markTransfer });
            }}
          />
          <Checkbox
            label={t('Enabled')}
            checked={d.enabled}
            onChange={(enabled) => {
              set({ enabled });
            }}
          />
        </fieldset>
        <section
          className="rule-preview"
          aria-label={tx('a noun: the transactions a rule matches now', 'Preview')}
          aria-live="polite"
        >
          {!hasMatch && <p className="hint">{t('Add a search or a condition to see what the rule matches.')}</p>}
          {hasMatch && preview.isError && <p className="set-err">{errorMessage(preview.error)}</p>}
          {hasMatch && p && (
            <>
              <p>
                <Bold text={tn(p.matched, 'Matches <b>{n} transaction</b>', 'Matches <b>{n} transactions</b>')} />
                {p.manual > 0 && d.setCategoryId && (
                  <>
                    {' · '}
                    {tn(
                      p.manual,
                      '{n} with a category set by hand stays as it is',
                      '{n} with a category set by hand stay as they are',
                    )}
                  </>
                )}
              </p>
              {p.sample.length > 0 && (
                <table className="rule-sample">
                  <tbody>
                    {p.sample.map((r) => (
                      <tr key={r.id}>
                        <td>{fmtDay(r.bookedOn)}</td>
                        <td className="tx">{r.payee || r.description}</td>
                        <td className={r.amount.amountMinor < 0 ? 'num neg' : 'num'}>{fmtMoney(r.amount)}</td>
                        <td className="muted">{r.category?.name ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
        </section>
        <p className="hint">
          {t(
            'Rules apply in order to every account, all time; a later rule wins. Manual categories are never changed.',
          )}
        </p>
        <div className="set-actions">
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button type="submit" variant="primary" disabled={!d.name.trim() || !hasMatch || !hasAction || busy}>
            {rule ? t('Save rule') : t('Create rule')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
