// The keyboard shortcuts window (legacy #keysDlg + KEYS): opened from settings or with `?`.

import { msg, t, tm, type Msg } from '../i18n/core';
import { useUi } from '../stores/uiStore';
import { Kbd, MOD } from '../ui/Kbd';
import { Modal } from '../ui/Modal';

/**
 * A shortcut: the keys (named as they are printed on a keyboard), what it does, and the mouse's
 * part of it, which is a word to translate.
 */
type Row = [keys: string[], what: Msg, mouse?: Msg];

export const KEYS: [section: Msg, rows: Row[]][] = [
  [
    msg('General'),
    [
      [[MOD, 'F'], msg('Search all columns')],
      [['/'], msg('Search (when not typing)')],
      [[MOD, 'O'], msg('Open CSV files')],
      [[MOD, 'J'], msg('Show / hide the assistant')],
      [['T'], msg('Transactions')],
      [['O'], msg('Overview')],
      [['S'], msg('Shared tab: trips and groups shared with friends')],
      [['C'], msg('Settings (again: back to where you were)')],
      [['Alt', 'A'], msg('Assistant: switch between auto and manual')],
      [['?'], msg('This list of shortcuts')],
      [['Esc'], msg('Close a window or menu · clear the search · clear the selection')],
    ],
  ],
  [
    msg('Table'),
    [
      [['↑', '↓'], msg('Previous / next row')],
      [['K', 'J'], msg('Previous / next row')],
      [['PgUp', 'PgDn'], msg('Jump one screen of rows')],
      [[], msg('Sort: ascending → descending → off'), msg('Click header')],
      [[], msg('Column menu — filter, sort, hide'), msg('Right-click header')],
      [[], msg('Copy the value'), msg('Double-click cell')],
      [[], msg('Select several rows'), msg('Drag across rows')],
      [['Shift'], msg('Select a range of rows'), msg('Click')],
      [['Shift', '↑', '↓'], msg('Grow or shrink the selected range')],
      [[MOD], msg('Add / remove a row from the selection'), msg('Click')],
      [['N'], msg('Add a transaction (in a cash account)')],
    ],
  ],
  [
    msg('Charts & assistant'),
    [
      [['←', '→'], msg('Previous / next chart in the large view')],
      [['Enter'], msg('Send a message to the assistant')],
      [['Shift', 'Enter'], msg('New line in a message')],
    ],
  ],
];

export function KeyboardShortcuts() {
  const open = useUi((s) => s.keysOpen);
  return (
    <Modal
      open={open}
      onClose={() => {
        useUi.getState().setKeysOpen(false);
      }}
      title={t('Keyboard shortcuts')}
      size="sm"
    >
      {/* the list scrolls in a short window: focusable, so the arrow keys scroll it (found at half a
          screen, Phase 26 U11) */}
      <div className="keys-b" tabIndex={0} role="group" aria-label={t('Shortcuts')}>
        {KEYS.map(([section, rows]) => (
          <div className="ks" key={section}>
            <div className="lbl">{tm(section)}</div>
            {rows.map(([keys, what, mouse]) => (
              <div className="kr" key={what + keys.join() + (mouse ?? '')}>
                <span className="kk">
                  <Kbd keys={mouse ? [...keys, tm(mouse)] : keys} />
                </span>
                <span>{tm(what)}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Modal>
  );
}
