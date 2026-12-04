import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { RouterProvider, type RouterProviderProps } from 'react-router';

import { ApiError } from './api/client';
import { useLocaleVersion } from './i18n/react';
import { createRouter } from './routes';

export function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // client errors (4xx) won't change on a retry
        retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status < 500),
        refetchOnWindowFocus: false,
      },
    },
  });
}

/**
 * The router's screens. A new language or format draws them again from the top (the key); the
 * router's place and the fetched data are outside and stay.
 */
export function Screens({ router }: { router: RouterProviderProps['router'] }) {
  const version = useLocaleVersion();
  return <RouterProvider key={version} router={router} />;
}

export function App() {
  const [qc] = useState(newQueryClient);
  const [router] = useState(createRouter);
  return (
    <QueryClientProvider client={qc}>
      <Screens router={router} />
    </QueryClientProvider>
  );
}
