/**
 * What a removal of a run of `sandforge seed` or `sandforge sync` taken back
 * from its summary did, kept beside the run's file too, when the summary
 * names one on this machine.
 *
 * A removal from the summary kept what it did beside the summary alone
 * (`<summary>.removals.json`), and what this machine left in an org is read
 * from the run files and the state beside each (`sandforge audit --left`,
 * Reports' "In this org"): run for real, a seed of 25 accounts taken back
 * from its summary, saved in another folder, left every account gone and the
 * run listed with `left: Account 25`. A removal from the run's file writes its
 * state beside the file (`SyncRunCreations.updateRemoval`); the removal from
 * the summary now writes it there as well, as a clone's removal from its
 * summary keeps it beside the run's journal (`keepBesideItsJournal`).
 *
 * Only beside the file of that same run, under its own name, of that command
 * when one is given, and naming no record the summary does not: the state is
 * the summary's, and laid on a file that names more, it would read those as
 * taken. A file not on this machine takes nothing, and nothing is said: no
 * list of this machine names it. Any other is said on a line, and the
 * removal's outcome does not change.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { ForgeRemovalSpan } from '@sandforge/shared';
import {
  nodeSyncRunCreations,
  readRunFile,
  type SyncRunCreations,
  type SyncRunKept,
  type SyncRunRemovalState,
} from '../src/modules/sync/SyncRunCreations.js';
import { nameOf } from './invocation.js';
import { saidLine } from './saidLine.js';

/** Keep beside the run's file what a removal from its summary did, now `state`. */
export type RunFileMark = (state: SyncRunRemovalState) => Promise<void>;

/** What a folder of run files is written through: Node's, unless a test gives one. */
export type RunFilesOf = (dir: string) => Pick<SyncRunCreations, 'pathOf' | 'updateRemoval'>;

/** A record by its first fifteen characters, as the run files read them back. */
const key = (id: string): string => id.slice(0, 15);

/** `a` and `b` together, each once, `a`'s first. */
function both<T>(a: readonly T[] | undefined, b: readonly T[] | undefined, by: (one: T) => string) {
  if (a === undefined && b === undefined) return undefined;
  const seen = new Map<string, T>();
  for (const one of [...(a ?? []), ...(b ?? [])]) if (!seen.has(by(one))) seen.set(by(one), one);
  return [...seen.values()];
}

/**
 * What is kept beside the run's file once a removal from its summary ended
 * on `state`: what that removal did, and what the removals of the file did
 * before it, which the summary's never read — the spans they wrote in, the
 * stamps of their writes, what their sweeps found — kept too.
 */
export function besideTheRunFile(
  kept: SyncRunRemovalState,
  state: SyncRunRemovalState,
): SyncRunRemovalState {
  const spans = both<ForgeRemovalSpan>(kept.removalSpans, state.removalSpans, (span) =>
    JSON.stringify([span.first, span.last, span.userId]),
  );
  const made = both(kept.madeEarlier, state.madeEarlier, key);
  const late = both(kept.lateEarlier, state.lateEarlier, key);
  // The count of the first sweep, which alone read all there was.
  const counted = kept.countedEarlier ?? state.countedEarlier;
  const stamps =
    kept.removalStamps || state.removalStamps
      ? { ...kept.removalStamps, ...state.removalStamps }
      : undefined;
  return {
    ...kept,
    ...state,
    ...(stamps ? { removalStamps: stamps } : {}),
    ...(spans ? { removalSpans: spans } : {}),
    ...(made ? { madeEarlier: made } : {}),
    ...(late ? { lateEarlier: late } : {}),
    ...(counted ? { countedEarlier: counted } : {}),
  };
}

/** The records a run names: what it created, wrote over and deleted, which its removal takes back. */
type NamedRecords = Pick<SyncRunKept, 'created' | 'overwritten' | 'deleted'>;

/** Every record `run` names, by id. */
function recordsOf(run: NamedRecords): string[] {
  return [...run.created, ...(run.overwritten ?? []), ...(run.deleted ?? [])].flatMap(
    (object) => object.ids,
  );
}

/**
 * Why the file a summary names cannot take what its removal did, or
 * undefined when it can.
 */
function whyNot(
  file: string,
  run: Pick<SyncRunKept, 'runId'> & NamedRecords,
  configId: string | undefined,
  runs: Pick<SyncRunCreations, 'pathOf'>,
): string | undefined {
  let read: ReturnType<typeof readRunFile>;
  try {
    read = readRunFile(readFileSync(file, 'utf8'));
  } catch (err: unknown) {
    return `it cannot be read (${err instanceof Error ? err.message : String(err)})`;
  }
  if (!read) return "it does not read as a run's file";
  if (read.runId !== run.runId) return `it is the file of another run, ${read.runId}`;
  if (configId !== undefined && read.configId !== configId) {
    return `it is not the file of a run of ${nameOf(configId)}`;
  }
  if (resolve(runs.pathOf(read.runId)) !== resolve(file)) {
    return `it is the run's file under another name, where nothing reads what is beside it`;
  }
  const summarized = new Set(recordsOf(run).map(key));
  const beyond = recordsOf(read).filter((id) => !summarized.has(key(id)));
  if (beyond.length > 0) {
    return `it names ${beyond.length} record(s) the summary does not, which this removal never read`;
  }
  return undefined;
}

/**
 * The mark beside the run's file its summary names (`runFile`): see the
 * module's comment. Read once, at the first state kept; never throws, and
 * says once why it keeps nothing.
 *
 * @param run - The run as the summary names it: its id, and what it created,
 *   wrote over and deleted.
 * @param configId - The command whose run the file must be, when one is: `sandforge-seed`.
 * @param say - Where the line goes: stderr, unless a test says.
 */
export function runFileRemovalMark(
  runFile: string | undefined,
  run: Pick<SyncRunKept, 'runId'> & NamedRecords,
  configId?: string,
  say: (line: string) => void = (line) => process.stderr.write(`${saidLine(line)}\n`),
  runsOf: RunFilesOf = (dir) => nodeSyncRunCreations(dir, ''),
): RunFileMark {
  /** The file's store, once read and found able to take the mark; null once it is not. */
  let target: Pick<SyncRunCreations, 'updateRemoval'> | null | undefined;
  /** Whether a failed write was said: once is enough. */
  let failed = false;
  return async (state) => {
    if (target === undefined) {
      target = null;
      if (runFile === undefined || !existsSync(runFile)) return;
      const runs = runsOf(dirname(resolve(runFile)));
      const why = whyNot(runFile, run, configId, runs);
      if (why !== undefined) {
        say(
          `What this removal did is kept beside the summary alone, not beside ${runFile}: ${why}. ` +
            `${nameOf('sandforge-audit')} --left reads that file as it was.`,
        );
        return;
      }
      target = runs;
    }
    if (target === null) return;
    try {
      await target.updateRemoval(run.runId, (kept) => besideTheRunFile(kept, state));
    } catch (err: unknown) {
      if (failed) return;
      failed = true;
      say(
        `What this removal did could not be kept beside the run's file, ${runFile} ` +
          `(${err instanceof Error ? err.message : String(err)}): ${nameOf('sandforge-audit')} ` +
          "--left lists the run's records as left, and a --remove of the file sets out to take " +
          'them again.',
      );
    }
  };
}
