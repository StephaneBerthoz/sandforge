import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HARDIS_MENUS, dispatcherFile, hardisCommands, runTool, sfLine } from './sfPlugin.js';
import { TOOLS, main, type Tool } from './sandforge.js';

const here = __dirname;

/** The commands a menu entry may run: each reads no org and writes nothing. */
const READ_ONLY = [
  'sf sandforge --help',
  'sf sandforge seed --list-templates',
  'sf sandforge env validate',
  'sf sandforge env state',
];

describe('sf sandforge <command>, run in the process of sf', () => {
  const argv = process.argv;
  let out: string[];
  let err: string[];

  beforeEach(() => {
    out = [];
    err = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      err.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.argv = argv;
    process.exitCode = undefined;
  });

  it('hands the dispatcher the line bin/sandforge.mjs would, its file beside this one', async () => {
    const dispatch = vi.fn(async () => undefined);
    await runTool('clone', ['--no-such-flag'], dispatch, '/pkg/lib', '/pkg/lib/sfPlugin.mjs');
    expect(dispatch).toHaveBeenCalledWith([
      process.execPath,
      join('/pkg/lib', 'sandforge.mjs'),
      'clone',
      '--no-such-flag',
    ]);
    // From a checkout the dispatcher is the source beside this file.
    expect(dispatcherFile()).toBe(join(here, 'sandforge.ts'));
  });

  it('runs the root command as sandforge alone', async () => {
    const dispatch = vi.fn(async () => undefined);
    await runTool('', [], dispatch, '/pkg/lib', '/pkg/lib/sfPlugin.mjs');
    expect(dispatch).toHaveBeenCalledWith([process.execPath, join('/pkg/lib', 'sandforge.mjs')]);
  });

  it('passes -- and --help as they were typed: the line is the script’s, not rewritten', async () => {
    const dispatch = vi.fn(async () => undefined);
    await runTool(
      'pipeline',
      ['plan', '--file', 'p.json', '--', '--help'],
      dispatch,
      '/pkg/lib',
      '/pkg/lib/sfPlugin.mjs',
    );
    expect(dispatch).toHaveBeenCalledWith([
      process.execPath,
      join('/pkg/lib', 'sandforge.mjs'),
      'pipeline',
      'plan',
      '--file',
      'p.json',
      '--',
      '--help',
    ]);
  });

  it('starts the script with the line its own file would have been given, through the dispatcher', async () => {
    const seen: { file: string; argv: string[] }[] = [];
    await runTool('clone', ['--no-such-flag'], (line) =>
      main(line, async (file) => {
        seen.push({ file, argv: [...process.argv] });
      }),
    );
    const file = join(here, 'sandforge-clone.ts');
    expect(seen).toEqual([{ file, argv: [process.execPath, file, '--no-such-flag'] }]);
  });

  it('prints the help, its first steps first, and ends on 0 having loaded nothing, for sf sandforge alone', async () => {
    const load = vi.fn(async () => undefined);
    await runTool('', [], (line) => main(line, load));
    expect(load).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
    expect(out.join('')).toContain('\nStart here.');
    expect(err).toEqual([]);
  });
});

