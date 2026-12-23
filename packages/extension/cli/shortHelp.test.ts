import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIRST_FLAGS, askedHelp, firstFlagLines, missingWords, shortHelp } from './shortHelp.js';
import { commandOf } from './invocation.js';
import { parseArgs as parseSeed } from './sandforge-seed.js';
import { parseArgs as parseClone } from './clone/args.js';
import { parseArgs as parseSync } from './sandforge-sync.js';
import { parseArgs as parseAutopilot } from './sandforge-autopilot.js';
import { parseArgs as parseDataops } from './sandforge-dataops.js';
import { helpText, type Tool } from './sandforge.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** What a parse wrote on `stream` before it exited, and its exit code. */
function said(
  parse: (argv: string[]) => unknown,
  words: string[],
  stream: 'stdout' | 'stderr',
): { text: string; code: number | undefined } {
  let text = '';
  let code: number | undefined;
  vi.spyOn(process[stream], 'write').mockImplementation((chunk: string | Uint8Array) => {
    text += String(chunk);
    return true;
  });
  vi.spyOn(process, 'exit').mockImplementation(((exit?: number) => {
    code = exit;
    throw new Error(`exit ${exit}`);
  }) as never);
  try {
    parse(['node', 'script.ts', ...words]);
  } catch (err: unknown) {
    if (!(err instanceof Error) || !err.message.startsWith('exit ')) throw err;
  } finally {
    vi.restoreAllMocks();
  }
  return { text, code };
}

/** Each command a newcomer types, how its long help is read, and the line that lacks what it needs. */
const COMMANDS: ReadonlyArray<{
  tool: Tool;
  parse: (argv: string[]) => unknown;
  help: string[];
  lacking: string[];
  reason: string;
}> = [
  { tool: 'seed', parse: parseSeed, help: ['--help'], lacking: [], reason: 'Missing --target.' },
  {
    tool: 'clone',
    parse: parseClone,
    help: ['--help'],
    lacking: [],
    reason: 'Missing what to clone',
  },
  {
    tool: 'sync',
    parse: parseSync,
    help: ['--help'],
    lacking: [],
    reason: 'Missing --source, --target or --object.',
  },
  {
    tool: 'autopilot',
    parse: parseAutopilot,
    help: ['--help'],
    lacking: [],
    reason: 'Missing --source, --target or --object.',
  },
  {
    tool: 'dataops',
    parse: parseDataops,
    help: ['--help'],
    lacking: ['anonymize'],
    reason: 'Missing --org.',
  },
];

