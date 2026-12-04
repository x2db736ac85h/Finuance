// Settings → Rules (PLAN task 15.2): the rules in the order they apply, with drag or arrow
// reordering, enable/disable, edit, delete, and "Apply rules now".

import { useState, type DragEvent } from 'react';

import { useApplyRules, useDeleteRule, useReorderRules, useRules, useUpdateRule, type Rule } from '../api/hooks/rules';
import { t } from '../i18n/core';
import { T } from '../i18n/T';
import { moved } from '../insights/ChartsMenu';
import { errorMessage } from '../lib/errors';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Modal } from '../ui/Modal';
import { toast } from '../ui/toastStore';
import { draftOf, emptyDraft, matchOf, RuleEditor, ruleSummary } from './RuleEditor';

type Editing = { rule?: Rule } | null;

export function RulesSettings() {
  const rules = useRules();
  const reorder = useReorderRules();
  const update = useUpdateRule();
  const apply = useApplyRules();
  const [editing, setEditing] = useState<Editing>(null);
  const [deleting, setDeleting] = useState<Rule | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const list = rules.data ?? [];
  const setOrder = (ids: string[]) => {
    reorder.mutate(ids, {
      onError: (e) => {
        toast(errorMessage(e), { kind: 'error' });
      },
    });
  };
  const ids = list.map((r) => r.id);
  const half = (e: DragEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientY >= r.top + r.height / 2;
  };
  const toggle = (r: Rule, enabled: boolean) => {
    const d = draftOf(r);
    update.mutate(
      {
        id: r.id,
        name: d.name,
        enabled,
        match: matchOf(d),
        ...(d.setCategoryId ? { setCategoryId: d.setCategoryId } : {}),
        markTransfer: d.markTransfer,
      },
      {
        onError: (e) => {
          toast(errorMessage(e), { kind: 'error' });
        },
      },
    );
  };
  return (
    <>
      <div className="set-card">
        <div className="set-row">
          <div className="lbl grow">{t('Rules')}</div>
          <Button
            disabled={!list.length || apply.isPending}
            title={t('Apply every rule again and look for transfers between your accounts')}
            onClick={() => {
              apply.mutate(undefined, {
                onSuccess: () => {
                  toast(t('Applying rules…'));
                },
                onError: (e) => {
                  toast(errorMessage(e), { kind: 'error' });
                },
              });
            }}
          >
            {t('Apply rules now')}
          </Button>
          <Button
            variant="primary"
            icon="plus"
            onClick={() => {
              setEditing({});
            }}
          >
            {t('New rule')}
          </Button>
        </div>
        <p className="hint">
          <T
            text="Rules set a category or mark transfers, on every account and all time. They apply from top to bottom, so a lower rule wins over a higher one; categories you set by hand are never changed. Rules run again after every import. Tip: filter the table and use <b>Save filters as rule…</b> in the toolbar."
            b={<b />}
          />
        </p>
        {rules.isError && <p className="set-err">{errorMessage(rules.error)}</p>}
        {rules.isSuccess && !list.length && <p className="hint">{t('No rules yet.')}</p>}
        <ul className="set-list rules-list" aria-label={t('Rules')}>
          {list.map((r, j) => (
            <li
              key={r.id}
              className={drag === r.id ? 'dragging' : undefined}
              draggable
              onDragStart={(e) => {
                setDrag(r.id);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', r.id);
              }}
              onDragOver={(e) => {
                if (drag) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (drag && drag !== r.id) {
                  const rest = ids.filter((x) => x !== drag);
                  setOrder(moved(ids, drag, rest.indexOf(r.id) + (half(e) ? 1 : 0)));
                }
                setDrag(null);
              }}
              onDragEnd={() => {
                setDrag(null);
              }}
            >
              <span className="grip" title={t('Drag to reorder')} aria-hidden="true">
                ⠿
              </span>
              <input
                type="checkbox"
                aria-label={t('Enable {name}', { name: r.name })}
                checked={r.enabled}
                onChange={(e) => {
                  toggle(r, e.target.checked);
                }}
              />
              <div className={`set-li-main${r.enabled ? '' : ' off'}`}>
                <b>{r.name}</b>
                <span className="hint">{ruleSummary(r)}</span>
              </div>
              <IconButton
                icon="up"
                size="sm"
                title={t('Move {name} up', { name: r.name })}
                disabled={j === 0 || reorder.isPending}
                onClick={() => {
                  setOrder(moved(ids, r.id, j - 1));
                }}
              />
              <IconButton
                icon="down"
                size="sm"
                title={t('Move {name} down', { name: r.name })}
                disabled={j === list.length - 1 || reorder.isPending}
                onClick={() => {
                  setOrder(moved(ids, r.id, j + 1));
                }}
              />
              <Button
                size="sm"
                aria-label={t('Edit {name}', { name: r.name })}
                onClick={() => {
                  setEditing({ rule: r });
                }}
              >
                {t('Edit')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('Delete {name}', { name: r.name })}
                onClick={() => {
                  setDeleting(r);
                }}
              >
                {t('Delete')}
              </Button>
            </li>
          ))}
        </ul>
      </div>
      {editing && (
        <RuleEditor
          title={editing.rule ? t('Edit rule') : t('New rule')}
          initial={editing.rule ? draftOf(editing.rule) : emptyDraft()}
          {...(editing.rule ? { rule: editing.rule } : {})}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
      {deleting && (
        <DeleteRule
          rule={deleting}
          onClose={() => {
            setDeleting(null);
          }}
        />
      )}
    </>
  );
}

function DeleteRule({ rule, onClose }: { rule: Rule; onClose: () => void }) {
  const del = useDeleteRule();
  return (
    <Modal open onClose={onClose} title={t('Delete rule')} size="sm">
      <div className="modal-form">
        <p>
          <T
            text="Delete the rule <b>{name}</b>? The transactions it categorised go back to the bank's category (or another matching rule's)."
            params={{ name: rule.name }}
            b={<b />}
          />
        </p>
        <div className="set-actions">
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button
            variant="danger"
            disabled={del.isPending}
            onClick={() => {
              del.mutate(rule.id, {
                onSuccess: () => {
                  toast(t('Rule “{name}” deleted', { name: rule.name }));
                  onClose();
                },
                onError: (e) => {
                  toast(errorMessage(e), { kind: 'error' });
                },
              });
            }}
          >
            {t('Delete rule')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
