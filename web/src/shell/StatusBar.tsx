// The legacy `footer.statusbar`. The table mode fills it with its own parts (table/TableStatus);
// otherwise it shows the ready message or the size of the current view.

import type { ReactNode } from 'react';

import { t, tn } from '../i18n/core';
import { Counted } from '../i18n/T';
import { Icon } from '../ui/Icon';

type Props = { hasData: boolean; rows: number; accounts: number; children?: ReactNode };

export function StatusBar({ hasData, rows, accounts, children }: Props) {
  return (
    <footer className="statusbar">
      {children ?? (
        <>
          <div id="stL">
            {hasData ? (
              <>
                <span className="st">
                  <Icon name="table" />
                  <Counted n={rows} text={tn(rows, '{n} transaction', '{n} transactions')} />
                </span>
                <span className="st">{tn(accounts, '{n} account', '{n} accounts')}</span>
              </>
            ) : (
              <span className="st">
                <Icon name="table" />
                {t('Ready — drop CSV files anywhere to begin')}
              </span>
            )}
          </div>
          <div id="stR" />
        </>
      )}
    </footer>
  );
}
