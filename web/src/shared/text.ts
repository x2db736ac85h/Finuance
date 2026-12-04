// Words for the Shared tab (Phase 19): group kinds and the "next time" hints. The server sends
// facts (kind, ratio, category); the sentences live here, next to the other UI text.

import type { SharedKind, TimelineGroup, TimelineHint } from '../api/hooks/shared';
import { msg, t, type Msg } from '../i18n/core';

export const KIND_LABEL: Record<SharedKind, Msg> = {
  trip: msg('Trip'),
  household: msg('Household'),
  event: msg('Event'),
  other: msg('Other'),
};

export const TIMELINE_KIND_LABEL: Record<TimelineGroup['kind'], Msg> = {
  personal: msg('Personal group'),
  ...KIND_LABEL,
};

const times = (r: number) => r.toFixed(1).replace('.', ',');

/** "… what your other trips usually do": a sentence per kind, so a language can decline the noun. */
function perDayHigh(name: string, ratio: string, kind: TimelineGroup['kind']): string {
  switch (kind) {
    case 'personal':
      return t('{name} cost {ratio}× per day what your other personal groups usually do.', { name, ratio });
    case 'trip':
      return t('{name} cost {ratio}× per day what your other trips usually do.', { name, ratio });
    case 'household':
      return t('{name} cost {ratio}× per day what your other households usually do.', { name, ratio });
    case 'event':
      return t('{name} cost {ratio}× per day what your other events usually do.', { name, ratio });
    case 'other':
      return t('{name} cost {ratio}× per day what your other groups usually do.', { name, ratio });
  }
}

/** A hint as a sentence about its group (a sentence of its own when the group isn't known). */
export function hintText(h: TimelineHint, g: TimelineGroup | undefined): string {
  const ratio = times(h.ratio);
  const category = h.category;
  if (!g) {
    switch (h.kind) {
      case 'over_budget':
        return t('This group went over its budget: {ratio}× of what was planned.', { ratio });
      case 'per_day_high':
        return t('This group cost {ratio}× per day what your other groups usually do.', { ratio });
      case 'category_high':
        return category
          ? t('On this group you spent {ratio}× your usual per day on {category} — worth a look next time.', {
              ratio,
              category,
            })
          : t('On this group you spent {ratio}× your usual per day on uncategorised things — worth a look next time.', {
              ratio,
            });
    }
  }
  const name = g.name;
  switch (h.kind) {
    case 'over_budget':
      return t('{name} went over its budget: {ratio}× of what was planned.', { name, ratio });
    case 'per_day_high':
      return perDayHigh(name, ratio, g.kind);
    case 'category_high':
      return category
        ? t('On {name} you spent {ratio}× your usual per day on {category} — worth a look next time.', {
            name,
            ratio,
            category,
          })
        : t('On {name} you spent {ratio}× your usual per day on uncategorised things — worth a look next time.', {
            name,
            ratio,
          });
  }
}
