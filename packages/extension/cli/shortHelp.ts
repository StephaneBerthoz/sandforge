/**
 * The short text a command answers a line that lacks what it needs with:
 * `sandforge seed` typed alone said `Missing --target. Run with --help.`, and
 * the help it sent the reader to is 450 lines, the clone's 870, the flags
 * after a hundred lines of prose. It is built from the long help by name —
 * its first sentence, its three examples, what it requires and the first
 * line of each flag that matters first —, so that neither can drift from the
 * other: a flag the long help no longer names is not said, and a test holds
 * each command's list to its help.
 */

import { commandOf } from './invocation.js';
import type { Tool } from './sandforge.js';

/**
 * The flags a newcomer gives first, by command, after those it requires:
 * what to write and how, the dry run, the answer for a script, and the way
 * back.
 */
export const FIRST_FLAGS: Readonly<Partial<Record<Tool, readonly string[]>>> = {
  seed: [
    '--template',
    '--template-file',
    '--object',
    '--dry-run',
    '--json',
    '--seed',
    '--locale',
    '--remove',
  ],
  clone: [
    '--query',
    '--object',
    '--depth',
    '--dry-run',
    '--json',
    '--anonymize',
    '--accept-automation',
    '--mute-automation',
    '--remove',
  ],
  sync: ['--operation', '--where', '--dry-run', '--json', '--mute-automation', '--remove'],
  autopilot: ['--max-total', '--compliance', '--dry-run', '--fit', '--json', '--mute-automation'],
  dataops: ['--object', '--where', '--dry-run', '--restore', '--verify', '--json'],
};

/**
 * The exit codes every command ends with, on one line, in the root help's
 * words: a copy exits 3 for a partial run under `--fail-on-partial` alone.
 */
const EXIT_CODES =
  'Exit codes: 0 done, 1 refused or failed, 2 a bad command line, 3 partial (a copy: --fail-on-partial).';

/** The lines of the block `header` opens, the header with them, to the blank line that ends it. */
function blockOf(lines: readonly string[], header: RegExp): string[] {
  const at = lines.findIndex((line) => header.test(line));
  if (at < 0) return [];
  const end = lines.indexOf('', at);
  return lines.slice(at, end < 0 ? undefined : end);
}

/** The column every help's flags write their description at. */
const DESCRIBED_AT = 25;

/** The most characters a description of the short help takes. */
const DESCRIPTION_MOST = 74;

/**
 * Whether the line at `at` opens the entry of `flag`: the flag, its value,
 * then its description at its column, or on the line under it. A sentence
 * that names the flag in the help's prose is not its entry.
 */
