// A list to choose one of many from, with a field to type in: the list narrows as you type and
// finds an option by any of its words (a language by its own name or its English one, a currency
// by its code or its name). Unlike a free combobox, only an option of the list can be chosen:
// leaving the field or Esc puts the current choice back. The list opens on a click, on typing and
// on the arrow keys, not on focus alone, so a field that is given the focus back stays closed.

import { useId, useState, type ReactNode } from 'react';

import { norm } from '../lib/text';

export type SearchOption<T extends string> = {
  value: T;
  /** What the field shows when this option is chosen, and the option's own line. */
  label: string;
  /** More words the search finds it by. */
  words?: string;
  /** Shown after the label in the list (a tag such as "beta"). */
  note?: ReactNode;
};

type Props<T extends string> = {
  value: T;
  options: readonly SearchOption<T>[];
  onChange: (value: T) => void;
  /** The field's accessible name. */
  label: string;
  /** Said in the list when nothing matches what was typed. */
  empty: string;
  id?: string;
  disabled?: boolean;
  className?: string;
};

export function SearchSelect<T extends string>({
  value,
  options,
  onChange,
  label,
  empty,
  id,
  disabled,
  className,
}: Props<T>) {
  const current = options.find((o) => o.value === value)?.label ?? '';
  // null: the field shows the current choice; a string: what the person is typing
  const [typed, setTyped] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const listId = useId();
  const open = typed !== null;
  const needle = norm(typed ?? '');
  const choices = needle ? options.filter((o) => norm(`${o.label} ${o.words ?? ''}`).includes(needle)) : options;
  const at = Math.min(active, choices.length - 1);

  /** Opens the whole list, at the current choice. */
  const show = () => {
    setTyped('');
    setActive(
      Math.max(
        0,
        options.findIndex((o) => o.value === value),
      ),
    );
  };
  const close = () => {
    setTyped(null);
    setActive(0);
  };
  const choose = (o: SearchOption<T>) => {
    close();
    if (o.value !== value) onChange(o.value);
  };

  return (
    <div className={className ? `combo ${className}` : 'combo'}>
      <input
        id={id}
        className="inp"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && choices.length ? `${listId}-${String(at)}` : undefined}
        value={typed ?? current}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
        placeholder={current}
        onFocus={(e) => {
          e.currentTarget.select(); // typing replaces the name; the list opens with it
        }}
        onClick={() => {
          if (!open) show();
        }}
        onBlur={close}
        onChange={(e) => {
          setTyped(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!open) {
              show(); // at the current choice; the next press moves
              return;
            }
            const n = choices.length || 1;
            setActive((at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            const c = choices[at];
            if (open && c) choose(c);
          } else if (e.key === 'Escape' && open) {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }}
      />
      {open && (
        <ul className="combo-list" role="listbox" id={listId} aria-label={label}>
          {choices.map((o, i) => (
            <li
              key={o.value}
              id={`${listId}-${String(i)}`}
              role="option"
              aria-selected={o.value === value}
              className={i === at ? 'on' : undefined}
              onMouseDown={(e) => {
                e.preventDefault(); // keep the focus until the choice is made
              }}
              onMouseEnter={() => {
                setActive(i);
              }}
              onClick={() => {
                choose(o);
              }}
            >
              <span className="combo-label">{o.label}</span>
              {o.note}
            </li>
          ))}
          {choices.length === 0 && (
            <li className="combo-none" role="presentation">
              {empty}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
