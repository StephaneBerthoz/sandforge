import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it, vi } from 'vitest';

import { DOCTOR_HELP } from '../packages/extension/cli/doctor.js';
import { ORG_WORDS } from '../packages/extension/cli/orgFlags.js';
import { TOOLS, type Tool } from '../packages/extension/cli/sandforge.js';

/**
 * Documentation gate for the options a page names beside a command.
 *
 * The page of Sync, and the upgrading page after it, said that
 * `--max-records` goes by the count of a dry run. `sync` reads no such
 * option: typed as the page says, the line is refused, exit 2. Each page of a
 * module, and each row of what a release changes, is read here, and an option
 * it names is held to the help of the command it is named beside:
 *
 * - in one span with it, `clone --upsert`, or on one line of a block to copy;
 * - in a list of them, "`--dry-run` of `sync`, `clone` and `frozen load`":
 *   each reads it;
 * - in the same sentence of a page, or the same row, the command named in a
 *   span or by its module, "a clone", "a Sync": one of them reads it. A
 *   sentence of a module's page that names none speaks of the one named before
 *   it in its paragraph, or of the page's own.
 *
 * Run from the repo root: npx vitest run docs/command-options.docs.test.ts
 */

const DOCS = dirname(fileURLToPath(import.meta.url));

const read = (path: string): string =>
  readFileSync(resolve(DOCS, path), 'utf8').replace(/\r\n/g, '\n');

/** A command a page names: a script of the package, or the word that checks the machine. */
type Command = Tool | 'doctor';

const COMMANDS: readonly Command[] = [...(Object.keys(TOOLS) as Tool[]), 'doctor'];

/**
 * What a module's page is about: the commands that run what it describes. A
 * page none of whose module runs from the command line has none.
 */
const OF_THE_PAGE: Readonly<Record<string, readonly Command[]>> = {
  // The page of Forge, whose clone is its command line.
  'forge-reference.md': ['clone'],
  'modules/ai-assistant.md': ['mcp'],
  'modules/automation.md': ['pipeline'],
  'modules/autopilot.md': ['autopilot'],
  'modules/checkpoint.md': ['checkpoint'],
  'modules/compare.md': ['compare'],
  'modules/dataops.md': ['dataops', 'backup', 'cleanup', 'empty'],
  'modules/frozen-dataset.md': ['frozen'],
  'modules/grappe.md': [],
  // What Sync does of an export of sfdmu.
  'modules/migration.md': ['sync'],
  'modules/monitor.md': ['monitor'],
  // Puts the users of a sandbox back after its refresh.
  'modules/recovery.md': ['users'],
  // Reads the runs of the machine, and what they left.
  'modules/reports.md': ['audit'],
  'modules/seed.md': ['seed'],
  'modules/sync.md': ['sync'],
};

/** The words a sentence names a command by without its span. */
const IN_WORDS: ReadonlyArray<readonly [words: RegExp, commands: readonly Command[]]> = [
  [/\bclon(?:es?|ing)\b|\bForge\b/i, ['clone']],
  [/\bSyncs?\b/i, ['sync']],
  [/\bseeds?\b/i, ['seed']],
  [/\bAutopilot\b/, ['autopilot']],
  [/\bFrozen\b/, ['frozen']],
  [/\brewinds?\b|\breplays?\b|\bCheckpoints\b/i, ['checkpoint']],
  [/\bmaskings?\b/i, ['dataops']],
  [/\brestores?\b/i, ['backup']],
  [/\bcleanup\b/i, ['cleanup']],
  [/\bemptying\b/i, ['empty']],
  // What a run created is deleted by the command that ran it.
  [/\bremovals?\b/i, ['clone', 'sync', 'seed', 'frozen', 'checkpoint', 'users']],
  [/\b(?:any|each|every) command\b/i, COMMANDS],
];

const OPTION = /(?<![\w-])--[a-z][a-z0-9-]*[a-z0-9]/g;

const optionsIn = (text: string): string[] => [...text.matchAll(OPTION)].map(([option]) => option);

