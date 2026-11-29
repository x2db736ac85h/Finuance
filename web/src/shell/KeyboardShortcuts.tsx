// The keyboard shortcuts window (legacy #keysDlg + KEYS): opened from settings or with `?`.

import { useUi } from '../stores/uiStore';
import { Kbd, MOD } from '../ui/Kbd';
import { Modal } from '../ui/Modal';

type Row = [keys: string[], what: string];

export const KEYS: [section: string, rows: Row[]][] = [
  [
    'General',
    [
      [[MOD, 'F'], 'Search all columns'],
      [['/'], 'Search (when not typing)'],
      [[MOD, 'O'], 'Open CSV files'],
      [[MOD, 'J'], 'Show / hide the assistant'],
      [['T'], 'Transactions'],
      [['O'], 'Overview'],
      [['S'], 'Shared tab: trips and groups shared with friends'],
      [['C'], 'Settings (again: back to where you were)'],
      [['Alt', 'A'], 'Assistant: switch between AUTO and MANUAL'],
      [['?'], 'This list of shortcuts'],
      [['Esc'], 'Close a window or menu · clear the search · clear the selection'],
    ],
  ],
  [
    'Table',
    [
      [['↑', '↓'], 'Previous / next row'],
      [['K', 'J'], 'Previous / next row'],
      [['PgUp', 'PgDn'], 'Jump one screen of rows'],
      [['Click header'], 'Sort: ascending → descending → off'],
      [['Right-click header'], 'Column menu — filter, sort, hide'],
      [['Double-click cell'], 'Copy the value'],
      [['Drag across rows'], 'Select several rows'],
      [['Shift', 'Click'], 'Select a range of rows'],
      [['Shift', '↑', '↓'], 'Grow or shrink the selected range'],
      [[MOD, 'Click'], 'Add / remove a row from the selection'],
      [['N'], 'Add a transaction (in a cash account)'],
    ],
  ],
  [
    'Charts & assistant',
    [
      [['←', '→'], 'Previous / next chart in the large view'],
      [['Enter'], 'Send a message to the assistant'],
      [['Shift', 'Enter'], 'New line in a message'],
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
      title="Keyboard shortcuts"
      size="sm"
    >
      {/* the list scrolls in a short window: focusable, so the arrow keys scroll it (found at half a
          screen, Phase 26 U11) */}
      <div className="keys-b" tabIndex={0} role="group" aria-label="Shortcuts">
        {KEYS.map(([section, rows]) => (
          <div className="ks" key={section}>
            <div className="lbl">{section}</div>
            {rows.map(([keys, what]) => (
              <div className="kr" key={what + keys.join()}>
                <span className="kk">
                  <Kbd keys={keys} />
                </span>
                <span>{what}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Modal>
  );
}
