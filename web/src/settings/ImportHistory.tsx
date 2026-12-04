// Import history (PLAN task 9.5; in Settings → Data since Phase 28): an account's imports, newest first, with
// status, new/duplicate counts and the source label (b1, b2 … when files come from different
// layouts). Each import has a menu: Download original, Re-map and reprocess, Delete.

import { useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router';

import { importFileUrl, useDeleteImport, type ImportSummary } from '../api/hooks/imports';
import { msg, t, tm, tn, type Msg } from '../i18n/core';
import { T } from '../i18n/T';
import { fmtDateTime } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { fmtInt } from '../lib/format';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Menu, MenuItem } from '../ui/Menu';
import { Modal } from '../ui/Modal';
import { toast } from '../ui/toastStore';

/** An import's state as its badge says it; a committed import has none. */
const STATUS: Record<ImportSummary['status'], Msg | null> = {
  previewed: msg('preview'),
  committing: msg('importing…'),
  committed: null,
  failed: msg('failed'),
};

function counts(i: ImportSummary): string {
  const n = Number(i.stats['new'] ?? 0);
  const d = Number(i.stats['duplicates'] ?? 0);
  if (i.status !== 'committed') return fmtInt(Number(i.stats['rows'] ?? 0));
  return d ? tn(d, '+{new} · {n} dup', '+{new} · {n} dup', { new: fmtInt(n) }) : `+${fmtInt(n)}`;
}

export function ImportHistory({ imports }: { imports: readonly ImportSummary[] }) {
  const navigate = useNavigate();
  const [menu, setMenu] = useState<{ imp: ImportSummary; anchor: HTMLElement } | null>(null);
  const [confirm, setConfirm] = useState<ImportSummary | null>(null);
  const open = (e: MouseEvent<HTMLElement>, imp: ImportSummary) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ imp, anchor: e.currentTarget });
  };
  if (!imports.length) return <div className="fi-empty imp">{t('No imports')}</div>;
  return (
    <div role="list" className="imp-list">
      {imports.map((i) => {
        const badge = STATUS[i.status];
        const imported = t('{file} · imported {date}', {
          file: i.filename,
          date: fmtDateTime(i.committedAt ?? i.createdAt),
        });
        return (
          <div
            key={i.id}
            role="listitem"
            className={i.status === 'failed' ? 'fi imp err' : 'fi imp'}
            // the error is the server's own words (task 30.16)
            title={i.error ? `${imported} · ${i.error}` : imported}
            onClick={() => void navigate(`/imports/${i.id}`)}
            onContextMenu={(e) => {
              open(e, i);
            }}
          >
            <Icon name="file" />
            <span className="fn">{i.filename}</span>
            {i.profileLabel && (
              <span
                className="tag src"
                title={t('Import profile {label}: files with the same columns share a label', {
                  label: i.profileLabel,
                })}
              >
                {i.profileLabel}
              </span>
            )}
            {badge && <span className={`tag st-${i.status}`}>{tm(badge)}</span>}
            <span className="fc">{counts(i)}</span>
            <IconButton
              icon="sliders"
              size="sm"
              title={t('Actions for {file}', { file: i.filename })}
              aria-haspopup="menu"
              onClick={(e) => {
                open(e, i);
              }}
            />
          </div>
        );
      })}
      {menu && (
        <Menu
          open
          anchor={menu.anchor}
          onClose={() => {
            setMenu(null);
          }}
          label={t('Actions for {file}', { file: menu.imp.filename })}
          width={250}
        >
          <MenuItem
            icon="download"
            onSelect={() => {
              window.location.assign(importFileUrl(menu.imp.id));
              setMenu(null);
            }}
          >
            {t('Download original')}
          </MenuItem>
          <MenuItem
            icon="pen"
            disabled={menu.imp.status === 'committing'}
            onSelect={() => {
              void navigate(`/imports/${menu.imp.id}`);
              setMenu(null);
            }}
          >
            {menu.imp.status === 'previewed' ? t('Open preview') : t('Re-map and reprocess')}
          </MenuItem>
          <MenuItem
            icon="x"
            disabled={menu.imp.status === 'committing'}
            onSelect={() => {
              setConfirm(menu.imp);
              setMenu(null);
            }}
          >
            {t('Delete…')}
          </MenuItem>
        </Menu>
      )}
      <DeleteImport
        imp={confirm}
        onClose={() => {
          setConfirm(null);
        }}
      />
    </div>
  );
}

function DeleteImport({ imp, onClose }: { imp: ImportSummary | null; onClose: () => void }) {
  const del = useDeleteImport();
  return (
    <Modal open={imp !== null} onClose={onClose} title={t('Delete import')} size="sm">
      <div className="modal-form">
        <p>
          <T
            text="Delete the import of <b>{file}</b>? Its transactions are removed, except the ones another import of this account also contains — those are kept."
            params={{ file: imp?.filename ?? '' }}
            b={<b />}
          />
        </p>
        <div className="set-actions">
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button
            variant="danger"
            disabled={del.isPending}
            onClick={() => {
              if (!imp) return;
              del.mutate(imp.id, {
                onSuccess: () => {
                  toast(t('Deleted the import of {file}', { file: imp.filename }));
                  onClose();
                },
                onError: (e) => {
                  toast(errorMessage(e), { kind: 'error' });
                },
              });
            }}
          >
            {t('Delete import')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
