// A pill per group plus "New" (legacy groupPicker): the inspector's Group row and the quick bar's
// small dots. The current group is outlined; clicking it removes the label.

import type { Group } from '../api/hooks/groups';
import { t, tx } from '../i18n/core';
import { Icon } from '../ui/Icon';
import { colorVar } from './colors';

type Props = {
  groups: readonly Group[];
  /** The current group's id (inspector). */
  current?: string | undefined;
  small?: boolean;
  disabled?: boolean;
  onPick: (g: Group) => void;
  onNew: (anchor: HTMLElement) => void;
};

export function GroupDots({ groups, current, small, disabled, onPick, onNew }: Props) {
  const size = small ? ' sm' : '';
  return (
    <>
      {groups.map((g) => {
        const on = g.id === current;
        return (
          <button
            key={g.id}
            type="button"
            className={`gdot${size}${on ? ' on' : ''}`}
            style={colorVar(g.color)}
            title={on ? t('{name} — click to remove', { name: g.name }) : g.name}
            aria-label={small ? t('Add to {name}', { name: g.name }) : g.name}
            aria-pressed={small ? undefined : on}
            disabled={disabled}
            onClick={() => {
              onPick(g);
            }}
          >
            <i />
            {!small && <span>{g.name}</span>}
          </button>
        );
      })}
      <button
        type="button"
        className={`gdot add${size}`}
        title={t('New group…')}
        aria-label={t('New group')}
        disabled={disabled}
        onClick={(e) => {
          onNew(e.currentTarget);
        }}
      >
        <Icon name="plus" />
        {!small && <span>{tx('a button that makes a new group', 'New')}</span>}
      </button>
    </>
  );
}
