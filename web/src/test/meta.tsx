// A query client whose /meta is already there, for a component that reads the instance's switches
// (Show error details, 30.20) without the whole app and its mock server.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';

import type { Schemas } from '../api/client';
import { keys } from '../api/keys';

export function withMeta(ui: ReactNode, { errorDetails = false } = {}) {
  const qc = new QueryClient();
  const meta: Schemas['Meta'] = {
    version: 'test',
    signupEnabled: false,
    confirmPassword: false,
    demoMode: false,
    simulation: false,
    assistantEnabled: false,
    features: {
      overview: true,
      assistant: true,
      assistantDigests: true,
      friends: true,
      sharedGroups: true,
      personalThemes: false,
      errorDetails,
    },
    defaults: {},
    currencies: [],
    themes: [],
    translateUrl: '',
  };
  qc.setQueryData(keys.meta, meta);
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}
