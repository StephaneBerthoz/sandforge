/**
 * The `sandforge` npm package as a plugin of the Salesforce CLI: `sf
 * sandforge clone …` is `npx sandforge clone …`, the same script with the same
 * line, guards, questions and exit codes.
 *
 * Each command of the plugin is a class the package's build writes in
 * `lib/sf/sandforge/`, with no `@oclif/core` behind it: oclif takes for a
 * command whatever has a static `run`, and calls it with the words after the
 * command's id. The class refuses a Node older than the package's floor (sf
 * 2.140 and older still start on Node 18), then hands the words to `runTool`.
 *
 * The script runs in the process of sf, not in a child of it. sf listens for no
 * stop signal: at Ctrl-C the terminal signals the whole group, sf dies at
 * once, and a child would go on writing after the shell's prompt; had sf
 * passed the signal on, the child would get it twice, and a script takes the
 * second one as "end at once", its summary of what it wrote lost. In the one
 * process there is one signal, and the script's own handling of it.
 */

import { extname, join } from 'node:path';
import { main, type Tool } from './sandforge.js';

/** How the line reaches the dispatcher: `main` of `sandforge.ts` by default. */
export type Dispatcher = (argv: readonly string[]) => Promise<void>;

/**
 * The dispatcher's file beside this one, with this file's extension:
 * `lib/sandforge.mjs` packaged, `sandforge.ts` from a checkout.
 */
export function dispatcherFile(folder: string = __dirname, file: string = __filename): string {
  return join(folder, `sandforge${extname(file)}`);
}

/**
 * The words sf's own commands name their org by. Typed under sf, either
 * stands for the one org flag of a SandForge command: whoever lives in sf
 * types `-o DEV` everywhere. Only typed: sf's default org is never read, here
 * or by any command, and a write still needs its org named.
 */
const SF_ORG_WORDS = ['-o', '--target-org'] as const;

/** How a command names the org `-o` would stand for. */
type OrgFlagOf =
  | { kind: 'one'; flag: '--org' | '--target' | '--source' }
  | { kind: 'two' }
  | { kind: 'none'; how: string };

/**
 * Each command's org flag: `--org`, or `--target` where the command names
 * the org it writes to so; the commands of two orgs, which `-o` cannot say
 * apart; the two that name their orgs otherwise. A frozen line reaches the
 * one org of its step (`orgFlagOf`); this is its flag when no step that
 * reaches one comes first.
 */
const ORG_FLAG: Readonly<Record<Tool, OrgFlagOf>> = {
  audit: { kind: 'one', flag: '--org' },
  autopilot: { kind: 'two' },
  backup: { kind: 'one', flag: '--org' },
  checkpoint: { kind: 'one', flag: '--org' },
  cleanup: { kind: 'one', flag: '--target' },
  clone: { kind: 'two' },
  compare: { kind: 'two' },
  dataops: { kind: 'one', flag: '--org' },
  empty: { kind: 'one', flag: '--target' },
  env: { kind: 'one', flag: '--org' },
  frozen: {
    kind: 'none',
    how:
      'select, extract and rules name the org they read with --source, load, verify and ' +
      'remove the org they work on with --target, and status reaches none',
  },
  mcp: { kind: 'none', how: 'each of its tools is given its org by the call that runs it' },
  monitor: { kind: 'one', flag: '--org' },
  pipeline: {
    kind: 'none',
    how: 'it reaches the orgs of its file, each mapped by its key with --org <key>=<alias>',
  },
  seed: { kind: 'one', flag: '--target' },
  sync: { kind: 'two' },
  users: { kind: 'one', flag: '--org' },
};

/**
 * The org each step of `frozen` reaches, by the flag it names it with, as
 * `sandforge-frozen.ts` requires it: select, extract and rules read the
 * source; load, verify and remove work on the target. Status reaches none.
 */
const FROZEN_STEP_ORG: ReadonlyMap<string, '--source' | '--target'> = new Map([
  ['select', '--source'],
  ['extract', '--source'],
  ['rules', '--source'],
  ['load', '--target'],
  ['verify', '--target'],
  ['remove', '--target'],
]);

