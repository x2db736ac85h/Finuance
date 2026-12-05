// The question field (Phase 28, 28.29): it grows with its text up to four lines and then scrolls, and
// is one line again once it is empty. A prompt from the gallery comes with [blanks] to fill in; each
// blank is marked in the accent colour while it is still exactly as the prompt had it. A textarea
// can't colour part of its text, so a layer behind it draws the same text with the blanks marked.

import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';

import { t } from '../i18n/core';

/** The [blanks] of a prompt, as they are written in it. */
export function blanksOf(text: string): string[] {
  return text.match(/\[[^\]\n]+\]/g) ?? [];
}

/** The text cut into plain parts and blanks still unchanged (each blank of the prompt once). */
export function markBlanks(text: string, blanks: readonly string[]): { text: string; blank: boolean }[] {
  const left = [...blanks];
  const out: { text: string; blank: boolean }[] = [];
  let at = 0;
  for (const m of text.matchAll(/\[[^\]\n]+\]/g)) {
    const i = left.indexOf(m[0]);
    if (i < 0) continue;
    left.splice(i, 1);
    if (m.index > at) out.push({ text: text.slice(at, m.index), blank: false });
    out.push({ text: m[0], blank: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), blank: false });
  return out;
}

/**
 * The unchanged blank at a caret position, with where it starts and ends, or null (28.35). `on`
 * says what the caret does: a click or Delete takes the blank it is in or right before; Backspace
 * the one it is in or right after.
 */
export function blankAt(
  text: string,
  blanks: readonly string[],
  pos: number,
  on: 'click' | 'delete' | 'backspace',
): { start: number; end: number } | null {
  let at = 0;
  for (const p of markBlanks(text, blanks)) {
    const start = at;
    const end = at + p.text.length;
    at = end;
    if (!p.blank) continue;
    const inside = pos > start && pos < end;
    if (inside || (on !== 'backspace' && pos === start) || (on === 'backspace' && pos === end)) return { start, end };
  }
  return null;
}

type Props = {
  value: string;
  blanks: readonly string[];
  placeholder: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onChange: (text: string) => void;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
};

export function QuestionField({ value, blanks, placeholder, inputRef, onChange, onKeyDown }: Props) {
  const mirror = useRef<HTMLDivElement>(null);
  // where the caret goes once a removed blank's text has reached the field
  const caret = useRef<number | null>(null);
  // a blank clicked or deleted into goes as a whole, so the new words can be typed in its place (28.35)
  const take = (b: { start: number; end: number }) => {
    caret.current = b.start;
    onChange(value.slice(0, b.start) + value.slice(b.end));
  };
  // the height follows the text: measured from one line each time, capped by the style's max-height
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    // a panel that is not laid out yet reports 0: then the field keeps its natural one line (found
    // on the lab: a field set to 0 px hid its placeholder until the first letter)
    if (el.scrollHeight > 0) el.style.height = `${String(el.scrollHeight)}px`;
    if (mirror.current) mirror.current.scrollTop = el.scrollTop;
    if (caret.current !== null) {
      el.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
  }, [value, inputRef]);
  const parts = blanks.length ? markBlanks(value, blanks) : [];
  const marked = parts.some((p) => p.blank);
  return (
    <div className="q-field">
      {marked && (
        <div ref={mirror} className="q-mirror" aria-hidden="true">
          {parts.map((p, i) => (p.blank ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
          {/* a last empty line still takes its height */}
          {'​'}
        </div>
      )}
      <textarea
        ref={inputRef}
        rows={1}
        value={value}
        placeholder={placeholder}
        aria-label={t('Question')}
        aria-describedby={marked ? 'q-blanks' : undefined}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        onScroll={(e) => {
          if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop;
        }}
        onClick={(e) => {
          const el = e.currentTarget;
          if (!marked || el.selectionStart !== el.selectionEnd) return;
          const b = blankAt(value, blanks, el.selectionStart, 'click');
          if (b) take(b);
        }}
        onKeyDown={(e) => {
          const el = e.currentTarget;
          if (marked && (e.key === 'Backspace' || e.key === 'Delete') && el.selectionStart === el.selectionEnd) {
            const b = blankAt(value, blanks, el.selectionStart, e.key === 'Delete' ? 'delete' : 'backspace');
            if (b) {
              e.preventDefault();
              take(b);
              return;
            }
          }
          onKeyDown(e);
        }}
      />
      {marked && (
        <span id="q-blanks" className="sr-only">
          {t('The words in brackets are for you to replace: click one, or delete into it, to type over it.')}
        </span>
      )}
    </div>
  );
}
