// Page numbers under a list (Phase 28: Administration → Users): previous and next as icon buttons,
// the pages as numbers, the current one marked. With many pages the first, the last and the ones
// around the current page are shown, with gaps between.

import { IconButton } from './IconButton';
import { t } from '../i18n/core';

type Props = {
  /** The current page, from 1. */
  page: number;
  /** How many pages there are. */
  pages: number;
  onPage: (page: number) => void;
  /** What the pages are of, for the accessible name: "Accounts". */
  label: string;
};

/** The page numbers to show: 1, the last, the current with its neighbours; 0 stands for a gap. */
export function pageNumbers(page: number, pages: number): number[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const keep = new Set([1, 2, pages - 1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  const out: number[] = [];
  let prev = 0;
  for (const n of [...keep].sort((a, b) => a - b)) {
    // a gap of one page shows that page; a longer one shows a mark
    if (n - prev === 2) out.push(n - 1);
    else if (n - prev > 2) out.push(0);
    out.push(n);
    prev = n;
  }
  return out;
}

export function Pager({ page, pages, onPage, label }: Props) {
  if (pages <= 1) return null;
  const numbers = pageNumbers(page, pages);
  return (
    <nav className="pager" aria-label={t('{what}: pages', { what: label })}>
      <IconButton
        icon="chevl"
        size="sm"
        title={t('Previous page')}
        disabled={page <= 1}
        onClick={() => {
          onPage(page - 1);
        }}
      />
      {numbers.map((n, i) =>
        n === 0 ? (
          // the gap's position in the list is all that tells two gaps apart
          <span key={`gap-${String(i)}`} className="pager-gap" aria-hidden="true">
            …
          </span>
        ) : (
          <button
            key={n}
            type="button"
            className={n === page ? 'pager-n on' : 'pager-n'}
            aria-label={t('Page {n}', { n })}
            {...(n === page ? { 'aria-current': 'page' as const } : {})}
            onClick={() => {
              onPage(n);
            }}
          >
            {n}
          </button>
        ),
      )}
      <IconButton
        icon="chevr"
        size="sm"
        title={t('Next page')}
        disabled={page >= pages}
        onClick={() => {
          onPage(page + 1);
        }}
      />
    </nav>
  );
}
