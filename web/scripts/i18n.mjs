// @ts-check
/* global process, console */
// The interface's texts, collected from the source (ADR 0053). The English text in a call of
// t(), tx(), tn(), msg() or in <T text="…"> is the key of every language file, so this script
// reads the source instead of anyone keeping a list by hand.
//
//   node scripts/i18n.mjs            rewrite src/i18n/messages.json (the English texts, in the shape
//                                    of a language file: copy it to start a language)
//   node scripts/i18n.mjs --check    fail when messages.json is out of date, or a language file
//                                    names a text that is gone, changes a value's name or a tag, or
//                                    lacks a plural form; print each language's coverage
//   node scripts/i18n.mjs --self-test
//
// `make check` runs --self-test and --check.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(WEB, 'src');
const MESSAGES = join(SRC, 'i18n', 'messages.json');
const LOCALES = join(SRC, 'i18n', 'locales');

/** @typedef {string | Record<string, string>} Entry  a text, or a count's forms by plural category */
/** @typedef {Record<string, Entry>} Catalog */

/**
 * The texts an expression can be: a string written in place, or a choice between such strings.
 * null when it is anything else (a variable, a built string): that text could not be translated.
 * @param {ts.Expression | undefined} node
 * @returns {string[] | null}
 */
function literals(node) {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
  if (ts.isParenthesizedExpression(node)) return literals(node.expression);
  if (ts.isConditionalExpression(node)) {
    const a = literals(node.whenTrue);
    const b = literals(node.whenFalse);
    return a && b ? [...a, ...b] : null;
  }
  return null;
}

/**
 * The texts of one source file.
 * @param {string} file  its name, for messages
 * @param {string} code
 * @returns {{ catalog: Catalog, problems: string[] }}
 */
