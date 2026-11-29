// Settings → General (Phase 20, 20.15; Phase 26, U3): how the app looks. (The assistant's memory moved to
// Profile and the import option to Data in Phase 28.)

import { AppearanceControls } from './Appearance';

export function GeneralSettings() {
  return (
    <div className="set-card" id="appearance">
      <AppearanceControls />
    </div>
  );
}
