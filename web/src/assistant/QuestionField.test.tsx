import { fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, it } from 'vitest';

import { blanksOf, markBlanks, QuestionField } from './QuestionField';

describe('the blanks of a prompt (28.29)', () => {
  it('finds the words in brackets', () => {
    expect(blanksOf('Add [24,50] at [Piekarnia Ziarno] today')).toEqual(['[24,50]', '[Piekarnia Ziarno]']);
    expect(blanksOf('no blanks')).toEqual([]);
  });

  it('marks a blank only while it is exactly as the prompt had it', () => {
    const blanks = ['[payee]', '[category]'];
    expect(markBlanks('put [payee] into [category]', blanks)).toEqual([
      { text: 'put ', blank: false },
      { text: '[payee]', blank: true },
      { text: ' into ', blank: false },
      { text: '[category]', blank: true },
    ]);
    // one blank changed: the other is still marked
    expect(markBlanks('put Lidl into [category]', blanks).filter((p) => p.blank)).toEqual([
      { text: '[category]', blank: true },
    ]);
    // brackets the person typed are not the prompt's
    expect(markBlanks('put [something] into it', blanks).some((p) => p.blank)).toBe(false);
    // a blank that appears twice in the prompt is marked twice, a third copy is not
    expect(markBlanks('[x] [x] [x]', ['[x]', '[x]']).filter((p) => p.blank)).toHaveLength(2);
  });
});

function Field({ initial = '', blanks = [] as string[] }) {
  const [text, setText] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  return (
    <QuestionField
      value={text}
      blanks={blanks}
      placeholder="Ask"
      inputRef={ref}
      onChange={setText}
      onKeyDown={() => {}}
    />
  );
}

describe('the question field (28.29)', () => {
  it('draws the marks behind the field only while a blank is unchanged', () => {
    const { container } = render(<Field initial="put [payee] here" blanks={['[payee]']} />);
    expect(container.querySelector('.q-mirror mark')?.textContent).toBe('[payee]');
    expect(screen.getByRole('textbox', { name: 'Question' }).getAttribute('aria-describedby')).toBe('q-blanks');
    fireEvent.change(screen.getByRole('textbox', { name: 'Question' }), { target: { value: 'put Lidl here' } });
    expect(container.querySelector('.q-mirror')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Question' }).hasAttribute('aria-describedby')).toBe(false);
  });

  it('sets its height from its text each time the text changes', () => {
    render(<Field />);
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Question' });
    // jsdom lays nothing out: the field takes whatever height its content reports
    let content = 20;
    Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => content });
    content = 60;
    fireEvent.change(box, { target: { value: 'one\ntwo\nthree' } });
    expect(box.style.height).toBe('60px');
    content = 20;
    fireEvent.change(box, { target: { value: '' } });
    expect(box.style.height).toBe('20px'); // not laid out yet (0): the field keeps its natural height instead of none
    content = 0;
    fireEvent.change(box, { target: { value: 'x' } });
    expect(box.style.height).toBe('auto');
  });
});
