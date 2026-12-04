import { fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, it } from 'vitest';

import { blankAt, blanksOf, markBlanks, QuestionField } from './QuestionField';

describe('the blanks of a prompt (28.29)', () => {
  it('finds the words in brackets', () => {
    expect(blanksOf('Add [24,50] at [Daily Bread Bakery] today')).toEqual(['[24,50]', '[Daily Bread Bakery]']);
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
    expect(markBlanks('put Modrak into [category]', blanks).filter((p) => p.blank)).toEqual([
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

describe('which blank the caret is on (28.35)', () => {
  const text = 'put [payee] into [category]';
  const blanks = ['[payee]', '[category]'];
  it('takes the blank a click lands in or right before', () => {
    expect(blankAt(text, blanks, 6, 'click')).toEqual({ start: 4, end: 11 });
    expect(blankAt(text, blanks, 4, 'click')).toEqual({ start: 4, end: 11 });
    expect(blankAt(text, blanks, 11, 'click')).toBeNull(); // right after: the words around it
    expect(blankAt(text, blanks, 1, 'click')).toBeNull();
  });
  it('takes the blank Backspace or Delete would cut into', () => {
    expect(blankAt(text, blanks, 11, 'backspace')).toEqual({ start: 4, end: 11 });
    expect(blankAt(text, blanks, 4, 'backspace')).toBeNull(); // Backspace there deletes the space before it
    expect(blankAt(text, blanks, 17, 'delete')).toEqual({ start: 17, end: 27 });
    expect(blankAt(text, blanks, 27, 'delete')).toBeNull();
  });
  it('leaves a blank alone once it was changed', () => {
    expect(blankAt('put [payee2] into it', blanks, 6, 'click')).toBeNull();
  });
});

describe('the question field (28.29)', () => {
  it('draws the marks behind the field only while a blank is unchanged', () => {
    const { container } = render(<Field initial="put [payee] here" blanks={['[payee]']} />);
    expect(container.querySelector('.q-mirror mark')?.textContent).toBe('[payee]');
    expect(screen.getByRole('textbox', { name: 'Question' }).getAttribute('aria-describedby')).toBe('q-blanks');
    fireEvent.change(screen.getByRole('textbox', { name: 'Question' }), { target: { value: 'put Modrak here' } });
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

  it('removes a blank that is clicked or deleted into, and leaves the caret where it was (28.35)', () => {
    render(<Field initial="put [payee] into [category]" blanks={['[payee]', '[category]']} />);
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Question' });
    box.setSelectionRange(6, 6);
    fireEvent.click(box);
    expect(box.value).toBe('put  into [category]');
    expect(box.selectionStart).toBe(4);
    // Backspace right after the other blank takes it whole
    box.setSelectionRange(19, 19);
    fireEvent.keyDown(box, { key: 'Backspace' });
    expect(box.value).toBe('put  into ');
    // with no blank left, keys and clicks do what they always do
    box.setSelectionRange(2, 2);
    fireEvent.click(box);
    expect(box.value).toBe('put  into ');
  });
});
