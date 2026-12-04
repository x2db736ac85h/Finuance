// Settings → Data → Import (Phase 28, 28.23; the maintainer, 2026-11-29): what the left pane held.
// The drop zone with Browse, the fast path for known layouts, and every imported file by account,
// each with its menu (download the original, re-map, delete). A new account still starts on the big
// drop zone, and files dropped on the transactions list are imported as before.

import { useAccounts } from '../api/hooks/accounts';
import { useImports, type ImportSummary } from '../api/hooks/imports';
import { t, tn, tx } from '../i18n/core';
import { T } from '../i18n/T';
import { openFilePicker } from '../shell/files';
import { useUi } from '../stores/uiStore';
import { Icon } from '../ui/Icon';
import { Switch } from '../ui/Controls';
import { modKey } from '../ui/Kbd';
import { ImportHistory } from './ImportHistory';

export function ImportSettings() {
  const fastPath = useUi((s) => s.importFastPath);
  const accounts = useAccounts().data ?? [];
  const imports = useImports();
  const byAccount = new Map<string, ImportSummary[]>();
  const pending: ImportSummary[] = [];
  for (const i of imports.data ?? []) {
    if (!i.accountId) pending.push(i);
    else byAccount.set(i.accountId, [...(byAccount.get(i.accountId) ?? []), i]);
  }
  const banks = accounts.filter((a) => a.kind !== 'cash');
  return (
    <>
      <div className="set-card" id="import">
        <div className="lbl">{tx('noun', 'Import')}</div>
        <button type="button" className="mini-drop" data-drop="files" onClick={openFilePicker}>
          <Icon name="upload" />
          <span>
            <T text="Drop CSV files or <a>browse</a>" a={<span className="accent-t" />} />
          </span>
        </button>
        <p className="hint">
          {t('Files can also be dropped on the transactions list, or opened with {key} from anywhere.', {
            key: modKey('O'),
          })}
        </p>
        <Switch
          label={t('Import known layouts without review')}
          hint={t('Files laid out like one you imported before go straight in; the toast offers Review and Undo.')}
          checked={fastPath}
          onChange={(on) => {
            useUi.getState().setImportFastPath(on);
          }}
        />
      </div>
      <div className="set-card" id="imported">
        <div className="lbl">{t('Imported files')}</div>
        {imports.isSuccess && banks.length === 0 && pending.length === 0 && (
          <p className="hint">{t('Nothing imported yet')}</p>
        )}
        {banks.map((a) => (
          <section key={a.id} className="imp-acc" aria-label={t('Imports of {account}', { account: a.name })}>
            <h3>
              {a.name} <span className="hint">{tn(a.txCount, '{n} transaction', '{n} transactions')}</span>
            </h3>
            <ImportHistory imports={byAccount.get(a.id) ?? []} />
          </section>
        ))}
        {pending.length > 0 && (
          <section className="imp-acc" aria-label={t('Not imported yet')}>
            <h3>{t('Not imported yet')}</h3>
            <ImportHistory imports={pending} />
          </section>
        )}
      </div>
    </>
  );
}
