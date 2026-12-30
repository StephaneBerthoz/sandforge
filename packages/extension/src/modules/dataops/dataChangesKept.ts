/**
 * What a masking run or a subject erasure of DataOps keeps for the
 * checkpoints of the org it wrote to (`checkpoint/dataChangeMarks.ts`): the
 * `Object.Field` it wrote over, or the objects it erased from, by the org's
 * Organization Id. A preview and a rewind of a checkpoint taken before read
 * it, and set the masked fields aside, or refuse to bring the person back,
 * unless asked; the undo of a rewind made before, and the replay of a
 * checkpoint taken before, are refused. A masking keeps it before it writes
 * an object too; what a restore keeps of it is in `restoreKept.ts`.
 *
 * The org is named by the Organization Id the registry holds of it — the
 * command line's holds the one its connection answered with — and the one a
 * sandbox refresh gave it since. Nothing is asked of the org: a run stopped
 * at its daily requests makes no call more. What cannot be kept is said in
 * a warning: a rewind to a checkpoint taken before would not know of the
 * run.
 */

import { COPY_FLAG } from '../../core/common/calendarRows.js';
import { PERSON_CONTACT_FIELD } from '../../core/common/platformRecords.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { markDataChange, maskedLeftOf, type DataChange } from '../checkpoint/dataChangeMarks.js';
import type { OrgSession } from './RecordRemoval.js';
import { RowsDigest } from './rowsDigest.js';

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
  const erases = change.kind === 'erased' || change.kind === 'erasing';
  const named = erases
    ? change.objects
    : change.kind === 'masked' || change.kind === 'masking'
      ? change.fields
      : undefined;
  if (named?.length === 0) return;
  const unkept = (why: string): void =>
    log(
      `[WARN] ${what}: not kept beside the org's checkpoints (${why}): a rewind to one taken ` +
        (named
          ? `before it would not know it ${erases ? 'erased' : 'masked'} ` + named.join(', ')
          : change.kind === 'restoring'
            ? 'before a masking it brings values back of would not know them masked again'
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

/**
 * The fields the checkpoints of `org` still count as masked by the run or the
 * set `of`, none once it is lifted. Undefined when nothing is kept of it, or
 * when it could not be read: nothing is said of it then.
 */
export async function maskingLeftOf(
  org: DataChangeOrg,
  of: string,
  read: typeof maskedLeftOf = maskedLeftOf,
): Promise<string[] | undefined> {
  try {
    const kept = await Promise.all(organizationIdsOf(org).map((id) => read(id, of)));
    const known = kept.filter((fields) => fields !== undefined);
    return known.length > 0 ? [...new Set(known.flat())] : undefined;
  } catch {
    return undefined;
  }
}

/** What a masking reads beside the fields it writes: the Id, what tells a person account and its contact, and the flag of an event's copy. */
const READ_ALONE: ReadonlySet<string> = new Set([
  'Id',
  'IsPersonAccount',
  PERSON_CONTACT_FIELD,
  COPY_FLAG,
]);

/** The `Object.Field` a masking writes of an object, from what it reads of it. */
function fieldsOf(objectApiName: string, select: string): string[] {
  return select
    .split(',')
    .map((field) => field.trim())
    .filter((field) => field !== '' && !READ_ALONE.has(field))
    .map((field) => `${objectApiName}.${field}`);
}

/**
 * Of a masking run, the fields it wrote over, `Object.Field`: those of each
 * object it masked rows of, or sent rows that may be masked, their answer
 * lost, from the fields it read and wrote (`select`).
 */
export function maskedFieldsOfRun(
  objects: ReadonlyArray<
    Pick<MaskedObject, 'objectApiName' | 'masked' | 'unanswered' | 'mayBeMasked'>
  >,
  selectOf: ReadonlyMap<string, string>,
): string[] {
  return objects.flatMap((object) => {
    const select = selectOf.get(object.objectApiName);
    const wrote = object.masked + object.unanswered + (object.mayBeMasked ?? 0);
    if (wrote === 0 || select === undefined) return [];
    return fieldsOf(object.objectApiName, select);
  });
}

/** What a masking run did with an object, as it ends. */
export interface MaskedObject {
  objectApiName: string;
  masked: number;
  /** Rows sent whose answer never came back. */
  unanswered: number;
  /** Of the rows refused, those that may be masked all the same: their first answer was lost. */
  mayBeMasked?: number;
  /** Whether it read the object to its last row. */
  done: boolean;
  /** Rows it left because its snapshot holds no copy of them: it did not mask every record. */
  notInSnapshot?: number;
  /** Of a run that keeps no value, rows created while it went that it had read past. */
  createdDuring?: number;
  /** Set when it could not tell whether any row was created while it went. */
  createdUntold?: true;
  /** How many rows hold a value of theirs still, the rest of each masked. */
  values?: { keep: number };
}

/**
 * What a masking run keeps for the checkpoints of its org: a line before its
 * first write of each object, so that one killed on its way is known by it,
 * and one as it ends, which stands for them.
 */
export class MaskingKept {
  /** Per object, the fields the run reads and writes back masked. */
  private readonly selects = new Map<string, string>();
  /** Per object, the rows it read to mask them. */
  private readonly read = new Map<string, RowsDigest>();
  private readonly begun = new Set<string>();
  /** The objects it holds to a filter: it masks a part of their records. */
  private readonly filtered = new Set<string>();
  /** Whether it masks only records a snapshot holds a copy of. */
  private copied = false;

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

  /**
   * It masks only the records a snapshot holds: its own, or that of the run it
   * carries on. Put back whole, that snapshot leaves nothing of what it wrote.
   */
  heldToCopies(): void {
    this.copied = true;
  }

  /** The fields it reads of `objectApiName` and writes back masked, as its SELECT names them. */
  reads(objectApiName: string, select: string, filtered = false): void {
    this.selects.set(objectApiName, select);
    if (filtered) this.filtered.add(objectApiName);
  }

  /** Rows of `objectApiName` it read, to write back those that hold anything to mask. */
  rows(objectApiName: string, rows: ReadonlyArray<Record<string, unknown>>): void {
    const digest = this.read.get(objectApiName) ?? new RowsDigest();
    this.read.set(objectApiName, digest);
    for (const row of rows) digest.add(String(row.Id));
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

  /**
   * As it ends, however it ended: what it wrote over, or that it wrote over
   * nothing. A run of whole objects says the rows of each it read to its end:
   * its snapshot gives back what it masked when it holds the same ones. A
   * resume, which goes on from where a run stopped, read a part of them; once
   * it went through, it says so of the run or the set `set` it went on with.
   *
   * @param objects - Every object it addresses; none of a run that ended
   *   before it had counted them all.
   */
  async ended(objects: readonly MaskedObject[], set?: string): Promise<void> {
    if (this.begun.size > 0) await this.saidOfItself(objects, set);
    if (set !== undefined && objects.length > 0 && objects.every(({ done }) => done)) {
      await this.line({ kind: 'finished', of: set });
    }
  }

  private async saidOfItself(objects: readonly MaskedObject[], set?: string): Promise<void> {
    const fields = maskedFieldsOfRun(objects, this.selects);
    const rows = objects.flatMap(({ objectApiName, done }): Array<[string, string]> => {
      const read = this.read.get(objectApiName);
      return set === undefined && done && read ? [[objectApiName, read.toString()]] : [];
    });
    const whole = objects.flatMap((object) => {
      const { objectApiName, done } = object;
      // A record that keeps its values, or may be there and keep them, takes it out.
      const all =
        !object.notInSnapshot &&
        !object.createdDuring &&
        !object.createdUntold &&
        !object.values?.keep;
      return done && all && this.selects.has(objectApiName) && !this.filtered.has(objectApiName)
        ? [objectApiName]
        : [];
    });
    await this.line(
      fields.length > 0
        ? {
            kind: 'masked',
            fields,
            ...this.named(set),
            ...(rows.length > 0 ? { rows: Object.fromEntries(rows) } : {}),
            ...(whole.length > 0 ? { whole } : {}),
          }
        : { kind: 'unmasked', run: this.run },
    );
  }

  private named(set: string | undefined): { run: string; set?: string; copied?: true } {
    return {
      run: this.run,
      ...(set !== undefined ? { set } : {}),
      ...(this.copied ? { copied: true } : {}),
    };
  }

  private line(change: DataChange): Promise<void> {
    return keepDataChange(this.org(), change, this.log, `dataops:anonymize ${this.run}`, this.keep);
  }
}

/**
 * Of an erasure that ran, the objects it wrote to: those it overwrote or
 * deleted records of, and, of one stopped part way, every object it sent
 * records of, whose last call may have written without an answer. None of one
 * stopped before its first call.
 */
export function erasedObjectsOfRun(
  outcome: { objects: ReadonlyArray<{ objectApiName: string; done: number }> },
  sent: Iterable<string>,
  stoppedPartWay: boolean,
): string[] {
  const written = outcome.objects.filter((o) => o.done > 0).map((o) => o.objectApiName);
  return [...new Set(stoppedPartWay ? [...written, ...sent] : written)];
}

/** `session` with the objects it is sent records of, to overwrite or delete, added to `sent`. */
export function tellingWhatItSends<T extends Pick<OrgSession, 'update' | 'destroy'>>(
  session: T,
  sent: Set<string>,
): T {
  return {
    ...session,
    update: (objectApiName, records, condition) => {
      sent.add(objectApiName);
      return session.update(objectApiName, records, condition);
    },
    destroy: (objectApiName, ids) => {
      sent.add(objectApiName);
      return session.destroy(objectApiName, ids);
    },
  };
}
