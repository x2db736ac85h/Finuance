// @ts-check
// Text a person reads goes through src/i18n (ADR 0053). These selectors refuse the places where
// English is most often written straight into a screen: the text between tags, the attributes a
// person sees or hears, and a toast. They are switched on per folder in eslint.config.js, as each
// area's texts are moved (task 30.15).
//
// What a selector can't see (a label in an object, a sentence built in a helper) is found by the
// tests that run the interface in the long language.

const WORD = '/[A-Za-z]{2}/';
const SEEN = '/^(aria-label|aria-description|title|placeholder|alt|label|hint)$/';
const HOW = 'Text a person reads goes through src/i18n: t(), tn(), <T> (ADR 0053).';

/** @type {{ selector: string, message: string }[]} */
export const I18N_SYNTAX = [
  // <p>Plain words</p>
  { selector: `JSXText[value=${WORD}]`, message: HOW },
  // <p>{'Plain words'}</p> and <p>{`${n} rows`}</p>
  { selector: `:matches(JSXElement, JSXFragment) > JSXExpressionContainer > Literal[value=${WORD}]`, message: HOW },
  { selector: ':matches(JSXElement, JSXFragment) > JSXExpressionContainer > TemplateLiteral', message: HOW },
  // title="Plain words", title={'Plain words'}, title={`${n} rows`}
  { selector: `JSXAttribute[name.name=${SEEN}] > Literal[value=${WORD}]`, message: HOW },
  { selector: `JSXAttribute[name.name=${SEEN}] > JSXExpressionContainer > Literal[value=${WORD}]`, message: HOW },
  { selector: `JSXAttribute[name.name=${SEEN}] > JSXExpressionContainer > TemplateLiteral`, message: HOW },
  // toast('Plain words'), toast(`${n} rows`)
  { selector: `CallExpression[callee.name='toast'] > Literal:first-child[value=${WORD}]`, message: HOW },
  { selector: "CallExpression[callee.name='toast'] > TemplateLiteral:first-child", message: HOW },
];
