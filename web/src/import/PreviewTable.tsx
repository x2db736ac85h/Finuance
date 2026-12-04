// The preview table of the import window (legacy #impBody): the original columns of the staged rows
// — first 50, a ⋯ gap row, last 5 — with each column's meaning under its name. Clicking a column
// name opens the role menu. The last column shows how the row will be imported, or its error.

import { useState } from 'react';

import type { ImportOptions, ImportPreview, Mapping, StagedRow } from '../api/hooks/imports';
import { useImportRows } from '../api/hooks/imports';
import { t, tn, tx } from '../i18n/core';
import { T } from '../i18n/T';
import { fmtDay } from '../lib/dates';
import { fmtInt, fmtMoney } from '../lib/format';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Menu, MenuItem } from '../ui/Menu';
import { applyDetected, assignRole, columnType, detectedRole, roleLabel, roleOf, roles, type Role } from './roles';

type Props = {
  importId: string;
  preview: ImportPreview;
  mapping: Mapping;
  options: ImportOptions;
  /** Live preview (re-staged on every change) or the rows as imported. */
  live: boolean;
  disabled?: boolean;
  onMapping: (mapping: Mapping, options: ImportOptions) => void;
};

export function PreviewTable({ importId, preview, mapping, options, live, disabled, onMapping }: Props) {
  const [menu, setMenu] = useState<{ col: number; anchor: HTMLElement } | null>(null);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const headers = preview.import.headers;
  const types = preview.import.columnTypes;
  const s = preview.stats;
  const shown = preview.sampleRows.length + preview.tailRows.length;
  const detected = live ? preview.detected : null;
  const canAuto = !!detected && applyDetectedChanges(mapping, options, detected, headers);

  // what the rows are, then what a click on a column name does
  const what = !live
    ? tn(s.rows, 'Rows as imported ({n} row)', 'Rows as imported ({n} rows)')
    : shown < s.rows
      ? tn(
          s.rows,
          'Preview — first {first} and last {last} of {n} row',
          'Preview — first {first} and last {last} of {n} rows',
          {
            first: fmtInt(preview.sampleRows.length),
            last: fmtInt(preview.tailRows.length),
          },
        )
      : tn(s.rows, 'Preview — {n} row', 'Preview — {n} rows');
  const how = live
    ? t('click a column name to set what it means')
    : t('click a column name to change what it means, then reprocess');

  return (
    <div className="imp-sec grow">
      <div className="lbl">
        {onlyErrors ? t('Rows with errors ({n})', { n: fmtInt(s.errors) }) : `${what} · ${how}`}
        <span className="spacer" />
        {s.errors > 0 && (
          <button
            type="button"
            className="link"
            onClick={() => {
              setOnlyErrors(!onlyErrors);
            }}
          >
            {onlyErrors ? t('Show all rows') : tn(s.errors, '{n} row with errors', '{n} rows with errors')}
          </button>
        )}
        {canAuto && !disabled && (
          <button
            type="button"
            className="link"
            title={t('Map every column detection recognised to its meaning')}
            onClick={() => {
              const r = applyDetected(mapping, options, detected, headers);
              onMapping(r.mapping, r.options);
            }}
          >
            {t('Use detected meanings')}
          </button>
        )}
      </div>
      {onlyErrors ? (
        <ErrorRows importId={importId} headers={headers} />
      ) : (
        <div className="imp-tw">
          <table className="imp-t">
            <thead>
              <tr>
                <th className="ln">#</th>
                {headers.map((h, j) => {
                  const role = roleOf(mapping, options, j);
                  const auto = detectedRole(detected, j);
                  return (
                    <th key={j} className={role === 'ignore' ? 'ign' : undefined}>
                      <button
                        type="button"
                        className="mc"
                        disabled={disabled}
                        aria-haspopup="menu"
                        title={t('{column} ({type}) — click to set what it means', {
                          column: h,
                          type: columnType(types[j]),
                        })}
                        onClick={(e) => {
                          setMenu({ col: j, anchor: e.currentTarget });
                        }}
                      >
                        <div className="mc-n">
                          <span className={`tt ${types[j] ?? 'text'}`}>{typeGlyph(types[j])}</span> {h}
                        </div>
                        <div className={role ? 'mc-r on' : 'mc-r'}>
                          {role === 'ignore'
                            ? t('ignored')
                            : role
                              ? `→ ${roleLabel(role)}`
                              : auto
                                ? t('auto: {meaning}', { meaning: roleLabel(auto) })
                                : t('not mapped')}
                        </div>
                      </button>
                    </th>
                  );
                })}
                <th className="res">{t('Imported as')}</th>
              </tr>
            </thead>
            <tbody>
              {preview.sampleRows.map((r) => (
                <Row key={r.rowIndex} row={r} headers={headers} mapping={mapping} options={options} />
              ))}
              {preview.tailRows.length > 0 && (
                <tr className="gap">
                  <td colSpan={headers.length + 2}>
                    ⋯ {tn(s.rows - shown, '{n} row in between', '{n} rows in between')} ⋯
                  </td>
                </tr>
              )}
              {preview.tailRows.map((r) => (
                <Row key={r.rowIndex} row={r} headers={headers} mapping={mapping} options={options} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {menu && (
        <RoleMenu
          anchor={menu.anchor}
          header={headers[menu.col] ?? ''}
          current={roleOf(mapping, options, menu.col)}
          auto={detectedRole(detected, menu.col)}
          onClose={() => {
            setMenu(null);
          }}
          onPick={(role) => {
            const r = assignRole(mapping, options, { index: menu.col, header: headers[menu.col] ?? '' }, role);
            setMenu(null);
            onMapping(r.mapping, r.options);
          }}
        />
      )}
    </div>
  );
}

/** Whether "Use detected meanings" would change anything. */
function applyDetectedChanges(m: Mapping, o: ImportOptions, detected: Mapping, headers: readonly string[]): boolean {
  const r = applyDetected(m, o, detected, headers);
  return JSON.stringify(r.mapping) !== JSON.stringify(m) || JSON.stringify(r.options) !== JSON.stringify(o);
}

/** The glyph before a column's name: its kind of values. "Aa" is letters, which a language may write otherwise. */
const typeGlyph = (kind: string | undefined) =>
  kind === 'number' ? '#' : kind === 'date' ? '◷' : tx('a glyph that marks a column of text', 'Aa');

function cellsOf(row: StagedRow, headers: readonly string[]): string[] {
  return headers.map((h, j) => {
    const f = row.raw[j];
    return f && f.header === h ? f.value : (row.raw.find((x) => x.header === h)?.value ?? '');
  });
}

function Row({
  row,
  headers,
  mapping,
  options,
}: {
  row: StagedRow;
  headers: readonly string[];
  mapping: Mapping;
  options: ImportOptions;
}) {
  const cells = cellsOf(row, headers);
  return (
    <tr className={row.error ? 'err' : undefined}>
      <td className="ln">{row.rowIndex + 1}</td>
      {cells.map((v, j) => (
        <td
          key={j}
          className={roleOf(mapping, options, j) === 'ignore' ? 'ign' : undefined}
          title={v.length > 12 ? v : undefined}
        >
          {v}
        </td>
      ))}
      <td className={row.error ? 'res neg' : 'res'} title={row.error}>
        {row.error ? (
          <>
            <Icon name="x" />
            {row.error}
          </>
        ) : (
          <>
            {fmtDay(row.bookedOn)}
            {row.amount && (
              <>
                {' · '}
                <span className={row.amount.amountMinor < 0 ? 'neg' : undefined}>
                  {fmtMoney(row.amount, { currency: true })}
                </span>
              </>
            )}
            {row.duplicate && (
              <span className="tag">{tx('a tag: the row is in the account already', 'duplicate')}</span>
            )}
          </>
        )}
      </td>
    </tr>
  );
}

function RoleMenu({
  anchor,
  header,
  current,
  auto,
  onClose,
  onPick,
}: {
  anchor: HTMLElement;
  header: string;
  current: Role | null;
  auto: Role | null;
  onClose: () => void;
  onPick: (r: Role | null) => void;
}) {
  return (
    <Menu
      open
      anchor={anchor}
      onClose={onClose}
      label={t('Meaning of {column}', { column: header })}
      width={270}
      header={
        <div className="pop-h">
          <Icon name="columns" />
          <T
            text="<b>{column}</b> <muted>means…</muted>"
            params={{ column: header }}
            b={<b />}
            muted={<span className="muted" />}
          />
        </div>
      }
    >
      <MenuItem
        on={current === null}
        onSelect={() => {
          onPick(null);
        }}
      >
        {t('Not mapped — keep original name')}
      </MenuItem>
      {roles().map((r) => (
        <MenuItem
          key={r.role}
          on={current === r.role}
          {...(auto === r.role ? { hint: t('auto') } : {})}
          onSelect={() => {
            onPick(r.role);
          }}
        >
          {r.label}
        </MenuItem>
      ))}
    </Menu>
  );
}

function ErrorRows({ importId, headers }: { importId: string; headers: readonly string[] }) {
  const q = useImportRows(importId, true);
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  return (
    <div className="imp-tw">
      <table className="imp-t">
        <thead>
          <tr>
            <th className="ln">#</th>
            <th className="res">{t('Error')}</th>
            {headers.map((h, j) => (
              <th key={j}>
                <div className="mc-n">{h}</div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.rowIndex} className="err">
              <td className="ln">{r.rowIndex + 1}</td>
              <td className="res neg">{r.error}</td>
              {cellsOf(r, headers).map((v, j) => (
                <td key={j}>{v}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {q.hasNextPage && (
        <div className="imp-more">
          <Button size="sm" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {t('Show more')}
          </Button>
        </div>
      )}
    </div>
  );
}
