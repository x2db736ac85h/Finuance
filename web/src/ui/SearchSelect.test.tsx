import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { SearchSelect, type SearchOption } from './SearchSelect';

const OPTIONS: SearchOption<string>[] = [
  { value: '', label: 'Automatic (English)' },
  { value: 'de', label: 'Deutsch · German', words: 'de' },
  { value: 'pl', label: 'Polski · Polish', words: 'pl', note: <span>beta</span> },
  { value: 'uk', label: 'Українська · Ukrainian', words: 'uk' },
];

function Picker({ onChange }: { onChange: (v: string) => void }) {
  const [value, setValue] = useState('');
  return (
    <SearchSelect
      label="Language"
      empty="No language matches"
      value={value}
      options={OPTIONS}
      onChange={(v) => {
        setValue(v);
        onChange(v);
      }}
    />
  );
}

describe('SearchSelect', () => {
  it('lists every option, narrows as one types, and finds an option by any of its words', async () => {
    const user = userEvent.setup();
    render(<Picker onChange={vi.fn()} />);
    const field = screen.getByRole('combobox', { name: 'Language' });
    expect(field).toHaveProperty('value', 'Automatic (English)');
    expect(screen.queryByRole('listbox')).toBeNull();

    await user.click(field);
    expect(screen.getAllByRole('option')).toHaveLength(4);
    expect(screen.getByRole('option', { name: 'Automatic (English)' }).getAttribute('aria-selected')).toBe('true');

    await user.keyboard('polish');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Polski · Polishbeta']);
    await user.clear(field);
    await user.keyboard('укр');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Українська · Ukrainian']);
    await user.clear(field);
    await user.keyboard('klingon');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText('No language matches')).toBeTruthy();
  });

  it('chooses with the keyboard and shows the choice', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Picker onChange={onChange} />);
    const field = screen.getByRole('combobox', { name: 'Language' });
    await user.click(field);
    await user.keyboard('deu{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('de');
    expect(field).toHaveProperty('value', 'Deutsch · German');
    expect(screen.queryByRole('listbox')).toBeNull();

    // the arrows open the list at the current choice and walk it from there
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: 'Deutsch · German' }).className).toBe('on');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('pl');
  });

  it('stays closed when it only gets the focus, and opens with the first letter typed', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Picker onChange={onChange} />);
    await user.tab();
    const field = screen.getByRole('combobox', { name: 'Language' });
    expect(document.activeElement).toBe(field);
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.keyboard('ukr');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('uk');
  });

  it('chooses with the pointer', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Picker onChange={onChange} />);
    await user.click(screen.getByRole('combobox', { name: 'Language' }));
    await user.click(screen.getByRole('option', { name: /Українська/ }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('uk');
  });

  it('puts the current choice back on Esc, on leaving, and when nothing matches', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Picker onChange={onChange} />);
    const field = screen.getByRole('combobox', { name: 'Language' });
    await user.click(field);
    await user.keyboard('pol{Escape}');
    expect(field).toHaveProperty('value', 'Automatic (English)');
    await user.keyboard('klingon{Enter}');
    await user.tab();
    expect(field).toHaveProperty('value', 'Automatic (English)');
    expect(onChange).not.toHaveBeenCalled();
  });
});
