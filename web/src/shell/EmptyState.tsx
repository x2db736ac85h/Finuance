// The legacy empty state (`.empty #bigDrop`): the big drop zone with Browse and Load demo data,
// three sample statements to download (task 30.12; the files are web/public/samples/, made by
// `make samples`) and three tips. Clicking the zone opens the file picker, as in the legacy app.

import { Fragment } from 'react';
import { useNavigate } from 'react-router';

import { useLoadDemo } from '../api/hooks/accounts';
import { msg, t, tm, tn, tx } from '../i18n/core';
import { errorMessage } from '../lib/errors';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { modKey } from '../ui/Kbd';
import { toast } from '../ui/toastStore';
import { useCashDialogs } from '../cash/store';
import { openFilePicker } from './files';
import { txPath } from '../lib/paths';

/** Three of the sample statements in samples/ (task 30.12): the file, its bank's country and currency. */
const SAMPLES = [
  { file: 'germany-lindenbank.csv', country: msg('Germany'), currency: 'EUR' },
  { file: 'united-kingdom-hollyhock-bank.csv', country: msg('United Kingdom'), currency: 'GBP' },
  { file: 'united-states-cedar-ridge-credit-union.csv', country: msg('United States'), currency: 'USD' },
];

export function EmptyState() {
  const demo = useLoadDemo();
  const navigate = useNavigate();
  const loadDemo = () => {
    demo.mutate(undefined, {
      onSuccess: (d) => {
        toast(tn(d.transactions, 'Loaded demo data: {n} transaction', 'Loaded demo data: {n} transactions'));
        void navigate(txPath(d.accountId));
      },
      onError: (e) => {
        toast(errorMessage(e), { kind: 'error' });
      },
    });
  };
  return (
    <div className="empty" data-drop="files">
      {/* The whole zone opens the picker; the buttons inside are the keyboard route. */}
      <div
        className="dz"
        onClick={(e) => {
          if (!(e.target as Element).closest('button, a, .tips')) openFilePicker();
        }}
      >
        <div className="dz-ico">
          <Icon name="upload" />
        </div>
        <h2>{t('Drop CSV files here')}</h2>
        <p>{t('or browse your disk — multiple files supported, merged automatically when columns match')}</p>
        <div className="dz-actions">
          <Button variant="primary" icon="folder" onClick={openFilePicker}>
            {t('Browse files')}
          </Button>
          <Button
            onClick={loadDemo}
            disabled={demo.isPending}
            title={t(
              'Creates a demo account with 14 months of fictional transactions, and a travel card in another currency',
            )}
          >
            {demo.isPending ? t('Loading demo data…') : t('Load demo data')}
          </Button>
          <Button
            icon="plus"
            onClick={() => {
              useCashDialogs.getState().openNewAccount();
            }}
            title={t('A wallet for cash: you add its expenses by hand')}
          >
            {t('New cash account')}
          </Button>
        </div>
        <p className="dz-samples">
          {t('No statement at hand? Try a sample:')}{' '}
          {SAMPLES.map((x, i) => (
            <Fragment key={x.file}>
              {i > 0 && ', '}
              <a href={`/samples/${x.file}`} download>
                {tm(x.country)} · {x.currency}
              </a>
            </Fragment>
          ))}
        </p>
        <div className="tips">
          <div className="tip">
            <b>{t('Search')}</b>
            {t('Every column, accent-insensitive.')} <kbd>{modKey('F')}</kbd>
          </div>
          <div className="tip">
            <b>{t('Sort & filter')}</b>
            {t('Click a header to sort, use its funnel to filter.')}
          </div>
          <div className="tip">
            <b>{t('Conditions')}</b>
            <code>&gt;100</code> <code>{tx('a search that leaves out the rows with a word', '!coffee')}</code>{' '}
            <code>2025-01..2025-03</code>
          </div>
        </div>
      </div>
    </div>
  );
}
