import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TOOLS,
  agentsFile,
  dispatchOf,
  helpText,
  main,
  toolFile,
  versionOf,
  type Tool,
} from './sandforge.js';
import { commandOf, doctorCommand } from './invocation.js';
import { DOCTOR_HELP } from './doctor.js';
import { DONE_EXIT, FAILED_EXIT, PARTIAL_EXIT, UNSTABLE_EXIT } from './exitCodes.js';
import { ORG_FLAG, ORG_WORDS } from './orgFlags.js';
import { sfLine } from './sfPlugin.js';
import { noStateGuard } from './env/envGuards.js';
import { PREBUILT_SEED_TEMPLATES as SEED_TEMPLATES } from '@sandforge/shared';
import { ANONYMIZATION_TEMPLATES } from '../src/bridge/templates/anonymizationTemplates.js';
import { AUTO_PERSONAL_TEMPLATE } from '../src/modules/dataops/automaticTemplate.js';

const here = __dirname;

/** The scripts of this folder that start themselves: `sandforge-<name>.ts`. */
const scripts = readdirSync(here)
  .map((file) => /^sandforge-([a-z]+)\.ts$/.exec(file)?.[1])
  .filter((name): name is string => name !== undefined)
  .sort();

/**
 * The test a script's last lines make of `process.argv[1]` before it starts:
 * `process.argv[1]?.includes('sandforge-seed')`, or a regular expression.
 */