describe("sf's -o and --target-org, typed under sf", () => {
  const SF_TARGET_ORG = process.env.SF_TARGET_ORG;
  let err: string[];

  beforeEach(() => {
    err = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      err.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    if (SF_TARGET_ORG === undefined) delete process.env.SF_TARGET_ORG;
    else process.env.SF_TARGET_ORG = SF_TARGET_ORG;
  });

  /** The words the dispatcher is handed after the command, for a line typed under sf. */
  async function handed(tool: Tool | '', argv: string[]): Promise<string[] | undefined> {
    const dispatch = vi.fn(async (_line: readonly string[]) => undefined);
    await runTool(tool, argv, dispatch, '/pkg/lib', '/pkg/lib/sfPlugin.mjs');
    const line = dispatch.mock.calls[0]?.[0];
    return line === undefined ? undefined : [...line.slice(tool === '' ? 2 : 3)];
  }

  it('reads -o and --target-org as the one org flag of a command of one org', async () => {
    expect(await handed('monitor', ['-o', 'DEV', '--json'])).toEqual(['--org', 'DEV', '--json']);
    expect(await handed('env', ['plan', '--target-org', 'DEV'])).toEqual(['plan', '--org', 'DEV']);
    expect(await handed('dataops', ['anonymize', '-o', 'DEV', '--dry-run'])).toEqual([
      'anonymize',
      '--org',
      'DEV',
      '--dry-run',
    ]);
    for (const tool of ['backup', 'users'] as const) {
      expect(await handed(tool, ['-o', 'DEV'])).toEqual(['--org', 'DEV']);
    }
    expect(await handed('checkpoint', ['take', '-o', 'DEV'])).toEqual(['take', '--org', 'DEV']);
  });

  it('reads them as --target where the command names its one org so', async () => {
    const line = ['-o', 'DEV', '--template', 'prebuilt-minimal-demo', '--dry-run'];
    expect(await handed('seed', line)).toEqual([
      '--target',
      'DEV',
      '--template',
      'prebuilt-minimal-demo',
      '--dry-run',
    ]);
    for (const tool of ['empty', 'cleanup'] as const) {
      expect(await handed(tool, ['--target-org', 'DEV', '--dry-run'])).toEqual([
        '--target',
        'DEV',
        '--dry-run',
      ]);
    }
    // A replay never reaches the checkpoint's own org: its one org is the one it writes to.
    expect(await handed('checkpoint', ['replay', '-o', 'DEV'])).toEqual([
      'replay',
      '--target',
      'DEV',
    ]);
    expect(await handed('checkpoint', ['replays', '-o', 'DEV'])).toEqual([
      'replays',
      '--target',
      'DEV',
    ]);
  });

  it('keeps a value given after =, for the script to refuse as it refuses any', async () => {
    expect(await handed('monitor', ['--target-org=DEV'])).toEqual(['--org=DEV']);
    expect(await handed('seed', ['-o=DEV'])).toEqual(['--target=DEV']);
  });

  it('leaves every word after -- as it was typed', async () => {
    expect(await handed('monitor', ['--org', 'DEV', '--', '-o', 'X'])).toEqual([
      '--org',
      'DEV',
      '--',
      '-o',
      'X',
    ]);
  });

  it('refuses them on a command of two orgs, on 2, naming --source and --target', async () => {
    for (const tool of ['clone', 'sync', 'autopilot', 'compare', 'frozen'] as const) {
      err = [];
      process.exitCode = undefined;
      expect(await handed(tool, ['-o', 'DEV', '--dry-run'])).toBeUndefined();
      expect(process.exitCode).toBe(2);
      const said = err.join('');
      expect(said).toContain('--source <alias>');
      expect(said).toContain('--target <alias>');
      expect(said).toContain(`sf sandforge ${tool}`);
      expect(said).toMatch(/Nothing was run\.\n$/);
    }
    err = [];
    expect(await handed('clone', ['--target-org', 'DEV'])).toBeUndefined();
    expect(err.join('')).toMatch(/^--target-org names one org/);
  });

  it('refuses them where the orgs are named otherwise, saying how', async () => {
    expect(await handed('pipeline', ['plan', '-o', 'DEV'])).toBeUndefined();
    expect(process.exitCode).toBe(2);
    expect(err.join('')).toContain('--org <key>=<alias>');
    err = [];
    expect(await handed('mcp', ['--target-org', 'DEV'])).toBeUndefined();
    expect(err.join('')).toContain('Nothing was run.');
  });

  it("never takes sf's default org: a line that names none is handed on as typed", async () => {
    process.env.SF_TARGET_ORG = 'DEFAULT-ORG';
    for (const tool of ['monitor', 'seed', 'clone', 'env'] as const) {
      expect(await handed(tool, ['--dry-run'])).toEqual(['--dry-run']);
    }
    expect(await handed('', [])).toEqual([]);
    expect(process.exitCode).toBeUndefined();
  });

  it('gives sandforge alone the line as typed, for its own refusal of a flag before a command', async () => {
    expect(await handed('', ['-o', 'DEV'])).toEqual(['-o', 'DEV']);
  });

  it("reads -o as a flag each command's own help names with an alias, or names both orgs it reaches", () => {
    for (const tool of Object.keys(TOOLS) as Tool[]) {
      const source = readFileSync(join(here, `sandforge-${tool}.ts`), 'utf8');
      const help = /const HELP = `([\s\S]*?)`;/.exec(source)?.[1] ?? '';
      expect(help.length, `sandforge ${tool} has a HELP text`).toBeGreaterThan(0);
      const line = sfLine(tool, ['-o', 'DEV']);
      if ('argv' in line) {
        const flag = line.argv[0] as string;
        expect(help, `sandforge ${tool}`).toMatch(new RegExp(`${flag} <alias`));
      } else if (line.refused.includes('--source <alias>')) {
        expect(help, `sandforge ${tool}`).toContain('--source <alias>');
        expect(help, `sandforge ${tool}`).toContain('--target <alias>');
      } else {
        expect(help, `sandforge ${tool}`).not.toMatch(/--(?:org|target) <alias>/);
      }
    }
  });
});

