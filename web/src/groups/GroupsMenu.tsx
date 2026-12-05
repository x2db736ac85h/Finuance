// The toolbar's Groups button and menu (legacy #grpBtn, openGroupsMenu): every group with its colour,
// count and money out, and its budget's progress when it has one (PLAN 15.9); clicking one shows
// only its transactions (the Group column's `=Name` filter), again shows everything. The chart
// button opens the group window, ✎ renames, recolours or budgets, × deletes the group (labels
// only, after a confirmation), New group, Show all.

import { useState } from 'react';
import { useNavigate } from 'react-router';

import { useDeleteGroup, useGroups, type Group } from '../api/hooks/groups';
import { useMe, useMeta } from '../api/hooks/me';
import { ShareDialog } from '../shared/dialogs';
import { t, tn, tx } from '../i18n/core';
import { T } from '../i18n/T';
import { errorMessage } from '../lib/errors';
import { fmtInt, fmtMoney } from '../lib/format';
import { without } from '../lib/objects';
import { useViews, viewOf } from '../stores/viewStore';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Modal } from '../ui/Modal';
import { Popover } from '../ui/Popover';
import { toast } from '../ui/toastStore';
import { groupColor } from './colors';
import { activeGroup, renameGroupFilters, toggleGroupFilter } from './filters';
import { GroupForm } from './GroupForm';
import { GroupBudgetBar, GroupReportWindow } from './GroupReport';
import { sharedPath } from '../lib/paths';

