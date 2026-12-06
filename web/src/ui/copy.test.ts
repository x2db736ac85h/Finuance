import { waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { withoutClipboard } from '../test/clipboard';
import { copyAndSay } from './copy';
import { useToasts } from './toastStore';

const last = () => useToasts.getState().queue.at(-1);

afterEach(() => {
  useToasts.setState({ queue: [] });
});

describe('copyAndSay', () => {
  it('copies and says so', async () => {
    userEvent.setup(); // a clipboard of its own
    copyAndSay('K7Q4-9MZD', 'Copied the code');
    await waitFor(() => {
      expect(last()).toMatchObject({ msg: 'Copied the code', kind: 'ok' });
    });
    expect(await navigator.clipboard.readText()).toBe('K7Q4-9MZD');
  });

  it('says it could not on a page without a clipboard, instead of throwing from the click', async () => {
    userEvent.setup();
    await withoutClipboard(async () => {
      expect(() => {
        copyAndSay('secret', 'Copied the token');
      }).not.toThrow();
      await waitFor(() => {
        expect(last()).toMatchObject({ msg: "Couldn't copy: select the text instead", kind: 'error' });
      });
    });
  });

  it('says it could not when the browser refuses, in the sentence it is given', async () => {
    userEvent.setup();
    const had = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => Promise.reject(new DOMException('denied', 'NotAllowedError')) },
      configurable: true,
    });
    try {
      copyAndSay('K7Q4-9MZD', 'Copied the code', 'Copying failed; select the code instead');
      await waitFor(() => {
        expect(last()).toMatchObject({ msg: 'Copying failed; select the code instead', kind: 'error' });
      });
    } finally {
      if (had) Object.defineProperty(navigator, 'clipboard', had);
    }
  });
});
