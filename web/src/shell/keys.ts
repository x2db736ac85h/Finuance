// The global keyboard manager (PLAN §7.11, legacy document keydown handler). Open modals handle
// their own keys; an open popover takes Esc and blocks the plain-key shortcuts; plain keys never
// fire while typing in a form control.

import { useEffect, useEffectEvent } from 'react';

import { isMod, isTyping } from '../lib/keyboard';
import { useLayers } from '../ui/layers';

export type KeyActions = {
  /** ⌘/Ctrl F and `/`. Returns false when there is nothing to search yet. */
  focusSearch: () => boolean;
  openFiles: () => void;
  toggleAssistant: () => void;
  openShortcuts: () => void;
  /** ↑/↓, j/k, PgUp/PgDn: move the table selection; false when there is no table. */
  move: (m: number | 'pageDown' | 'pageUp') => boolean;
  /** Shift+↑/↓ (Shift+j/k): grow or shrink a range of selected rows. */
  extend: (d: number) => boolean;
  /** `N` in a cash account's table: add a transaction by hand; false elsewhere. */
  addTransaction: () => boolean;
  /** `T`: the transactions; `O`: the overview. False when that page doesn't exist. */
  goTo: (mode: 'table' | 'ov') => boolean;
  /** `S`: the Shared tab (back to the list from there); false when shared groups are off. */
  toggleShared: () => boolean;
  /** `C`: Settings (back to the page before from there). */
  toggleSettings: () => boolean;
  /** Esc after popovers and search: clear the selection; false when there was none. */
  escape: () => boolean;
};

export function handleKey(e: KeyboardEvent, a: KeyActions, layers: { modal: number; pop: number }): void {
  if (layers.modal > 0) return;
  const k = e.key.toLowerCase();
  if (isMod(e) && !e.altKey) {
    if (k === 'f') {
      if (a.focusSearch()) e.preventDefault();
    } else if (k === 'o') {
      e.preventDefault();
      a.openFiles();
    } else if (k === 'j') {
      e.preventDefault();
      a.toggleAssistant();
    }
    return;
  }
  // Esc: modals and popovers close themselves, the search box clears itself (SearchBox); then the
  // selection is cleared (legacy order).
  if (e.key === 'Escape') {
    if (layers.pop === 0 && !isTyping(document.activeElement) && a.escape()) e.preventDefault();
    return;
  }
  if (layers.pop > 0 || isTyping(document.activeElement) || e.altKey) return;
  if (e.key === '?') {
    e.preventDefault();
    a.openShortcuts();
  } else if (e.key === '/') {
    if (a.focusSearch()) e.preventDefault();
  } else if (k === 'n' && !e.shiftKey) {
    if (a.addTransaction()) e.preventDefault();
  } else if ((k === 't' || k === 'o') && !e.shiftKey) {
    if (a.goTo(k === 't' ? 'table' : 'ov')) e.preventDefault();
  } else if (k === 's' && !e.shiftKey) {
    if (a.toggleShared()) e.preventDefault();
  } else if (k === 'c' && !e.shiftKey) {
    if (a.toggleSettings()) e.preventDefault();
  } else if (e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || k === 'j' || k === 'k')) {
    if (a.extend(e.key === 'ArrowDown' || k === 'j' ? 1 : -1)) e.preventDefault();
  } else if (e.key === 'ArrowDown' || k === 'j') {
    if (a.move(1)) e.preventDefault();
  } else if (e.key === 'ArrowUp' || k === 'k') {
    if (a.move(-1)) e.preventDefault();
  } else if (e.key === 'PageDown') {
    if (a.move('pageDown')) e.preventDefault();
  } else if (e.key === 'PageUp') {
    if (a.move('pageUp')) e.preventDefault();
  }
}

export function useGlobalKeys(actions: KeyActions): void {
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    handleKey(e, actions, useLayers.getState());
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      onKey(e);
    };
    document.addEventListener('keydown', listener);
    return () => {
      document.removeEventListener('keydown', listener);
    };
  }, []);
}