const NAMES = COMMANDS.join('|');

/** The start of a line that runs a command, or of a span that names one: `npx sandforge clone`, `clone`. */
const COMMAND = new RegExp(
  '^(?:\\$ |- run: |run: )?(?:npx (?:-y )?|pnpm exec tsx packages/extension/cli/)?' +
    `(?:sandforge(?:@\\S+)?[ -]|sf sandforge )?(${NAMES})(?:\\.ts)?(?![\\w:.-])`,
);

/** An option of the line of `sf` that signs in to an org, which a row names without its command. */
const OF_THE_SIGN_IN = '--instance-url';

/** A span that runs another program, whose options are its own. */
const ANOTHER_PROGRAM = /^(?:claude|code|curl|gh|git|jq|node|npm|pnpm|sf) /;

/** The command a span or a line opens with. */
const commandOf = (text: string): Command | undefined =>
  COMMAND.exec(text)?.[1] as Command | undefined;

const spansOf = (text: string): string[] =>
  [...text.matchAll(/`([^`]+)`/g)].map(([, span = '']) => span);

/**
 * The options a command's help gives: those of its usage and of its entries,
 * which are indented, and not those of a line it gives of another command,
 * the removal of a run by the one that wrote it.
 */
function optionsOfHelp(command: Command, help: string): Set<string> {
  const others = COMMANDS.filter((each) => each !== command).join('|');
  const lineOfAnother = new RegExp(
    `sandforge[ -](?:${others})\\b(?:\\.ts)?(?: (?!--)[\\w-]+)?(?: --[a-z-]+(?: (?:<[^>]+>|\\w+))?)+`,
    'g',
  );
  const given = help
    .split('\n')
    .filter((line) => line.startsWith('  '))
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(lineOfAnother, ' ');
  // The dispatcher reads these for the org of each command that has one.
  return new Set([...optionsIn(given), ...ORG_WORDS.filter((word) => word.startsWith('--'))]);
}

const readBy = new Map<Command, Set<string>>();

const reads = (command: Command, option: string): boolean =>
  readBy.get(command)?.has(option) ?? false;

/** What a script prints for `--help`, asked as the dispatcher runs it. */
async function helpOf(tool: Tool): Promise<string> {
  const script = (await import(`../packages/extension/cli/sandforge-${tool}.ts`)) as {
    main: (argv: string[]) => Promise<unknown>;
  };
  let printed = '';
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(((text: string) => {
    printed += text;
    return true;
  }) as never);
  const ended = new Error('the script ended');
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
    throw ended;
  }) as never);
  try {
    await script.main(['node', `sandforge-${tool}.ts`, '--help']);
  } catch (thrown) {
    if (thrown !== ended) throw thrown;
  } finally {
    stdout.mockRestore();
    exit.mockRestore();
    process.exitCode = undefined;
  }
  return printed;
}

/** Whether a line starts a piece of a page of its own, and goes on from none. */
const STARTS = /^\s*(?:$|[|#>]|[-*] |\d+\. )/;

/** A page's paragraphs, items and rows, each on one line, and the lines of its blocks to copy. */
function piecesOf(page: string): { prose: string[]; blocks: string[] } {
  const prose: string[] = [];
  const blocks: string[] = [];
  let inBlock = false;
  let goesOn = false;
  for (const line of page.split('\n')) {
    if (/^\s*```/.test(line)) {
      inBlock = !inBlock;
      goesOn = false;
    } else if (inBlock) {
      // A line cut at a backslash is one line.
      if (goesOn) blocks.push(`${(blocks.pop() ?? '').replace(/\\$/, '')}${line.trim()}`);
      else blocks.push(line.trim());
      goesOn = line.endsWith('\\');
    } else {
      if (goesOn && !STARTS.test(line)) prose.push(`${prose.pop() ?? ''} ${line.trim()}`);
      else prose.push(line.trim());
      goesOn = line.trim() !== '' && !line.startsWith('|');
    }
  }
  return { prose: prose.filter((piece) => piece !== ''), blocks };
}

