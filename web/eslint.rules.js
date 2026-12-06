// @ts-check
// The project's own syntax rules besides the i18n ones (eslint.i18n.js), switched on in
// eslint.config.js and tested in src/test/lint-rules.test.ts.

/** An error's toast keeps the error, for the (i) of Show error details (30.20). */
export const ERROR_TOAST = [
  {
    selector: "CallExpression[callee.name=/^(toast|aiToast)$/] CallExpression[callee.name='errorMessage']",
    message: "An error's toast is errorToast(e) or errorToast(e, sentence), which keeps the error for its (i).",
  },
  // …and an error drawn in place keeps it too: <ErrorText error={e} />, or useErrorState() in a form
  ...['', 'ConditionalExpression > ', 'LogicalExpression > '].map((via) => ({
    selector: `:matches(JSXElement, JSXFragment) > JSXExpressionContainer > ${via}CallExpression[callee.name='errorMessage']`,
    message: 'An error drawn in place is <ErrorText error={e} />, which keeps the error for its (i).',
  })),
  {
    selector: "CallExpression[callee.name=/^set[A-Z]/] > CallExpression[callee.name='errorMessage']",
    message: "A form's error is useErrorState()'s setError(e), which keeps the error for its (i).",
  },
];

/**
 * A page that is not a secure context (plain http on a network address) has no navigator.clipboard,
 * so a click that uses it directly throws and says nothing (found with 30.20).
 */
export const CLIPBOARD = [
  {
    selector: "MemberExpression[object.name='navigator'][property.name='clipboard']",
    message:
      "Copy with copyAndSay(text, done) (ui/copy.ts), or copyText (lib/clipboard.ts): a page that isn't secure has no navigator.clipboard.",
  },
];
