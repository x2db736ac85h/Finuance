import type { ButtonHTMLAttributes, ReactNode } from 'react';

import { Icon } from './Icon';
import type { IconName } from './icons';

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> & {
  variant?: 'primary' | 'ghost' | 'danger' | 'outline';
  size?: 'sm';
  icon?: IconName;
  className?: string;
  children?: ReactNode;
};

/** A label that is only words (and numbers): it may be cut with "…" when its place is too narrow (Phase 28). */
function isText(c: ReactNode): boolean {
  if (typeof c === 'string' || typeof c === 'number') return true;
  return Array.isArray(c) && c.length > 0 && c.every((x) => typeof x === 'string' || typeof x === 'number');
}

/**
 * The legacy `.btn` (optionally `.primary`, `.ghost`, `.danger`, `.sm`), with a leading icon. `outline` (Phase 26)
 * is a quiet button with the accent as its border, for a way out of a small surface.
 */
export function Button({ variant, size, icon, className, children, type = 'button', ...rest }: Props) {
  const cls = ['btn', variant, size, className].filter(Boolean).join(' ');
  return (
    <button type={type} className={cls} {...rest}>
      {icon && <Icon name={icon} />}
      {isText(children) ? <span className="btn-t">{children}</span> : children}
    </button>
  );
}
