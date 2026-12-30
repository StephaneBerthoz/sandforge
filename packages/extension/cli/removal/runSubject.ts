/**
 * What `sandforge seed --remove` and `sandforge sync --remove` take a run
 * back from: the summary the run printed with `--json`, saved to a file, or
 * the run's own file, with what earlier removals of it did. Both commands
 * kept a copy of this reading each, and a fix to one had to be written in
 * the other by hand; what differs, each command gives: the schema of its
 * summary, and how its run file names its configuration and its target.
 *
 * Every refusal here is a bad line, before any org is contacted (exit 2).
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { z } from 'zod';
import {
  nodeSyncRunCreations,
  readRunFile,
  type SyncRunCreations,
  type SyncRunKept,
  type SyncRunRemovalState,
} from '../../src/modules/sync/SyncRunCreations.js';
import { organizationIdOfRun } from '../../src/modules/sync/runOrganization.js';
import { OWNER_ONLY_FILE_MODE, shutOwnerOnlySync } from '../../src/core/storage/ownerOnlyFiles.js';
import { extractErrorMessage } from '../../src/core/common/extractErrorMessage.js';
import { runFileRemovalMark } from '../runFileRemovalMark.js';
import { saidLine } from '../saidLine.js';
import { textNamedBy } from '../savedText.js';
import { withBrokenCallsOfRunFile } from '../summaryBrokenCalls.js';
import { REMOVALS_ASIDE, removalsKept } from './removalsKept.js';
import {
  runsBesideSummary,
  withRemovalsBeside,
  type RunsBeside,
  type RunsNotRead,
} from './runsBeside.js';
import { runMuteSchema, runUserIdOf } from './sweepCli.js';

/** What a removal takes a run back from: the summary it printed, or its file. */
export interface RemovalSubject {
  /** The run, as the removal reads it, with what earlier removals of it did. */
  run: SyncRunKept;
  /** The saved configuration it was of, when it was of one (Sync). */
  configId?: string;
  /** The Organization id of the org it wrote to, when it says it. */
  targetOrgId?: string;
  /** Its file, given or named by its summary: what the run kept is looked for beside it. */
  runFile?: string;
  /** What earlier removals of it did. */
  earlier?: SyncRunRemovalState;
  /** Keep what this removal does, for the next one. */
  updateRemoval: (change: (state: SyncRunRemovalState) => SyncRunRemovalState) => Promise<void>;
  /** Its file's store, when it is taken back from its file: its jobs are read back into it. */
  runs?: SyncRunCreations;
  /** Taken back from its summary: the runs kept beside the file it names, or why they are not read. */
  beside?: RunsBeside | RunsNotRead;
  /** The store of the file its summary names, which settles a call that broke once out. */
  callStore?: Pick<SyncRunCreations, 'settleInFlight' | 'keepUpsertLookedFor'>;
  /** The user it wrote as, when its summary or its file keeps it. */
  runUserId?: string;
  /** What its mute kept quiet and what still ran, when its summary says it. */
  muted?: z.infer<typeof runMuteSchema>;
}

/** The records a run wrote, as its removal reads them. */
type RecordsWritten = Pick<SyncRunKept, 'created' | 'overwritten' | 'deleted' | 'changedAsItWrote'>;

/**
 * What a run's summary names of the records it wrote, as its removal reads
 * them: the objects of which it names some, and those someone changed as it
 * wrote, which the removal leaves.
 */
export function recordsOfSummary(
  said: (Omit<RecordsWritten, 'created'> & { objects: RecordsWritten['created'] }) | undefined,
): RecordsWritten {
  const naming = <T extends { ids: readonly string[] }>(objects: readonly T[] = []): T[] =>
    objects.filter(({ ids }) => ids.length > 0);
  const [overwritten, deleted] = [naming(said?.overwritten), naming(said?.deleted)];
  return {
    created: naming(said?.objects),
    ...(overwritten.length > 0 ? { overwritten } : {}),
    ...(deleted.length > 0 ? { deleted } : {}),
    ...(said?.changedAsItWrote ? { changedAsItWrote: said.changedAsItWrote } : {}),
  };
}

/**
 * Where a removal keeps what it left on the run's records, beside the summary
 * — `run.removals.json` for `run.json` — never the summary itself.
 */
export function removalsPathOf(summaryPath: string): string {
  return /\.json$/i.test(summaryPath)
    ? summaryPath.replace(/\.json$/i, '.removals.json')
    : `${summaryPath}.removals.json`;
}

