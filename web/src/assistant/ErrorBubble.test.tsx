import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { ApiError } from '../api/client';
import { errorDetails } from '../lib/errors';
import { withMeta } from '../test/meta';
import { ErrorBubble } from './ErrorBubble';

const refused = new ApiError({
  type: '/problems/assistant_unavailable',
  title: 'The assistant is unavailable',
  status: 503,
  code: 'assistant_unavailable',
  detail: 'the assistant is unavailable',
  requestId: 'req-503',
});

describe('ErrorBubble with details (30.20)', () => {
  it('adds the request to the text it shows and copies while Show error details is on', async () => {
    const user = userEvent.setup();
    withMeta(
      <ErrorBubble title="Couldn't check" text="The assistant is unavailable." details={errorDetails(refused)} />,
      {
        errorDetails: true,
      },
    );
    await user.click(screen.getByRole('button', { name: 'Error' }));
    const bubble = await screen.findByRole('dialog', { name: "Couldn't check" });
    expect(bubble.textContent).toContain('req-503');
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    const copied = await navigator.clipboard.readText();
    expect(copied).toMatch(/^The assistant is unavailable\.\n\nCode: assistant_unavailable\n/);
    expect(copied).toContain('Request id: req-503');
  });

  it('shows and copies the text alone while it is off', async () => {
    const user = userEvent.setup();
    withMeta(
      <ErrorBubble title="Couldn't check" text="The assistant is unavailable." details={errorDetails(refused)} />,
    );
    await user.click(screen.getByRole('button', { name: 'Error' }));
    const bubble = await screen.findByRole('dialog', { name: "Couldn't check" });
    expect(bubble.textContent).not.toContain('req-503');
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await navigator.clipboard.readText()).toBe('The assistant is unavailable.');
  });
});
