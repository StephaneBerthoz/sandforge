/**
 * What others change in the org while a rewind writes to it, read in composites
 * before each write that signs records it does not write: see
 * `changedMeanwhile.ts`. What it finds is held with what was changed before the
 * first write ({@link ChangedBefore}): no pass acts on it, and the result says
 * it was changed as the rewind ran, by whom.
 */

import {
  blindedBy,
  firedOnRemovalStepsOf,
  type ForgeRemovalSteps,
  type ForgeTargetAutomation,
  type OrgCheckpoint,
  type RewindResidualReason,
} from '@sandforge/shared';
import { allKeepLastChange } from '../../core/common/readByStamp.js';
import { ChangesAhead } from '../../core/removal/changesAhead.js';
import {
  OthersMeanwhile,
  othersUnreadWords,
  type OthersChanges,
  type ReadsChanges,
} from '../forge/changedMeanwhile.js';
import type { SyncRestoreInput } from '../sync/SyncRunRestore.js';
import type { ChangedBefore } from './changedBeforeWriting.js';
import { compositeReader, type CompositeReader, type OrgRow } from './compositeQueries.js';
import type { KeptDescribes } from './keptDescribes.js';
import { readStreams } from './orgStreams.js';
import type { OrgClockWatch } from './rewindLedger.js';
import { classFileOf } from './rewindDiff.js';
import { rewindWriters, type RewindPlan, type RewindPlanObject } from './rewindPlan.js';
import { RecordKeySet } from './spooledRunRecords.js';
import { changedByThePlatform, ValuesAsRead } from './valuesAsRead.js';

/** Reads sent five a call, each to its end. */
export function changesInComposites(reader: CompositeReader): ReadsChanges {
  return async (reads) => {
    const rows: OrgRow[][] = reads.map(() => []);
    const outcomes = await readStreams(
      reader,
      reads.map(({ objectApiName, select, where }) => ({
        objectApiName,
        soql: `${select} WHERE ${where}`,
        scanAll: false,
      })),
      (place, page) => {
        for (const row of page) rows[place].push(row);
      },
    );
    return outcomes.map((outcome, place) =>
      outcome.read ? { rows: rows[place] } : { unread: outcome.reason },
    );
  };
}

/** What {@link othersOfARewind} reads the org with, as the rewind holds it. */
export interface RewindReading {
  org: Parameters<typeof compositeReader>[0];
  kept: Pick<KeptDescribes, 'describeOf'>;
  clock: Pick<OrgClockWatch, 'orgNow'>;
  /** What its result is told. */
  notes: string[];
  /** The objects it is limited to; every one of the checkpoint when absent. */
  picked: ReadonlySet<string> | undefined;
  checkpoint: Pick<OrgCheckpoint, 'objects' | 'takenBy'>;
  /** What its first pass does, and leaves to the next. */
  plan: Pick<RewindPlan, 'objects' | 'alongToDraft'>;
  /** The automation it read; absent when none was, and what runs is not known. */
  asked: AutomationRead | undefined;
  /** The user it writes as. */
  userId: string;
  /** What its own writes left on records, by key, on the org's clock. */
  stampOf: ReadonlyMap<string, number>;
  /** When it asked what changed before its first write, on the org's clock. */
  since: number;
}

/** What others change as a rewind writes, for each of its acts that asks. */
export interface OthersOfARewind {
  /** Told by the org, read before each of its writes and while it lasts. */
  read: OthersMeanwhile;
  /** Told by the values, in the moment a write of its own signed the record. */
  typed: TypedMeanwhile;
  /** What its deletes, of either pass, look up of what they have yet to take. */
  ahead: ChangesAhead;
}

/** How many records of an object a rewind writes itself, whatever goes or comes back with them. */
const recordsWritten = (object: RewindPlanObject): number =>
  object.deleted +
  object.nextPassDeleted +
  object.broughtBack +
  object.recreated +
  object.givenBackFirst +
  object.givenBackAfter +
  object.givenBackNextPass;

