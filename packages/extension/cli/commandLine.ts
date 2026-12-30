/**
 * The flags a command line reads, and the refusal of every other word on it.
 *
 * Each command read its switches with `args.includes('--dry-run')` and its
 * values with the word after the flag, and dropped the rest without a word.
 * `--dry-run=true` — how a pipeline writes `--dry-run=$DRY_RUN` — and a
 * misspelt `--dryrun` were not a dry run: the clone, the seed, Sync and the
 * cleanup then wrote, or deleted, for real. The removals already refused a
 * flag they do not read, for that reason; every command line does now,
 * before any org is reached.
 */

import { nearestWord } from '@sandforge/shared';

import { valueShown } from './filterFlags.js';
import { noteRefusal, USAGE } from './jsonFailure.js';

/** What a command reads of its line. */
export interface CommandFlags {
  /** Flags that stand alone, as `--dry-run`. */
  readonly switches: readonly string[];
  /** Flags followed by their value, as `--target <alias>`. */
  readonly values: readonly string[];
  /**
   * Of `values`, those it reads every value of though the other commands read
   * one ({@link ONE_VALUE_FLAGS}): the orgs `monitor` reads in turn, and the
   * `--org key=alias` pairs of a pipeline.
   */
  readonly repeated?: readonly string[];
  /** Words the command takes before its flags: Frozen's step, DataOps' command. */
  readonly words?: number;
}

/** What every command reads beside its own flags. */
const HELP_FLAGS: readonly string[] = ['--help', '-h'];

/**
 * The flags read once, unless a command says it reads several values of one
 * (`CommandFlags.repeated`): the orgs of the line, the run or the backup it
 * takes back, checks or takes up, the files its choices and its audit trail
 * are in, and what bounds what it writes.
 */
const ONE_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--org',
  '--source',
  '--target',
  '--config',
  '--template',
  '--audit',
  '--restore',
  '--sweep-user',
  '--remove',
  '--verify',
  '--resume',
  '--depth',
  '--max',
  '--max-nodes',
  '--max-total',
  '--max-records-per-object',
  '--store',
  '--summary',
]);

/**
 * Why a line that gives one of {@link ONE_VALUE_FLAGS} two values is not run,
 * or nothing: the first was read and the other dropped without a word, and
 * `--remove a.json --remove b.json` took back the first run alone and ended a
 * success. Exported so it can be tested.
 *
 * @param args - The line after the program and the script.
 * @param values - The flags of the command that take a value.
 */
export function twoValuesRefusal(
  args: readonly string[],
  values: ReadonlySet<string>,
): string | undefined {
  const given = new Map<string, string>();
  for (let i = 0; i + 1 < args.length; i++) {
    const flag = args[i];
    if (!values.has(flag) || args[i + 1].startsWith('--')) continue;
    const value = args[++i];
    if (ONE_VALUE_FLAGS.has(flag) && (given.get(flag) ?? value) !== value) {
      return `${flag} is given twice, with two values: give it once. Nothing was run.`;
    }
    given.set(flag, value);
  }
  return undefined;
}

/** Stop a line {@link twoValuesRefusal} refuses, exit 2, as {@link refuseUnreadArguments} does. */
export function refuseTwoValues(args: readonly string[], values: ReadonlySet<string>): void {
  refuseLineFor(twoValuesRefusal(args, values));
}

/**
 * Why a word of the line is not one the command reads, or nothing when every
 * word is. A value is the word after its flag, and a flag followed by another
 * flag, or by nothing, is refused: the commands took the next word as the
 * value whatever it was, and `--target --dry-run` logged in to an org named
 * `--dry-run`, while a flag last on the line was taken as left out, its
 * default in its place. Exported so it can be tested.
 *
 * @param args - The line after the program and the script.
 */
export function unreadArgument(args: readonly string[], flags: CommandFlags): string | undefined {
  const switches = new Set([...flags.switches, ...HELP_FLAGS]);
  const values = new Set(flags.values);
  for (let i = flags.words ?? 0; i < args.length; i++) {
    const arg = args[i];
    if (values.has(arg)) {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) {
        return `${arg} wants a value. Nothing was run.`;
      }
      i++;
      continue;
    }
    if (switches.has(arg)) continue;
    const at = arg.indexOf('=');
    const flag = at > 0 ? arg.slice(0, at) : arg;
    if (arg.startsWith('-') && at > 0 && switches.has(flag)) {
      return (
        `"${arg}" is not read: ${flag} takes no value, it is on when given and off when left ` +
        'out. Nothing was run.'
      );
    }
    if (arg.startsWith('-') && at > 0 && values.has(flag)) {
      const said = valueShown(flag, arg.slice(at + 1));
      return (
        `"${flag}=${said}" is not read: give its value after a space, as ${flag} ${said}. ` +
        'Nothing was run.'
      );
    }
    if (arg.startsWith('-')) {
      const near = nearestFlag(flag, [...switches, ...values]);
      const given = at > 0 ? `${flag}=${valueShown(near ?? flag, arg.slice(at + 1))}` : arg;
      return (
        `"${given}" is not a flag this command reads` +
        (near !== undefined ? `; did you mean ${near}? ` : '. ') +
        'Nothing was run.'
      );
    }
    return `"${arg}" is not read: a value goes after the flag it is for. Nothing was run.`;
  }
  const once = flags.values.filter((flag) => !flags.repeated?.includes(flag));
  return twoValuesRefusal(args.slice(flags.words ?? 0), new Set(once));
}

/** Stop the command, exit 2, on `refusal`, and go on without one. */
export function refuseLineFor(refusal: string | undefined): void {
  if (refusal === undefined) return;
  noteRefusal(USAGE, refusal);
  process.stderr.write(`${refusal} Run with --help.\n`);
  process.exit(2);
}

/**
 * The flag of the command a misspelt one most likely names: the one fewest
 * edits away, within two, and the only one that near; nothing otherwise, a
 * guess between two being no help. Exported so it can be tested.
 */
export function nearestFlag(word: string, flags: Iterable<string>): string | undefined {
  return nearestWord(
    word,
    [...flags].filter((flag) => flag.startsWith('--')),
  );
}

/**
 * Stop the command, exit 2, on a word of the line it does not read, said on
 * stderr, and with `--json` on stdout under `USAGE` (`jsonFailure.ts`); go
 * on when it reads them all.
 */
export function refuseUnreadArguments(args: readonly string[], flags: CommandFlags): void {
  refuseLineFor(unreadArgument(args, flags));
}

/**
 * An org as a command line names it: its `sf` alias, or the username it stands
 * for (`@sandforge/shared`, where the panel reads it for the lines it copies).
 */
export { SF_ALIAS_RE } from '@sandforge/shared';
