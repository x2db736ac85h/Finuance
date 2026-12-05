// Errors drawn in place, inside a window or a card (30.20): the sentence, and with Show error
// details on, its (i). A toast's error goes through errorToast (toastStore.ts) instead.

import { useCallback, useMemo, useState } from 'react';

import { errorDetails, errorMessage, type ErrorDetails } from '../lib/errors';
import { ErrorInfo } from './ErrorInfo';

type TextProps = {
  error: unknown;
  /** The sentence the error goes in, when it is more than the error's own. */
  text?: string | undefined;
  className?: string;
  role?: 'alert';
  /** A paragraph unless it sits inside one (a span) or holds more (a div). */
  as?: 'p' | 'span' | 'div';
};

/** A query's or an action's error as a paragraph (`set-err` unless told otherwise) with its (i). */
export function ErrorText({ error, text, className = 'set-err', role, as: Tag = 'p' }: TextProps) {
  // an Error's details carry the moment they were made: once per error, not once per render
  const details = useMemo(() => errorDetails(error), [error]);
  const said = text ?? errorMessage(error);
  return (
    <Tag className={className || undefined} role={role}>
      {said}
      <ErrorInfo details={details} />
    </Tag>
  );
}

type SetError = (e: unknown, text?: string) => void;

/**
 * An error kept to show in place: `[error, setError, details]`. `error` is the sentence ('' when
 * there is none), so a form keeps writing `{error}` and `error && …`; `details` go to an
 * `<ErrorInfo>` beside it. `setError(e)` takes an error, with the sentence it goes in when that is
 * more than its own, or a sentence of the form's own (a field left empty), which has no details;
 * `setError('')` clears it.
 */
export function useErrorState(): [string, SetError, ErrorDetails | null] {
  const [shown, setShown] = useState<{ text: string; details: ErrorDetails | null }>({ text: '', details: null });
  const set = useCallback<SetError>((e, text) => {
    setShown(
      typeof e === 'string' ? { text: e, details: null } : { text: text ?? errorMessage(e), details: errorDetails(e) },
    );
  }, []);
  return [shown.text, set, shown.details];
}
