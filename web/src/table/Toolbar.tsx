// The toolbar above the grid (PLAN §7.6, legacy .toolbar): the view's title and size, removable
// chips with Clear all, Save filters as rule, and the Groups, Columns and Export buttons.

import { useState } from 'react';

import { exportCsv } from '../api/hooks/transactions';
import { t, tm, tn } from '../i18n/core';
import { errorMessage } from '../lib/errors';
import { convertExport, EXPORT_FORMATS, type ExportFormat } from '../lib/exportFormats';
import { fmtInt } from '../lib/format';
import { useViews, viewOf, type ViewState } from '../stores/viewStore';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Menu, MenuItem } from '../ui/Menu';
import { usePopover } from '../ui/Popover';
import { toast } from '../ui/toastStore';
import { chipsOf, cleared, withoutChip } from './chips';
import { columnById, type ColumnDef, type ColumnId } from './columns';
import { ColumnsMenu } from './ColumnsMenu';
import { GroupsButton } from '../groups/GroupsMenu';
import { RuleEditor, type RuleDraft } from '../rules/RuleEditor';
import type { ViewQuery } from './context';
import { useCashDialogs } from '../cash/store';

type Props = {
  viewId: string;
  title: string;
  icon: 'layers' | 'folder';
  q: ViewQuery;
  total: number | undefined;
  periodLabel: string | undefined;
  columns: readonly ColumnDef[];
  visible: readonly ColumnDef[];
  add?: { accountId: string; currency: string; pick?: boolean } | undefined;
};

/** Saves a Blob under a file name (an <a download> made with the DOM API, never HTML strings). */
export function saveBlob(blob: Blob, filename: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
  }, 2000);
}

export function Toolbar({ viewId, title, icon, q, total, periodLabel, columns, visible, add }: Props) {
  const v = useViews((s) => viewOf(s.views, viewId));
  const patch = useViews((s) => s.patch);
  const cols = usePopover();
  const exp = usePopover();
  const [exporting, setExporting] = useState(false);
  const [ruleDraft, setRuleDraft] = useState<RuleDraft | null>(null);
  const chips = chipsOf(viewId, v, periodLabel);
  const draft = ruleDraftOf(v);

  const doExport = async (format: ExportFormat) => {
    setExporting(true);
    try {
      const csv = await exportCsv({
        context: q.context,
        ...(q.sort ? { sort: q.sort } : {}),
        columns: visible.map((c) => c.id),
        delimiter: ';',
        view:
          title
            .replace(/[^A-Za-z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .toLowerCase() || 'transactions',
      });
      // the server writes CSV; the other two are the same rows in another shape
      const { blob, filename } = await convertExport(csv.blob, csv.filename, format);
      saveBlob(blob, filename);
      toast(
        tn(total ?? 0, 'Exported {n} row as {format}', 'Exported {n} rows as {format}', {
          format: format.toUpperCase(),
        }),
      );
    } catch (e) {
      toast(errorMessage(e), { kind: 'error' });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="toolbar">
      <div className="vt-title">
        <Icon name={icon} />
        <span>{title}</span>
      </div>
      <span className="vt-meta">{total === undefined ? '' : `${fmtInt(total)} × ${String(visible.length)}`}</span>
      <div className="chips">
        {chips.map((c) => (
          <span key={c.key} className="chip">
            {c.icon && <Icon name={c.icon} />}
            {c.label && `${c.label} `}
            <b>{c.value}</b>
            <IconButton
              icon="x"
              title={t('Remove')}
              aria-label={
                c.label
                  ? t('Remove {label} {value}', { label: c.label, value: c.value })
                  : t('Remove {value}', { value: c.value })
              }
              onClick={() => {
                patch(viewId, withoutChip(viewId, v, c.key));
              }}
            />
          </span>
        ))}
        {chips.length > 0 && (
          <button
            type="button"
            className="link"
            onClick={() => {
              patch(viewId, cleared(viewId));
            }}
          >
            {t('Clear all')}
          </button>
        )}
      </div>
      <div className="tools">
        {add && (
          <Button
            variant="primary"
            icon="plus"
            title={t('Add a transaction by hand (N)')}
            onClick={() => {
              useCashDialogs.getState().openTransaction(add);
            }}
          >
            {t('Add')}
          </Button>
        )}
        {draft && (
          <Button
            icon="sliders"
            title={t("Turn this view's search and filters into a rule that sets a category")}
            onClick={() => {
              setRuleDraft(draft);
            }}
          >
            {t('Save filters as rule…')}
          </Button>
        )}
        <GroupsButton viewId={viewId} />
        <Button icon="columns" onClick={cols.toggle} aria-expanded={cols.open}>
          {t('Columns')}
        </Button>
        <Button
          icon="download"
          onClick={exp.toggle}
          aria-expanded={exp.open}
          aria-haspopup="menu"
          disabled={exporting || !visible.length || !total}
          title={t('Export the rows shown (filters, sort and visible columns)')}
        >
          {t('Export')}
        </Button>
      </div>
      <Menu open={exp.open} onClose={exp.close} anchor={exp.anchor} label={t('Export as')} width={220}>
        {EXPORT_FORMATS.map((f) => (
          <MenuItem
            key={f.id}
            hint={tm(f.about)}
            onSelect={() => {
              exp.close();
              void doExport(f.id);
            }}
          >
            {f.label}
          </MenuItem>
        ))}
      </Menu>
      {cols.anchor && <ColumnsMenu viewId={viewId} columns={columns} anchor={cols.anchor} onClose={cols.close} />}
      {ruleDraft && (
        <RuleEditor
          title={t('New rule from filters')}
          initial={ruleDraft}
          onClose={() => {
            setRuleDraft(null);
          }}
        />
      )}
    </div>
  );
}

/**
 * A rule draft from the view's search and column filters (the period, sort and accounts don't go
 * into rules: a rule applies to every account, all time); null when there is nothing to match. Its
 * name, which the person can change before saving, is the first condition with its column's name
 * in the language in force.
 */
export function ruleDraftOf(v: Pick<ViewState, 'search' | 'filters'>): RuleDraft | null {
  const filters = Object.entries(v.filters)
    .filter(([, f]) => f && (f.cond.trim() || f.excluded.length))
    .map(([column, f]) => ({ column: column as ColumnId, cond: f?.cond.trim() ?? '', excluded: f?.excluded ?? [] }));
  const search = v.search.trim();
  if (!search && !filters.length) return null;
  const first = filters.find((f) => f.cond);
  const col = first && columnById(first.column);
  const name = first ? `${col ? tm(col.label) : first.column} ${first.cond}` : search;
  return { name: name.slice(0, 80), enabled: true, search, filters, setCategoryId: '', markTransfer: false };
}
