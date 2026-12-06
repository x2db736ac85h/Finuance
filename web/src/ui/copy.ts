// A copy button's click. It says whether the copy worked: a page that is not a secure context
// (plain http on a network address) has no clipboard at all, and a browser can refuse, so the
// person is told to select the text instead of being left to think it was copied.

import { t } from '../i18n/core';
import { copyText } from '../lib/clipboard';
import { toast } from './toastStore';

/** Copies `text`, then toasts `done`, or `failed` (by default: select the text instead). */
export function copyAndSay(text: string, done: string, failed?: string): void {
  copyText(text).then(
    () => {
      toast(done);
    },
    () => {
      toast(failed ?? t("Couldn't copy: select the text instead"), { kind: 'error' });
    },
  );
}
