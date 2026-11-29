// Three small controls for settings that are a choice, not a text (Phase 28, the assistant's
// settings): a switch for on and off, a stepped slider for an ordered choice, and a segmented choice
// for a few named options. Each has its words, and its state for a screen reader.

import { useId, type ReactNode } from 'react';

/** On and off, like the dark-mode switch: the label on the left, the switch on the right. */
export function Switch({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="ctl-row">
      <span className="ctl-text">
        <span id={id}>{label}</span>
        {hint !== undefined && <span className="hint">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={id}
        disabled={disabled}
        className={checked ? 'toggle on' : 'toggle'}
        onClick={() => {
          onChange(!checked);
        }}
      >
        <span className="toggle-thumb" aria-hidden="true" />
      </button>
    </div>
  );
}

export type Step<T extends string> = { value: T; label: string };

/** An ordered choice on a slider: the label and the chosen step above, the ends' words below. */
export function StepSlider<T extends string>({
  label,
  steps,
  value,
  disabled,
  onChange,
}: {
  label: string;
  steps: readonly Step<T>[];
  value: T;
  disabled?: boolean;
  onChange: (v: T) => void;
}) {
  const id = useId();
  const at = Math.max(
    0,
    steps.findIndex((s) => s.value === value),
  );
  const first = steps[0];
  const last = steps.at(-1);
  return (
    <div className="st-col size-slider step-slider">
      <span className="size-h">
        <label htmlFor={id}>{label}</label>
        <span className="hint">{steps[at]?.label}</span>
      </span>
      <input
        id={id}
        type="range"
        min={0}
        max={steps.length - 1}
        step={1}
        value={at}
        disabled={disabled}
        aria-valuetext={steps[at]?.label}
        onChange={(e) => {
          const s = steps[Number(e.target.value)];
          if (s) onChange(s.value);
        }}
      />
      {first && last && (
        <span className="size-ticks" aria-hidden="true">
          <span>{first.label}</span>
          <span>{last.label}</span>
        </span>
      )}
    </div>
  );
}

/**
 * A few named options side by side; each may carry a tooltip that says what it does. `compact`: the
 * label is for screen readers only, and the choice sits on a card's heading line.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  disabled,
  compact,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: string; title?: string }[];
  value: T;
  disabled?: boolean;
  compact?: boolean;
  onChange: (v: T) => void;
}) {
  const id = useId();
  return (
    <div className={compact ? 'ctl-row compact' : 'ctl-row'}>
      <span className={compact ? 'sr-only' : 'ctl-text'} id={id}>
        {label}
      </span>
      <span className="seg seg-l" role="group" aria-labelledby={id}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            disabled={disabled}
            title={o.title}
            className={o.value === value ? 'on' : undefined}
            aria-pressed={o.value === value}
            onClick={() => {
              onChange(o.value);
            }}
          >
            {o.label}
          </button>
        ))}
      </span>
    </div>
  );
}
