// The legacy `#pop` popover (PLAN §7.6) on Floating UI: anchored below its button, flips and shifts
// to stay on screen, re-anchors on scroll and resize, and closes on outside click or Esc with focus
// back on the anchor. Widths are logical pixels, scaled with the interface size.

import {
  autoUpdate,
  flip,
  FloatingFocusManager,
  FloatingPortal,
  offset,
  shift,
  size,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
} from '@floating-ui/react';
import {
  useCallback,
  useContext,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';

import { uiScale } from '../styles/scale';
import { useLayer } from './layers';
import { PortalRoot } from './portal';

type Props = {
  open: boolean;
  onClose: () => void;
  anchor: Element | null;
  /** aria-label of the popover. */
  label: string;
  /** Logical width in px (legacy openPop width). */
  width?: number;
  role?: 'dialog' | 'menu';
  className?: string;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  /** For a popover that also opens on hover: the pointer is over it, or left it. */
  onPointerEnter?: (e: PointerEvent<HTMLDivElement>) => void;
  onPointerLeave?: (e: PointerEvent<HTMLDivElement>) => void;
  children: ReactNode;
};

export function Popover({
  open,
  onClose,
  anchor,
  label,
  width = 300,
  role = 'dialog',
  className,
  onKeyDown,
  onPointerEnter,
  onPointerLeave,
  children,
}: Props) {
  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: (o) => {
      if (!o) onClose();
    },
    elements: { reference: anchor },
    placement: 'bottom-start',
    strategy: 'fixed',
    middleware: [
      offset(6),
      flip({ padding: 8 }),
      shift({ padding: 8 }),
      size({
        padding: 8,
        apply({ availableHeight, elements }) {
          elements.floating.style.maxHeight = `min(37.5rem, 84vh, ${Math.max(120, availableHeight)}px)`;
        },
      }),
    ],
    whileElementsMounted: autoUpdate,
  });
  const { getFloatingProps } = useInteractions([useDismiss(context), useRole(context, { role })]);
  const setFloating = useCallback(
    (el: HTMLElement | null) => {
      refs.setFloating(el);
    },
    [refs],
  );
  useLayer('pop', open);
  const root = useContext(PortalRoot);
  if (!open) return null;
  const w = Math.min(width * uiScale(), window.innerWidth - 16);
  return (
    // preserveTabOrder off: its focus guards would be inserted next to the anchor (inside a table row
    // they become cells); the focus manager returns focus to the anchor anyway.
    <FloatingPortal preserveTabOrder={false} {...(root ? { root } : {})}>
      <FloatingFocusManager context={context} modal={false} initialFocus={role === 'menu' ? 0 : -1}>
        <div
          ref={setFloating}
          className={className ? `pop ${className}` : 'pop'}
          style={{ ...floatingStyles, width: w }}
          aria-label={label}
          {...getFloatingProps({ onKeyDown, onPointerEnter, onPointerLeave })}
        >
          {children}
        </div>
      </FloatingFocusManager>
    </FloatingPortal>
  );
}

/** Open/close state for a popover anchored at the button that opened it. */
export function usePopover() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const toggle = useCallback((e: MouseEvent<HTMLElement>) => {
    const el = e.currentTarget;
    setAnchor((a) => (a ? null : el));
  }, []);
  const close = useCallback(() => {
    setAnchor(null);
  }, []);
  return { open: anchor !== null, anchor, toggle, close };
}