function guardOf(tool: string): (file: string) => boolean {
  const source = readFileSync(join(here, `sandforge-${tool}.ts`), 'utf8');
  const includes = /^if \(process\.argv\[1\]\?\.includes\('([^']+)'\)\) \{$/m.exec(source);
  if (includes) return (file) => file.includes(includes[1] as string);
  const pattern = /^if \(\/(.+)\/\.test\(process\.argv\[1\] \?\? ''\)\) \{$/m.exec(source);
  if (pattern) return (file) => new RegExp(pattern[1] as string).test(file);
  throw new Error(`sandforge-${tool}.ts starts itself under a test this file does not read`);
}

describe('sandforge, the scripts of this folder under one command', () => {
  it('names every script of this folder, and nothing else', () => {
    expect(Object.keys(TOOLS).sort()).toEqual(scripts);
  });

  it('gives each script the file its own start reads, from a checkout and packaged', () => {
    // A script loaded under another file's name would load, start nothing and
    // end on 0: the guard is what makes it run.
    for (const tool of scripts as Tool[]) {
      const guard = guardOf(tool);
      for (const [folder, self] of [
        ['/repo/packages/extension/cli', '/repo/packages/extension/cli/sandforge.ts'],
        [
          '/usr/lib/node_modules/sandforge/lib',
          '/usr/lib/node_modules/sandforge/lib/sandforge.mjs',
        ],
        ['C:\\npm\\sandforge\\lib', 'C:\\npm\\sandforge\\lib\\sandforge.mjs'],
      ] as const) {
        const file = toolFile(tool, folder, self);
        expect(guard(file), `${tool} from ${file}`).toBe(true);
        // And no other script starts under it: they share the process.
        for (const other of scripts.filter((name) => name !== tool)) {
          expect(guardOf(other)(file), `${other} under ${file}`).toBe(false);
        }
      }
    }
  });

  it('runs the script the first word names, with the words after it', () => {
    expect(dispatchOf(['seed', '--target', 'DEV', '--dry-run'])).toEqual({
      kind: 'run',
      tool: 'seed',
      args: ['--target', 'DEV', '--dry-run'],
    });
    expect(dispatchOf(['mcp'])).toEqual({ kind: 'run', tool: 'mcp', args: [] });
    // A script's own --help and --version are its own.
    expect(dispatchOf(['clone', '--help'])).toEqual({
      kind: 'run',
      tool: 'clone',
      args: ['--help'],
    });
  });

  it('answers its own help and version before any script', () => {
    // Alone, it is a first step, not a mistake: its help, on 0.
    expect(dispatchOf([])).toEqual({ kind: 'help' });
    expect(dispatchOf(['--help'])).toEqual({ kind: 'help' });
    expect(dispatchOf(['-h'])).toEqual({ kind: 'help' });
    expect(dispatchOf(['help'])).toEqual({ kind: 'help' });
    expect(dispatchOf(['--version'])).toEqual({ kind: 'version' });
    expect(dispatchOf(['-v'])).toEqual({ kind: 'version' });
  });

  it('refuses a word that is no command, and a flag before the command', () => {
    expect(dispatchOf(['deploy'])).toEqual({
      kind: 'refused',
      reason: '"deploy" is not a command of sandforge.',
    });
    expect(dispatchOf(['--dry-run', 'seed'])).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('"--dry-run" is not a flag sandforge reads'),
    });
    // A script's own name, from a message that names it, is pointed at its
    // command as a line runs it: "sandforge checkpoint …" ran neither under
    // npx, where the package's command is `npx sandforge checkpoint`, nor
    // from a checkout, where nothing called sandforge is on the PATH.
    expect(dispatchOf(['sandforge-checkpoint', 'list'])).toEqual({
      kind: 'refused',
      reason: `"sandforge-checkpoint" is named checkpoint here: ${commandOf('checkpoint')} ….`,
    });
    expect(dispatchOf(['sandforge-seed', '--target', 'DEV'])).toEqual({
      kind: 'refused',
      reason: `"sandforge-seed" is named seed here: ${commandOf('seed')} ….`,
    });
  });

  it('lists every command with what it does', () => {
    const help = helpText();
    for (const [name, summary] of Object.entries(TOOLS)) {
      expect(help).toMatch(
        new RegExp(`^  ${name} +${summary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'),
      );
    }
    expect(help).toContain('claude mcp add sandforge -- npx -y sandforge mcp');
  });

  it('opens on four first steps, each a line to copy that writes nothing, before its usage', () => {
    const help = helpText();
    const [title = '', start = ''] = help.split('\n\nStart here');
    // The first paragraph is what sf says of the plugin: it stays the title.
    expect(title).toMatch(/^sandforge — SandForge's command lines/);
    expect(help.indexOf('Start here')).toBeLessThan(help.indexOf('\nUsage:'));
    const lines = start
      .slice(0, start.indexOf('\nUsage:'))
      .split('\n')
      .filter((line) => line.startsWith('    '))
      .map((line) => line.trim());
    // Written as every help writes a line to run, which the npm package
    // rewrites to npx sandforge <command>.
    const run = (tool: Tool) => `pnpm exec tsx packages/extension/cli/sandforge-${tool}.ts`;
    expect(lines).toEqual([
      `${run('seed')} --target DEV --template prebuilt-minimal-demo --dry-run`,
      `${run('clone')} --record RECORD_ID --source SRC --target DEV --dry-run`,
      `${run('dataops')} anonymize --org DEV --template tpl-auto-personal --dry-run`,
      `${run('env')} plan --org DEV`,
    ]);
    // Each names a template that ships, and holds nothing a shell reads as a redirection.
    expect(SEED_TEMPLATES.map((template) => template.id)).toContain('prebuilt-minimal-demo');
    expect(
      [...ANONYMIZATION_TEMPLATES, AUTO_PERSONAL_TEMPLATE].map((template) => template.id),
    ).toContain('tpl-auto-personal');
    for (const line of lines) expect(line).not.toMatch(/[<>|]/);
    expect(start).toContain('sf alias list');
  });

  it('says what a first env apply takes on the orgs DEV stands for, which the guard refuses without it', () => {
    // It said "with env apply in place of env plan, the same line does it":
    // typed on a Developer Edition, the first apply was refused, NO_STATE.
    const start = helpText().split('\n\nStart here')[1] ?? '';
    const said = start.slice(0, start.indexOf('\nUsage:')).replace(/\s+/g, ' ');
    for (const kind of ['developer', 'sandbox'] as const) {
      const guard = noStateGuard(
        { alias: 'DEV', kind, organizationId: '00D000000000001AAA' },
        'qa',
        false,
      );
      expect(guard).toMatchObject({ refusal: { code: 'NO_STATE' } });
      expect(
        noStateGuard({ alias: 'DEV', kind, organizationId: '00D000000000001AAA' }, 'qa', true),
      ).not.toHaveProperty('refusal');
    }
    expect(said).toContain(
      'a first env apply to a Developer Edition or a sandbox asks you to type its alias, or ' +
        'takes --accept-no-state with --yes',
    );
  });

  it("opens each command's help on three examples before its usage, the first writing nothing", () => {
    // The first line a reader copies reads the org and writes nothing to it:
    // a dry run, or where a command has none, what it runs to say a run.
    const FIRST: Partial<Record<Tool, RegExp>> = {
      // It reads this machine's trail, and nothing of an org.
      audit: /^/,
      backup: / --list /,
      checkpoint: / take --org /,
      compare: /^(?!.* --deploy )/,
      env: / plan --org /,
      monitor: /^/,
      pipeline: / plan --file /,
    };
    // The helpers whose lines a help prints, by the file each is in.
    const HELP_HELPERS = {
      checkpointFirstHelp: 'beforeRunCheckpoint.ts',
      dataOpsAutomationHelp: 'dataOpsAutomationCli.ts',
    };
    // The clone's help sits with the reading of its command line.
    const HELP_FILES: Partial<Record<Tool, string>> = { clone: join('clone', 'args.ts') };
    // The MCP server is started by an agent's client, as its usage says, and runs nothing alone.
    for (const tool of scripts.filter((name) => name !== 'mcp') as Tool[]) {
      const source = readFileSync(join(here, HELP_FILES[tool] ?? `sandforge-${tool}.ts`), 'utf8');
      const help = /const HELP = `([\s\S]*?)`;/.exec(source)?.[1] ?? '';
      const at = help.indexOf('\n\nExamples');
      const usage = help.indexOf('\nUsage:');
      expect(at, `sandforge ${tool}: no examples`).toBeGreaterThan(0);
      expect(at, `sandforge ${tool}: examples after its usage`).toBeLessThan(usage);
      const lines = help
        .slice(at, usage)
        .split('\n')
        .filter((line) => line.startsWith('  '))
        .map((line) => line.trim());
      expect(lines, `sandforge ${tool}`).toHaveLength(3);
      // The rest of the help, with the lines a helper it calls prints.
      const rest = [
        help.slice(usage),
        ...Object.entries(HELP_HELPERS)
          .filter(([helper]) => help.includes(`\${${helper}(`))
          .map(([, file]) => readFileSync(join(here, file), 'utf8')),
      ].join('\n');
      const run = `pnpm exec tsx packages/extension/cli/sandforge-${tool}.ts `;
      for (const line of lines) {
        expect(line.startsWith(run), line).toBe(true);
        expect(line, 'nothing a shell reads as input or a pipe').not.toMatch(/[<|]/);
        // Each flag is one the rest of the help names, and the command reads.
        for (const [flag] of line.matchAll(/(?<![\w-])--[a-z][a-z-]*/g)) {
          expect(rest, `sandforge ${tool}: ${flag}`).toContain(flag);
        }
      }
      expect(lines[0], `sandforge ${tool}: its first example writes`).toMatch(
        FIRST[tool] ?? / --dry-run$/,
      );
    }
  });

  it('names what dataops does past masking: its verify and its templates', () => {
    // It said "mask an org's records, and put them back", where the command
    // verified a masking and listed its templates too.
    expect(TOOLS.dataops).toMatch(/\bverify\b/);
    expect(TOOLS.dataops).toMatch(/\btemplates\b/);
  });

  it('says the version of the package the folder belongs to', () => {
    const manifest = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as {
      version: string;
    };
    expect(versionOf()).toBe(manifest.version);
  });

  describe('main', () => {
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

    it('loads the script with the line its own file would have been given', async () => {
      const seen: { file: string; argv: string[] }[] = [];
      await main(
        ['/bin/node', join(here, 'sandforge.ts'), 'checkpoint', 'list', '--json'],
        async (file) => {
          seen.push({ file, argv: [...process.argv] });
        },
      );
      const file = join(here, 'sandforge-checkpoint.ts');
      expect(seen).toEqual([{ file, argv: ['/bin/node', file, 'list', '--json'] }]);
      expect(process.exitCode).toBeUndefined();
    });

    it('ends on 2, having loaded nothing, on a line it refuses', async () => {
      const load = vi.fn(async () => undefined);
      await main(['/bin/node', 'sandforge.ts', 'deploy', '--target', 'DEV'], load);
      expect(load).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(2);
      expect(err.join('')).toBe(
        `"deploy" is not a command of sandforge. Nothing was run. The commands: ` +
          `${Object.keys(TOOLS).join(', ')}. Run with --help.\n`,
      );
      expect(out).toEqual([]);
    });

    it('prints its help on stdout, ending on 0, when no command is named', async () => {
      const load = vi.fn(async () => undefined);
      await main(['/bin/node', 'sandforge.ts'], load);
      expect(load).not.toHaveBeenCalled();
      expect(out).toEqual([helpText()]);
      expect(err).toEqual([]);
      expect(process.exitCode).toBeUndefined();
    });

    it('prints its help on stdout and its version, ending on 0', async () => {
      const load = vi.fn(async () => undefined);
      await main(['/bin/node', 'sandforge.ts', '--help'], load);
      await main(['/bin/node', 'sandforge.ts', '--version'], load);
      expect(load).not.toHaveBeenCalled();
      expect(out).toEqual([helpText(), `${versionOf()}\n`]);
      expect(process.exitCode).toBeUndefined();
    });

    it('loads the script with -o read as its one org flag', async () => {
      const seen: string[][] = [];
      await main(
        ['/bin/node', 'sandforge.ts', 'empty', '-o', 'DEV', '--objects', 'A', '--dry-run'],
        async () => {
          seen.push(process.argv.slice(2));
        },
      );
      expect(seen).toEqual([['--target', 'DEV', '--objects', 'A', '--dry-run']]);
      expect(process.exitCode).toBeUndefined();
    });

    it('ends on 2, having loaded nothing, on -o for a command of two orgs, naming the two flags', async () => {
      const load = vi.fn(async () => undefined);
      await main(['/bin/node', 'sandforge.ts', 'clone', '-o', 'DEV', '--dry-run'], load);
      expect(load).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(2);
      expect(err.join('')).toBe(
        '-o names one org, and sandforge clone reaches two: name them with --source <alias> ' +
          'and --target <alias>. Nothing was run.\n',
      );
      expect(out).toEqual([]);
    });

    it('prints the help of doctor on stdout, ending on 0, and loads no script', async () => {
      const load = vi.fn(async () => undefined);
      await main(['/bin/node', 'sandforge.ts', 'doctor', '--help'], load);
      expect(load).not.toHaveBeenCalled();
      expect(out).toEqual([DOCTOR_HELP]);
      expect(process.exitCode).toBeUndefined();
    });

    it('prints the guide for agents, at the version it runs, and loads nothing', async () => {
      const load = vi.fn(async () => undefined);
      await main(['/bin/node', 'sandforge.ts', 'agents'], load);
      expect(load).not.toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
      const guide = readFileSync(agentsFile(), 'utf8');
      expect(guide).toContain('sandforge@<version>');
      expect(out).toEqual([guide.replaceAll('sandforge@<version>', `sandforge@${versionOf()}`)]);
      expect(out.join('')).not.toContain('<version>');
    });
  });
});

describe("-o and --target-org, typed after sandforge's command", () => {
  it('reads them as the one org flag of a command of one org', () => {
    expect(dispatchOf(['empty', '-o', 'DEV', '--objects', 'A', '--dry-run'])).toEqual({
      kind: 'run',
      tool: 'empty',
      args: ['--target', 'DEV', '--objects', 'A', '--dry-run'],
    });
    expect(dispatchOf(['monitor', '--target-org', 'DEV', '--json'])).toEqual({
      kind: 'run',
      tool: 'monitor',
      args: ['--org', 'DEV', '--json'],
    });
  });

  it('reads them as sf sandforge reads them, from the one table, for every command', () => {
    for (const tool of Object.keys(TOOLS) as Tool[]) {
      const typed = tool === 'frozen' ? ['load', '-o', 'DEV'] : ['-o', 'DEV'];
      const underSf = sfLine(tool, typed);
      const asked = dispatchOf([tool, ...typed]);
      if ('argv' in underSf) {
        expect(asked, tool).toEqual({ kind: 'run', tool, args: underSf.argv });
      } else {
        expect(asked, tool).toEqual({
          kind: 'lineRefused',
          reason: underSf.refused.replace(`sf sandforge ${tool}`, `sandforge ${tool}`),
        });
      }
    }
  });

  it('leaves a line that types neither as it was typed, and a flag before the command refused', () => {
    expect(dispatchOf(['seed', '--target', 'DEV', '--dry-run'])).toEqual({
      kind: 'run',
      tool: 'seed',
      args: ['--target', 'DEV', '--dry-run'],
    });
    expect(dispatchOf(['-o', 'DEV', 'seed'])).toMatchObject({ kind: 'refused' });
  });
});

describe('sandforge agents', () => {
  it('is a word of the dispatcher, not a command of its own: no script, no npm package', () => {
    expect(dispatchOf(['agents'])).toEqual({ kind: 'agents' });
    expect(Object.keys(TOOLS)).not.toContain('agents');
  });

  it('refuses a word after it, on 2, as a line it does not read', () => {
    expect(dispatchOf(['agents', '--json'])).toEqual({
      kind: 'lineRefused',
      reason: 'sandforge agents takes no word after it: "--json" is not read. Nothing was run.',
    });
  });

  it('reads the guide of the npm package, beside the package README', () => {
    expect(agentsFile()).toBe(join(here, '..', '..', 'cli', 'AGENTS.md'));
  });
});

describe('sandforge doctor', () => {
  it('is a word of the dispatcher, not a command of its own, and reads --json and --org', () => {
    expect(Object.keys(TOOLS)).not.toContain('doctor');
    expect(dispatchOf(['doctor'])).toEqual({ kind: 'doctor', json: false });
    expect(dispatchOf(['doctor', '--org', 'DEV', '--json'])).toEqual({
      kind: 'doctor',
      json: true,
      org: 'DEV',
    });
    expect(dispatchOf(['doctor', '--json', '--help'])).toEqual({ kind: 'doctorHelp' });
  });

  it('refuses, before anything is loaded, a word it does not read, one given twice, and --org with no alias', () => {
    expect(dispatchOf(['doctor', '--fix'])).toEqual({
      kind: 'lineRefused',
      reason:
        '"--fix" is not a word sandforge doctor reads, or is given twice. Nothing was run. Run ' +
        `"${doctorCommand()} --help".`,
    });
    expect(dispatchOf(['doctor', '--json', '--json']).kind).toBe('lineRefused');
    for (const line of [
      ['doctor', '--org'],
      ['doctor', '--org', '--json'],
    ]) {
      expect(dispatchOf(line)).toEqual({
        kind: 'lineRefused',
        reason: `--org takes the sf alias of an org. Nothing was run. Run "${doctorCommand()} --help".`,
      });
    }
  });

  it('names in its refusal a line that runs where it runs, and prints the help of doctor', () => {
    const refused = dispatchOf(['doctor', '--fix']);
    const line = /Run "([^"]+)"\.$/.exec('reason' in refused ? refused.reason : '')?.[1] ?? '';
    // The words after this file, as a checkout runs it: no `sandforge` is on the PATH of npx.
    const words = line.split(' ');
    expect(words.slice(0, 4)).toEqual([
      'pnpm',
      'exec',
      'tsx',
      'packages/extension/cli/sandforge.ts',
    ]);
    expect(dispatchOf(words.slice(4))).toEqual({ kind: 'doctorHelp' });
  });

  it('is named in the usage the help gives, beside the guide for an agent', () => {
    expect(helpText()).toMatch(
      /^ {2}sandforge doctor {16}what this machine lacks to run them, and the first line to run$/m,
    );
  });
});

describe('the conventions the help opens its usage with', () => {
  /** The lines under its heading, up to the next blank line. */
  function conventions(): string[] {
    const help = helpText();
    const at = help.indexOf('\nConventions, in every command:\n');
    expect(at, 'a Conventions heading').toBeGreaterThan(0);
    const block = help.slice(at + 1, help.indexOf('\n\n', at + 1));
    return block.split('\n').slice(1);
  }

  it('says seven of them, each on one line, before the usage', () => {
    const lines = conventions();
    expect(lines).toHaveLength(7);
    for (const line of lines) expect(line).toMatch(/^ {2}\S/);
    expect(helpText().indexOf('\nConventions')).toBeLessThan(helpText().indexOf('\nUsage:'));
  });

  it('names the org words of the one table the dispatcher and sf read them by', () => {
    const [orgs = ''] = conventions();
    for (const word of ORG_WORDS) expect(orgs).toContain(word);
    for (const flag of new Set(
      Object.values(ORG_FLAG).flatMap((org) => (org.kind === 'one' ? [org.flag] : [])),
    )) {
      expect(orgs).toContain(flag);
    }
  });

  it('names the commands whose dry run ends on the line that runs it, and those alone', () => {
    const line = conventions().find((each) => each.startsWith('  --dry-run')) ?? '';
    const clause = /The dry runs of (.+), end on the line that runs them\./.exec(line)?.[1] ?? '';
    const named = (Object.keys(TOOLS) as Tool[]).filter((tool) =>
      new RegExp(`\\b${tool}\\b`).test(clause),
    );
    // The scripts whose dry run says its verdict, which ends on that line.
    const saying = (Object.keys(TOOLS) as Tool[]).filter((tool) => {
      const file = toolFile(tool, here, join(here, 'sandforge.ts'));
      return existsSync(file) && readFileSync(file, 'utf8').includes('sayDryRunVerdict(');
    });

    expect(saying.length).toBeGreaterThan(0);
    expect(named).toEqual(saying);
  });

  it('gives the exit codes of the table every command ends with', () => {
    const line = conventions().find((each) => each.includes('Exit codes')) ?? '';
    expect(line).toContain(`${DONE_EXIT} done`);
    expect(line).toContain(`${FAILED_EXIT} refused`);
    expect(line).toContain('2 a bad command line');
    expect(line).toContain(`${PARTIAL_EXIT} partial`);
    expect(line).toContain(`${UNSTABLE_EXIT} unstable`);
  });

  it('says a pipeline refused before its first step ends its dry run on its own code, as the npm page and the CI guide say beside the 1 of the others', () => {
    // Said of every dry run alike, the 1 was read of a pipeline's, which ends 2 as its run does.
    const read = (...path: string[]): string => readFileSync(join(here, ...path), 'utf8');
    const refused = /export const REFUSED_EXIT = (\d);/.exec(read('sandforge-pipeline.ts'))?.[1];
    const said = (text: string): string[] =>
      [
        ...text
          .replaceAll('`', '')
          .matchAll(
            /\ba pipeline's plan or dry run (?:ends )?(\d) when refused before its first step/gi,
          ),
      ].map(([, code = '']) => code);

    expect(said(conventions().join('\n'))).toEqual([refused]);
    expect(said(read('..', '..', 'cli', 'README.md'))).toEqual([refused]);
    // Where it says what a dry run is for, and over its table of the codes.
    expect(said(read('..', '..', '..', 'ci-examples', 'README.md'))).toEqual([refused, refused]);
  });

  it('points an AI agent at the guide it prints', () => {
    expect(conventions().at(-1)).toContain('sandforge agents');
  });
});

describe('what the help says sandforge audit lists', () => {
  it("says the runs of this machine's command lines, as its own help does, not every run of an org", () => {
    // It said "list the runs that wrote to an org": the panel's runs, and
    // those of another machine or of a CI job, are not in this machine's trail.
    expect(TOOLS.audit).toMatch(/this machine/);
    const source = readFileSync(join(here, 'sandforge-audit.ts'), 'utf8');
    expect(source).toContain("from this machine's command line");
  });
});
