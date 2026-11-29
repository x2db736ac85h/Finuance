// The accounts, on the logo (Phase 28, 28.22; the maintainer, 2026-11-29): the left pane is gone,
// and the logo with the app's name is the button that lists the accounts. It opens when the pointer
// rests on it, on a click, and on Enter or Space; the menu is a bubble with an arrow to its button.

import { useEffect, useRef, useState } from 'react';
import { useMatch, useNavigate } from 'react-router';

import type { Account } from '../api/hooks/accounts';
import { useCashDialogs } from '../cash/store';
import { fmtInt } from '../lib/format';
import { txPath } from '../lib/paths';
import { Icon } from '../ui/Icon';
import { Logo } from '../ui/Logo';
import { Menu, MenuItem } from '../ui/Menu';

/** How long the pointer rests on the logo before the menu opens, and how long it may be away. */
const OPEN_MS = 220;
const CLOSE_MS = 320;

type Props = { accounts: readonly Account[]; total: number };

export function AccountsMenu({ accounts, total }: Props) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const navigate = useNavigate();
  const all = useMatch(txPath()) !== null;
  const open = anchor !== null;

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
        aria-label="Accounts"
        title={open ? undefined : 'Accounts'}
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
        <span className="name">Finuance</span>
        <Icon name="chev" />
      </button>
      <Menu
        open={open}
        anchor={anchor}
        onClose={close}
        label="Accounts"
        width={280}
        className="bubble"
        onPointerEnter={stay}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') later(CLOSE_MS, false);
        }}
      >
        {accounts.length > 0 ? (
          <>
            <MenuItem
              icon="layers"
              on={all}
              hint={fmtInt(total)}
              onSelect={() => {
                go(txPath());
              }}
            >
              All accounts
            </MenuItem>
            <div className="pop-sep" />
            {accounts.map((a) => (
              <AccountItem key={a.id} account={a} onGo={go} />
            ))}
          </>
        ) : (
          <div className="fi-empty">No accounts yet</div>
        )}
        <div className="pop-sep" />
        <MenuItem
          icon="plus"
          onSelect={() => {
            close();
            useCashDialogs.getState().openNewAccount();
          }}
        >
          New cash account
        </MenuItem>
        <MenuItem
          icon="upload"
          onSelect={() => {
            go('/settings/data');
          }}
        >
          Import files…
        </MenuItem>
      </Menu>
    </>
  );
}

function AccountItem({ account: a, onGo }: { account: Account; onGo: (to: string) => void }) {
  const on = useMatch(txPath(a.id)) !== null;
  const tag = a.kind === 'cash' ? 'cash' : a.isDemo ? 'demo' : '';
  return (
    <MenuItem
      icon="folder"
      on={on}
      hint={
        <>
          {tag && <span className="tag">{tag}</span>} {fmtInt(a.txCount)}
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
