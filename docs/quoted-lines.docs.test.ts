import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Documentation gate for the lines the pages quote of a run.
 *
 * The pages tell a reader what a command or the panel says in its own words,
 * in inline code: `written empty: Task.WhatId on 162 record(s)`. Nothing held
 * most of them to the code. The line `anonymize: on, every personal field`
 * was reworded in 1.95.0, since a run replaces the fields it recognizes and
 * promises no more, and the Sync guide went on quoting the promise.
 *
 * So each phrase in inline code that reads as a sentence is looked for in the
 * texts of the code: the strings of the command lines, of the extension, of
 * the shared package and of the files Reports saves, and the English of the
 * panel. A quoted line holds a figure, an alias or an object's name where the
 * code holds a `${…}`: the phrase is cut there, and so is the code's text, and
 * each piece of twelve characters or more must be in one of them. A piece may
 * run over such places, from the end of a text to the start of the next, the
 * code writing `${n} ${n === 1 ? 'was' : 'were'} left out`, but in the texts
 * of one file alone.
 * Strings joined with `+` are read as one, and a constant named in a text as
 * what it holds.
 *
 * What it does not read: a fenced block, a command, `environments.md`, whose
 * own test replays its sessions word for word (`environments.docs.test.ts`),
 * and a piece shorter than twelve characters. A piece found proves the words
 * are still printed somewhere, not that the command the page names prints them.
 *
 * Run from the repo root: npx vitest run docs/quoted-lines.docs.test.ts
 */

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXTENSION = join(REPO_ROOT, 'packages', 'extension');

/** The folders whose strings a reader is shown. */
const SPOKEN = [
  join(EXTENSION, 'cli'),
  join(EXTENSION, 'src'),
  join(REPO_ROOT, 'packages', 'shared', 'src'),
  // The columns of the files the Reports page saves.
  join(REPO_ROOT, 'packages', 'webview', 'src', 'pages', 'Reports'),
];

/** Where a text or a phrase is cut: what stands there changes from a run to the next. */
const CUT = '\u0000';

/** The shortest piece that is looked for: under it, words found prove little. */
const PIECE = 12;

/** The pages read, `environments.md` left to its own test. */
const PAGES = [
  ...['docs', join('docs', 'modules'), join('packages', 'cli')].flatMap((folder) =>
    readdirSync(join(REPO_ROOT, folder))
      .filter((name) => name.endsWith('.md') && name !== 'environments.md')
      .map((name) => join(folder, name)),
  ),
].sort();

const wordsOnly = (text: string): string => text.replace(/\s+/g, ' ');

function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts'))
    .filter((name) => !name.split(sep).some((part) => part === 'test' || part === 'testing'))
    .map((name) => join(folder, name));
}

/** Every text of an expression, `${…}` and what is not text read as a cut. */
function textOf(node: ts.Expression, held: ReadonlyMap<string, string>): string {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return textOf(node.expression, held);
  if (ts.isAsExpression(node)) return textOf(node.expression, held);
  if (ts.isTemplateExpression(node)) {
    return node.templateSpans.reduce(
      (text, span) => text + textOf(span.expression, held) + span.literal.text,
      node.head.text,
    );
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return textOf(node.left, held) + textOf(node.right, held);
  }
  if (ts.isIdentifier(node)) return held.get(node.text) ?? CUT;
  return CUT;
}

const isText = (node: ts.Node): node is ts.Expression =>
  ts.isStringLiteralLike(node) ||
  ts.isTemplateExpression(node) ||
  (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken);

/** A text of `vscode.l10n.t` names what it is given by its place: `{0}`. */
const PLACE = /\{\d+\}/g;

/** Every string of a catalogue, at any depth, `{{…}}` read as a cut. */
function catalogueTexts(node: unknown): string[] {
  if (typeof node === 'string') return [node.replace(/\{\{[^}]*\}\}/g, CUT)];
  if (typeof node !== 'object' || node === null) return [];
  return Object.values(node).flatMap(catalogueTexts);
}

