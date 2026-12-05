/**
 * `-o` and `--target-org`, the words sf's own commands name their org by,
 * read as the one org flag of a SandForge command: `--org` for most,
 * `--target` where the command names the org it writes to so, `--source`
 * for a Frozen step that reads.
 *
 * The plugin of sf read them first (`sfPlugin.ts`), and `npx sandforge`
 * refused them as a flag no command reads: whoever lives in sf, an agent
 * among them, types `-o DEV` everywhere, and met a refusal for each command
 * it ran outside sf. The dispatcher reads them now as the plugin does, from
 * this one table. Only typed: sf's default org is never read, and a write
 * still needs its org named.
 *
 * A command of two orgs cannot tell which one `-o` would be, and refuses it
 * with the two flags to give instead; so do the commands that name their
 * orgs otherwise, each saying how.
 */

import type { Tool } from './sandforge.js';

/** The words sf's own commands name their org by. */
export const ORG_WORDS = ['-o', '--target-org'] as const;

/** How a command names the org `-o` would stand for. */
export type OrgFlagOf =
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
export const ORG_FLAG: Readonly<Record<Tool, OrgFlagOf>> = {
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
export function orgFlagOf(tool: Tool, argv: readonly string[]): OrgFlagOf {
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

/** The line a command is handed for the words typed, or why it is refused. */
export type OrgLine = { argv: string[] } | { refused: string };

/**
 * The words typed after a command, with `-o` and `--target-org` read as the
 * command's one org flag, before `--` only; a value given after `=` keeps it,
 * for the script to refuse as it refuses any. On a command of two orgs, or
 * one that names its orgs otherwise, either is refused with the flags to give
 * instead. A line that types neither is handed on as typed.
 *
 * @param tool - The command.
 * @param argv - The words after the command.
 * @param runBy - How the refusal names the command's runner: `sandforge`, or
 *   `sf sandforge` under sf.
 */
export function orgLine(tool: Tool, argv: readonly string[], runBy: string): OrgLine {
  const end = argv.indexOf('--');
  const before = end === -1 ? [...argv] : argv.slice(0, end);
  const after = end === -1 ? [] : argv.slice(end);
  const typedAt = (word: string): string | undefined =>
    ORG_WORDS.find((name) => word === name || word.startsWith(`${name}=`));
  const typed = before.map(typedAt).find((name) => name !== undefined);
  if (typed === undefined) return { argv: [...argv] };
  const org = orgFlagOf(tool, before);
  if (org.kind === 'two') {
    return {
      refused:
        `${typed} names one org, and ${runBy} ${tool} reaches two: name them with ` +
        '--source <alias> and --target <alias>. Nothing was run.',
    };
  }
  if (org.kind === 'none') {
    return {
      refused: `${typed} names one org, and ${runBy} ${tool} takes none so: ${org.how}. Nothing was run.`,
    };
  }
  const read = before.map((word) => {
    const name = typedAt(word);
    return name === undefined ? word : `${org.flag}${word.slice(name.length)}`;
  });
  return { argv: [...read, ...after] };
}
