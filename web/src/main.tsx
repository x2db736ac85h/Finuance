import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
import './styles/finuance.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { bootLocale } from './i18n/boot';
import { installClientEventHandlers } from './lib/clientEvents';

installClientEventHandlers(); // uncaught errors are counted on the server (PLAN 24.8)

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing from index.html');
const app = createRoot(root);
// the remembered language's file first (nothing to fetch for English), so no screen flashes English
void bootLocale().finally(() => {
  app.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