const LIST = '`[^`]+`(?:(?:,| and| or|, and|, or) `[^`]+`)*';

/** Options said of a list of commands: "`--dry-run` of `sync`, `clone` and `frozen load`". */
const OPTIONS_OF_COMMANDS = new RegExp(`(${LIST}) (?:of|for) (?:a |an |the )?(${LIST})`, 'g');

/** The options `text` names in one span with a command, or of a list of them, that one of them does not read. */
function notReadByTheirs(text: string): string[] {
  const found = spansOf(text).flatMap((span) => {
    const command = commandOf(span);
    if (command === undefined) return [];
    return optionsIn(span)
      .filter((option) => !reads(command, option))
      .map((option) => `${option}, which ${command} does not read, in "${span}"`);
  });
  for (const [whole, options = '', commands = ''] of text.matchAll(OPTIONS_OF_COMMANDS)) {
    const named = spansOf(options).filter((span) => span.startsWith('--'));
    for (const span of spansOf(commands)) {
      // One with options of its own is said for them.
      const command = optionsIn(span).length > 0 ? undefined : commandOf(span);
      if (command === undefined) continue;
      for (const option of named.flatMap(optionsIn)) {
        if (!reads(command, option)) {
          found.push(`${option}, which ${command} does not read, in "${whole}"`);
        }
      }
    }
  }
  return found;
}

/** The commands a sentence names, in a span or by the words of their module. */
function commandsNamed(sentence: string): Command[] {
  const inSpans = spansOf(sentence).flatMap((span) => commandOf(span) ?? []);
  const words = sentence.replace(/`[^`]*`/g, ' ');
  return [
    ...inSpans,
    ...IN_WORDS.flatMap(([named, commands]) => (named.test(words) ? commands : [])),
  ];
}

/** The options a sentence names apart from any command, that none of `beside` reads. */
function notReadBeside(sentence: string, beside: readonly Command[]): string[] {
  // An option a page misspells on purpose, to say it is refused, is read by none.
  return spansOf(sentence.replace(/misspelt `[^`]+`/g, ' '))
    .filter((span) => commandOf(span) === undefined && !ANOTHER_PROGRAM.test(span))
    .flatMap(optionsIn)
    .filter(
      (option) => option !== OF_THE_SIGN_IN && !beside.some((command) => reads(command, option)),
    )
    .map(
      (option) =>
        `${option}, which ${[...new Set(beside)].join(', ')} do not read, in "${sentence.slice(0, 200)}"`,
    );
}

