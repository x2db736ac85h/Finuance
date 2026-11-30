import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { SECTIONS } from '../settings/sections';
import { Segmented, StepSlider, Switch } from './Controls';

function Demo() {
  const [on, setOn] = useState(false);
  const [days, setDays] = useState('7');
  const [mode, setMode] = useState<'a' | 'b'>('a');
  return (
    <>
      <Switch label="Sound" hint="Plays a tone" checked={on} onChange={setOn} />
      <StepSlider
        label="Keep"
        steps={[
          { value: '1', label: '1 day' },
          { value: '7', label: '7 days' },
          { value: 'forever', label: 'Until deleted' },
        ]}
        value={days}
        onChange={setDays}
      />
      <Segmented
        label="Mode"
        value={mode}
        options={[
          { value: 'a', label: 'A', title: 'The first' },
          { value: 'b', label: 'B' },
        ]}
        onChange={setMode}
      />
      <output>{`${String(on)} ${days} ${mode}`}</output>
    </>
  );
}

describe('the settings controls (Phase 28)', () => {
  it('a switch is a switch with its label, and flips', () => {
    render(<Demo />);
    const sw = screen.getByRole('switch', { name: 'Sound' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Plays a tone')).toBeTruthy();
  });

  it('a stepped slider says its step in words and gives the step’s value', () => {
    render(<Demo />);
    const slider = screen.getByRole('slider', { name: 'Keep' });
    expect(slider.getAttribute('aria-valuetext')).toBe('7 days');
    fireEvent.change(slider, { target: { value: '2' } });
    expect(slider.getAttribute('aria-valuetext')).toBe('Until deleted');
    expect(screen.getByRole('status').textContent).toBe('false forever a');
  });

  it('a segmented choice marks the chosen option and says what each does in its tooltip', () => {
    render(<Demo />);
    const group = screen.getByRole('group', { name: 'Mode' });
    expect(within(group).getByRole('button', { name: 'A' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(group).getByRole('button', { name: 'A' }).title).toBe('The first');
    fireEvent.click(within(group).getByRole('button', { name: 'B' }));
    expect(within(group).getByRole('button', { name: 'B' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('the sections’ icons (28.37)', () => {
  it('every section of Settings has an icon of its own, none of them the cog', () => {
    const icons = SECTIONS.map((s) => s.icon);
    expect(new Set(icons).size).toBe(icons.length);
    expect(icons).not.toContain('cog');
  });
});
