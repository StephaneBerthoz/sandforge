/**
 * What a clone's dry run says a real run would be refused for, in the real
 * run's own words and under its code.
 *
 * The real run types its target before it reads a row, and refuses a
 * production org (`productionRefusal`): the dry run did not type it, read a
 * production org, ended on 0 with nothing under `wouldBeRefused`, and the
 * real run after it was refused before its first read. A dry run only reads,
 * so it reads a production org all the same, and names the refusal the real
 * run meets there, as a seed's and a sync's dry runs name theirs.
 *
 * In a module of its own so that the clone only calls it.
 */
import type { Connection } from 'jsforce';
import { productionRefusal, typeOrg, type TypedOrg } from './remove.js';
import { refusedLine, wouldBeRefusedLine, type RunRefusal } from '../runRefused.js';
import { ORG_UNTYPED } from '../jsonFailure.js';
import { REFUSED_EXIT, untypedTargetRefusal } from '../targetKind.js';
import { storageShortfall } from '../../src/modules/forge/stages/FileCopier.js';
import type { ExecutionSummary } from '../../src/modules/forge/ForgeExecutor.js';
import type { RehearsalNotRolledBackError } from '../../src/modules/forge/rehearsal/rehearse.js';

/** The target a dry run read, typed, and the refusal a real run meets there, when it would. */
export interface DryRunCloneTarget {
  org: TypedOrg;
  /** A production org's: `PRODUCTION_TARGET`, in the real run's words. */
  production?: RunRefusal;
}

/** What the answer of a refused clone names of its line. */
export interface CloneAsked {
  json: boolean;
  source: string;
  dryRun: boolean;
  elapsedMs: () => number;
}

/** The clone, as a refusal of its target names it beside Seed's and Sync's. */
const CLONE_WRITES = { tool: 'sandforge clone', action: 'write', readOnly: '--dry-run' } as const;

/**
 * The target of a clone, typed by `typeOrg`. One it cannot type ends the
 * clone before anything else is read of it, as Seed and Sync end on an org
 * they cannot tell from a production one: their words (`untypedTargetRefusal`),
 * which say what lifts it, on a `refused (ORG_UNTYPED): …` line, exit
 * {@link REFUSED_EXIT}. Asked for JSON, it answers as a run refused before its
 * first read does, its orgs and whether it was a dry run named (`asked`), its
 * exit code beside them: the answer its exit wrote for it said neither, and a
 * script read a dry run refused as a run. What `typeOrg` threw went on out of
 * the clone's `main`, which ended on "FATAL:" and the error's stack, read as a
 * crash.
 */
export async function typeCloneTarget(
  conn: Connection,
  alias: string,
  asked?: CloneAsked,
): Promise<TypedOrg> {
  try {
    return await typeOrg(conn);
  } catch (err: unknown) {
    // On one line: jsforce says an org that answers a page of HTML in eight,
    // and the answer of the exit took the last of them for the reason, FAILED.
    const message = untypedTargetRefusal(alias, err, CLONE_WRITES).replace(/\s*\n\s*/g, ' ');
    const refused: RunRefusal = { code: ORG_UNTYPED, message };
    process.stderr.write(`${refusedLine(refused)}\n`);
    if (asked?.json) {
      const answer = {
        tool: 'sandforge-clone',
        source: asked.source,
        target: alias,
        dryRun: asked.dryRun,
        exitCode: REFUSED_EXIT,
        refused,
        elapsedMs: asked.elapsedMs(),
      };
      process.stdout.write(`${JSON.stringify(answer, null, 2)}\n`);
    }
    return process.exit(REFUSED_EXIT);
  }
}

/**
 * Type the target of a dry run as the real run types it, and say the line a
 * production org is refused on by a real run, its code named. A target that
 * cannot be typed ends the dry run as it ends the real run
 * ({@link typeCloneTarget}).
 */
