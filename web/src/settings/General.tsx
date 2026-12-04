// Settings → General (Phase 20, 20.15; Phase 26, U3): how the app looks, and since Phase 30 its
// language and formats. (The assistant's memory moved to Profile and the import option to Data in
// Phase 28.)

import { AppearanceControls } from './Appearance';
import { LanguageSettings } from './Language';

export function GeneralSettings() {
  return (
    <>
      <div className="set-card" id="appearance">
        <AppearanceControls />
      </div>
      <LanguageSettings />
    </>
  );
}
