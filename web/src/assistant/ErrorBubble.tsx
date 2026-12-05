// A failed check of the assistant's connection (Phase 28, 28.31): an Error button where the long
// line was. Resting the pointer on it, focusing it and pressing Enter, or clicking it opens a bubble
// with the whole message, which can be selected and copied; it is at most the panel's size and
// scrolls. Looks like the accounts menu on the logo.

import { t } from '../i18n/core';
import { Fragment } from 'react';

import { copyText } from '../lib/clipboard';
import { detailRows, detailsText, type ErrorDetails } from '../lib/errors';
import { useBubble } from '../ui/bubble';
import { Button } from '../ui/Button';
import { useErrorDetailsOn } from '../ui/ErrorInfo';
import { Popover } from '../ui/Popover';
import { toast } from '../ui/toastStore';

type Props = {
  title: string;
  text: string;
  /** A request's details (30.20): shown and copied under the text while Show error details is on. */
  details?: ErrorDetails | null;
};

export function ErrorBubble({ title, text, details }: Props) {
  const b = useBubble();
  const rows = useErrorDetailsOn() && details ? detailRows(details) : [];
  const copied = rows.length && details ? `${text}\n\n${detailsText(details)}` : text;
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
              void copyText(copied).then(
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
        {rows.length > 0 && (
          <dl className="err-dl">
            {rows.map(([label, value]) => (
              <Fragment key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </Fragment>
            ))}
          </dl>
        )}
      </Popover>
    </>
  );
}