/**
 * The user a run wrote as, read from the run's file a summary names when the
 * summary says none: printed before the target said who the session is, or
 * by a version that did not say it, the summary alone took the run for one
 * whose user was not kept, and its removal read nothing of the duplicate
 * record sets it deletes with the records. Only the file of that same run is
 * read, of that same command when `configId` is given; any other, or one
 * that does not read, gives none.
 */
export function runUserOfRunFile(
  file: string | undefined,
  runId: string | undefined,
  configId?: string,
): string | undefined {
  if (file === undefined || runId === undefined) return undefined;
  let read: ReturnType<typeof readRunFile>;
  try {
    read = readRunFile(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
  if (!read || read.runId !== runId) return undefined;
  if (configId !== undefined && read.configId !== configId) return undefined;
  return runUserIdOf(read.runUserId);
}

/**
 * What a run's summary keeps beside its records that its removal's sweep is
 * told: the user it wrote as, and what its mute kept quiet and what still
 * ran, in its result. What does not read is left out.
 */
export function sweptOfSummary(
  result: Record<string, unknown>,
): Pick<RemovalSubject, 'runUserId' | 'muted'> {
  const runUserId = runUserIdOf(result['runUserId']);
  const muted = runMuteSchema.safeParse(result['mutedAutomation']);
  return { ...(runUserId ? { runUserId } : {}), ...(muted.success ? { muted: muted.data } : {}) };
}

/** A line refused before any org is contacted: said on stderr, exit 2. */
function badLine(words: string): never {
  process.stderr.write(`${saidLine(words)}\n`);
  return process.exit(2);
}

/** What `read` finds, or the end of the line, exit 2, with the file of the run that does not read. */
async function orBadLine<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (err: unknown) {
    return badLine(extractErrorMessage(err));
  }
}

/** What a command's summary says of its run, read by the command's own schema. */
export interface SummaryOfRun {
  /** The org the run wrote to, by the alias it was given. */
  target: string;
  targetOrgId?: string;
  /** The run, by the id its removals are kept under. */
  runId: string | undefined;
  /** The run's file, when the summary names it. */
  runFile?: string;
  configId?: string;
  result: Record<string, unknown>;
  /** The run as the summary names it, given what earlier removals of it did. */
  run: (earlier: SyncRunRemovalState | undefined) => SyncRunKept;
}

/**
 * The run a summary names, and where what its removals did is kept: beside
 * the summary, and beside the run's file it names (`runFileRemovalMark`),
 * where what the removals of later runs gave back of its records is read too.
 *
 * @param read - The command's reading of the summary's text, or why it refuses it.
 * @param runFileConfig - The configuration a run file of the command names,
 *   when it names one: a Seed run's file names `sandforge-seed`.
 */
export async function subjectOfSummary(input: {
  args: { summaryPath: string; target: string };
  read: (text: string) => { summary: SummaryOfRun } | { refusal: string };
  runFileConfig?: string;
  say: (line: string) => void;
}): Promise<RemovalSubject> {
  const { args, say } = input;
  const read = input.read(textNamedBy('--remove', args.summaryPath));
  if ('refusal' in read) return badLine(`--remove ${args.summaryPath} ${read.refusal}`);
  const { summary } = read;
  if (summary.targetOrgId === undefined && summary.target !== args.target) {
    badLine(
      `The run wrote to ${summary.target}, and what it created is deleted from that org only: ` +
        `give --target ${summary.target}.`,
    );
  }

  // What earlier removals of this summary left on the run's records: unread,
  // a second removal would take what the first wrote to a record it left for
  // a change since the run, and keep the record.
  const removalsFile = removalsPathOf(args.summaryPath);
  const removals = removalsKept(removalsFile, summary.runId);
  if ('unread' in removals) badLine(`${removalsFile} ${removals.unread} ${REMOVALS_ASIDE}`);
  if ('ofAnother' in removals) {
    say(`${removalsFile} is of another run: it is not read, and this removal's takes its place`);
  }
  let earlier = 'state' in removals ? removals.state : undefined;
  const runId = summary.run(earlier).runId;
  const beside = await orBadLine(runsBesideSummary(summary.runFile, runId, input.runFileConfig));
  const file = 'runs' in beside ? beside.run : undefined;
  earlier = withRemovalsBeside(earlier, file?.removal);
  const { run: named, callStore } = withBrokenCallsOfRunFile(summary.run(earlier), summary.runFile);
  // Who last changed what it wrote over, which its summary does not say: a
  // change made between two runs is told by it from the runs' own. And what
  // it found changed of its own records, which a seed's summary does not say.
  const run = {
    ...named,
    ...(file?.heldBefore ? { heldBefore: file.heldBefore } : {}),
    ...(file?.changedBefore ? { changedBefore: file.changedBefore } : {}),
  };
  let state: SyncRunRemovalState = earlier ?? {};
  const swept = sweptOfSummary(summary.result);
  const runUserId =
    swept.runUserId ?? runUserOfRunFile(summary.runFile, summary.runId, input.runFileConfig);
  const mark = runFileRemovalMark(summary.runFile, run, input.runFileConfig);
  return {
    run,
    ...(summary.configId !== undefined ? { configId: summary.configId } : {}),
    ...(summary.targetOrgId !== undefined ? { targetOrgId: summary.targetOrgId } : {}),
    ...(summary.runFile !== undefined ? { runFile: summary.runFile } : {}),
    ...(earlier ? { earlier } : {}),
    ...swept,
    ...(runUserId !== undefined ? { runUserId } : {}),
    beside,
    ...(callStore ? { callStore } : {}),
    // Kept beside the summary, and beside the run's file it names, whatever
    // the removal ended on, written whole through a file renamed over it,
    // readable by its owner alone: it names the run's records and the org, as
    // the run files do. The summary's folder is the user's, and keeps its mode.
    updateRemoval: async (change) => {
      state = change(state);
      const written = `${removalsFile}.${process.pid}.tmp`;
      writeFileSync(
        written,
        `${JSON.stringify({ version: 1, runId: run.runId, ...state }, null, 2)}\n`,
        { mode: OWNER_ONLY_FILE_MODE },
      );
      shutOwnerOnlySync(written, OWNER_ONLY_FILE_MODE);
      renameSync(written, removalsFile);
      await mark(state);
    },
  };
}

/**
 * The run a file of the command keeps, as its file reads it, with what its
 * removals did, kept beside it in its directory (`SyncRunCreations`). The
 * Organization Id it names its target by is checked once `--target` is typed
 * (`organizationIdOfRun`); without one, the target's alias must be the one it
 * names.
 *
 * @param command - How the refusal names the command: `sandforge seed`.
 * @param ofCommand - Whether the file's run is one of the command's.
 * @param configIdOf - The saved configuration the run was of, when it was.
 */
export async function subjectOfRunFile(input: {
  file: string;
  args: { target: string };
  command: string;
  ofCommand: (run: SyncRunKept) => boolean;
  configIdOf?: (run: SyncRunKept) => string | undefined;
}): Promise<RemovalSubject> {
  const { file, args } = input;
  const runs = nodeSyncRunCreations(dirname(file), '');
  let read: ReturnType<typeof readRunFile>;
  try {
    read = readRunFile(readFileSync(file, 'utf8'));
  } catch (err: unknown) {
    return badLine(
      `--remove ${file} cannot be read: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!read || !input.ofCommand(read)) {
    return badLine(`--remove ${file} names no run of ${input.command}.`);
  }
  // Read by its run's id, beside what its removals did: under another name,
  // a removal would not find what the one before it did.
  if (runs.pathOf(read.runId) !== file) {
    badLine(
      `--remove ${file} is the file of the run ${read.runId} under another name: give it as ` +
        `${runs.pathOf(read.runId)}, where what its removals did is kept beside it.`,
    );
  }
  const run: SyncRunKept = (await orBadLine(runs.get(read.runId))) ?? read;
  const organizationId = organizationIdOfRun(run);
  if (organizationId === undefined && run.targetOrgId !== args.target) {
    badLine(
      `The run wrote to ${run.targetOrgId}, and what it created is deleted from that org only: ` +
        `give --target ${run.targetOrgId}.`,
    );
  }
  const configId = input.configIdOf?.(run);
  // The user the run wrote as, where its file keeps it (`SyncRunKept.runUserId`).
  const runUserId = runUserIdOf(run.runUserId);
  return {
    run,
    runFile: file,
    ...(configId !== undefined ? { configId } : {}),
    ...(organizationId !== undefined ? { targetOrgId: organizationId } : {}),
    ...(run.removal ? { earlier: run.removal } : {}),
    updateRemoval: (change) => runs.updateRemoval(run.runId, change),
    runs,
    ...(runUserId ? { runUserId } : {}),
  };
}