describe('the short help of a command', () => {
  it.each(COMMANDS)(
    '$tool: is built from its long help, at most 35 lines, every flag it names there',
    ({ tool, parse, help }) => {
      const long = said(parse, help, 'stdout').text;
      expect(long.split('\n').length).toBeGreaterThan(100);

      const short = shortHelp(long, tool);

      expect(short.trimEnd().split('\n').length).toBeLessThanOrEqual(35);
      expect(firstFlagLines(long, FIRST_FLAGS[tool] ?? []).absent).toEqual([]);
      expect(short.split('\n')[0]).toBe(long.split('\n')[0]);
      expect(short).toContain('Examples');
      expect(short.trimEnd().split('\n').at(-1)).toBe(`Every option: ${commandOf(tool)} --help`);
    },
  );

  it.each(COMMANDS)(
    '$tool: is what a line that lacks what it needs is told, exit 2; with --json the reason alone',
    ({ tool, parse, help, lacking, reason }) => {
      const long = said(parse, help, 'stdout').text;

      const typed = said(parse, lacking, 'stderr');
      const json = said(parse, [...lacking, '--json'], 'stderr');

      expect(typed.code).toBe(2);
      expect(typed.text.startsWith(reason)).toBe(true);
      expect(typed.text).toContain(`\n\n${shortHelp(long, tool)}`);
      expect(json.code).toBe(2);
      expect(json.text.startsWith(reason)).toBe(true);
      expect(json.text.trimEnd().split('\n')).toHaveLength(1);
    },
  );

  it.each(COMMANDS)('$tool: is what -h alone prints, exit 0', ({ tool, parse, help }) => {
    const long = said(parse, help, 'stdout').text;

    expect(said(parse, ['-h'], 'stdout')).toEqual({ text: shortHelp(long, tool), code: 0 });
    expect(said(parse, ['-h', '--help'], 'stdout').text).toBe(long);
    expect(askedHelp(['-h'], long, tool)).toBe(shortHelp(long, tool));
    // The long help does not take -h for itself.
    expect(long).not.toMatch(/-h, --help/);
  });

  it.each(COMMANDS)('$tool: ends no line on half a list', ({ tool, parse, help }) => {
    const short = shortHelp(said(parse, help, 'stdout').text, tool);

    for (const line of short.split('\n').filter((each) => /^ {2}--/.test(each))) {
      expect(line).not.toMatch(/[,;:(—]$/);
      expect(line).not.toMatch(/would insert, update$|without it$|the fields, the records$/);
    }
  });
});

describe('the exit codes a short help gives', () => {
  it.each(COMMANDS)(
    '$tool: are the root help’s, 3 for a partial copy under --fail-on-partial alone',
    ({ tool, parse, help }) => {
      const short = shortHelp(said(parse, help, 'stdout').text, tool);
      const exits = short.split('\n').find((line) => line.startsWith('Exit codes:')) ?? '';
      const root = helpText()
        .split('\n')
        .find((line) => line.trim().startsWith('Exit codes:'));

      expect(exits).toContain('3 partial (a copy: --fail-on-partial)');
      expect(root).toContain(exits.replace(/\.$/, ''));
    },
  );
});

describe('the entry of each flag a help names, said short', () => {
  const HELP = [
    'sandforge x — do a thing.',
    '',
    'Usage:',
    '  --target names the org in this sentence, which is no entry of it.',
    '',
    'Options:',
    '  --target <alias>       the org to write to, by its alias; never a production',
    '                         org, which is refused',
    '  --targets <n>          not the same flag',
    '  --dry-run              writes nothing                  (default: off)',
    '  --max-records-per-object <n>',
    '                         the most records of an object a run reads, of either',
    '                         org, past which it reads the first by Id',
  ].join('\n');

  it('is taken by the flag’s whole name, its first sentence, and the flags the help does not name are given back', () => {
    expect(
      firstFlagLines(HELP, ['--dry-run', '--target', '--max-records-per-object', '--gone']),
    ).toEqual({
      lines: [
        '  --dry-run              writes nothing',
        '  --target <alias>       the org to write to, by its alias; never a production org',
        '  --max-records-per-object <n>',
        '                         the most records of an object a run reads, of either org',
      ],
      absent: ['--gone'],
    });
  });
});

describe('what a line that lacks what it needs is told', () => {
  it('is the reason and the short help, or with --json the reason alone on one line', () => {
    expect(missingWords('Missing --org.', () => 'SHORT\n', false)).toBe(
      'Missing --org.\n\nSHORT\n',
    );
    expect(missingWords('Missing --org.', () => 'SHORT\n', true)).toBe(
      'Missing --org. Run with --help.\n',
    );
  });
});

describe('a description said short', () => {
  const entry = (description: string): string =>
    firstFlagLines(`  --flag                 ${description}`, ['--flag']).lines[0] ?? '';

  it('ends on its first sentence, never on an abbreviation', () => {
    expect(entry('simulate the run. It reads both orgs.')).toBe(
      '  --flag                 simulate the run',
    );
    expect(entry('a condition, e.g. Name = x')).toBe(
      '  --flag                 a condition, e.g. Name = x',
    );
  });

  it('cuts a long one before a value of a list, or at a word, and says it is cut', () => {
    expect(
      entry(
        'simulate: read both orgs and say what the run would insert, update, skip or refuse, writing nothing',
      ),
    ).toBe(
      '  --flag                 simulate: read both orgs and say what the run would insert, update, skip …',
    );
    expect(
      entry('the names, addresses and numbers drawn: en_US, fr_FR, de_DE, es_ES, pt_BR, ja, ko_KR'),
    ).toBe('  --flag                 the names, addresses and numbers drawn');
    expect(
      entry(
        'every object the target can take, from no record and no list of tables, in one run of its own',
      ),
    ).toBe(
      '  --flag                 every object the target can take, from no record and no list of tables',
    );
    // The next sentence may open on the name of a value.
    expect(entry('none | gdpr | every_field. every_field anonymizes all the fields')).toBe(
      '  --flag                 none | gdpr | every_field',
    );
  });

  it('cuts a long one where a clause ends, leaving no bracket open', () => {
    expect(
      entry(
        'a template that ships (tpl-gdpr-standard, tpl-ccpa-california, tpl-auto-personal, and more of them)',
      ),
    ).toBe('  --flag                 a template that ships');
  });
});
