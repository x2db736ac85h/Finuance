// A failed check of the assistant's connection (Phase 28, 28.31): an Error button where the long
// line was. Resting the pointer on it, focusing it and pressing Enter, or clicking it opens a bubble
// with the whole message, which can be selected and copied; it is at most the panel's size and
// scrolls. Looks like the accounts menu on the logo.

import { t } from '../i18n/core';
import { copyText } from '../lib/clipboard';
import { useBubble } from '../ui/bubble';
import { Button } from '../ui/Button';
import { Popover } from '../ui/Popover';
import { toast } from '../ui/toastStore';

export function ErrorBubble({ title, text }: { title: string; text: string }) {
  const b = useBubble();
  // as wide as the assistant's panel at most (the Popover keeps it inside the window too)
  const panel = typeof document === 'undefined' ? null : document.getElementById('chat');
  const width = Math.max(260, (panel?.clientWidth ?? 380) - 16);
  return (
    <>
      <Button
        size="sm"
        variant="danger"
        icon="x"
        aria-haspopup="dialog"
        aria-expanded={b.open}
        onClick={(e) => {
          if (b.open) b.close();
          else b.show(e.currentTarget);
        }}
        {...b.trigger}
      >
        {t('Error')}
      </Button>
      <Popover
        open={b.open}
        anchor={b.anchor}
        onClose={b.close}
        label={title}
        width={width}
        className="bubble err-bubble"
        {...b.bubble}
      >
        <div className="pop-h">
          <b>{title}</b>
          <Button
            size="sm"
            onClick={() => {
              void copyText(text).then(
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
