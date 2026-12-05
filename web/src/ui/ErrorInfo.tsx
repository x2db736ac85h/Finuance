// The (i) of an error message (30.20). With "Show error details" on (Administration → Defaults and
// features; off unless an administrator switches it on), every error message has one: resting the
// pointer on it or focusing it and pressing Enter opens a bubble with the error's code, status,
// request id, time, path and the server's own words, and a click copies them, for passing on to
// an administrator. A sentence of the app's own has no details, so no (i).

import { Fragment, useState } from 'react';

import { useMeta } from '../api/hooks/me';
import { t } from '../i18n/core';
import { copyText } from '../lib/clipboard';
import { detailRows, detailsText, type ErrorDetails } from '../lib/errors';
import { useBubble } from './bubble';
import { Button } from './Button';
import { IconButton } from './IconButton';
import { Popover } from './Popover';

/** Whether this instance shows error details (Administration → Defaults and features). */
export function useErrorDetailsOn(): boolean {
  return useMeta().data?.features.errorDetails === true;
}

type Props = {
  details: ErrorDetails | null;
  /** The bubble opened or closed (a toast holds still while it is open). */
  onOpenChange?: (open: boolean) => void;
};

export function ErrorInfo({ details, onOpenChange }: Props) {
  const on = useErrorDetailsOn();
  const b = useBubble(onOpenChange);
  const [copied, setCopied] = useState<boolean | null>(null);
  if (!on || !details) return null;
  const copy = () => {
    // the browser may refuse (no permission, not a secure page): the text stays there to select
    void copyText(detailsText(details)).then(
      () => {
        setCopied(true);
      },
      () => {
        setCopied(false);
      },
    );
  };
  return (
    <>
      <IconButton
        icon="info"
        size="sm"
        className="err-info"
        title={t('Error details')}
        aria-haspopup="dialog"
        aria-expanded={b.open}
        {...b.trigger}
        onClick={(e) => {
          b.show(e.currentTarget);
          copy();
        }}
      />
      <Popover
        open={b.open}
        anchor={b.anchor}
        onClose={b.close}
        label={t('Error details')}
        width={320}
        className="bubble err-details"
        {...b.bubble}
      >
        <div className="pop-h">
          <b>{t('Error details')}</b>
          <Button size="sm" onClick={copy}>
            {t('Copy')}
          </Button>
        </div>
        <dl className="err-dl">
          {detailRows(details).map(([label, value]) => (
            <Fragment key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </Fragment>
          ))}
        </dl>
        <p className="hint" role="status">
          {copied === true
            ? t('Copied. An administrator can look this request up by its id.')
            : copied === false
              ? t("Couldn't copy: select the text instead")
              : ''}
        </p>
      </Popover>
    </>
  );
}