export function collect(file, code) {
  /** @type {Catalog} */
  const catalog = {};
  /** @type {string[]} */
  const problems = [];
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  /** @param {ts.Node} node @param {string} what */
  const bad = (node, what) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    problems.push(`${file}:${String(line + 1)}: ${what}`);
  };
  /** @param {ts.Node} node @param {string} key @param {Entry} entry */
  const add = (node, key, entry) => {
    const before = catalog[key];
    if (before !== undefined && typeof before !== typeof entry)
      bad(node, `"${key}" is used both as a sentence and as a count: give one of them other words`);
    else catalog[key] = entry;
  };

  // Only the helper's own functions count: what the file imports from the i18n folder, under
  // whatever local name. A file's own `t` (a time, a theme) is somebody else.
  /** @type {Map<string, string>} local name → the helper's name */
  const ours = new Map();
  for (const st of source.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    if (!/(^|\/)i18n\/(core|T)$|^\.\/(core|T)$/.test(st.moduleSpecifier.text)) continue;
    const named = st.importClause?.namedBindings;
    if (named && ts.isNamedImports(named))
      for (const el of named.elements) ours.set(el.name.text, (el.propertyName ?? el.name).text);
  }

  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = ours.get(node.expression.text);
      const [a, b, c] = node.arguments;
      if (name === 't' || name === 'msg') {
        const texts = literals(a);
        if (texts) for (const text of texts) add(node, text, text);
        else bad(node, `${name}() needs its text written in place, not a variable`);
      } else if (name === 'tx') {
        const contexts = literals(a);
        const texts = literals(b);
        if (contexts?.length === 1 && texts) for (const text of texts) add(node, `${text}||${contexts[0] ?? ''}`, text);
        else bad(node, 'tx() needs its context and its text written in place');
      } else if (name === 'tn') {
        const one = literals(b);
        const other = literals(c);
        if (one?.length === 1 && other?.length === 1)
          add(node, one[0] ?? '', { one: one[0] ?? '', other: other[0] ?? '' });
        else bad(node, 'tn() needs both of its texts written in place');
      }
    } else if (
      (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      ours.get(node.tagName.text) === 'T'
    ) {
      const attr = node.attributes.properties.find(
        (p) => ts.isJsxAttribute(p) && ts.isIdentifier(p.name) && p.name.text === 'text',
      );
      const init = attr && ts.isJsxAttribute(attr) ? attr.initializer : undefined;
      const texts =
        init && ts.isStringLiteral(init)
          ? [init.text]
          : init && ts.isJsxExpression(init)
            ? literals(init.expression)
            : null;
      if (texts) for (const text of texts) add(node, text, text);
      else bad(node, '<T> needs its text written in place');
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { catalog, problems };
}

/** The `{name}` values and `<tag>`s of a text, sorted: a translation must keep exactly these. */
export function parts(/** @type {string} */ text) {
  return [...text.matchAll(/\{\w+\}|<\/?\w+\/?>/g)].map((m) => m[0]).sort();
}

/**
 * What is wrong with a language file, against the English texts.
 * @param {string} language  its code, e.g. "pl"
 * @param {Catalog} english
 * @param {Catalog} file
 * @returns {{ problems: string[], translated: number }}
 */
export function compare(language, english, file) {
  /** @type {string[]} */
  const problems = [];
  let translated = 0;
  const categories = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
  for (const [key, value] of Object.entries(file)) {
    const source = english[key];
    if (source === undefined) {
      problems.push(`${language}: "${key}" is not a text of the interface (any more): remove it`);
      continue;
    }
    if (typeof source === 'string') {
      if (typeof value !== 'string') {
        problems.push(`${language}: "${key}" is a sentence, not a count: give it one text`);
      } else if (value) {
        if (parts(value).join() !== parts(source).join())
          problems.push(`${language}: "${key}" must keep ${parts(source).join(' ') || 'no values or tags'}`);
        translated++;
      }
      continue;
    }
    if (typeof value !== 'object') {
      problems.push(`${language}: "${key}" is a count: give it the forms ${categories.join(', ')}`);
      continue;
    }
    const need = parts(source.other ?? '').join();
    for (const category of categories) {
      const form = value[category];
      if (!form) problems.push(`${language}: "${key}" lacks the form "${category}"`);
      // a form for exactly one thing may leave the number out ("jeden wiersz")
      else if (parts(form).join() !== need && !(category === 'one' && parts(`${form}{n}`).join() === need))
        problems.push(`${language}: "${key}" (${category}) must keep ${need || 'no values or tags'}`);
    }
    for (const category of Object.keys(value))
      if (!categories.includes(/** @type {Intl.LDMLPluralRule} */ (category)))
        problems.push(`${language}: "${key}" has a form "${category}" the language doesn't use`);
    translated++;
  }
  return { problems, translated };
}

/** @param {string} dir @returns {string[]} */
function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'test' ? [] : sourceFiles(path);
    return /\.tsx?$/.test(e.name) && !/\.(test|d)\.tsx?$/.test(e.name) ? [path] : [];
  });
}

/** Every text of the interface, sorted, and what could not be read. */
function collectAll() {
  /** @type {Catalog} */
  const all = {};
  /** @type {string[]} */
  const problems = [];
  for (const path of sourceFiles(SRC).sort()) {
    const name = relative(WEB, path);
    const found = collect(name, readFileSync(path, 'utf8'));
    problems.push(...found.problems);
    for (const [key, entry] of Object.entries(found.catalog)) {
      const before = all[key];
      if (before !== undefined && typeof before !== typeof entry)
        problems.push(`${name}: "${key}" is a sentence in one file and a count in another`);
      else if (typeof before === 'object' && typeof entry === 'object' && before.other !== entry.other)
        problems.push(
          `${name}: the count "${key}" has two plurals: "${before.other ?? ''}" and "${entry.other ?? ''}"`,
        );
      else all[key] = entry;
    }
  }
  const sorted = Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { catalog: sorted, problems };
}

const text = (/** @type {Catalog} */ catalog) => `${JSON.stringify(catalog, null, 2)}\n`;

function languageFiles() {
  try {
    return readdirSync(LOCALES).filter((f) => f.endsWith('.json'));
  } catch {
    return []; // no language yet
  }
}

