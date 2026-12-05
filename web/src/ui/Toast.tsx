import { useEffect, useRef, useState } from 'react';

import { ErrorInfo, useErrorDetailsOn } from './ErrorInfo';
import { useToasts, type ToastItem } from './toastStore';
import { Icon } from './Icon';

/** Fade-out time of `.toast` (legacy transition 0.18 s). */
const FADE_MS = 180;
/** How long a toast stays once another one is waiting. */
const SHORT_MS = 1200;
/** How long a toast stays after the pointer or the focus left it (30.20). */
const LEAVE_MS = 1500;

/** Renders the head of the toast queue as the legacy `.toast`. Mount once. */
export function Toaster() {
  const head = useToasts((s) => s.queue[0]);
  const waiting = useToasts((s) => s.queue.length > 1);
  const shift = useToasts((s) => s.shift);
  const detailsOn = useErrorDetailsOn();
  const [shown, setShown] = useState(false);
  // A toast someone is reading holds still: the pointer or the focus is on it, or its error's
  // details are open (30.20). Once they leave, it goes a moment later.
  // Focus and open details are kept as the toast they belong to: a toast that leaves with them
  // (its (i) focused, its bubble open) takes them along, and no blur says so.
  const [hover, setHover] = useState(false);
  const [focusOf, setFocusOf] = useState<number | null>(null);
  const [detailsOf, setDetailsOf] = useState<number | null>(null);
  // only a toast with something to click takes the pointer (.act, .det); a plain one never holds
  const interactive = head !== undefined && (head.actions.length > 0 || (head.details !== undefined && detailsOn));
  const hold = interactive && (hover || focusOf === head.id || detailsOf === head.id);
  const held = useRef<ToastItem | undefined>(undefined);

  useEffect(() => {
    if (!head) return;
    const t0 = setTimeout(() => {
      setShown(true);
    }, 0);
    if (hold) {
      held.current = head;
      return () => {
        clearTimeout(t0);
      };
    }
    // Another toast is waiting: this one gets a short moment (actions stay clickable), as the
    // legacy toast was replaced at once by a newer message.
    const base = waiting ? Math.min(head.ms, SHORT_MS) : head.ms;
    const ms = held.current === head ? Math.min(base, LEAVE_MS) : base;
    const t1 = setTimeout(() => {
      setShown(false);
    }, ms);
    const t2 = setTimeout(shift, ms + FADE_MS);
    return () => {
      clearTimeout(t0);
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [head, shift, waiting, hold]);

  return (
    <div
      className={[
        'toast',
        head?.kind === 'error' && 'err',
        head?.actions.length && 'act',
        head?.details && detailsOn && 'det',
        head && shown && 'on',
      ]
        .filter(Boolean)
        .join(' ')}
      role={head?.kind === 'error' ? 'alert' : 'status'}
      aria-live={head?.kind === 'error' ? 'assertive' : 'polite'}
      onPointerEnter={() => {
        setHover(true);
      }}
      onPointerLeave={() => {
        setHover(false);
      }}
      onFocus={() => {
        setFocusOf(head?.id ?? null);
      }}
      onBlur={() => {
        setFocusOf(null);
      }}
    >
      {head?.icon && <Icon name={head.icon} />}
      {head?.msg.split('\n')[0]}
      {/* a second line is the server's own words under a translated sentence (lib/errors.ts) */}
      {head?.msg.includes('\n') && <span className="toast-sub">{head.msg.slice(head.msg.indexOf('\n') + 1)}</span>}
      {head?.details && (
        <ErrorInfo
          key={head.id}
          details={head.details}
          onOpenChange={(open) => {
            setDetailsOf(open ? head.id : null);
          }}
        />
      )}
      {head?.actions.map((a) => (
        <button
          key={a.label}
          type="button"
          className="link"
          onClick={() => {
            a.run();
            setShown(false);
            setTimeout(shift, FADE_MS);
          }}
        >
          {a.label}
        </button>
      ))}
    </div>
  );
}
