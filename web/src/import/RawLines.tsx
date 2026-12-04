// The raw-lines panel of the import window (legacy v7): the first 18 records of the file as
// decoded, with their status. Clicking a line makes it the header row; "File has no header row"
// and "Automatic" switch the mode. Preamble, skipped and dropped footer lines are struck through.

import { useEffect, useRef } from 'react';

import type { ImportLines, ImportOptions } from '../api/hooks/imports';
import { useImportLines } from '../api/hooks/imports';
import { msg, t, tm, tx, type Msg } from '../i18n/core';

type Props = {
  importId: string;
  /** The options of the server's current preview (the lines match what was staged). */
  options: ImportOptions;
  headerAt: number;
  disabled?: boolean;
  onOptions: (o: ImportOptions) => void;
};

/** A line's class, the tag it shows and whether the tag is struck through. */
const TAG: Partial<Record<ImportLines['lines'][number]['status'], [cls: string, tag: Msg, sk: boolean]>> = {
  header: ['hdr', msg('header'), false],
  preamble: ['skip', msg('skipped'), true],
  skipped: ['skip', msg('skipped'), true],
  footer_dropped: ['skip', msg('summary'), true],
};

export function RawLines({ importId, options, headerAt, disabled, onOptions }: Props) {
  const key = JSON.stringify([
    options.encoding,
    options.delimiter,
    options.headerRow,
    options.skipRows,
    options.dropShort,
  ]);
  // The legacy showed 18 lines; a header further down (the mbank-like fixture: record 26) is included and scrolled to.
  const lines = useImportLines(importId, key, Math.min(200, Math.max(18, headerAt + 4)));
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    const hdr = el?.querySelector<HTMLElement>('.rl.hdr');
    if (el && hdr) el.scrollTop = Math.max(0, hdr.offsetTop - el.clientHeight / 2);
  }, [lines.data]);
  const sep = lines.data?.delimiter === '\\t' || lines.data?.delimiter === '\t' ? '  ' : (lines.data?.delimiter ?? ';');
  const pick = (record: number) => {
    if (!disabled) onOptions({ headerRow: record });
  };
  return (
    <div className="imp-sec">
      <div className="lbl">
        {t('Raw file — click a line to use it as the header row')}
        <span className="spacer" />
        <button
          type="button"
          className="link"
          disabled={disabled}
          onClick={() => {
            onOptions({ headerRow: 'none', skipRows: headerAt || 1 });
          }}
        >
          {t('File has no header row')}
        </button>
        <button
          type="button"
          className="link"
          disabled={disabled}
          onClick={() => {
            onOptions({ headerRow: 'auto' });
          }}
        >
          {tx('a button: find the header row by itself', 'Automatic')}
        </button>
      </div>
      <div ref={box} className="imp-raw" role="listbox" aria-label={t('Raw file lines')}>
        {lines.data?.lines.map((l) => {
          const [cls, tag, sk] = TAG[l.status] ?? ['', null, false];
          const text = l.fields.join(sep);
          return (
            <div
              key={l.record}
              className={cls ? `rl ${cls}` : 'rl'}
              role="option"
              aria-selected={l.status === 'header'}
              tabIndex={disabled ? -1 : 0}
              title={l.status === 'header' ? t('Header row') : t('Use row {n} as header', { n: l.record })}
              onClick={() => {
                pick(l.record);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  pick(l.record);
                }
              }}
            >
              <span className="ln">{l.record}</span>
              <span className="lt">
                {l.status === 'blank' || !text.trim() ? (
                  <span className="muted">{t('(empty)')}</span>
                ) : text.length > 240 ? (
                  `${text.slice(0, 240)}…`
                ) : (
                  text
                )}
              </span>
              {tag && <span className={sk ? 'tagh sk' : 'tagh'}>{tm(tag)}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
