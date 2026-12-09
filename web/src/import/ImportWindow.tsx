// The import window at /imports/:importId (PLAN §7.10, port of the legacy v7 import settings
// window): settings bar, raw lines with header picking, column meanings, the preview table and a
// footer with the required fields, the file facts and the commit buttons.
//
// - previewed: every change re-stages on the server; "Import N transactions" commits, and first
//   makes the new account when one was named (task 30.30): a window that is cancelled leaves none.
// - committed: the stored rows and settings; "Reprocess" applies changed settings.
// - failed: the error and "Try again" (commit again).

import { ApiError } from '../api/client';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';

import { invalidateData, useAccounts, useCreateAccount } from '../api/hooks/accounts';
import {
  commitImport,
  deleteImport,
  getImport,
  reprocessImport,
  type ImportChanges,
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
import { accountNeedReason, proposedAccountName, type AccountNeed } from './account';
import { effective, type Effective, type PreviewEditor } from './editor';
import { delimiterLabel, ImportBar, type AccountField } from './ImportBar';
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
  const accounts = useAccounts();
  const createAccount = useCreateAccount();
  // The account control. auto: the list, or the name of a new account when the person has no
  // account yet or the file names one that is not theirs; then what the person chose.
  const [picker, setPicker] = useState<'auto' | 'list' | 'new'>('auto');
  // the new account's name once it was typed; until then the proposed one
  const [typed, setTyped] = useState<string | null>(null);
  // The currency a new account was asked for from the line about rows left out. `restore`: the
  // import is read in it already (no account was chosen), and this was its currency setting before.
  const [asked, setAsked] = useState<{ currency: string; restore?: string } | null>(null);
  // the account this window made for the import: made once, whatever happens to the import after
  const [made, setMade] = useState<{ id: string; name: string } | null>(null);
  // the account the import had when a new one was asked for: "Pick existing" puts it back
  const [previous, setPrevious] = useState<string | null>(null);
  // the server's refusal of the new account, said under its name
  const [accountError, setAccountError] = useState<unknown>(null);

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

  // The account as the control shows it. An account made here that the import could not take yet
  // (the request failed) stays the chosen one: Import tries again with it.
  const noAccounts = accounts.data?.length === 0;
  const chosen = eff?.accountId ?? made?.id;
  const naming =
    live &&
    !!p &&
    (picker === 'new' ||
      asked !== null ||
      (picker === 'auto' && !chosen && (noAccounts || !!p.suggestedAccount.createName)));
  // A new account waits for Import. Its preview is the one of an import without an account (the
  // file's currency, no duplicates), so an account that was chosen is taken from the import first.
  const fieldMode: AccountField['mode'] = naming ? 'pending' : 'list';
  const proposed = !p
    ? ''
    : noAccounts
      ? proposedAccountName(p.suggestedAccount.createName, p.import.filename)
      : (p.suggestedAccount.createName ?? '');
  const name = typed ?? proposed;
  const need: AccountNeed | null = !live
    ? null
    : fieldMode === 'pending'
      ? name.trim()
        ? null
        : 'name'
      : chosen
        ? null
        : 'choose';

  /**
   * A new account is asked for: the import lets go of the account it had, which is remembered for
   * "Pick existing". With a currency ("Import into a new USD account") the import is read in it.
   */
  const startNew = (currency?: string) => {
    if (!eff) return;
    setAccountError(null);
    if (chosen) {
      setPrevious(chosen);
      // an account this window made is one of the existing ones from here on
      setMade(null);
    }
    if (currency) setAsked({ currency, restore: asked?.restore ?? eff.options.currencyFallback ?? '' });
    else setPicker('new');
    const ch: ImportChanges = {
      ...(eff.accountId ? { accountId: null } : {}),
      ...(currency ? { options: { currencyFallback: currency } } : {}),
    };
    if (ch.accountId === null || ch.options) editor?.change(ch);
  };

  const field: AccountField = {
    value: chosen,
    mode: fieldMode,
    name,
    currency: asked?.currency ?? null,
    need,
    note: fieldMode === 'pending' && !need ? t('This account is created when you import.') : '',
    error: fieldMode === 'pending' ? accountError : null,
    onName: (n) => {
      setTyped(n);
      setAccountError(null);
    },
    onNew: () => {
      startNew();
    },
    onExisting: () => {
      // the account the import had comes back, and the currency it was read in for the new
      // account goes with the new account
      const ch: ImportChanges = {
        ...(previous ? { accountId: previous } : {}),
        ...(asked?.restore !== undefined ? { options: { currencyFallback: asked.restore } } : {}),
      };
      if (ch.accountId || ch.options) editor?.change(ch);
      setPrevious(null);
      setAsked(null);
      setPicker('list');
      setAccountError(null);
    },
  };

  /**
   * Makes the named account and gives it to the import: the first half of Import for a new
   * account. The account is made in the currency the preview was read in, so the file reads the
   * same in it. False when something stopped it, which is then on the screen.
   */
  const attachNewAccount = async (ed: PreviewEditor): Promise<boolean> => {
    const before = ed.getState().preview;
    if (!before) return false;
    let account = made;
    if (!account) {
      try {
        const a = await createAccount.mutateAsync({ name: name.trim(), currency: before.currency });
        account = { id: a.id, name: a.name };
      } catch (e) {
        setAccountError(e);
        return false;
      }
      setMade(account);
      setPrevious(null);
      setAsked(null);
      setPicker('list');
      setTyped(null);
    }
    ed.change({ accountId: account.id });
    await ed.flush();
    const after = ed.getState();
    if (after.problem || !after.preview) return false;
    if (after.preview.currency !== before.currency || importableRows(after.preview) !== importableRows(before)) {
      setFailure(t('The file reads differently in the new account. Check the preview, then import again.'));
      return false;
    }
    return true;
  };

  const commit = async () => {
    if (!editor) return;
    setFailure('');
    setAccountError(null);
    setBusy('committing');
    try {
      // a new account is named, but the import still has the old one (letting go of it failed):
      // that comes first again
      if (fieldMode === 'pending' && effective(editor.getState())?.accountId) {
        editor.change({ accountId: null, ...(asked ? { options: { currencyFallback: asked.currency } } : {}) });
      }
      await editor.flush();
      // an account made by a try that got no further: giving it to the import again is the next
      // change, and the refusal still on the screen is that try's
      const again = made !== null && !effective(editor.getState())?.accountId;
      if (editor.getState().problem && !again) {
        setBusy(null);
        return;
      }
      // a new account comes first: the one named, or the one made already
      if (again || (fieldMode === 'pending' && !effective(editor.getState())?.accountId)) {
        if (!(await attachNewAccount(editor))) {
          setBusy(null);
          return;
        }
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
    leave(eff?.accountId ?? previous ?? undefined);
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
            account={field}
            onChange={(ch) => {
              // another currency chosen by hand: the new account is no longer the one asked for
              const set = ch.options?.currencyFallback;
              if (asked && set !== undefined && set !== asked.currency) {
                setAsked(null);
                setPicker('new');
              }
              if (ch.accountId) setPrevious(null);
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
            {made && (failed || refused) && (
              <div className="conn-err">
                {t('The account “{name}” was created and stays selected: importing again does not create another.', {
                  name: made.name,
                })}
              </div>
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
                  {other && other !== asked?.currency && (
                    <>
                      {' '}
                      <Button
                        size="sm"
                        onClick={() => {
                          startNew(other);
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
            need={need}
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

/** The rows an import would bring in: the ones read without an error. */
export function importableRows(p: ImportPreview): number {
  return Math.max(0, p.stats.rows - p.stats.errors);
}

/**
 * Why "Import" can't be pressed, for an import that is not ready: the text beside the button.
 * `need` is what the import still needs of its account (null: nothing).
 */
export function notReady(p: ImportPreview, need: AccountNeed | null): string {
  if (need) return accountNeedReason(need);
  if (p.missing.length > 0) return t('Map the date and amount columns first');
  if (p.stats.rows === 0 && p.stats.otherCurrencies?.length)
    return t('No row of this file is in {currency}, the currency of this import', { currency: p.currency });
  return t('No row of this file can be imported');
}

const WHY = 'imp-why';

function Footer({
  preview: p,
  eff,
  need,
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
  /** What the import still needs of its account. */
  need: AccountNeed | null;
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
  const importable = importableRows(p);
  const ready = !need && p.missing.length === 0 && importable > 0;
  // why the button is off, as text beside it: a tooltip is no place for a reason (PLAN §7.1)
  const acts = mode === 'preview' || (mode === 'stored' && status === 'committed');
  const why = acts && !ready && busy === null ? notReady(p, need) : '';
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
    <div className={why ? 'imp-f why' : 'imp-f'}>
      <span className="hint">
        <span className="imp-req">
          {requiredChecks(eff.mapping, eff.options, !need).map((c) => (
            <span key={c.label} className={c.ok ? 'ok' : c.required ? 'miss' : undefined}>
              {c.ok ? '✓' : '!'} {c.label}
            </span>
          ))}
        </span>
        <span>{facts.join(' · ')}</span>
      </span>
      {mode === 'preview' && (
        <Checkbox checked={remember} onChange={onRemember} label={t('Remember this mapping for files like this')} />
      )}
      <span id={WHY} className="imp-why">
        {why}
      </span>
      <Button variant="ghost" onClick={onCancel} disabled={busy !== null}>
        {status === 'previewed' ? t('Cancel') : t('Close')}
      </Button>
      {mode === 'preview' && (
        <Button
          variant="primary"
          onClick={onCommit}
          disabled={!ready || busy !== null || saving}
          aria-describedby={why ? WHY : undefined}
        >
          {busy === 'committing'
            ? t('Importing…')
            : tn(importable, 'Import {n} transaction', 'Import {n} transactions')}
        </Button>
      )}
      {mode === 'stored' && status === 'committed' && (
        <Button
          variant="primary"
          onClick={onReprocess}
          disabled={busy !== null || !ready}
          aria-describedby={why ? WHY : undefined}
        >
          {busy === 'reprocessing' ? t('Reprocessing…') : t('Reprocess')}
        </Button>
      )}
    </div>
  );
}
