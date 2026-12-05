// A failed check of the assistant's connection (Phase 28, 28.31): an Error button where the long
// line was. Resting the pointer on it, focusing it and pressing Enter, or clicking it opens a bubble
// with the whole message, which can be selected and copied; it is at most the panel's size and
// scrolls. Looks like the accounts menu on the logo.

import { useEffect, useRef, useState } from 'react';

import { t } from '../i18n/core';
import { Button } from '../ui/Button';
import { Popover } from '../ui/Popover';
import { toast } from '../ui/toastStore';

const OPEN_MS = 220;
const CLOSE_MS = 320;

export function ErrorBubble({ title, text }: { title: string; text: string }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const open = anchor !== null;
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
  // as wide as the assistant's panel at most (the Popover keeps it inside the window too)
  const panel = typeof document === 'undefined' ? null : document.getElementById('chat');
  const width = Math.max(260, (panel?.clientWidth ?? 380) - 16);
  return (
    <>
      <Button
        ref={button}
        size="sm"
        variant="danger"
        icon="x"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(e) => {
          stay();
          setAnchor(open ? null : e.currentTarget);
        }}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse' && !open) later(OPEN_MS, true);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') later(CLOSE_MS, false);
        }}
      >
        {t('Error')}
      </Button>
      <Popover
        open={open}
        anchor={anchor}
        onClose={() => {
          stay();
          setAnchor(null);
        }}
        label={title}
        width={width}
        className="bubble err-bubble"
        onPointerEnter={stay}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') later(CLOSE_MS, false);
        }}
      >
        <div className="pop-h">
          <b>{title}</b>
          <Button
            size="sm"
            onClick={() => {
              void navigator.clipboard.writeText(text).then(
                () => {
                  toast(t('Copied the error'));
                },
                () => {
                  toast(t("Couldn't copy: select the text instead"), { kind: 'error' });
                },
              );
            }}
          >
            {t('Copy')}
          </Button>
        </div>
        <pre className="err-text" tabIndex={0}>
          {text}
        </pre>
      </Popover>
    </>
  );
}
