// The import window at /imports/:importId (PLAN §7.10, port of the legacy v7 import settings
// window): settings bar, raw lines with header picking, column meanings, the preview table and a
// footer with the required fields, the file facts and the commit buttons.
//
// - previewed: every change re-stages on the server; "Import N transactions" commits.
// - committed: the stored rows and settings; "Reprocess" applies changed settings.
// - failed: the error and "Try again" (commit again).

import { ApiError } from '../api/client';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';

import { invalidateData } from '../api/hooks/accounts';
import {
  commitImport,
  deleteImport,
  getImport,
  reprocessImport,
  type ImportDetail,
  type ImportPreview,
} from '../api/hooks/imports';
import { t, tn, tx } from '../i18n/core';
import { fmtDay } from '../lib/dates';
import { english } from '../lib/errors';
import { fmtBytes, knownCurrencies } from '../lib/format';
import { TableView } from '../shell/Views';
import { Button } from '../ui/Button';
import { ErrorInfo } from '../ui/ErrorInfo';
import { useErrorState, ErrorText } from '../ui/ErrorText';
import { Checkbox } from '../ui/inputs';
import { Modal } from '../ui/Modal';
import { toast } from '../ui/toastStore';
import { effective, type Effective } from './editor';
import { delimiterLabel, ImportBar } from './ImportBar';
import { MappingEditor } from './MappingEditor';
import { useImportModel } from './model';
import { PreviewTable } from './PreviewTable';
import { committedMessage, reprocessedMessage, settle, stepOf, useImportQueue, waitForCommit } from './queue';
import { RawLines } from './RawLines';
import { requiredChecks } from './roles';
import { warningText } from './warnings';
import { txPath } from '../lib/paths';

/** /imports/:importId: the window over the transactions view. */
export function ImportRoute() {
  const { importId = '' } = useParams();
  return (
    <>
      <TableView />
      <ImportWindow key={importId} id={importId} />
    </>
  );
}

type Busy = null | 'committing' | 'reprocessing' | 'cancelling';