/**
 * What reads the changes of others for a rewind, before each of its writes:
 * without the rewind's stop, a write that goes being read before whole, or
 * its records may hold what someone typed.
 *
 * What ties the objects it may write to is described here, twenty-five a
 * request, but what the rewind's own read of the org described already.
 *
 * @param early - What was changed before its first write, which what is found joins.
 */
export async function othersOfARewind(
  reading: RewindReading,
  early: Pick<ChangedBefore, 'addMeanwhile' | 'couldNotRead' | 'foundAt' | 'unreadOf'>,
): Promise<OthersOfARewind> {
  const { asked, checkpoint, clock, kept, notes, org, picked, plan, since, stampOf, userId } =
    reading;
  const objects = checkpoint.objects
    .filter((object) => allKeepLastChange([object]))
    .map(({ objectApiName }) => objectApiName)
    .filter((name) => picked === undefined || picked.has(name));
  const written = [
    ...plan.objects.filter((object) => recordsWritten(object) > 0),
    ...plan.alongToDraft.objects,
  ].map(({ objectApiName }) => objectApiName);
  // One the org will not describe is taken for tied to every other.
  await Promise.allSettled(
    [...new Set([...objects, ...written])].map((name) => kept.describeOf(name)),
  );
  const ahead = new ChangesAhead();
  const read = new OthersMeanwhile({
    reads: changesInComposites(compositeReader(org)),
    describe: (objectApiName) => kept.describeOf(objectApiName),
    own: rewindWriters(checkpoint.takenBy, userId),
    // Of one whose changes could not be read, the records are left already, and that is said.
    objects: () => objects.filter((name) => !early.unreadOf(name)),
    ahead,
    since,
    known: (id, at) => early.foundAt(id, at) || at <= (stampOf.get(id.slice(0, 15)) ?? Number.NaN),
    now: () => clock.orgNow().getTime(),
    onChange: (id, change) => early.addMeanwhile(id, change),
    onUnread: (objectApiName, reason) => {
      early.couldNotRead(objectApiName, reason);
      notes.push(
        `What others changed in ${objectApiName} as the rewind wrote could not be read (${reason}): ` +
          'what it still had to give back or delete there is left as it is, and named. Rewind ' +
          'again to undo it.',
      );
    },
  });
  return { read, typed: new TypedMeanwhile(kept, early, asked), ahead };
}

/** What gives values back asks, of what others change as a rewind writes, of the plan in `planDir`. */
export function givingBackAmong(
  others: Pick<OthersOfARewind, 'read' | 'typed'> | undefined,
  planDir: string,
): Pick<SyncRestoreInput, 'others' | 'changedValues'> {
  return others ? { others: others.read, changedValues: others.typed.changedIn(planDir) } : {};
}

/**
 * `send`, which brings records of an object back from the recycle bin, what
 * others changed in what that signs read just before.
 */
export function bringingBack<A>(
  others: Pick<OthersOfARewind, 'read'> | undefined,
  objectApiName: string,
  send: () => Promise<A>,
): Promise<A> {
  return others ? others.read.around({ objectApiName, does: 'undelete' }, send) : send();
}

/**
 * How a record that still differs, last changed by the rewind's user, is
 * said: set by the org's automation, or left as it is when what others
 * changed in its object could not be read.
 */
export function signedByIt(
  others: OthersChanges | undefined,
  objectApiName: string,
  id: string,
): [reason: RewindResidualReason, id: string, extra: { message?: string }] {
  const unread = others?.unreadOf(objectApiName);
  return unread === undefined
    ? ['automation', id, {}]
    : ['kept', id, { message: othersUnreadWords(objectApiName, unread) }];
}

/** The automation a rewind read of the org, for the writes it is about to make. */
interface AutomationRead {
  automation: ForgeTargetAutomation;
  steps: ForgeRemovalSteps;
}