function opensEntryOf(lines: readonly string[], at: number, flag: string): boolean {
  const line = lines[at] ?? '';
  if (!line.startsWith(`  ${flag}`) || !/^(?:$|[ ,<"|=])/.test(line.slice(flag.length + 2))) {
    return false;
  }
  if (line.length <= DESCRIBED_AT || line[DESCRIBED_AT - 1] === ' ') {
    // The flag and one value before the column, its `<…>` and `"…"` read whole.
    const head = line
      .slice(2, DESCRIBED_AT)
      .trimEnd()
      .replace(/<[^>]*>|"[^"]*"/g, 'X');
    return /^--\S+(?: \S+)?$/.test(head);
  }
  return (lines[at + 1] ?? '').startsWith(' '.repeat(DESCRIBED_AT));
}

/** Where a clause ends whatever stands beside it: a semicolon, a colon, a bracket, a dash. */
const CLAUSE_END = /^(?:[;:] | \(| — )/;

/** A comma that opens a clause by its word. */
const CLAUSE_OPENED = /^, (?:which|whose|where|when|unless|so|past|without|writing) /;

/** The fewest words on each side of a comma that parts two clauses, not two values of a list. */
const CLAUSE_WORDS = 4;

const wordsOf = (text: string): number => text.trim().split(/\s+/).length;

/**
 * Whether what stands before `at` in `said` reads whole: a clause ends
 * there. A comma between two values of a list ends none.
 */
function clauseEndsAt(said: string, at: number): boolean {
  const rest = said.slice(at);
  if (CLAUSE_END.test(rest) || CLAUSE_OPENED.test(rest)) return true;
  if (!rest.startsWith(', ')) return false;
  const marks = /[,;:(—]/;
  const before = said.slice(0, at).split(marks).at(-1) ?? '';
  const after = rest.slice(2).split(marks)[0] ?? '';
  return wordsOf(before) >= CLAUSE_WORDS && wordsOf(after) >= CLAUSE_WORDS;
}

/** The fewest characters a clause takes to say something of its flag: "simulate" alone does not. */
const CLAUSE_LEAST = 16;

/**
 * The first sentence of an entry's description, cut where a clause ends when
 * it is longer than a short line takes, or at a word, `…` after it. Cut at
 * any comma, "say what the run would insert, update, skip or refuse" read
 * "say what the run would insert, update", and a list as its first values.
 */
function firstSentenceOf(text: string): string {
  // A sentence ends on a full stop or a semicolon before a capital or the
  // name of a value, not on `e.g.`.
  const ends = [...text.matchAll(/[.;](?=\s+(?:[A-Z]|[a-z]+_)|$)/g)].find(
    ({ index }) => !/\b(?:e\.g|i\.e)$/.test(text.slice(0, index)),
  );
  const sentence = ends === undefined ? text : text.slice(0, ends.index + 1);
  const said = sentence.replace(/[.;]$/, '');
  if (said.length <= DESCRIPTION_MOST) return said;
  // The latest that leaves no bracket or quote open.
  const balanced = (cut: string): boolean =>
    (cut.match(/\(/g) ?? []).length === (cut.match(/\)/g) ?? []).length &&
    !cut.includes('{') &&
    (cut.match(/"/g) ?? []).length % 2 === 0;
  for (let at = DESCRIPTION_MOST; at >= CLAUSE_LEAST; at--) {
    const cut = said.slice(0, at);
    if (clauseEndsAt(said, at) && balanced(cut)) return cut;
  }
  const word = said.lastIndexOf(' ', DESCRIPTION_MOST - 2);
  const cut = said.slice(0, word > 0 ? word : DESCRIPTION_MOST - 2).replace(/[,;:]$/, '');
  return `${cut} …`;
}

/** The entry of the flag opened at `at`, said short: the flag and its value, then the first sentence of its description. */
function shortEntryAt(lines: readonly string[], at: number): string[] {
  const line = lines[at] ?? '';
  const described = line.length > DESCRIBED_AT && line[DESCRIBED_AT - 1] === ' ';
  const head = described ? line.slice(0, DESCRIBED_AT) : line;
  const words = described ? [line.slice(DESCRIBED_AT).trim()] : [];
  for (let i = at + 1; (lines[i] ?? '').startsWith(' '.repeat(DESCRIBED_AT)); i++) {
    // A line that ends on its column of default, or one the next sentence
    // opens with its capital, ends the first.
    const said = words.at(-1) ?? '';
    const next = (lines[i] ?? '').trim();
    if (/\(default: [^)]*\)$/.test(said) || (/^[A-Z]/.test(next) && !/[,(—-]$/.test(said))) break;
    words.push(next);
  }
  // The column of its default, and the defaults said inside the sentence, are the long help's.
  const text = words
    .join(' ')
    .replace(/\s*\(default: [^)]*\)/g, '')
    .trim();
  if (text === '') return [head.trimEnd()];
  const sentence = firstSentenceOf(text);
  return described
    ? [`${head}${sentence}`]
    : [head.trimEnd(), `${' '.repeat(DESCRIBED_AT)}${sentence}`];
}

/**
 * The entry of each of `flags` in `help`, in their order, said short, and
 * the flags it names none of. Exported so it can be tested.
 */
export function firstFlagLines(
  help: string,
  flags: readonly string[],
): { lines: string[]; absent: string[] } {
  const all = help.split('\n');
  const lines: string[] = [];
  const absent: string[] = [];
  for (const flag of flags) {
    const at = all.findIndex((_, i) => opensEntryOf(all, i, flag));
    if (at < 0) absent.push(flag);
    else lines.push(...shortEntryAt(all, at));
  }
  return { lines, absent };
}

/**
 * The short help of `tool`, from its long `help`: its title, its examples,
 * the first line of each flag it requires and of each of `flags`, the exit
 * codes, and the line that gives every option.
 */
export function shortHelp(
  help: string,
  tool: Tool,
  flags: readonly string[] = FIRST_FLAGS[tool] ?? [],
): string {
  const lines = help.split('\n');
  const title = lines.slice(0, Math.max(lines.indexOf(''), 1));
  const examples = blockOf(lines, /^Examples\b/);
  const block = blockOf(lines, /^Required:$/);
  const required = block.flatMap((line, i) =>
    i === 0
      ? [line]
      : opensEntryOf(block, i, line.trim().split(' ')[0] ?? '')
        ? shortEntryAt(block, i)
        : [],
  );
  const first = firstFlagLines(help, flags).lines;
  return [
    ...title,
    ...(examples.length > 0 ? ['', ...examples] : []),
    ...(required.length > 1 ? ['', ...required] : []),
    ...(first.length > 0 ? ['', 'First options:', ...first] : []),
    '',
    EXIT_CODES,
    `Every option: ${commandOf(tool)} --help`,
    '',
  ].join('\n');
}

/**
 * The help a line asks for: `--help` the whole of it, `-h` alone the short
 * one, whose last line gives the other.
 */
export function askedHelp(args: readonly string[], help: string, tool: Tool): string {
  return args.includes('--help') ? help : shortHelp(help, tool);
}

/**
 * What a line that lacks what the command needs is told on stderr: why, then
 * the short help. With `--json` the reason alone, which the answer of the
 * exit reads from the last line it says.
 */
export function missingWords(reason: string, short: () => string, json: boolean): string {
  return json ? `${reason} Run with --help.\n` : `${reason}\n\n${short()}`;
}