export function GroupsButton({ viewId }: { viewId: string }) {
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<{ group?: Group } | null>(null);
  const [del, setDel] = useState<Group | null>(null);
  const [report, setReport] = useState<Group | null>(null);
  const [share, setShare] = useState<Group | null>(null);
  const groups = useGroups().data ?? [];
  const navigate = useNavigate();
  // Share… (Phase 19): only where shared groups are on and never in the demo
  const sharedOn = useMeta().data?.features.sharedGroups !== false;
  const isDemo = useMe().data?.isDemo === true;
  const canShare = sharedOn && !isDemo;
  const cond = useViews((s) => viewOf(s.views, viewId).filters.group?.cond ?? '');
  const active = cond.startsWith('=') ? cond.slice(1) : null;
  const patch = useViews((s) => s.patch);

  return (
    <>
      <button
        ref={setBtn}
        type="button"
        className={open ? 'btn on' : 'btn'}
        title={t('Transaction groups (e.g. a trip)')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
        }}
      >
        <Icon name="tag" />
        <span className="bl">{t('Groups')}</span>
        {groups.length > 0 && <span className="cnt">{groups.length}</span>}
      </button>
      {open && !form && (
        <Popover
          open
          anchor={btn}
          onClose={() => {
            setOpen(false);
          }}
          label={t('Groups')}
          width={320}
        >
          <div className="pop-h">
            <Icon name="tag" />
            <b>{t('Groups')}</b>
            <span className="muted">{groups.length}</span>
          </div>
          <div className="pop-s">
            {groups.length ? (
              groups.map((g) => (
                <div
                  key={g.id}
                  className={`gr${active === g.name ? ' on' : ''}${g.budgetMinor !== undefined ? ' has-bud' : ''}`}
                >
                  <button
                    type="button"
                    className="gr-main"
                    aria-pressed={active === g.name}
                    title={active === g.name ? t('Show all transactions') : t('Show only this group')}
                    onClick={() => {
                      toggleGroupFilter(viewId, g.name);
                      setOpen(false);
                    }}
                  >
                    <i className="gdot-i" style={{ background: groupColor(g.color) }} />
                    <span className="gn">{g.name}</span>
                    {g.sharedGroupId && (
                      <span className="sh-badge">{tx('a badge: this group is shared with friends', 'shared')}</span>
                    )}
                    <span className="gc">
                      {/* one sum per currency, each with its code once there are several (ADR 0054) */}
                      {fmtInt(g.count)}
                      {g.totals.map((x) => ` · ${fmtMoney(x.spent, { whole: true, currency: g.totals.length > 1 })}`)}
                    </span>
                  </button>
                  <IconButton
                    icon="chart"
                    size="sm"
                    title={t('Report for {name}', { name: g.name })}
                    onClick={(e) => {
                      e.stopPropagation();
                      setOpen(false);
                      setReport(g);
                    }}
                  />
                  {canShare && (
                    <IconButton
                      icon="swap"
                      size="sm"
                      title={
                        g.sharedGroupId
                          ? t('Open the shared group {name}', { name: g.name })
                          : t('Share {name}…', { name: g.name })
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpen(false);
                        if (g.sharedGroupId) void navigate(sharedPath(g.sharedGroupId));
                        else setShare(g);
                      }}
                    />
                  )}
                  <IconButton
                    icon="pen"
                    size="sm"
                    title={t('Edit {name}', { name: g.name })}
                    onClick={(e) => {
                      e.stopPropagation();
                      setForm({ group: g });
                    }}
                  />
                  <IconButton
                    icon="x"
                    size="sm"
                    title={t('Delete {name}', { name: g.name })}
                    onClick={(e) => {
                      e.stopPropagation();
                      setOpen(false);
                      setDel(g);
                    }}
                  />
                  <GroupBudgetBar group={g} />
                </div>
              ))
            ) : (
              <div className="hint gr-empty">
                {t(
                  'No groups yet. Create one, then add transactions: open a transaction and pick its colour dot, or drag across rows (or ⌘/Ctrl-click, Shift-click) and use the quick bar.',
                )}
              </div>
            )}
          </div>
          <div className="pop-f">
            {active ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  patch(viewId, { filters: without(viewOf(useViews.getState().views, viewId).filters, 'group') });
                  setOpen(false);
                }}
              >
                {t('Show all')}
              </Button>
            ) : (
              <span className="hint">{t('Click a group to show only its transactions')}</span>
            )}
            <Button
              size="sm"
              icon="plus"
              onClick={() => {
                setForm({});
              }}
            >
              {t('New group')}
            </Button>
          </div>
        </Popover>
      )}
      {form && (
        <GroupForm
          anchor={btn}
          {...(form.group ? { group: form.group } : {})}
          onClose={() => {
            setForm(null);
          }}
        />
      )}
      {report && (
        <GroupReportWindow
          group={report}
          onClose={() => {
            setReport(null);
          }}
          onShow={() => {
            if (activeGroup(viewId) !== report.name) toggleGroupFilter(viewId, report.name);
            setReport(null);
          }}
        />
      )}
      {share && (
        <ShareDialog
          from={{ id: share.id, name: share.name, color: share.color, currency: share.spent.currency }}
          onClose={() => {
            setShare(null);
          }}
        />
      )}
      <DeleteGroup
        group={del}
        onClose={() => {
          setDel(null);
        }}
      />
    </>
  );
}

function DeleteGroup({ group, onClose }: { group: Group | null; onClose: () => void }) {
  const del = useDeleteGroup();
  return (
    <Modal open={group !== null} onClose={onClose} title={t('Delete group')} size="sm">
      <div className="modal-form">
        <p>
          <T text="Delete the group <b>{name}</b>?" params={{ name: group?.name ?? '' }} b={<b />} />{' '}
          {tn(
            group?.count ?? 0,
            'No transactions are deleted — {n} transaction only loses this group label.',
            'No transactions are deleted — {n} transactions only lose this group label.',
          )}
        </p>
        <div className="set-actions">
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button
            variant="danger"
            disabled={del.isPending}
            onClick={() => {
              if (!group) return;
              del.mutate(group.id, {
                onSuccess: () => {
                  renameGroupFilters(group.name, null);
                  toast(t('Group “{name}” deleted — transactions kept', { name: group.name }));
                  onClose();
                },
                onError: (e) => {
                  toast(errorMessage(e), { kind: 'error' });
                },
              });
            }}
          >
            {t('Delete group')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