/**
 * What someone typed in a record in the very moment a write of the rewind
 * signed it, told by its values: the last read before that write came too
 * early to name them, and the org names the rewind's user since. See
 * `valuesAsRead.ts`.
 *
 * Where something of the org's automation may run as the rewind writes, such
 * a value may be its answer: the record is given its checkpoint values, as
 * the rest of what the rewind set off is, and the result says how many.
 */
export class TypedMeanwhile {
  /** The values of the object given back last, by the folder of the plan that gives them back. */
  private values: { file: string; read: Promise<ValuesAsRead> } | undefined;
  private readonly platform = new Map<string, Promise<ReadonlySet<string>>>();
  private readonly quiet: boolean;
  /** Per object, the records that may hold the automation's answer or someone's. */
  private readonly unsure = new Map<string, RecordKeySet>();

  /** @param asked - The automation read; absent when none was, and what runs is not known. */
  constructor(
    private readonly kept: Pick<KeptDescribes, 'describeOf'>,
    private readonly early: Pick<ChangedBefore, 'addMeanwhile'>,
    asked: AutomationRead | undefined,
  ) {
    this.quiet =
      asked !== undefined &&
      firedOnRemovalStepsOf(asked.automation, asked.steps).length === 0 &&
      !blindedBy(asked.automation.unread);
  }

  /** The fields of `fields` that no write to another record changes on its own. */
  private async typedIn(objectApiName: string, fields: readonly string[]): Promise<string[]> {
    let platform = this.platform.get(objectApiName);
    if (!platform) {
      platform = this.kept.describeOf(objectApiName).then(
        (described) => changedByThePlatform(objectApiName, described),
        () => new Set(),
      );
      this.platform.set(objectApiName, platform);
    }
    const ofThePlatform = await platform;
    return fields.filter((field) => !ofThePlatform.has(field.toLowerCase()));
  }

  /**
   * Of the records a plan gives back, those that hold another value than the
   * read it was made from found, held as changed as the rewind ran.
   *
   * @param planDir - The plan's folder: its class files.
   */
  changedIn(planDir: string): NonNullable<SyncRestoreInput['changedValues']> {
    return async (objectApiName, records) => {
      const file = classFileOf(planDir, objectApiName, 'giveBack');
      if (this.values?.file !== file) this.values = { file, read: ValuesAsRead.read(file) };
      const values = await this.values.read;
      const typed = new Set<string>();
      for (const { id, now, fields } of records) {
        if (!values.changed(id, await this.typedIn(objectApiName, fields), now)) continue;
        if (this.quiet) {
          typed.add(id);
          this.early.addMeanwhile(id, { at: Date.parse(String(now.LastModifiedDate)) });
        } else {
          let unsure = this.unsure.get(objectApiName);
          if (!unsure) this.unsure.set(objectApiName, (unsure = new RecordKeySet()));
          unsure.add(id);
        }
      }
      return typed;
    };
  }

  /**
   * Whether a record that held its checkpoint values as the rewind began, and
   * that no pass wrote, was changed by someone: the rewind's user signed it,
   * and `fields`, which differ now, are not all the platform's doing.
   */
  readonly since = async (objectApiName: string, id: string, fields: unknown): Promise<boolean> => {
    if (!this.quiet || !Array.isArray(fields)) return false;
    const names = fields.filter((field): field is string => typeof field === 'string');
    if ((await this.typedIn(objectApiName, names)).length === 0) return false;
    this.early.addMeanwhile(id, { at: Date.now() });
    return true;
  };

  /** What the result is told of the records it may have written someone's value over in. */
  notes(): string[] {
    return [...this.unsure].map(
      ([objectApiName, { size }]) =>
        `${size} ${objectApiName} record(s) no longer held what the rewind had read in them once ` +
        'it had brought back or deleted records under them: the org’s automation changed them, or ' +
        'someone in that moment, and the org names the rewind’s user for both. They were given ' +
        'their checkpoint values; undoing the rewind gives them back what they held.',
    );
  }
}
