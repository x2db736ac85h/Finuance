// A bubble that opens when the pointer rests on its button, and on a click or Enter (Phase 28's
// error bubble, shared since 30.20): it stays while the pointer moves from the button into it, and
// closes a moment after the pointer leaves both. Touch and pen open it by a tap only.

import { useEffect, useRef, useState, type PointerEvent } from 'react';

const OPEN_MS = 220;
const CLOSE_MS = 320;

export function useBubble(onOpenChange?: (open: boolean) => void) {
  const [anchor, setAnchorState] = useState<HTMLElement | null>(null);
  const button = useRef<HTMLElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const open = anchor !== null;
  const setAnchor = (el: HTMLElement | null) => {
    setAnchorState(el);
    onOpenChange?.(el !== null);
  };
  const stay = () => {
    window.clearTimeout(timer.current);
  };
  const later = (ms: number, show: boolean) => {
    stay();
    timer.current = window.setTimeout(() => {
      setAnchor(show ? button.current : null);
    }, ms);
  };
  useEffect(() => stay, []);
  const mouse = (e: PointerEvent) => e.pointerType === 'mouse';
  return {
    open,
    anchor,
    /** Opens it at once (a click, Enter), anchored at el. */
    show: (el: HTMLElement) => {
      stay();
      button.current = el;
      setAnchor(el);
    },
    close: () => {
      stay();
      setAnchor(null);
    },
    /** For the button. */
    trigger: {
      onPointerEnter: (e: PointerEvent<HTMLElement>) => {
        button.current = e.currentTarget;
        if (mouse(e) && !open) later(OPEN_MS, true);
      },
      onPointerLeave: (e: PointerEvent<HTMLElement>) => {
        if (mouse(e)) later(CLOSE_MS, false);
      },
    },
    /** For the bubble. */
    bubble: {
      onPointerEnter: stay,
      onPointerLeave: (e: PointerEvent<HTMLDivElement>) => {
        if (mouse(e)) later(CLOSE_MS, false);
      },
    },
  };
}
