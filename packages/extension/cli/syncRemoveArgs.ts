/**
 * How `sandforge sync --remove` reads its command line: its own flags, each
 * refused on 2 with what to give instead.
 *
 * In a module of its own, as the clone's (`clone/args.ts`): a change to what
 * the removal reads does not touch the sync itself.
 */

import { refuseTwoValues } from './commandLine.js';
import { MASKING_STORE, maskingStoreArgsOf } from './maskingStores.js';
import { SWEEP_CLASS_FLAGS, sweepClassArgsOf, type SweepClassArgs } from './removal/sweepCli.js';
import { ACCEPT_STAGING } from './stagingGate.js';
import { ACCEPT_FLAGS, acceptedArgsOf, type AcceptedArgs } from './unreadCalls.js';

/** What `--remove` was given; `--sweep-late` and `--sweep-untied` among it, with `--sweep`. */
export interface RemoveArgs extends SweepClassArgs, AcceptedArgs {
  /**
   * The summary a run printed with `--json`, saved to a file; or the run's
   * file, or its id, which the command keeps in its directory.
   */
  summaryPath: string;
  /** sf CLI alias of the org the run wrote to. */
  target: string;
  /** Remove also the records changed since the run. */
  includeChanged: boolean;
  /** Remove although the target runs automation as the removal writes, or could not say what. */
  acceptAutomation: boolean;
  /** Mute the target's automation for the removal, through its own bypass (`--mute-automation`). */
  muteAutomation: boolean;
  /** Print the removal as JSON on stdout, every other line on stderr. */
  json: boolean;
  /** The store of the saved configuration the run was of, which the removal tells. */
  store?: string;
  /** The other folders the maskings left stopped are looked for in. */
  maskingStores?: string[];
  /** Sweep first what the target's automation created during the run. */
  sweep: boolean;
  /** List what a sweep would delete, and delete nothing. */
  sweepList: boolean;
  /** Remove the rest when the user may not delete some of the run's objects; else stop. */
  leaveUndeletable: boolean;
  /** Say what the removal would do, and do nothing. Absent unless given. */
  preview?: true;
}

/** The flags a removal reads. */
const REMOVE_FLAGS: ReadonlySet<string> = new Set([
  '--remove',
  '--target',
  '--preview',
  '--include-changed',
  '--accept-automation',
  '--mute-automation',
  '--store',
  MASKING_STORE,
  '--sweep',
  '--sweep-list',
  ...SWEEP_CLASS_FLAGS,
  '--leave-undeletable',
  ...ACCEPT_FLAGS,
  ACCEPT_STAGING,
  '--json',
]);
const REMOVE_VALUE_FLAGS = new Set([
  ...['--remove', '--target', '--store', MASKING_STORE],
  ...ACCEPT_FLAGS,
]);

/** Read the command line of a removal, or explain why it cannot be read. */
export function parseRemoveArgs(argv: string[]): RemoveArgs {
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (REMOVE_VALUE_FLAGS.has(arg)) {
      i++;
      continue;
    }
    if (arg === '--dry-run') {
      // A removal that ignored it would give back and delete for real.
      process.stderr.write(
        '--remove does not take --dry-run: a removal that did not read it would write for ' +
          'real. --preview says what the removal would do, and writes nothing. Run with --help.\n',
      );
      process.exit(2);
    }
    if (!REMOVE_FLAGS.has(arg)) {
      process.stderr.write(
        `--remove takes --target, --preview, --include-changed, --accept-automation, ` +
          `--mute-automation, --store, ${MASKING_STORE}, --sweep, --sweep-late, --sweep-untied, --sweep-list, ` +
          `--leave-undeletable, ${ACCEPT_STAGING}, ` +
          `${ACCEPT_FLAGS.join(', ')} and --json, not "${arg}". Run with --help.\n`,
      );
      process.exit(2);
    }
  }
  const get = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    return at >= 0 && at + 1 < args.length ? args[at + 1] : undefined;
  };
  refuseTwoValues(args, REMOVE_VALUE_FLAGS);
  const summaryPath = get('--remove');
  const target = get('--target');
  const store = get('--store');
  if (args.includes('--store') && (!store || REMOVE_FLAGS.has(store))) {
    process.stderr.write('--store wants the directory the configuration of the run is kept in.\n');
    process.exit(2);
  }
  if (!summaryPath || !target || REMOVE_FLAGS.has(summaryPath) || REMOVE_FLAGS.has(target)) {
    process.stderr.write(
      '--remove takes the file a run printed its --json summary to, or the run file it named ' +
        'as it began, or its run id, and --target the org the run wrote to. Run with --help.\n',
    );
    process.exit(2);
  }
  if (args.includes('--sweep') && args.includes('--sweep-list')) {
    process.stderr.write(
      '--sweep deletes and --sweep-list only lists: give one of them. Run with --help.\n',
    );
    process.exit(2);
  }
  if (args.includes('--preview') && args.includes('--sweep-list')) {
    process.stderr.write(
      '--preview writes nothing, and --sweep-list lists what a sweep would delete: give ' +
        '--preview without it, or with --sweep. Run with --help.\n',
    );
    process.exit(2);
  }
  const classes = sweepClassArgsOf(args);
  if ('refusal' in classes) {
    process.stderr.write(`${classes.refusal} Run with --help.\n`);
    process.exit(2);
  }
  return {
    summaryPath,
    target,
    ...(args.includes('--preview') ? { preview: true as const } : {}),
    includeChanged: args.includes('--include-changed'),
    acceptAutomation: args.includes('--accept-automation'),
    muteAutomation: args.includes('--mute-automation'),
    json: args.includes('--json'),
    ...(store !== undefined ? { store } : {}),
    ...maskingStoreArgsOf(args),
    sweep: args.includes('--sweep'),
    sweepList: args.includes('--sweep-list'),
    ...classes,
    leaveUndeletable: args.includes('--leave-undeletable'),
    ...acceptedArgsOf(args),
  };
}