/** The texts each file of the product holds, one after the other, cut at what changes. */
function spokenTexts(): string[] {
  const parsed = SPOKEN.flatMap(sourceFiles).map((file) =>
    ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true),
  );
  // The constants that hold a text alone, by name; one name for two texts holds none.
  const held = new Map<string, string>();
  const twice = new Set<string>();
  for (const file of parsed) {
    for (const statement of file.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (!ts.isIdentifier(name) || !initializer || !isText(initializer)) continue;
        const text = textOf(initializer, held);
        if (held.has(name.text) && held.get(name.text) !== text) twice.add(name.text);
        held.set(name.text, text);
      }
    }
  }
  for (const name of twice) held.delete(name);
  let texts: string[] = [];
  const visit = (node: ts.Node): void => {
    if (isText(node)) {
      texts.push(textOf(node, held));
      // What stands in a `${…}` may hold texts of its own: `${n > 1 ? 'they are' : 'it is'}`.
      const inside = (part: ts.Node): void => {
        if (isText(part) || ts.isParenthesizedExpression(part)) ts.forEachChild(part, inside);
        else if (ts.isTemplateSpan(part)) ts.forEachChild(part, inside);
        else visit(part);
      };
      ts.forEachChild(node, inside);
      return;
    }
    ts.forEachChild(node, visit);
  };
  const read = parsed.map((file) => {
    texts = [];
    visit(file);
    return texts;
  });
  const english = JSON.parse(
    readFileSync(
      join(REPO_ROOT, 'packages', 'webview', 'src', 'i18n', 'locales', 'en.json'),
      'utf8',
    ),
  ) as unknown;
  return [...read, catalogueTexts(english)].map((said) =>
    wordsOnly(['', ...said.map((text) => text.replace(PLACE, CUT)), ''].join(CUT)),
  );
}

const SAID = spokenTexts();

