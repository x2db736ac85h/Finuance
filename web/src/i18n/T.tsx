// A sentence with a link, a bold word or a button inside it, as one text a translator can reorder:
//
//   <T text="On this device? <a>Open the app</a>." a={<a href={url} />} />
//   <T text="<b>{n}.</b> Scan this code" params={{ n: 1 }} b={<b />} />
//
// The text is parsed here into React nodes; nothing is ever written as HTML (PLAN §7.1), so a
// translation can only use the tags the call passes elements for, and anything else stays text.

import { cloneElement, Fragment, type ReactElement, type ReactNode } from 'react';

import { fmtInt } from '../lib/format';
import { translated } from './core';

type Lit<S extends string> = string extends S ? never : S;
type Props<S extends string> = {
  text: Lit<S>;
  params?: Readonly<Record<string, string | number>>;
} & Readonly<Record<string, unknown>>;

const TOKEN = /<(\/?)(\w+)(\/?)>|\{(\w+)\}/g;

type Open = { tag: string; children: ReactNode[] };

function isElement(x: unknown): x is ReactElement {
  return typeof x === 'object' && x !== null && 'type' in x && 'props' in x;
}

export function T<S extends string>({ text, params, ...slots }: Props<S>): ReactNode {
  const source = translated(text, text);
  const root: ReactNode[] = [];
  const stack: Open[] = [];
  let key = 0;
  const out = () => stack[stack.length - 1]?.children ?? root;
  const close = (open: Open) => {
    const slot = slots[open.tag];
    // a tag nobody passed an element for: its content is shown plainly
    out().push(
      isElement(slot) ? (
        cloneElement(slot, { key: key++ }, ...open.children)
      ) : (
        <Fragment key={key++}>{open.children}</Fragment>
      ),
    );
  };

  let at = 0;
  for (const m of source.matchAll(TOKEN)) {
    if (m.index > at) out().push(source.slice(at, m.index));
    at = m.index + m[0].length;
    const [whole, slash, tag, self, name] = m;
    if (name !== undefined) {
      out().push(params && name in params ? String(params[name]) : whole);
    } else if (tag === undefined) {
      continue;
    } else if (self) {
      close({ tag, children: [] });
    } else if (!slash) {
      stack.push({ tag, children: [] });
    } else if (stack[stack.length - 1]?.tag === tag) {
      const open = stack.pop();
      if (open) close(open);
    }
    // a closing tag that closes nothing is dropped: a translator's slip must not break the page
  }
  if (at < source.length) out().push(source.slice(at));
  // tags left open are closed at the end, for the same reason
  for (let open = stack.pop(); open; open = stack.pop()) close(open);
  return root;
}

/**
 * A count's sentence from tn() with its number in bold, wherever the language put it:
 * `<Counted n={rows} text={tn(rows, '{n} transaction', '{n} transactions')} />`.
 */
export function Counted({ n, text }: { n: number; text: string }): ReactNode {
  const number = fmtInt(n);
  const at = text.indexOf(number);
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <b>{number}</b>
      {text.slice(at + number.length)}
    </>
  );
}
