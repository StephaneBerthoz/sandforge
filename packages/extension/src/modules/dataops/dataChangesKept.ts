/**
 * What a masking run or a subject erasure of DataOps keeps for the
 * checkpoints of the org it wrote to (`checkpoint/dataChangeMarks.ts`): the
 * `Object.Field` it wrote over, or the objects it erased from, by the org's
 * Organization Id. A preview and a rewind of a checkpoint taken before read
 * it, and set the masked fields aside, or refuse to bring the person back,
 * unless asked; the undo of a rewind made before, and the replay of a
 * checkpoint taken before, are refused. A masking keeps it before it writes
 * an object too, and its own restore, once whole, that nothing of it is left.
 *
 * The org is named by the Organization Id the registry holds of it — the
 * command line's holds the one its connection answered with — and the one a
 * sandbox refresh gave it since. Nothing is asked of the org: a run stopped
 * at its daily requests makes no call more. What cannot be kept is said in
 * a warning: a rewind to a checkpoint taken before would not know of the
 * run.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { markDataChange, type DataChange } from '../checkpoint/dataChangeMarks.js';
import { runOfSnapshot } from './maskingVerification.js';
import type { BackupSet } from './slices/backupSet.js';
import { slicesToRestore } from './slices/restoreOrder.js';

/** An Organization Id, 15 or 18 characters. */
const ORGANIZATION_ID = /^00D[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?$/;

/** How the org a run wrote to is named, for its checkpoints. */
export interface DataChangeOrg {
  /** The Organization Id the registry holds of it. */
  registered?: string;
  /** The one a sandbox refresh gave it since, when one did. */
  refreshed?: string;
}

/**
 * How the registered org `orgId` is named for its checkpoints, from what
 * this machine holds: the registry's Organization Id, and the one a sandbox
 * refresh gave it since.
 */
export function dataChangeOrgOfRegistry(
  deps: {
    orgManager: { getOrg(orgId: string): { orgId?: string } | undefined };
    sandboxRefreshes?: { organizationIdOf(orgId: string): string | undefined };
  },
  orgId: string,
): DataChangeOrg {
  const registered = deps.orgManager.getOrg(orgId)?.orgId;
  const refreshed = deps.sandboxRefreshes?.organizationIdOf(orgId);
  return {
    ...(registered !== undefined ? { registered } : {}),
    ...(refreshed !== undefined ? { refreshed } : {}),
  };
}

/** The Organization Ids `org` goes by, each once, its two forms as one. */
function organizationIdsOf(org: DataChangeOrg): string[] {
  return organizationIdsAmong([org.registered, org.refreshed]);
}

/** Of `named`, the Organization Ids, each once, its two forms as one; the rest left out. */
export function organizationIdsAmong(named: ReadonlyArray<string | undefined>): string[] {
  const ids: string[] = [];
  for (const id of named) {
    if (id === undefined || !ORGANIZATION_ID.test(id)) continue;
    if (!ids.some((known) => known.slice(0, 15) === id.slice(0, 15))) ids.push(id);
  }
  return ids;
}

/**
 * Keep `change` for the checkpoints of `org`, saying in a warning why it
 * could not be: `what` names the run in it. Never throws.
 *
 * @param mark - Where it is kept: the default store unless a test says.
 */
export async function keepDataChange(
  org: DataChangeOrg,
  change: DataChange,
  log: (line: string) => void,
  what: string,
  mark: typeof markDataChange = markDataChange,
): Promise<void> {
  const named =
    change.kind === 'unmasked'
      ? undefined
      : change.kind === 'erased'
        ? change.objects
        : change.fields;
  if (named?.length === 0) return;
  const unkept = (why: string): void =>
    log(
      `[WARN] ${what}: not kept beside the org's checkpoints (${why}): a rewind to one taken ` +
        (named
          ? `before it would not know it ${change.kind === 'erased' ? 'erased' : 'masked'} ` +
            named.join(', ')
          : 'before the masking still reads its fields as masked'),
    );
  try {
    const ids = organizationIdsOf(org);
    if (ids.length === 0) {
      unkept('no Organization Id is known of the org');
      return;
    }
    for (const id of ids) await mark(id, change);
  } catch (err: unknown) {
    unkept(extractErrorMessage(err));
  }
}

/** The `Object.Field` a masking writes of an object, from what it reads of it, but its Id and the person flag. */
function fieldsOf(objectApiName: string, select: string): string[] {
  return select
    .split(',')
    .map((field) => field.trim())
    .filter((field) => field !== '' && field !== 'Id' && field !== 'IsPersonAccount')
    .map((field) => `${objectApiName}.${field}`);
}

/**
 * Of a masking run, the fields it wrote over, `Object.Field`: those of each
 * object it masked rows of, or sent rows whose answer never came back,
 * from the fields it read and wrote (`select`).
 */
export function maskedFieldsOfRun(
  objects: ReadonlyArray<{ objectApiName: string; masked: number; unanswered: number }>,
  selectOf: ReadonlyMap<string, string>,
): string[] {
  return objects.flatMap((object) => {
    const select = selectOf.get(object.objectApiName);
    if (object.masked + object.unanswered === 0 || select === undefined) return [];
    return fieldsOf(object.objectApiName, select);
  });
}

/**
 * What a masking run keeps for the checkpoints of its org: a line before its
 * first write of each object, so that one killed on its way is known by it,
 * and one as it ends, which stands for them.
 */
export class MaskingKept {
  /** Per object, the fields the run reads and writes back masked. */
  private readonly selects = new Map<string, string>();
  private readonly begun = new Set<string>();

  /**
   * @param org - The org it writes to, asked for as each line is kept.
   * @param keep - Where a line is kept: the default store unless a test says.
   */
  constructor(
    private readonly run: string,
    private readonly org: () => DataChangeOrg,
    private readonly log: (line: string) => void,
    private readonly keep: typeof markDataChange = markDataChange,
  ) {}

  /** The fields it reads of `objectApiName` and writes back masked, as its SELECT names them. */
  reads(objectApiName: string, select: string): void {
    this.selects.set(objectApiName, select);
  }

  /** Before each write of `objectApiName`, of the set `set` when it goes in slices: kept once. */
  async beforeWrite(objectApiName: string, set?: string): Promise<void> {
    const select = this.selects.get(objectApiName);
    if (this.begun.has(objectApiName) || select === undefined) return;
    this.begun.add(objectApiName);
    await this.line({
      kind: 'masking',
      fields: fieldsOf(objectApiName, select),
      ...this.named(set),
    });
  }

  /** As it ends, however it ended: what it wrote over, or that it wrote over nothing. */
  async ended(
    objects: ReadonlyArray<{ objectApiName: string; masked: number; unanswered: number }>,
    set?: string,
  ): Promise<void> {
    if (this.begun.size === 0) return;
    const fields = maskedFieldsOfRun(objects, this.selects);
    await this.line(
      fields.length > 0
        ? { kind: 'masked', fields, ...this.named(set) }
        : { kind: 'unmasked', run: this.run },
    );
  }

  private named(set: string | undefined): { run: string; set?: string } {
    return { run: this.run, ...(set !== undefined ? { set } : {}) };
  }

  private line(change: DataChange): Promise<void> {
    return keepDataChange(this.org(), change, this.log, `dataops:anonymize ${this.run}`, this.keep);
  }
}

/** A restore of DataOps that wrote back every record it set out to, each read again as written. */
export interface RestoredWhole {
  /** The backup it was asked to write back. */
  operationId: string;
  /** Of a backup in slices, its set, as its manifest stands once the restore ended. */
  set?: BackupSet;
}

/**
 * The masking a restore undid: the run whose own snapshot it wrote back, or
 * the set every slice of which is written back by now. None of a backup that
 * is no masking's, nor of a set a slice of which still holds what the masking
 * wrote.
 */
export function maskingUndoneBy({ operationId, set }: RestoredWhole): string | undefined {
  if (set === undefined) return runOfSnapshot(operationId);
  return set.kind === 'masking' &&
    slicesToRestore(set).every(({ slice }) => slice.state === 'restored')
    ? set.setId
    : undefined;
}

/**
 * Keep, once a restore undid a masking, that nothing of it is left: a
 * checkpoint from before it is then rewound, undone and replayed as if it had
 * not run. Never throws.
 */
export async function keepMaskingUndone(
  org: DataChangeOrg,
  restore: RestoredWhole,
  log: (line: string) => void,
  keep: typeof markDataChange = markDataChange,
): Promise<void> {
  const run = maskingUndoneBy(restore);
  if (run === undefined) return;
  await keepDataChange(org, { kind: 'unmasked', run }, log, `dataops:rollback of ${run}`, keep);
}

/**
 * Of an erasure that ran, the objects it wrote to: those it overwrote or
 * deleted records of, and, of one stopped part way, every object it was to
 * write, whose last call may have written without an answer.
 */
export function erasedObjectsOfRun(
  outcome: { objects: ReadonlyArray<{ objectApiName: string; done: number }> },
  acting: readonly string[],
  stoppedPartWay: boolean,
): string[] {
  const written = outcome.objects.filter((o) => o.done > 0).map((o) => o.objectApiName);
  return [...new Set(stoppedPartWay ? [...written, ...acting] : written)];
}