/** A word as a sentence writes it: no option, no field, no path, no id. */
const WORD = /^[('"]?[a-z][a-z'’-]*[)'",.:;]*$/;

/** What starts a command or a value, which no line of the product says. */
const NOT_A_LINE = /^(?:npx|sf|sandforge|pnpm|npm|node|git|gh|code|claude|echo|--|[{["$])/;

/** The phrases of a page that read as a sentence: three plain words or more, and no command. */
function phrasesOf(page: string): string[] {
  return [...page.replace(/^[ \t]*```[\s\S]*?^[ \t]*```/gm, '').matchAll(/`([^`]+)`/g)]
    .map(([, quoted = '']) => wordsOnly(quoted).trim())
    .filter((phrase) => !NOT_A_LINE.test(phrase) && !/[{}]/.test(phrase))
    .filter((phrase) => phrase.split(' ').filter((word) => WORD.test(word)).length >= 3);
}

const longEnough = (pieces: readonly string[]): string[] =>
  pieces.map((piece) => piece.trim()).filter((piece) => piece.length >= PIECE);

/** The pieces of a phrase, cut where a run puts a value of its own. */
const piecesOf = (phrase: string): string[] =>
  longEnough(
    phrase.replace(/"[^"]*"|<[^>]*>|https?:\/\/[^\s,)]+|…|\.\.\.|\d[\d.,:]*/g, CUT).split(CUT),
  );

/** Whether a text of the code ends on these words, or starts on them. */
const endsOn = (said: string, words: string): boolean =>
  said.includes(words + CUT) || said.includes(`${words} ${CUT}`);
const startsOn = (said: string, words: string): boolean =>
  said.includes(CUT + words) || said.includes(`${CUT} ${words}`);
const standsAlone = (said: string, words: string): boolean =>
  [CUT, `${CUT} `].some((before) =>
    [CUT, ` ${CUT}`].some((after) => said.includes(before + words + after)),
  );

/**
 * Whether the code holds a piece: in one text, or over the end of one and the
 * start of the next, `${n} ${n === 1 ? 'was' : 'were'} left out`. One text for
 * each ten characters at most, or any words would be found one by one.
 */
function heldIn(said: string, piece: string): boolean {
  const most = Math.floor(piece.length / 10);
  // Where a text may end: at a space, at a mark, after a bracket opened.
  const seams = [...piece.matchAll(/ |(?<=\()|(?=[),.:;])/g)].map(({ index }) => index);
  const stops = [...new Set([0, ...seams, piece.length])];
  // For each stop, the fewest texts that hold what stands before it.
  const fewest: number[] = [0];
  for (let to = 1; to < stops.length; to += 1) {
    fewest[to] = Infinity;
    for (let from = 0; from < to; from += 1) {
      const texts = (fewest[from] ?? Infinity) + 1;
      if (texts > most || texts >= (fewest[to] ?? Infinity)) continue;
      const run = piece.slice(stops[from], stops[to]).trim();
      const found = from === 0 ? endsOn : to === stops.length - 1 ? startsOn : standsAlone;
      if (found(said, run)) fewest[to] = texts;
    }
  }
  return (fewest[stops.length - 1] ?? Infinity) <= most;
}

const held = (piece: string): boolean =>
  SAID.some((said) => said.includes(piece)) || SAID.some((said) => heldIn(said, piece));

/** A piece without the marks at its ends, once it is cut at a name. */
const bare = (piece: string): string => piece.replace(/^[\s:;,.)]+|[\s:;,.(]+$/g, '');

/**
 * What the code holds nowhere of a phrase. A piece not found is cut once more
 * at the names and the options in it, which a text may be given: `copies as
 * PROD holds them`, `; --anonymize-everything replaces them too`.
 */
const notHeld = (phrase: string): string[] =>
  piecesOf(phrase)
    .filter((piece) => !held(piece))
    .flatMap((piece) =>
      longEnough(piece.split(/--[a-z][a-z-]*|(?<![\w-])[\w.-]*[A-Z][\w.-]*/).map(bare)),
    )
    .filter((piece) => !held(piece));

/** A page as it is on the disk, its lines ended alike on every system. */
const pageOf = (page: string): string =>
  readFileSync(join(REPO_ROOT, page), 'utf8').replace(/\r\n/g, '\n');

/** The phrases a page quotes that no text of the code holds, each with the piece missing. */
const strays = (text: string): Array<{ phrase: string; missing: string[] }> =>
  phrasesOf(text)
    .map((phrase) => ({ phrase, missing: notHeld(phrase) }))
    .filter(({ missing }) => missing.length > 0);

/**
 * The phrases a page quotes that SandForge does not say, and who does. The
 * words of Salesforce are the ones an org answered.
 */
const SAID_BY_OTHERS: ReadonlyArray<{ page: string; phrase: string; by: string }> = [
  {
    page: join('docs', 'forge-quickstart.md'),
    phrase: 'Cannot select a person account',
    by: 'Salesforce',
  },
  {
    page: join('docs', 'forge-quickstart.md'),
    phrase: 'invalid currency code',
    by: 'Salesforce',
  },
  {
    page: join('docs', 'forge-record-scoped.md'),
    phrase: 'Asset.RecordType ID not valid for the user',
    by: 'Salesforce',
  },
  {
    page: join('docs', 'modules', 'frozen-dataset.md'),
    phrase: 'total price must be specified',
    by: 'Salesforce',
  },
  {
    page: join('docs', 'modules', 'sync.md'),
    phrase: '403::User not allowed to subscribe CDC without required permissions',
    by: 'Salesforce',
  },
  {
    page: join('docs', 'modules', 'dataops.md'),
    phrase: 'dean j martinez',
    by: 'a text someone typed, whose name is found',
  },
  {
    page: join('docs', 'upgrading.md'),
    phrase: 'invalid currency code',
    by: 'Salesforce',
  },
  {
    page: join('docs', 'upgrading.md'),
    phrase: 'The requested resource does not exist',
    by: 'Salesforce',
  },
  {
    page: join('docs', 'upgrading.md'),
    phrase: 'INVALID_SESSION_ID: Session expired or invalid',
    by: 'Salesforce',
  },
  {
    page: join('docs', 'upgrading.md'),
    phrase: 'request to <alias> failed, reason: socket hang up',
    by: 'the network library, the address of the org replaced by its alias',
  },
  {
    page: join('docs', 'upgrading.md'),
    phrase: 'Every personal field (automatic)',
    by: 'SandForge 1.94, before the words changed',
  },
  {
    page: join('docs', 'upgrading.md'),
    phrase: 'anonymize: on, every personal field',
    by: 'SandForge 1.94, before the words changed',
  },
  {
    page: join('docs', 'upgrading.md'),
    phrase: 'encrypted and read masked',
    by: 'SandForge 1.95.0, before the words changed',
  },
  {
    page: join('docs', 'upgrading.md'),
    phrase: 'read masked by the user',
    by: 'SandForge 1.95.0, before the words changed',
  },
  {
    page: join('docs', 'upgrading.md'),
    phrase: 'encrypted and read masked: …',
    by: 'SandForge 1.95.0, before the words changed',
  },
  {
    page: join('docs', 'upgrading.md'),
    phrase: 'cut at its cap',
    by: 'SandForge 1.95, before the words changed',
  },
  {
    page: join('docs', 'upgrading.md'),
    phrase: 'discovery stopped before it had walked everything',
    by: 'SandForge 1.95, before the words changed',
  },
  {
    page: join('docs', 'upgrading.md'),
    phrase: 'No value left: every record kept was read, and none holds a value it held before.',
    by: 'SandForge 1.95.0, before the words changed',
  },
  {
    page: join('docs', 'upgrading.md'),
    phrase: 'N masked but for a field',
    by: 'SandForge 1.95.1, before the words changed',
  },
  {
    page: join('docs', 'upgrading.md'),
    phrase: 'The org said: its posts were not counted to the end: the run stopped before',
    by: 'SandForge 1.95.1, before the words changed',
  },
];

const saidByAnother = (page: string, phrase: string): boolean =>
  SAID_BY_OTHERS.some((other) => other.page === page && other.phrase === phrase);

describe('the lines of a run the pages quote', () => {
  it('stand in the texts of the code, but for those another says', { timeout: 60_000 }, () => {
    const wrong = PAGES.flatMap((page) =>
      strays(pageOf(page))
        .filter(({ phrase }) => !saidByAnother(page, phrase))
        .map(
          ({ phrase, missing }) =>
            `${page}: \`${phrase}\` -- not in the code: ${missing.join(' | ')}`,
        ),
    );
    expect(wrong).toEqual([]);
  });

  it('are read: the pages quote tens of them', () => {
    expect(PAGES.flatMap((page) => phrasesOf(pageOf(page))).length).toBeGreaterThan(60);
  });

  it.each(SAID_BY_OTHERS)('$page still quotes `$phrase`, said by $by', ({ page, phrase }) => {
    expect(strays(pageOf(page)).map((stray) => stray.phrase)).toContain(phrase);
  });

  it('are refused in the words of before, on a page that is not about them', () => {
    const page = [
      'The run says `anonymize: on, the personal fields SandForge recognizes`,',
      'or `anonymize: on, every personal field`.',
    ].join('\n');
    expect(strays(page)).toEqual([
      {
        phrase: 'anonymize: on, every personal field',
        missing: ['anonymize: on, every personal field'],
      },
    ]);
  });

  it('are refused when their words stand in two files that never print them together', () => {
    expect(strays('It reads `an apply now asks you to type <alias> first`.')).toEqual([
      {
        phrase: 'an apply now asks you to type <alias> first',
        missing: ['an apply now asks you to type'],
      },
    ]);
  });

  it('are read over a line of the page, a value of the run and a choice of words', () => {
    const page =
      'It says `2 failed, 2 of them held back\nfor want of ProductSellingModelOption, excluded from this run`' +
      ' and `written empty: Task.WhatId on 162 record(s)`.';
    expect(phrasesOf(page)).toHaveLength(2);
    expect(strays(page)).toEqual([]);
  });

  it('are not read in a command, a shape or a fenced block', () => {
    const page = [
      '`sandforge clone every word of this line`, `refused: { code, message or none }`',
      '- a step:',
      '  ```bash',
      '  echo no `line of the product here` is read',
      '  ```',
    ].join('\n');
    expect(phrasesOf(page)).toEqual([]);
  });
});
