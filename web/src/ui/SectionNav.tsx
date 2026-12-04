// The section list of Settings and Administration (Phase 28, 28.21). The button beside its heading
// folds it to icons and opens it again; the choice is the person's and is kept. Where the page has
// little room (the assistant open beside it, a narrow window) the list is icons by itself, and the
// button opens it over the page until a section is chosen.

import { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router';

import { useUi } from '../stores/uiStore';
import { Icon } from './Icon';
import { IconButton } from './IconButton';
import type { IconName } from './icons';
import { msg, t, tm } from '../i18n/core';

export type NavItem = { to: string; icon: IconName; label: string };

/**
 * The longest section name of Settings and Administration (28.37): both side lists are as wide as
 * this name needs in the font in use, so they have one width wherever they are drawn.
 */
export const NAV_WIDEST = msg('Defaults and features');

/** Below this width (in rem) of the page's own area the list folds by itself. */
export const NAV_NARROW_REM = 46;

export function SectionNav({ label, items }: { label: string; items: readonly NavItem[] }) {
  const folded = useUi((s) => s.navFolded);
  const toggleFolded = useUi((s) => s.toggleNavFolded);
  const nav = useRef<HTMLElement>(null);
  const [narrow, setNarrow] = useState(false);
  // opened over a narrow page: only on the address it was opened on, so choosing a section closes it
  const [overAt, setOverAt] = useState<string | null>(null);
  const { pathname } = useLocation();
  const over = narrow && overAt === pathname;

  useEffect(() => {
    const page = nav.current?.parentElement;
    if (!page || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      // a page that is not laid out (width 0) says nothing about its room
      setNarrow(page.clientWidth > 0 && page.clientWidth < NAV_NARROW_REM * rem);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(page);
    return () => {
      ro.disconnect();
    };
  }, []);
  const icons = narrow ? !over : folded;
  const cls = ['set-nav', icons && 'icons', over && 'over'].filter(Boolean).join(' ');
  return (
    <nav ref={nav} className={cls} aria-label={label}>
      {/* the button first, so that it stays where it is when the list folds (Phase 28, 28.27) */}
      <div className="sec-h">
        <IconButton
          icon="sidebar"
          title={icons ? t('Show the section names') : t('Show icons only')}
          aria-expanded={!icons}
          onClick={() => {
            if (narrow) setOverAt(over ? null : pathname);
            else toggleFolded();
          }}
        />
        <span className="nav-t">{label}</span>
      </div>
      {/* sets the list's width: an item with the longest name, never seen or read out */}
      <span className="mi nav-sizer" aria-hidden="true">
        <Icon name="cog" />
        <span className="nav-l">{tm(NAV_WIDEST)}</span>
      </span>
      {items.map((i) => (
        <NavLink
          key={i.to}
          to={i.to}
          className={({ isActive }) => (isActive ? 'mi on' : 'mi')}
          aria-label={i.label}
          title={icons ? i.label : undefined}
        >
          <Icon name={i.icon} />
          <span className="nav-l">{i.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
