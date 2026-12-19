// The pane's two dots: red for spending, blue for income. With neither chosen (the default) the
// charts count spending and the list shows everything. A chosen dot makes the charts count its side
// and the list show only that side; it shows a cross while pointed at, and a click on it goes back
// to neither. The summary and the cash flow always show both sides. Each view keeps its own choice.

import { t } from '../i18n/core';
import type { Side } from '../stores/prefs';
import { useViews, viewOf } from '../stores/viewStore';
import { hideTip } from '../ui/Tooltip';

const SIDES: readonly Side[] = ['spending', 'income'];

export function SideDots({ viewId }: { viewId: string }) {
  const side = useViews((s) => viewOf(s.views, viewId).side);
  return (
    <span className="sides" role="group" aria-label={t('Spending or income')}>
      {SIDES.map((s) => {
        const on = side === s;
        const name = s === 'income' ? t('Income') : t('Spending');
        const title = on
          ? s === 'income'
            ? t('Income only · click to show both again')
            : t('Spending only · click to show both again')
          : name;
        return (
          <button
            key={s}
            type="button"
            className={`side ${s}${on ? ' on' : ''}`}
            aria-pressed={on}
            aria-label={name}
            title={title}
            onClick={() => {
              hideTip();
              useViews.getState().patch(viewId, { side: on ? null : s });
            }}
          >
            <i aria-hidden="true" />
          </button>
        );
      })}
    </span>
  );
}