export async function typeDryRunCloneTarget(
  conn: Connection,
  alias: string,
  say: (line: string) => void,
  asked?: CloneAsked,
): Promise<DryRunCloneTarget> {
  const org = await typeCloneTarget(conn, alias, asked);
  const refusal = productionRefusal(alias, org, 'clone');
  if (refusal === undefined) return { org };
  const production: RunRefusal = { code: 'PRODUCTION_TARGET', message: refusal };
  say(`  ${wouldBeRefusedLine(production)}`);
  return { org, production };
}

/**
 * What the run's report of its files is kept under in its errors when it
 * concerns no object: the file storage that could not be read, or that the
 * files do not fit in (`filesRunError`).
 */
const FILES_REPORT = '__files__';

/**
 * The refusals a real run meets on the files of the records a dry run read,
 * in the order it meets them and in its words (`ForgeExecutor.prepareFiles`):
 * files it could not all look up in the source (`FILES_UNREAD`), the file
 * storage of the target it could not read (`FILE_STORAGE_UNREAD`), files that
 * do not fit in that storage (`FILE_STORAGE_EXCEEDED`). The dry run said the
 * files and the storage left, ended on 0 with nothing under
 * `wouldBeRefused`, and the real run after it was refused before its first
 * write. Each is said on its line, its code named; none for a run that
 * copies no file.
 */
export function filesDryRunRefusals(
  summary: Pick<ExecutionSummary, 'files' | 'errors'>,
  say: (line: string) => void,
): RunRefusal[] {
  const files = summary.files;
  if (files === undefined) return [];
  const refusals: RunRefusal[] = [];
  if (files.lookupFailure !== undefined) {
    refusals.push({ code: 'FILES_UNREAD', message: `${files.lookupFailure} Nothing was written.` });
  }
  // The storage is read once there is a file to copy, and kept in the
  // report once read: a dry run that could not read it goes on, its reason
  // among the run's errors.
  if (files.objects.length > 0 && files.remainingStorageBytes === undefined) {
    const reason =
      summary.errors.find((error) => error.objectApiName === FILES_REPORT)?.samples[0]
        ?.messages[0] ??
      'The file storage the target has left could not be read, so the files could not be ' +
        'checked against it.';
    refusals.push({ code: 'FILE_STORAGE_UNREAD', message: `${reason} Nothing was written.` });
  }
  if (files.remainingStorageBytes !== undefined) {
    // What the real run measures: every file it sets out to copy, as the
    // report sums them per object.
    const needed = files.objects.reduce((sum, entry) => sum + entry.plannedBytes, 0);
    const shortfall = storageShortfall(needed, files.remainingStorageBytes);
    if (shortfall !== null) {
      refusals.push({
        code: 'FILE_STORAGE_EXCEEDED',
        message: `${shortfall} Nothing was written.`,
      });
    }
  }
  for (const refusal of refusals) say(`  ${wouldBeRefusedLine(refusal)}`);
  return refusals;
}

/**
 * The code a rehearsal ends under when the target committed one of its calls,
 * as the panel records it in the audit trail.
 */
export const REHEARSAL_NOT_ROLLED_BACK = 'REHEARSAL_NOT_ROLLED_BACK';

/**
 * The `--json` document of a rehearsal the target committed a call of: the
 * rehearsal's own, `action: "rehearse"`, its code under `error` as a clone
 * that failed once it wrote says its own, and under `rehearsal.notRolledBack`
 * the records that call created, by their ids and per object — the records
 * to remove. With no document of its own, the answer of its exit said
 * `FAILED` and each id as a count: a pipeline could not tell which records
 * stayed in the target.
 *
 * @param head - What the summary of a rehearsal names before its verdicts.
 */
export function notRolledBackJson(
  head: Record<string, unknown>,
  err: Pick<RehearsalNotRolledBackError, 'ids' | 'objects'>,
  elapsedMs: number,
): string {
  const notRolledBack = {
    ids: [...err.ids],
    objects: err.objects.map(({ objectApiName, created }) => ({ objectApiName, created })),
  };
  return `${JSON.stringify(
    { ...head, rehearsal: { notRolledBack }, error: REHEARSAL_NOT_ROLLED_BACK, elapsedMs },
    null,
    2,
  )}\n`;
}