/** What a page of the module `own` runs names beside a command that does not read it. */
function wrongOnAPage(page: string, own: readonly Command[]): string[] {
  const { prose, blocks } = piecesOf(page);
  const lines = blocks.flatMap((line) => {
    const [run = ''] = line.split(/ (?:[|>#]|&&) /);
    const command = commandOf(run);
    if (command === undefined) return [];
    return optionsIn(run)
      .filter((option) => !reads(command, option))
      .map((option) => `${option}, which ${command} does not read, in "${run}"`);
  });
  const sentences = prose.flatMap((piece) => {
    let before: Command[] = [];
    return piece.split(/(?<=[.!?;:]) +(?=[A-Z*`_(-])/).flatMap((sentence) => {
      const named = commandsNamed(sentence);
      if (named.length > 0) before = named;
      const beside = [...before, ...own];
      return notReadBeside(sentence, beside.length > 0 ? beside : COMMANDS);
    });
  });
  return [...lines, ...prose.flatMap(notReadByTheirs), ...sentences];
}

/** What a row names beside a command that does not read it. A row that names no command speaks of any. */
function wrongInARow(row: string): string[] {
  const named = commandsNamed(row);
  return [
    ...notReadByTheirs(row),
    ...notReadBeside(row.replace(/\s+/g, ' '), named.length > 0 ? named : COMMANDS),
  ];
}

/** The rows of what each release changes, the coming one's first. */
const rowsOfTheReleases = (): string[] =>
  read('upgrading.md')
    .split('\n')
    .filter((line) => line.startsWith('|') && !/^[|\s:-]+$/.test(line));

const modulePages = (): string[] => [
  'forge-reference.md',
  ...readdirSync(resolve(DOCS, 'modules'))
    .filter((file) => file.endsWith('.md'))
    .map((file) => `modules/${file}`),
];

beforeAll(async () => {
  readBy.set('doctor', optionsOfHelp('doctor', DOCTOR_HELP));
  // One after the other: each prints on the one stdout.
  for (const tool of Object.keys(TOOLS) as Tool[]) {
    readBy.set(tool, optionsOfHelp(tool, await helpOf(tool)));
  }
}, 300_000);

describe('the options a page names beside a command', () => {
  it('reads the help of each command, the page of each module and the rows of each release', () => {
    for (const command of COMMANDS) {
      expect(readBy.get(command)?.size, command).toBeGreaterThan(ORG_WORDS.length);
    }
    expect(reads('sync', '--max-records-per-object')).toBe(true);
    expect(reads('sync', '--max-records')).toBe(false);
    expect(reads('clone', '--max-total')).toBe(true);
    expect(reads('checkpoint', '--max-records')).toBe(true);
    // Its help gives the line that deletes a copy, which `sync` runs.
    expect(reads('autopilot', '--remove')).toBe(false);
    // A page of a new module says here which command is its own.
    expect(modulePages().toSorted()).toEqual(Object.keys(OF_THE_PAGE).toSorted());
    expect(rowsOfTheReleases().filter((row) => optionsIn(row).length > 0).length).toBeGreaterThan(
      100,
    );
  });

  it.each(Object.entries(OF_THE_PAGE))('are those its help gives, on the page %s', (page, own) => {
    expect(wrongOnAPage(read(page), own)).toEqual([]);
  });

  it('are those its help gives, in each row of what a release changes', () => {
    expect(rowsOfTheReleases().flatMap(wrongInARow)).toEqual([]);
  });

  it('are refused where the command named beside them does not read them', () => {
    // The two sentences that named `--max-records` for a sync.
    expect(
      wrongOnAPage(
        'The simulation counts such a price linked, not created (`pricesLinked`), and `--max-records` goes by that count; a price read without a currency stays counted as created.',
        ['sync'],
      ),
    ).toEqual([expect.stringMatching(/^--max-records, which sync do not read/)]);
    expect(
      wrongInARow(
        '| `--dry-run` of `sync`, `clone` and `frozen load`: each counted to insert | `--max-records` and `--max-total` go by the new count |',
      ),
    ).toEqual([expect.stringMatching(/^--max-records, which sync, clone, frozen do not read/)]);
    for (const [said, option] of [
      ['Type `sandforge sync --max-total 100`.', '--max-total'],
      ['```sh\nnpx sandforge sync --source SRC \\\n  --target DEV --upsert\n```', '--upsert'],
      ['`--max-total` of `clone` and `sync` bounds what they write.', '--max-total'],
      ['A line cut in two names\n`sync --upsert` all the same.', '--upsert'],
    ] as const) {
      expect(wrongOnAPage(said, ['sync', 'clone']), said).toEqual([
        expect.stringContaining(`${option}, which sync does not read`),
      ]);
    }
  });

  it('are let be where one named beside them, or the page, reads them', () => {
    for (const said of [
      '`--max-records-per-object` bounds the reading of each object.',
      'A clone writes over the records it finds with `--upsert`.',
      '`clone --max-total` bounds a clone, and a sync has no such option.',
      '`sandforge checkpoint rewind` asks first. `--max-records` bounds it.',
      'Sign in again with `sf org login web --alias DEV`.',
      'A misspelt `--dryrun` is refused.',
      '```sh\nnpx sandforge sync --source SRC --target DEV --json | jq --raw-output .status\n```',
    ]) {
      expect(wrongOnAPage(said, ['sync']), said).toEqual([]);
    }
    expect(wrongInARow('| `--json` of a run gains a key |')).toEqual([]);
  });
});
