// The accounts, on the logo (Phase 28, 28.22; the maintainer, 2026-11-29): the left pane is gone,
// and the logo with the app's name is the button that lists the accounts. It opens when the pointer
// rests on it, on a click, and on Enter or Space; the menu is a bubble with an arrow to its button.
//
// Since Phase 30 (ADR 0054) no total crosses currencies: with accounts in more than one currency
// the menu has an "All accounts" line per currency, the main one first, each account names its
// currency, and a short note says why.

import { useEffect, useRef, useState } from 'react';
import { useMatch, useNavigate } from 'react-router';

import type { Account } from '../api/hooks/accounts';
import { useMainCurrency } from '../api/hooks/currency';
import { useCashDialogs } from '../cash/store';
import { t, tx } from '../i18n/core';
import { fmtInt } from '../lib/format';
import { txPath } from '../lib/paths';
import { allViewId, viewCurrencies } from '../lib/views';
import { allAccountsLabel } from './Views';
import { Icon } from '../ui/Icon';
import { Logo } from '../ui/Logo';
import { Menu, MenuItem } from '../ui/Menu';
import { PRODUCT } from '../lib/product';

/** How long the pointer rests on the logo before the menu opens, and how long it may be away. */
const OPEN_MS = 220;
const CLOSE_MS = 320;

type Props = { accounts: readonly Account[]; total: number };

/** The note under the accounts, which each "All accounts" line is described by. */
const NOTE_ID = 'accounts-currencies-note';

export function AccountsMenu({ accounts, total }: Props) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const navigate = useNavigate();
  const open = anchor !== null;
  const main = useMainCurrency();
  const currencies = viewCurrencies(accounts, main);
  const several = currencies.length > 1;

  const later = (ms: number, show: boolean) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setAnchor(show ? button.current : null);
    }, ms);
  };
  const stay = () => {
    window.clearTimeout(timer.current);
  };
  useEffect(() => stay, []);

  const close = () => {
    stay();
    setAnchor(null);
  };
  const go = (to: string) => {
    close();
    void navigate(to);
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className={open ? 'brand brand-b on' : 'brand brand-b'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('Accounts')}
        title={open ? undefined : t('Accounts')}
        onClick={(e) => {
          stay();
          setAnchor(open ? null : e.currentTarget);
        }}
        // a mouse resting on it opens the menu; touch and pen use the click
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse' && !open) later(OPEN_MS, true);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') later(CLOSE_MS, false);
        }}
      >
        <Logo />
        <span className="name">{PRODUCT}</span>
        <Icon name="chev" />
      </button>
      <Menu
        open={open}
        anchor={anchor}
        onClose={close}
        label={t('Accounts')}
        width={280}
        className="bubble"
        onPointerEnter={stay}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') later(CLOSE_MS, false);
        }}
      >
        {accounts.length > 0 ? (
          <>
            {several ? (
              currencies.map((c) => (
                <AllItem
                  key={c}
                  viewId={allViewId(c, currencies)}
                  label={allAccountsLabel(c, currencies)}
                  rows={accounts.reduce((n, a) => (a.currency === c ? n + a.txCount : n), 0)}
                  describedBy={NOTE_ID}
                  onGo={go}
                />
              ))
            ) : (
              <AllItem viewId="all" label={allAccountsLabel(currencies[0], currencies)} rows={total} onGo={go} />
            )}
            <div className="pop-sep" />
            {accounts.map((a) => (
              <AccountItem key={a.id} account={a} onGo={go} />
            ))}
            {several && (
              // a menu holds items only (no "note" role inside it): the lines above point here
              <div
                id={NOTE_ID}
                className="acc-note"
                title={t('A total never adds two currencies: each currency has its own “All accounts”.')}
              >
                {t('Currencies stay separate')}
              </div>
            )}
          </>
        ) : (
          <div className="fi-empty">{t('No accounts yet')}</div>
        )}
        <div className="pop-sep" />
        <MenuItem
          icon="plus"
          onSelect={() => {
            close();
            useCashDialogs.getState().openNewAccount();
          }}
        >
          {t('New cash account')}
        </MenuItem>
        <MenuItem
          icon="upload"
          onSelect={() => {
            go('/settings/data');
          }}
        >
          {t('Import files…')}
        </MenuItem>
      </Menu>
    </>
  );
}

/** "All accounts" of one currency: its own view, with the rows of that currency's accounts. */
function AllItem({
  viewId,
  label,
  rows,
  describedBy,
  onGo,
}: {
  viewId: string;
  label: string;
  rows: number;
  describedBy?: string;
  onGo: (to: string) => void;
}) {
  const on = useMatch(txPath(viewId)) !== null;
  return (
    <MenuItem
      icon="layers"
      on={on}
      hint={fmtInt(rows)}
      {...(describedBy ? { describedBy } : {})}
      onSelect={() => {
        onGo(txPath(viewId));
      }}
    >
      {label}
    </MenuItem>
  );
}

function AccountItem({ account: a, onGo }: { account: Account; onGo: (to: string) => void }) {
  const on = useMatch(txPath(a.id)) !== null;
  const tag = a.kind === 'cash' ? tx("an account's kind", 'cash') : a.isDemo ? tx("an account's kind", 'demo') : '';
  return (
    <MenuItem
      icon="folder"
      on={on}
      hint={
        <>
          {tag && <span className="tag">{tag}</span>} <span className="cur">{a.currency}</span> {fmtInt(a.txCount)}
        </>
      }
      onSelect={() => {
        onGo(txPath(a.id));
      }}
    >
      {a.name}
    </MenuItem>
  );
}
