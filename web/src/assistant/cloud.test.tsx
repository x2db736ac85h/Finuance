import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { cloudWhere, CloudWho } from './cloud';

describe('who gets the data of a cloud connection', () => {
  it('names the provider and the place when the server says them', () => {
    expect(cloudWhere({ provider: 'Google Cloud (Vertex AI)', location: 'europe-west4' })).toBe(
      'Google Cloud (Vertex AI), europe-west4',
    );
    expect(cloudWhere({ provider: 'Anthropic' })).toBe('Anthropic');
    expect(cloudWhere({})).toBe('');
  });
  it('says what "global" means instead of naming it as a place', () => {
    // one sentence with the connection's name in bold (task 30.15 h: a language places the name)
    const said = (c: Parameters<typeof CloudWho>[0]['c']) => {
      const { container, unmount } = render(<CloudWho c={c} />);
      const text = container.textContent;
      expect(container.querySelector('b')?.textContent).toBe(c.label);
      unmount();
      return text;
    };
    expect(said({ label: 'Gemini', provider: 'Google Cloud (Vertex AI)', location: 'global' })).toBe(
      'Gemini is a cloud service run by Google Cloud (Vertex AI), wherever it chooses to process each request. It runs outside this server.',
    );
    expect(said({ label: 'Claude', provider: 'Anthropic' })).toBe(
      'Claude is a cloud service run by Anthropic. It runs outside this server.',
    );
    // an older server names nobody: the sentence that was always there
    expect(said({ label: 'Cloud' })).toBe('Cloud runs outside this server.');
  });
});