describe('the menus sfdx-hardis shows for SandForge', () => {
  let out: string[];
  let err: string[];
  const write = {
    out: (text: string) => {
      out.push(text);
    },
    err: (text: string) => {
      err.push(text);
    },
  };

  beforeEach(() => {
    out = [];
    err = [];
  });

  it('holds four entries, each a command that reads no org and writes nothing', () => {
    const commands = HARDIS_MENUS.flatMap((menu) => menu.commands);
    expect(commands.map((entry) => entry.command).sort()).toEqual([...READ_ONLY].sort());
    for (const entry of commands) {
      expect(entry.command.startsWith('sf sandforge ')).toBe(true);
      expect(entry.helpUrl).toMatch(/^https:\/\/github\.com\/StephaneBerthoz\/sandforge\/blob\//);
      expect(entry.label.length).toBeGreaterThan(0);
      expect(entry.tooltip.length).toBeGreaterThan(0);
    }
    const ids = [...HARDIS_MENUS.map((menu) => menu.id), ...commands.map((entry) => entry.id)];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('names only commands sandforge has', () => {
    for (const entry of HARDIS_MENUS.flatMap((menu) => menu.commands)) {
      const word = entry.command.split(' ')[2] as string;
      expect(word === '--help' || Object.prototype.hasOwnProperty.call(TOOLS, word)).toBe(true);
    }
  });

  it('answers --json with one document on stdout, the shape sfdx-hardis reads, and nothing on stderr', () => {
    expect(hardisCommands(['--json'], write)).toBe(0);
    expect(out).toHaveLength(1);
    const answer = JSON.parse(out[0] as string) as unknown;
    expect(answer).toEqual({ status: 0, result: { customCommands: HARDIS_MENUS } });
    expect((out[0] as string).endsWith('}\n')).toBe(true);
    expect(err).toEqual([]);
  });

  it('lists the entries for a reader without --json', () => {
    expect(hardisCommands([], write)).toBe(0);
    const text = out.join('');
    for (const entry of HARDIS_MENUS.flatMap((menu) => menu.commands)) {
      expect(text).toContain(entry.label);
      expect(text).toContain(entry.command);
    }
    expect(err).toEqual([]);
  });

  it('refuses a word it does not read, on 2, having printed nothing on stdout', () => {
    expect(hardisCommands(['--json', '--target-org', 'DEV'], write)).toBe(2);
    expect(out).toEqual([]);
    expect(err.join('')).toContain('"--target-org" is not a flag sandforge:hardis-commands reads');
    expect(err.join('')).toContain('Nothing was run.');
  });
});