/**
 * The org flag a line of `tool` reads: a checkpoint's replay names the org it
 * writes to `--target`, and never reaches the checkpoint's own org. A frozen
 * step reaches one org, the one its step names. A removal of a clone or a
 * sync takes no `--source`: it reaches the org the run wrote to alone, as
 * each script reads its line — a clone's `--verify` before its `--remove`, a
 * sync's `--remove` first.
 */
function orgFlagOf(tool: Tool, argv: readonly string[]): OrgFlagOf {
  if (tool === 'checkpoint' && (argv[0] === 'replay' || argv[0] === 'replays')) {
    return { kind: 'one', flag: '--target' };
  }
  const step = tool === 'frozen' ? FROZEN_STEP_ORG.get(argv[0] ?? '') : undefined;
  if (step) return { kind: 'one', flag: step };
  const removal =
    argv.includes('--remove') &&
    (tool === 'sync' || (tool === 'clone' && !argv.includes('--verify')));
  if (removal) return { kind: 'one', flag: '--target' };
  return ORG_FLAG[tool];
}

/** The line a command is handed for the words typed under sf, or why it is refused. */
export type SfLine = { argv: string[] } | { refused: string };

/**
 * The words typed after a command under sf, with `-o` and `--target-org`
 * read as the command's one org flag, before `--` only; a value given after
 * `=` keeps it, for the script to refuse as it refuses any. On a command of
 * two orgs, or one that names its orgs otherwise, either is refused with the
 * flags to give instead. `sf sandforge` alone is handed its words as typed:
 * the dispatcher refuses a flag before a command.
 *
 * @param tool - The command; `''` for `sf sandforge` alone.
 */
export function sfLine(tool: Tool | '', argv: readonly string[]): SfLine {
  const end = argv.indexOf('--');
  const before = end === -1 ? [...argv] : argv.slice(0, end);
  const after = end === -1 ? [] : argv.slice(end);
  const typedAt = (word: string): string | undefined =>
    SF_ORG_WORDS.find((name) => word === name || word.startsWith(`${name}=`));
  const typed = before.map(typedAt).find((name) => name !== undefined);
  if (tool === '' || typed === undefined) return { argv: [...argv] };
  const org = orgFlagOf(tool, before);
  if (org.kind === 'two') {
    return {
      refused:
        `${typed} names one org, and sf sandforge ${tool} reaches two: name them with ` +
        '--source <alias> and --target <alias>. Nothing was run.',
    };
  }
  if (org.kind === 'none') {
    return {
      refused: `${typed} names one org, and sf sandforge ${tool} takes none so: ${org.how}. Nothing was run.`,
    };
  }
  const read = before.map((word) => {
    const name = typedAt(word);
    return name === undefined ? word : `${org.flag}${word.slice(name.length)}`;
  });
  return { argv: [...read, ...after] };
}

/**
 * Run a command of `sandforge` with the words sf hands the command's class:
 * the line `bin/sandforge.mjs` would hand the dispatcher, nothing taken out
 * of it and nothing added, `--` and `--help` included, but for sf's `-o`,
 * typed, read as the command's own org flag (`sfLine`). A line `sfLine`
 * refuses ends on 2, nothing loaded.
 *
 * @param tool - The command; `''` for `sf sandforge` alone.
 * @param argv - The words after the command's id, as sf hands them.
 */
export async function runTool(
  tool: Tool | '',
  argv: readonly string[],
  dispatch: Dispatcher = main,
  folder: string = __dirname,
  file: string = __filename,
): Promise<void> {
  const line = sfLine(tool, argv);
  if ('refused' in line) {
    process.stderr.write(`${line.refused}\n`);
    process.exitCode = 2;
    return;
  }
  await dispatch([
    process.execPath,
    dispatcherFile(folder, file),
    ...(tool === '' ? [] : [tool]),
    ...line.argv,
  ]);
}

/** An entry of a menu of the sfdx-hardis VS Code extension. */
export interface HardisCommand {
  id: string;
  label: string;
  command: string;
  tooltip: string;
  helpUrl: string;
  vscodeIcon: string;
  sldsIcon: string;
}