export function ImportWindow({ id }: { id: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { detail, mode, editor, state } = useImportModel(id);
  const step = useImportQueue((s) => stepOf(s.items, id));
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState<Busy>(null);
  // '' while nothing failed; an error keeps its details for the (i) (30.20)
  const [failure, setFailure, failureInfo] = useErrorState();
  const [mapOpen, setMapOpen] = useState(false);
  // the currency a new account was asked for from the line about rows left out
  const [createIn, setCreateIn] = useState<string | null>(null);

  const p = state.preview;
  const eff = effective(state);
  const status = detail.data?.status;
  const live = mode === 'preview';
  const failed = status === 'failed' || failure !== '';
  // the commit's refusal, made once per problem so its (i) keeps one time
  const refused = useMemo(() => (state.problem ? new ApiError(state.problem) : null), [state.problem]);

  const leave = (accountId?: string) => {
    void navigate(txPath(accountId ?? 'all'));
  };

  const finish = (imp: ImportDetail | null, verb: 'Imported' | 'Reprocessed') => {
    if (imp?.status === 'committed') {
      invalidateData(qc);
      toast(verb === 'Imported' ? committedMessage(imp) : reprocessedMessage(imp));
      settle(id, 'done');
      leave(imp.accountId);
      return;
    }
    void qc.invalidateQueries({ queryKey: ['import', id] });
    // the server's own words when it has them (task 30.16)
    setFailure(imp?.error ?? t('The import did not finish in time. Try again.'));
    setBusy(null);
  };

  const commit = async () => {
    if (!editor) return;
    setFailure('');
    setBusy('committing');
    try {
      await editor.flush();
      if (editor.getState().problem) {
        setBusy(null);
        return;
      }
      await commitImport(id, remember);
      finish(await waitForCommit({ getImport }, id), 'Imported');
    } catch (e) {
      setFailure(e);
      setBusy(null);
    }
  };

  const reprocess = async () => {
    if (!eff) return;
    setFailure('');
    setBusy('reprocessing');
    try {
      await reprocessImport(id, { mapping: eff.mapping, options: eff.options });
      finish(await waitForCommit({ getImport }, id), 'Reprocessed');
    } catch (e) {
      setFailure(e);
      setBusy(null);
    }
  };

  const cancel = async () => {
    if (status !== 'previewed') {
      settle(id, 'skipped');
      leave(detail.data?.accountId);
      return;
    }
    setBusy('cancelling');
    try {
      await deleteImport(id);
      invalidateData(qc);
    } catch {
      // the preview stays in the history; closing the window still works
    }
    settle(id, 'skipped');
    leave(eff?.accountId);
  };

  const title = mode === 'stored' ? t('Import settings') : tx('a noun: the window that reads a file in', 'Import');
  const sub = (
    <>
      {detail.data?.filename}
      {detail.data && ` · ${fmtBytes(detail.data.sizeBytes)}`}
      {step && ` · ${step}`}
    </>
  );

  return (
    <Modal open onClose={() => void cancel()} title={title} sub={sub} dismissOnBackdrop={false}>
      {detail.isError && (
        <div className="imp-b">
          <ErrorText as="div" className="conn-err" error={detail.error} />
        </div>
      )}
      {p && eff ? (
        <>
          <ImportBar
            preview={p}
            eff={eff}
            lockAccount={mode === 'stored'}
            readOnly={status === 'failed' || busy !== null}
            createIn={createIn}
            onCreateEnd={() => {
              setCreateIn(null);
            }}
            onChange={(ch) => {
              editor?.change(ch);
            }}
          />
          <div className="imp-b">
            {failed && (
              <div className="conn-err" role="alert">
                {failure || (detail.data?.error ?? t('The import failed.'))}
                <ErrorInfo details={failureInfo} />{' '}
                <Button size="sm" onClick={() => void commit()} disabled={busy !== null || status === 'committed'}>
                  {t('Try again')}
                </Button>
              </div>
            )}
            {refused && (
              <ErrorText
                as="div"
                className="conn-err"
                role="alert"
                error={refused}
                // every field's message in English; in another language the code's sentence (30.16)
                text={
                  english()
                    ? refused.problem.errors?.length
                      ? refused.problem.errors.map((e) => e.message).join(' · ')
                      : (refused.problem.detail ?? refused.problem.title)
                    : undefined
                }
              />
            )}
            {p.warnings.map((w) => {
              const [said, ...more] = warningText(w, p).split('\n');
              // the rows left out for their currency can go into an account of their own
              const other =
                w.code === 'other_currencies' && live && status !== 'failed' && busy === null
                  ? leftOutCurrency(p)
                  : undefined;
              return (
                <div key={w.code} className="conn-err">
                  {said}
                  {more.length > 0 && <span className="sub">{more.join(' ')}</span>}
                  {other && other !== createIn && (
                    <>
                      {' '}
                      <Button
                        size="sm"
                        onClick={() => {
                          setCreateIn(other);
                        }}
                      >
                        {t('Import into a new {currency} account', { currency: other })}
                      </Button>
                    </>
                  )}
                </div>
              );
            })}
            {mode === 'stored' && status === 'committed' && (
              <div className="hint">
                {t('Changes apply when you reprocess. Manual edits survive wherever a transaction stays the same.')}
              </div>
            )}
            <RawLines
              importId={id}
              options={p.import.options}
              headerAt={p.stats.headerAt}
              disabled={status === 'failed' || busy !== null}
              onOptions={(options) => {
                editor?.change({ options });
              }}
            />
            <div className="imp-sec">
              <div className="lbl">
                <button
                  type="button"
                  className="link"
                  aria-expanded={mapOpen || p.missing.length > 0}
                  onClick={() => {
                    setMapOpen(!mapOpen);
                  }}
                >
                  {mapOpen || p.missing.length > 0 ? '▾' : '▸'} {t('Column meanings')}
                </button>
              </div>
              {(mapOpen || p.missing.length > 0) && (
                <MappingEditor
                  preview={p}
                  mapping={eff.mapping}
                  options={eff.options}
                  live={live}
                  disabled={status === 'failed' || busy !== null}
                  errors={state.problem?.errors ?? []}
                  onMapping={(mapping, options) => {
                    editor?.change({ mapping, options });
                  }}
                />
              )}
            </div>
            <PreviewTable
              importId={id}
              preview={p}
              mapping={eff.mapping}
              options={eff.options}
              live={live}
              disabled={status === 'failed' || busy !== null}
              onMapping={(mapping, options) => {
                editor?.change({ mapping, options });
              }}
            />
          </div>
          <Footer
            preview={p}
            eff={eff}
            mode={mode}
            status={status}
            busy={busy}
            saving={state.saving || state.draft !== null}
            remember={remember}
            onRemember={setRemember}
            onCancel={() => void cancel()}
            onCommit={() => void commit()}
            onReprocess={() => void reprocess()}
          />
        </>
      ) : (
        !detail.isError && (
          <div className="imp-b">
            <p className="muted">
              {state.problem ? (state.problem.detail ?? state.problem.title) : t('Reading the file…')}
            </p>
          </div>
        )
      )}
    </Modal>
  );
}

/**
 * The currency most of the rows left out are in, when it is one an account can have: what "Import
 * into a new … account" offers. A text the file wrote that names no currency offers nothing.
 */
export function leftOutCurrency(p: ImportPreview): string | undefined {
  const known = new Set(knownCurrencies().map((c) => c.code));
  return p.stats.otherCurrencies?.find((c) => known.has(c.currency))?.currency;
}

/** Why "Import" can't be pressed, for an import that is not ready. */
export function notReady(p: ImportPreview, accountId: string | undefined): string {
  if (!accountId) return t('Choose or create an account first');
  if (p.missing.length > 0) return t('Map the date and amount columns first');
  if (p.stats.rows === 0 && p.stats.otherCurrencies?.length)
    return t('No row of this file is in {currency}, the currency of this import', { currency: p.currency });
  return t('No row of this file can be imported');
}

function Footer({
  preview: p,
  eff,
  mode,
  status,
  busy,
  saving,
  remember,
  onRemember,
  onCancel,
  onCommit,
  onReprocess,
}: {
  preview: ImportPreview;
  eff: Effective;
  mode: 'preview' | 'stored' | null;
  status: ImportDetail['status'] | undefined;
  busy: Busy;
  saving: boolean;
  remember: boolean;
  onRemember: (v: boolean) => void;
  onCancel: () => void;
  onCommit: () => void;
  onReprocess: () => void;
}) {
  const s = p.stats;
  const imp = p.import;
  const importable = Math.max(0, s.rows - s.errors);
  const ready = !!eff.accountId && p.missing.length === 0 && importable > 0;
  // the file's facts, each a phrase of its own; the encoding's name is the same in every language
  const facts = [
    imp.encoding,
    delimiterLabel(imp.delimiter),
    s.headerAt ? t('header at row {n}', { n: s.headerAt }) : t('no header row'),
    tn(s.rows, '{n} row', '{n} rows'),
    ...(s.dropped ? [tn(s.dropped, '{n} summary row skipped', '{n} summary rows skipped')] : []),
    ...(s.errors ? [tn(s.errors, '{n} error', '{n} errors')] : []),
    ...(mode === 'preview' && eff.accountId
      ? [tn(s.newEstimate, '{n} new', '{n} new'), tn(s.duplicatesEstimate, '{n} duplicate', '{n} duplicates')]
      : []),
    ...(s.dateFrom && s.dateTo ? [`${fmtDay(s.dateFrom)} – ${fmtDay(s.dateTo)}`] : []),
  ];
  return (
    <div className="imp-f">
      <span className="hint">
        <span className="imp-req">
          {requiredChecks(eff.mapping, eff.options).map((c) => (
            <span key={c.label} className={c.ok ? 'ok' : c.required ? 'miss' : undefined}>
              {c.ok ? '✓' : '!'} {c.label}
            </span>
          ))}
        </span>
        <span>{facts.join(' · ')}</span>
      </span>
      <span className="spacer" />
      {mode === 'preview' && (
        <Checkbox checked={remember} onChange={onRemember} label={t('Remember this mapping for files like this')} />
      )}
      <Button variant="ghost" onClick={onCancel} disabled={busy !== null}>
        {status === 'previewed' ? t('Cancel') : t('Close')}
      </Button>
      {mode === 'preview' && (
        <Button
          variant="primary"
          onClick={onCommit}
          disabled={!ready || busy !== null || saving}
          title={ready ? undefined : notReady(p, eff.accountId)}
        >
          {busy === 'committing'
            ? t('Importing…')
            : tn(importable, 'Import {n} transaction', 'Import {n} transactions')}
        </Button>
      )}
      {mode === 'stored' && status === 'committed' && (
        <Button variant="primary" onClick={onReprocess} disabled={busy !== null || !ready}>
          {busy === 'reprocessing' ? t('Reprocessing…') : t('Reprocess')}
        </Button>
      )}
    </div>
  );
}
