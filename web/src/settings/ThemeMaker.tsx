// Making a colour theme of one's own (Phase 28, 28.33), when an administrator lets people do it:
// the administrator's editor (ui/ThemeColours) in a window, started from a theme the person picks.
// Add keeps it among the person's own themes (in their preferences, seen by nobody else) and
// chooses it; Export saves it as a file without keeping it; Cancel drops it. An own theme can be
// changed again the same way. Hard-to-read pairs are reported, not refused, as for an import.

import { useState } from 'react';

import { t, tn } from '../i18n/core';
import { MY_THEMES_MAX, THEME_NAME_MAX, themeFileName, themeFileText } from '../styles/themeFile';
import { completeTokens, contrastReport, type Mode, type ThemeTokens } from '../styles/themes';
import { useUi } from '../stores/uiStore';
import { saveBlob } from '../table/Toolbar';
import { Button } from '../ui/Button';
import { Select, TextInput } from '../ui/inputs';
import { Modal } from '../ui/Modal';
import { ThemeColours } from '../ui/ThemeColours';
import { toast } from '../ui/toastStore';

export type ThemeStart = { id: string; name: string; tokens: ThemeTokens };

type Props = {
  /** The themes a new one can start from (the first is the one in use). */
  starts: readonly ThemeStart[];
  /** One of the person's own themes to change; without it, a new theme. */
  editing?: ThemeStart | undefined;
  onClose: () => void;
};

export function ThemeMaker({ starts, editing, onClose }: Props) {
  const myThemes = useUi((s) => s.myThemes);
  const first = editing ?? starts[0];
  const [from, setFrom] = useState(first?.id ?? '');
  const [name, setName] = useState(
    editing ? editing.name : first ? t('My {theme}', { theme: first.name }) : t('My theme'),
  );
  const [tokens, setTokens] = useState<ThemeTokens>(() => structuredClone(first?.tokens ?? { dark: {}, light: {} }));
  const set = (mode: Mode, key: string, value: string) => {
    setTokens((was) => ({ ...was, [mode]: { ...was[mode], [key]: value.trim().toLowerCase() } }));
  };
  const trimmed = name.trim();
  const valid = completeTokens(tokens) && trimmed.length > 0;
  const full = !editing && myThemes.length >= MY_THEMES_MAX;
  const hard = contrastReport(tokens).filter((r) => !r.ok).length;
  const add = () => {
    if (editing) {
      useUi.getState().updateMyTheme(editing.id, trimmed, tokens);
      toast(t('Saved the theme {name}', { name: trimmed }));
    } else {
      useUi.getState().addMyTheme(trimmed, tokens);
      toast(
        hard
          ? tn(
              hard,
              'Added {name}. {n} of its text colours is hard to read on its background.',
              'Added {name}. {n} of its text colours are hard to read on their background.',
              { name: trimmed },
            )
          : t('Added the theme {name}', { name: trimmed }),
      );
    }
    onClose();
  };
  return (
    <Modal
      open
      title={editing ? t('Change {name}', { name: editing.name }) : t('Create a theme')}
      sub={t('Only you see it.')}
      onClose={onClose}
    >
      <div className="modal-form theme-maker">
        <div className="form-row">
          <label className="st-col">
            {t('Name')}
            <TextInput
              value={name}
              maxLength={THEME_NAME_MAX}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </label>
          {!editing && (
            <label className="st-col">
              {t('Start from')}
              <Select
                value={from}
                options={starts.map((th) => ({ value: th.id, label: th.name }))}
                onChange={(id) => {
                  const th = starts.find((x) => x.id === id);
                  if (!th) return;
                  setFrom(id);
                  setTokens(structuredClone(th.tokens));
                }}
              />
            </label>
          )}
        </div>
        <ThemeColours tokens={tokens} onChange={set} />
        {full && (
          <p className="set-err" role="alert">
            {tn(
              MY_THEMES_MAX,
              'You keep at most {n} theme of your own. Remove one first, or export this one.',
              'You keep at most {n} themes of your own. Remove one first, or export this one.',
            )}
          </p>
        )}
        <div className="set-actions">
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button
            icon="download"
            disabled={!valid}
            onClick={() => {
              saveBlob(
                new Blob([themeFileText(trimmed, tokens)], { type: 'application/json' }),
                themeFileName(trimmed),
              );
            }}
          >
            {t('Export')}
          </Button>
          <Button variant="primary" disabled={!valid || full} onClick={add}>
            {editing ? t('Save') : t('Add')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