/** A menu of the sfdx-hardis VS Code extension: a card of its Welcome page, a section of its Commands panel. */
export interface HardisMenu {
  id: string;
  label: string;
  description: string;
  vscodeIcon: string;
  sldsIcon: string;
  commands: readonly HardisCommand[];
}

const DOCS = 'https://github.com/StephaneBerthoz/sandforge/blob/master';

/**
 * The menu `sf sandforge:hardis-commands --json` gives the sfdx-hardis VS Code
 * extension, which asks each plugin it finds installed for one. sfdx-hardis
 * runs an entry in the background, with no terminal: no question could be
 * answered there, and a write asks for its org's alias typed. Each entry
 * reads no org and writes nothing; every other command is run in a terminal.
 */
export const HARDIS_MENUS: readonly HardisMenu[] = [
  {
    id: 'sandforge',
    label: 'SandForge',
    description:
      'Test data between Salesforce orgs: what SandForge holds on this machine, read without ' +
      'reaching an org; every other command runs in a terminal, sf sandforge <command>.',
    vscodeIcon: 'database',
    sldsIcon: 'utility:database',
    commands: [
      {
        id: 'sandforge-help',
        label: 'Commands and their help',
        command: 'sf sandforge --help',
        tooltip:
          "SandForge's commands; sf sandforge <command> --help gives a command's options and exit codes",
        helpUrl: `${DOCS}/packages/cli/README.md`,
        vscodeIcon: 'question',
        sldsIcon: 'utility:help',
      },
      {
        id: 'sandforge-templates',
        label: 'Seed templates',
        command: 'sf sandforge seed --list-templates',
        tooltip: 'Name the built-in templates Seed fills an org from; reaches no org',
        helpUrl: `${DOCS}/docs/modules/seed.md`,
        vscodeIcon: 'list-unordered',
        sldsIcon: 'utility:list',
      },
      {
        id: 'sandforge-yaml-validate',
        label: 'Validate sandforge.yaml',
        command: 'sf sandforge env validate',
        tooltip:
          "Check this folder's sandforge.yaml offline: its schema, each resource, their order, " +
          'the variables it names; reaches no org',
        helpUrl: `${DOCS}/docs/environments.md`,
        vscodeIcon: 'check',
        sldsIcon: 'utility:check',
      },
      {
        id: 'sandforge-yaml-state',
        label: 'Environments on this machine',
        command: 'sf sandforge env state',
        tooltip: 'List the sandforge.yaml environments this machine keeps; reaches no org',
        helpUrl: `${DOCS}/docs/environments.md`,
        vscodeIcon: 'list-tree',
        sldsIcon: 'utility:database',
      },
    ],
  },
];

/** Where `hardisCommands` writes: stdout and stderr by default. */
export interface Writers {
  out: (text: string) => void;
  err: (text: string) => void;
}

const STD: Writers = {
  out: (text) => {
    process.stdout.write(text);
  },
  err: (text) => {
    process.stderr.write(text);
  },
};

/**
 * `sf sandforge:hardis-commands`: with `--json`, the one document sfdx-hardis
 * reads (`result.customCommands`), alone on stdout; without it, the entries
 * for a reader. Any other word is refused on 2, as every command refuses a
 * flag it does not read.
 *
 * @returns The exit code.
 */
export function hardisCommands(argv: readonly string[], write: Writers = STD): number {
  const strange = argv.find((word) => word !== '--json');
  if (strange !== undefined) {
    write.err(
      `"${strange}" is not a flag sandforge:hardis-commands reads: --json, or nothing. ` +
        'Nothing was run.\n',
    );
    return 2;
  }
  if (argv.includes('--json')) {
    write.out(`${JSON.stringify({ status: 0, result: { customCommands: HARDIS_MENUS } })}\n`);
    return 0;
  }
  const entries = HARDIS_MENUS.flatMap((menu) => menu.commands);
  const width = Math.max(...entries.map((entry) => entry.label.length));
  write.out(
    'The entries SandForge adds to the menus of the sfdx-hardis VS Code extension, ' +
      'each reaching no org:\n' +
      entries.map((entry) => `  ${entry.label.padEnd(width)}  ${entry.command}\n`).join(''),
  );
  return 0;
}
