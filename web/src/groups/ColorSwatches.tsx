// The eight group colours as a radio group (legacy .gpal): a personal group's form and, since
// Phase 26 (U9), a shared group's settings.

import { t } from '../i18n/core';
import { colorVar, GROUP_COLORS } from './colors';

export function ColorSwatches({ value, onChange }: { value: number; onChange: (color: number) => void }) {
  return (
    <div className="gpal" role="radiogroup" aria-label={t('Colour')}>
      {GROUP_COLORS.map((_, k) => {
        const name = t('Colour {number}', { number: k + 1 });
        return (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={k === value}
            aria-label={name}
            title={name}
            className={k === value ? 'gsw on' : 'gsw'}
            style={colorVar(k)}
            onClick={() => {
              onChange(k);
            }}
          />
        );
      })}
    </div>
  );
}