function main() {
  const { catalog, problems } = collectAll();
  if (!process.argv.includes('--check')) {
    for (const p of problems) console.error(p);
    if (problems.length) process.exit(1);
    writeFileSync(MESSAGES, text(catalog));
    console.log(`i18n: ${String(Object.keys(catalog).length)} texts in src/i18n/messages.json`);
    return;
  }
  let current = '';
  try {
    current = readFileSync(MESSAGES, 'utf8');
  } catch {
    // reported below as out of date
  }
  if (current !== text(catalog))
    problems.push('src/i18n/messages.json is out of date: run `node scripts/i18n.mjs` in web/ and commit it');
  const total = Object.keys(catalog).length;
  /** @type {string[]} */
  const coverage = [];
  for (const name of languageFiles()) {
    const language = name.replace(/\.json$/, '');
    /** @type {Catalog} */
    let file;
    try {
      file = JSON.parse(readFileSync(join(LOCALES, name), 'utf8'));
    } catch (e) {
      problems.push(`${language}: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    const result = compare(language, catalog, file);
    problems.push(...result.problems);
    const share = total ? Math.round((result.translated / total) * 100) : 100;
    coverage.push(`${language} ${String(result.translated)}/${String(total)} (${String(share)}%)`);
  }
  for (const p of problems) console.error(p);
  if (problems.length) process.exit(1);
  console.log(`check-i18n: ok, ${String(total)} texts${coverage.length ? `; ${coverage.join(', ')}` : ''}`);
}

function selfTest() {
  /** @param {unknown} got @param {unknown} want @param {string} what */
  const same = (got, want, what) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      console.error(`i18n self-test: ${what}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
      process.exit(1);
    }
  };
  const found = collect(
    'x.tsx',
    `import { msg, t, tn, tx as ctx } from '../i18n/core'; import { T } from '../i18n/T';
     const a = t('Save'); const b = t(ok ? 'Yes' : \`No\`, {}); const c = ctx('verb', 'Open');
     const d = tn(n, '{n} row', '{n} rows'); const L = { x: msg('Label') };
     const e = <T text="A <a>link</a>" a={<a />} />; const f = <T text={'B'} />;
     const bad1 = t(name); const bad2 = tn(n, one, 'x'); const bad3 = <T text={x} />;
     const notOurs = other.t('Nope'); const g = fmt('Nope');`,
  );
  same(
    found.catalog,
    {
      Save: 'Save',
      Yes: 'Yes',
      No: 'No',
      'Open||verb': 'Open',
      '{n} row': { one: '{n} row', other: '{n} rows' },
      Label: 'Label',
      'A <a>link</a>': 'A <a>link</a>',
      B: 'B',
    },
    'the texts of a file',
  );
  same(found.problems.length, 3, 'texts that are not written in place are reported');
  const twice = `import { t, tn } from './core'; t('{n} row'); tn(n, '{n} row', '{n} rows');`;
  same(collect('y.ts', twice).problems.length, 1, 'a sentence and a count alike');
  const foreign = collect('z.tsx', `const t = (x) => x; t(name); t('Not ours'); const e = <T text="Nor this" />;`);
  same(foreign, { catalog: {}, problems: [] }, "a file's own t is not the helper's");

  /** @type {Catalog} */
  const english = {
    Save: 'Save',
    'Hi {name}, <a>go</a>': 'Hi {name}, <a>go</a>',
    '{n} row': { one: '{n} row', other: '{n} rows' },
  };
  const good = compare('pl', english, {
    Save: 'Zapisz',
    'Hi {name}, <a>go</a>': '<a>Idź</a>, {name}',
    '{n} row': { one: 'jeden wiersz', few: '{n} wiersze', many: '{n} wierszy', other: '{n} wiersza' },
  });
  same(good, { problems: [], translated: 3 }, 'a complete language file');
  same(compare('pl', english, { Save: '' }), { problems: [], translated: 0 }, 'an empty text is not translated yet');
  const wrong = compare('pl', english, {
    Gone: 'x',
    Save: { other: 'x' },
    'Hi {name}, <a>go</a>': 'Cześć {imie}',
    '{n} row': { one: '{n} wiersz', other: '{n} wiersza', two: 'x' },
  });
  same(wrong.problems.length, 6, 'a gone text, a wrong shape, a lost value, two missing forms, a form too many');
  same(compare('pl', english, { '{n} row': 'wiersze' }).problems.length, 1, 'a count given one text');
  console.log('i18n self-test: ok');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--self-test')) selfTest();
  else main();
}
