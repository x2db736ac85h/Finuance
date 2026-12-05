// Settings → Categories (PLAN task 15.1; Phase 26, U7): every category with its transaction counts,
// new category, rename, merge into another one, and archive. An archived category behaves as
// removed (its transactions become uncategorised) and waits in the list below, from where it can
// be brought back or deleted for good. Changes keep working on later imports: the server
// remembers which bank names belong where.

import { useState } from 'react';

import {
  useArchiveCategory,
  useArchivedCategories,
  useMergedCategories,
  useUnmergeCategory,
  useCategoryStats,
  useCreateCategory,
  useDeleteCategory,
  useMergeCategory,
  useRenameCategory,
  useUnarchiveCategory,
  type ArchivedCategory,
  type MergedCategory,
  type CategoryStat,
} from '../api/hooks/rules';
import { fmtDateTime } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { t, tn, tx } from '../i18n/core';
import { T } from '../i18n/T';
import { Button } from '../ui/Button';
import { TextInput, Select } from '../ui/inputs';
import { Modal } from '../ui/Modal';
import { toast } from '../ui/toastStore';

type Dialog = { kind: 'rename' | 'merge' | 'archive'; cat: CategoryStat } | { kind: 'delete'; cat: Removed } | null;

export function CategoriesSettings() {
  const stats = useCategoryStats();
  const create = useCreateCategory();
  const [name, setName] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const cats = stats.data ?? [];
  const add = () => {
    const n = name.trim();
    if (!n) return;
    create.mutate(n, {
      onSuccess: () => {
        setName('');
        toast(t('Category “{name}” created', { name: n }));
      },
      onError: (e) => {
        toast(errorMessage(e), { kind: 'error' });
      },
    });
  };
  return (
    <>
      <div className="set-card">
        <div className="lbl">{t('New category')}</div>
        <form
          className="set-row"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <TextInput
            aria-label={t('New category name')}
            placeholder={t('e.g. Groceries')}
            maxLength={80}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
          <Button type="submit" variant="primary" disabled={!name.trim() || create.isPending}>
            {t('Create')}
          </Button>
        </form>
      </div>
      <div className="set-card">
        <div className="lbl">{t('Categories')}</div>
        <p className="hint">
          {t(
            'Bank categories become categories when you import. Renaming, merging and archiving also apply to future imports of the same bank category.',
          )}
        </p>
        {stats.isError && <p className="set-err">{errorMessage(stats.error)}</p>}
        {stats.isSuccess && !cats.length && <p className="hint">{t('No categories yet.')}</p>}
        <ul className="set-list" aria-label={t('Categories')}>
          {cats.map((c) => (
            <li key={c.id}>
              <div className="set-li-main">
                <b>{c.name}</b>
                <span className="hint">{categoryCounts(c)}</span>
              </div>
              <Button
                size="sm"
                aria-label={t('Rename {name}', { name: c.name })}
                onClick={() => {
                  setDialog({ kind: 'rename', cat: c });
                }}
              >
                {t('Rename')}
              </Button>
              <Button
                size="sm"
                aria-label={t('Merge {name}', { name: c.name })}
                disabled={cats.length < 2}
                onClick={() => {
                  setDialog({ kind: 'merge', cat: c });
                }}
              >
                {t('Merge…')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('Archive {name}', { name: c.name })}
                onClick={() => {
                  setDialog({ kind: 'archive', cat: c });
                }}
              >
                {t('Archive')}
              </Button>
            </li>
          ))}
        </ul>
      </div>
      <Merged
        onDelete={(cat) => {
          setDialog({ kind: 'delete', cat });
        }}
      />
      <Archived
        onDelete={(cat) => {
          setDialog({ kind: 'delete', cat });
        }}
      />
      {dialog?.kind === 'archive' && (
        <ArchiveDialog
          cat={dialog.cat}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'rename' && (
        <RenameDialog
          cat={dialog.cat}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'merge' && (
        <MergeDialog
          cat={dialog.cat}
          others={cats.filter((c) => c.id !== dialog.cat.id)}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteDialog
          cat={dialog.cat}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
    </>
  );
}

function RenameDialog({ cat, onClose }: { cat: CategoryStat; onClose: () => void }) {
  const rename = useRenameCategory();
  const [name, setName] = useState(cat.name);
  return (
    <Modal open onClose={onClose} title={t('Rename category')} size="sm">
      <form
        className="modal-form"
        onSubmit={(e) => {
          e.preventDefault();
          rename.mutate(
            { id: cat.id, name: name.trim() },
            {
              onSuccess: (c) => {
                toast(t('Renamed to “{name}”', { name: c.name }));
                onClose();
              },
              onError: (err) => {
                toast(errorMessage(err), { kind: 'error' });
              },
            },
          );
        }}
      >
        <TextInput
          aria-label={t('Category name')}
          maxLength={80}
          value={name}
          autoFocus
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
        <p className="hint">
          {t("The bank's “{name}” keeps coming to this category on later imports.", { name: cat.name })}
        </p>
        <div className="set-actions">
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!name.trim() || name.trim() === cat.name || rename.isPending}
          >
            {t('Rename')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function MergeDialog({ cat, others, onClose }: { cat: CategoryStat; others: CategoryStat[]; onClose: () => void }) {
  const merge = useMergeCategory();
  const [into, setInto] = useState(others[0]?.id ?? '');
  const target = others.find((o) => o.id === into);
  return (
    <Modal open onClose={onClose} title={t('Merge category')} size="sm">
      <div className="modal-form">
        <p>
          <T
            text="Move every transaction of <b>{name}</b> ({count}), its rules and its budget into:"
            params={{ name: cat.name, count: tn(cat.txCount, '{n} transaction', '{n} transactions') }}
            b={<b />}
          />
        </p>
        <Select
          aria-label={t('Merge into')}
          value={into}
          options={others.map((o) => ({ value: o.id, label: o.name }))}
          onChange={setInto}
        />
        <p className="hint">
          {target
            ? t(
                "“{name}” then goes from every list; the bank's “{name}” goes to “{into}” on later imports. You can take the merge back under Merged, below.",
                { name: cat.name, into: target.name },
              )
            : t(
                "“{name}” then goes from every list; the bank's “{name}” goes to it on later imports. You can take the merge back under Merged, below.",
                { name: cat.name },
              )}
        </p>
        <div className="set-actions">
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button
            variant="primary"
            disabled={!into || merge.isPending}
            onClick={() => {
              merge.mutate(
                { id: cat.id, intoId: into },
                {
                  onSuccess: (r) => {
                    toast(
                      tn(
                        r.moved,
                        'Merged “{name}” into “{into}” · {n} transaction moved',
                        'Merged “{name}” into “{into}” · {n} transactions moved',
                        { name: cat.name, into: target?.name ?? '' },
                      ),
                    );
                    onClose();
                  },
                  onError: (err) => {
                    toast(errorMessage(err), { kind: 'error' });
                  },
                },
              );
            }}
          >
            {t('Merge')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** "1,204 transactions · 3 set by hand · 2 by rules · also gets the bank's “Food”": a category's line. */
function categoryCounts(c: CategoryStat): string {
  const parts = [tn(c.txCount, '{n} transaction', '{n} transactions')];
  if (c.manualCount > 0) parts.push(tn(c.manualCount, '{n} set by hand', '{n} set by hand'));
  if (c.ruleCount > 0) parts.push(tn(c.ruleCount, '{n} by rules', '{n} by rules'));
  // the bank's names are data, each in quotes
  if (c.aliases.length > 0)
    parts.push(t("also gets the bank's {names}", { names: c.aliases.map((a) => `“${a}”`).join(', ') }));
  return parts.join(' · ');
}

/** What a category had attached (labels, rules, bank names, a budget, goals), as a list of counts. */
function attached(c: Pick<ArchivedCategory, 'labels' | 'rules' | 'bankNames' | 'hasBudget' | 'goals'>): string[] {
  const parts: string[] = [];
  if (c.labels > 0) parts.push(tn(c.labels, '{n} label set by hand', '{n} labels set by hand'));
  if (c.rules > 0) parts.push(tn(c.rules, '{n} rule', '{n} rules'));
  if (c.bankNames > 0) parts.push(tn(c.bankNames, '{n} bank name', '{n} bank names'));
  if (c.hasBudget) parts.push(t('its budget'));
  if (c.goals > 0) parts.push(tn(c.goals, '{n} goal', '{n} goals'));
  return parts;
}

/** What unarchiving a category would put back, in words. */
function restores(c: ArchivedCategory): string {
  const parts = attached(c);
  return parts.length ? t('Unarchiving restores {list}', { list: parts.join(', ') }) : t('Nothing was attached to it');
}

/** The archived categories: each can come back with what it had, or go for good. */
/** An archived or a merged category, as the dialog that deletes one for good needs it. */
type Removed = { id: string; name: string; merged?: boolean };

/** What a merge moved, in words. */
function movedBy(c: MergedCategory): string {
  const parts = attached(c);
  return parts.length ? t('with {list}', { list: parts.join(', ') }) : t('with the bank’s own rows');
}

/** The merges that can be taken back (Phase 28): what went into what, and when. */
function Merged({ onDelete }: { onDelete: (cat: Removed) => void }) {
  const list = useMergedCategories();
  const unmerge = useUnmergeCategory();
  const cats = list.data ?? [];
  if (list.isSuccess && !cats.length) return null;
  return (
    <div className="set-card">
      <div className="lbl">{t('Merged')}</div>
      <p className="hint">
        {t(
          'A merged category behaves as if it were removed. Unmerging brings it back with what was its own and still belongs to the category it went into; what you changed since stays as it is. A merge made before version 0.9 can’t be taken back.',
        )}
      </p>
      {list.isError && <p className="set-err">{errorMessage(list.error)}</p>}
      <ul className="set-list" aria-label={t('Merged categories')}>
        {cats.map((c) => (
          <li key={c.id}>
            <div className="set-li-main">
              <b>
                {c.name} → {c.into.name}
              </b>
              <span className="hint">
                {t('Merged {date}', { date: fmtDateTime(c.mergedAt) })} · {movedBy(c)}
              </span>
            </div>
            <Button
              size="sm"
              aria-label={t('Unmerge {name} from {into}', { name: c.name, into: c.into.name })}
              disabled={unmerge.isPending}
              onClick={() => {
                unmerge.mutate(c.id, {
                  onSuccess: () => {
                    toast(t('Category “{name}” is back', { name: c.name }));
                  },
                  onError: (err) => {
                    toast(errorMessage(err), { kind: 'error' });
                  },
                });
              }}
            >
              {t('Unmerge')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('Delete {name} for good', { name: c.name })}
              onClick={() => {
                onDelete({ id: c.id, name: c.name, merged: true });
              }}
            >
              {t('Delete for good')}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Archived({ onDelete }: { onDelete: (cat: Removed) => void }) {
  const list = useArchivedCategories();
  const unarchive = useUnarchiveCategory();
  const cats = list.data ?? [];
  if (list.isSuccess && !cats.length) return null;
  return (
    <div className="set-card">
      <div className="lbl">{tx('the heading of the archived categories', 'Archived')}</div>
      <p className="hint">
        {t(
          'An archived category behaves as if it were removed: nothing uses it and no list offers it. Unarchiving gives it back to the transactions that are still uncategorised; ones you categorised differently since stay as they are.',
        )}
      </p>
      {list.isError && <p className="set-err">{errorMessage(list.error)}</p>}
      <ul className="set-list" aria-label={t('Archived categories')}>
        {cats.map((c) => (
          <li key={c.id}>
            <div className="set-li-main">
              <b>{c.name}</b>
              <span className="hint">
                {t('Archived {date}', { date: fmtDateTime(c.archivedAt) })} · {restores(c)}
              </span>
            </div>
            <Button
              size="sm"
              aria-label={t('Unarchive {name}', { name: c.name })}
              disabled={unarchive.isPending}
              onClick={() => {
                unarchive.mutate(c.id, {
                  onSuccess: () => {
                    toast(t('Category “{name}” is back', { name: c.name }));
                  },
                  onError: (err) => {
                    toast(errorMessage(err), { kind: 'error' });
                  },
                });
              }}
            >
              {t('Unarchive')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('Delete {name} for good', { name: c.name })}
              onClick={() => {
                onDelete(c);
              }}
            >
              {t('Delete for good')}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ArchiveDialog({ cat, onClose }: { cat: CategoryStat; onClose: () => void }) {
  const archive = useArchiveCategory();
  return (
    <Modal open onClose={onClose} title={t('Archive category')} size="sm">
      <div className="modal-form">
        <p>
          <T text="Archive <b>{name}</b>?" params={{ name: cat.name }} b={<b />} />{' '}
          {tn(
            cat.txCount,
            '{n} transaction becomes uncategorised, its budget goes and rules that set it stop setting a category.',
            '{n} transactions become uncategorised, its budget goes and rules that set it stop setting a category.',
          )}{' '}
          {t('No transactions are deleted, and you can unarchive it from the list below.')}
        </p>
        <div className="set-actions">
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button
            variant="primary"
            disabled={archive.isPending}
            onClick={() => {
              archive.mutate(cat.id, {
                onSuccess: () => {
                  toast(t('Category “{name}” archived', { name: cat.name }));
                  onClose();
                },
                onError: (err) => {
                  toast(errorMessage(err), { kind: 'error' });
                },
              });
            }}
          >
            {t('Archive category')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function DeleteDialog({ cat, onClose }: { cat: Removed; onClose: () => void }) {
  const del = useDeleteCategory();
  return (
    <Modal open onClose={onClose} title={t('Delete category')} size="sm">
      <div className="modal-form">
        <p>
          {cat.merged ? (
            <T
              text="Delete <b>{name}</b> for good? It can't be unmerged afterwards. No transactions are deleted."
              params={{ name: cat.name }}
              b={<b />}
            />
          ) : (
            <T
              text="Delete <b>{name}</b> for good? It can't be unarchived afterwards. No transactions are deleted."
              params={{ name: cat.name }}
              b={<b />}
            />
          )}
        </p>
        <div className="set-actions">
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button
            variant="danger"
            disabled={del.isPending}
            onClick={() => {
              del.mutate(cat.id, {
                onSuccess: () => {
                  toast(t('Category “{name}” deleted', { name: cat.name }));
                  onClose();
                },
                onError: (err) => {
                  toast(errorMessage(err), { kind: 'error' });
                },
              });
            }}
          >
            {t('Delete category')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
