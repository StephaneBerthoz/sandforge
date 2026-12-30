/**
 * What becomes, in a copy of records from another org, of a lookup whose
 * record the copy has no counterpart of in the target.
 *
 * Sent with the id the source gave it, the record was refused for rights on a
 * record the target never had — or, in a sandbox made from the source, which
 * holds the source's own ids, went in under the target's record, and nothing
 * said so. An account a duplicate rule refused sent its contacts there.
 *
 * A record of the copy that did not go in is never named by its id in the
 * source. What belongs to it is held back with it, as Forge, Sync, Autopilot
 * and a Frozen load hold it; a lookup the record may go without is written
 * empty, and counted. A record outside the copy is asked of the target, as
 * Forge's runs of whole tables ask (`idsTheTargetLacks`): held under the same
 * id, the lookup goes as read and is counted as such; not held, it is settled
 * as the first; not told, it goes as read, for the target to answer. Not of an
 * email: the target takes one with the task of another org, which nobody can
 * then delete, so only a task it says it holds goes (`leftOutUnlessHeld`).
 */

import {
  isRequiredLookup,
  type CloneLookupEmpty,
  type CloneObjectResult,
  type CloneUnwrittenParent,
} from '@sandforge/shared';
import { EMAIL_RELATION, TIED_TO } from '../../core/common/emailRelations.js';
import { objectsNamedBy } from '../../core/common/keyPrefixes.js';
import { leftOutUnlessHeld } from '../../core/common/lookupsTaken.js';
import { EMAIL_MESSAGE, type SoqlQuery } from '../../core/common/platformRecords.js';
import { isNeverCopiedWhenPicked } from '../forge/excludedObjects.js';
import { idsTheTargetLacks } from '../forge/stages/TargetHolds.js';

/** An object's describe in the target, as much as this module reads of it. */
export interface ParentDescribe {
  readonly fields: ReadonlyArray<{
    readonly name: string;
    readonly type: string;
    readonly referenceTo?: readonly string[];
    readonly nillable?: boolean;
  }>;
  readonly childRelationships?: ReadonlyArray<{
    readonly childSObject: string;
    readonly field: string;
    readonly cascadeDelete?: boolean;
  }>;
}

/** What the copy knows and can ask of its two orgs. */
export interface CloneParentsAsked {
  /** The target's describe of each object of the copy. */
  readonly describes: ReadonlyMap<string, ParentDescribe>;
  /** The target's id of a source record the copy wrote or linked. */
  readonly writtenAs: (sourceId: string) => string | undefined;
  /** Per id, whether the target holds a record of it: shared with the users the copy asks about. */
  readonly holds: Map<string, boolean>;
  /** A read of the target, the tasks and events it archived included. */
  readonly query: SoqlQuery;
  /** The target's describe of an object outside the copy. */
  readonly describeTarget: (objectApiName: string) => Promise<ParentDescribe>;
  /** The source's objects, for the one an id of a lookup at several is of. */
  readonly sourceObjects: () => Promise<
    ReadonlyArray<{ readonly name: string; readonly keyPrefix?: string | null }>
  >;
}

/** A record not sent, and the one it belongs to when that is why. */
export interface CloneRowHeld {
  readonly message: string;
  readonly parent?: CloneUnwrittenParent;
}

/** The rows of one object about to be sent. */
export interface CloneRowsToSettle {
  readonly objectApiName: string;
  /** The records as read, index-aligned with `rows`. */
  readonly read: readonly Readonly<Record<string, unknown>>[];
  /** The rows as they would go: the lookups written empty are taken out of them. */
  readonly rows: readonly Record<string, unknown>[];
  /** Set for rows the target holds already, given fields: none is held back. */
  readonly linked?: true;
}

type Why = CloneUnwrittenParent['why'];

/**
 * The objects of a copy with a lookup at an object it does not hold, users and
 * queues aside: what their records name there is asked of the target as they go.
 *
 * @param describes - Each object's describe, with the lookups both orgs have.
 */
export function objectsNamingOthers(
  objectApiNames: readonly string[],
  describes: ReadonlyMap<string, ParentDescribe>,
): string[] {
  const copied = new Set(objectApiNames);
  return objectApiNames.filter((name) =>
    (describes.get(name)?.fields ?? []).some(
      ({ type, name: field, referenceTo = [] }) =>
        type === 'reference' &&
        field !== 'RecordTypeId' &&
        referenceTo.some((object) => !copied.has(object) && !isNeverCopiedWhenPicked(object)),
    ),
  );
}

/** A lookup of a row at a record the copy has no counterpart of. */
interface Lost {
  readonly field: string;
  readonly objectApiName: string;
  readonly sourceId: string;
  readonly why: Why;
}

/** The two lookups that say what an activity is about: with one of them left, it still says it. */
const ACTIVITY_LOOKUPS: readonly string[] = ['WhatId', 'WhoId'];
const ACTIVITIES: ReadonlySet<string> = new Set(['Task', 'Event']);

/** Follows the records a copy reads, and settles the lookups at those that did not go in. */
export class CloneParents {
  /** Every record read, by its source id: its object, and why it did not go when the target is not why. */
  private readonly records = new Map<string, Readonly<{ objectApiName: string; why?: Why }>>();
  /** The objects of the copy whose records could not be read. */
  private readonly unread = new Set<string>();
  /** What each row settled went without, or carried as read, by its source id. */
  private readonly settled = new Map<string, { empty: Lost[]; sameId: string[] }>();
  private readonly empty = new Map<string, Map<string, CloneLookupEmpty>>();
  private readonly sameId = new Map<string, Map<string, number>>();
  /** The objects the target refused a read of: not asked again. */
  private readonly refused = new Set<string>();
  private readonly deletedWith = new Map<string, Promise<ReadonlySet<string>>>();
  private objectsByPrefix: Promise<ReadonlyMap<string, string>> | undefined;

  constructor(private readonly asked: CloneParentsAsked) {}

  /** Note the records read of an object, those the copy will not send among them. */
  read(objectApiName: string, rows: readonly Readonly<Record<string, unknown>>[]): void {
    const ofObject = { objectApiName };
    for (const { Id: id } of rows) {
      if (typeof id === 'string') this.records.set(id, ofObject);
    }
  }

  /** Note an object whose records could not be read. */
  couldNotRead(objectApiName: string): void {
    this.unread.add(objectApiName);
  }

  /** Note records read that the target was not asked to take, or not yet. */
  notSent(
    rows: readonly Readonly<Record<string, unknown>>[],
    why: 'leftToThePlatform' | 'waiting',
  ): void {
    for (const { Id: id } of rows) {
      const known = typeof id === 'string' ? this.records.get(id) : undefined;
      if (known) this.records.set(String(id), { objectApiName: known.objectApiName, why });
    }
  }

  /** Whether an id names a record the copy read and has not written. */
  unwritten(id: unknown): boolean {
    return typeof id === 'string' && this.records.has(id) && this.asked.writtenAs(id) === undefined;
  }

  /**
   * Settle the lookups of rows about to go at records the copy has no
   * counterpart of: take out of each row those it may go without, and say
   * which rows are not to be sent, by their source id.
   */
  async settle(input: CloneRowsToSettle): Promise<Map<string, CloneRowHeld>> {
    const { objectApiName, rows, read } = input;
    const lookups = (this.asked.describes.get(objectApiName)?.fields ?? []).filter(
      ({ name, type, referenceTo }) =>
        type === 'reference' && name !== 'RecordTypeId' && (referenceTo ?? []).length > 0,
    );
    /** Per row, its lookups at a record not written, then those at one outside the copy. */
    const lost = rows.map((): Lost[] => []);
    const outside: Array<{ at: number; field: string; id: string; object: string }> = [];
    /** Per row, the lookups that go as read. */
    const kept = rows.map((): string[] => []);
    for (const [at, row] of rows.entries()) {
      for (const { name, referenceTo = [] } of lookups) {
        const id = row[name];
        // Another value than the one read is the target's own already.
        if (typeof id !== 'string' || id === '' || id !== read[at]?.[name]) continue;
        if (this.asked.writtenAs(id) !== undefined) continue;
        const known = this.records.get(id);
        if (known) {
          const { objectApiName: of, why = 'refused' } = known;
          lost[at].push({ field: name, objectApiName: of, sourceId: id, why });
          continue;
        }
        // A user or a queue is the platform's to fill: `withoutUsersTheTargetLacks`.
        if (referenceTo.every((object) => isNeverCopiedWhenPicked(object))) continue;
        // Asked of the target already, and tied to a record it holds.
        if (objectApiName === EMAIL_RELATION && name === TIED_TO) {
          kept[at].push(name);
          continue;
        }
        const object = await this.objectOf(id, referenceTo);
        if (object === undefined || !referenceTo.includes(object)) {
          if (leftOutUnlessHeld(objectApiName, name)) {
            lost[at].push({
              field: name,
              objectApiName: object ?? referenceTo[0],
              sourceId: id,
              why: 'outside',
            });
          } else kept[at].push(name);
        } else if (this.unread.has(object)) {
          lost[at].push({ field: name, objectApiName: object, sourceId: id, why: 'unread' });
        } else outside.push({ at, field: name, id, object });
      }
    }
    const heldOnly = ({ field }: { field: string }): boolean =>
      leftOutUnlessHeld(objectApiName, field);
    const lacking = new Set([
      ...(await this.lackingOf(outside.filter((lookup) => !heldOnly(lookup)))),
      ...(await this.lackingOf(outside.filter(heldOnly), objectApiName)),
    ]);
    for (const { at, field, id, object } of outside) {
      if (lacking.has(id)) {
        lost[at].push({ field, objectApiName: object, sourceId: id, why: 'outside' });
      } else kept[at].push(field);
    }

    const held = new Map<string, CloneRowHeld>();
    for (const [at, row] of rows.entries()) {
      const id = String(read[at]?.['Id']);
      if (lost[at].length === 0 && kept[at].length === 0) continue;
      const parent = input.linked ? undefined : await this.belongsTo(objectApiName, row, lost[at]);
      if (parent) {
        held.set(id, { message: heldMessage(parent), parent: { ...parent } });
        continue;
      }
      for (const { field } of lost[at]) delete row[field];
      this.settled.set(id, { empty: lost[at], sameId: kept[at] });
    }
    return held;
  }

  /** Count a record that went in: what it went without, and what it names under the source's id. */
  wrote(objectApiName: string, sourceId: string): void {
    const settled = this.settled.get(sourceId);
    if (!settled) return;
    this.settled.delete(sourceId);
    for (const { field, why } of settled.empty) {
      const of = this.empty.get(objectApiName) ?? new Map<string, CloneLookupEmpty>();
      this.empty.set(objectApiName, of);
      const reason = why === 'outside' ? 'notInTarget' : 'notWritten';
      const key = `${field} ${reason}`;
      of.set(key, { field, records: (of.get(key)?.records ?? 0) + 1, why: reason });
    }
    for (const field of settled.sameId) {
      const of = this.sameId.get(objectApiName) ?? new Map<string, number>();
      this.sameId.set(objectApiName, of);
      of.set(field, (of.get(field) ?? 0) + 1);
    }
  }

  /** What the records of an object that went in are without, for its result. */
  saidOf(
    objectApiName: string,
  ): Pick<CloneObjectResult, 'lookupsLeftEmpty' | 'lookupsUnderSameId'> {
    const empty = this.empty.get(objectApiName);
    const sameId = this.sameId.get(objectApiName);
    return {
      ...(empty ? { lookupsLeftEmpty: [...empty.values()] } : {}),
      ...(sameId
        ? { lookupsUnderSameId: [...sameId].map(([field, records]) => ({ field, records })) }
        : {}),
    };
  }

  /**
   * Of the ids named outside the copy, those the target holds no record of.
   *
   * @param unlessSaidHeld - The object the rows are of, when the lookups go
   *   only once the target said it holds what they name: an id it did not
   *   answer of is then among them.
   */
  private async lackingOf(
    outside: ReadonlyArray<{ readonly id: string; readonly object: string }>,
    unlessSaidHeld?: string,
  ): Promise<ReadonlySet<string>> {
    if (outside.length === 0) return new Set();
    return idsTheTargetLacks({
      ...(unlessSaidHeld === undefined ? {} : { objectApiName: unlessSaidHeld }),
      lookups: [...new Set(outside.map(({ object }) => object))].map((object) => ({
        name: object,
        referenceTo: [object],
      })),
      rows: outside.map(({ id, object }) => ({ [object]: id })),
      outsideTheRun: () => true,
      known: this.asked.holds,
      refused: this.refused,
      query: this.asked.query,
    });
  }

  /**
   * Of the objects a lookup names, the one an id is of, by its first
   * characters: the source is asked which begin so where they are not those of
   * a standard object, and none is told when it would not say.
   */
  private async objectOf(id: string, referenceTo: readonly string[]): Promise<string | undefined> {
    const named = objectsNamedBy(id, referenceTo);
    if (named.length < 2) return named[0];
    this.objectsByPrefix ??= this.asked.sourceObjects().then(
      (objects) =>
        new Map(objects.flatMap(({ name, keyPrefix }) => (keyPrefix ? [[keyPrefix, name]] : []))),
      () => new Map<string, string>(),
    );
    return (await this.objectsByPrefix).get(id.slice(0, 3));
  }

  /**
   * The record a row belongs to among those it lost, without which it is not
   * sent: one a lookup it may not leave empty names; its account; one the
   * target deletes it with. An activity belongs to what it is about and to
   * whom: it goes while it still names one of the two.
   */
  private async belongsTo(
    objectApiName: string,
    row: Readonly<Record<string, unknown>>,
    lost: readonly Lost[],
  ): Promise<Lost | undefined> {
    const fields = this.asked.describes.get(objectApiName)?.fields ?? [];
    const gone = new Set(lost.map(({ field }) => field));
    const adrift =
      ACTIVITIES.has(objectApiName) &&
      ACTIVITY_LOOKUPS.every((field) => gone.has(field) || !row[field]);
    for (const parent of lost) {
      const { field } = parent;
      const nillable = fields.find(({ name }) => name === field)?.nillable;
      if (isRequiredLookup(objectApiName, field, nillable)) return parent;
      if (ACTIVITIES.has(objectApiName) && ACTIVITY_LOOKUPS.includes(field)) {
        if (adrift) return parent;
        continue;
      }
      // The platform gives an email a task of its own when it names none.
      if (objectApiName === EMAIL_MESSAGE && field === 'ActivityId') continue;
      if (field === 'AccountId') return parent;
      const children = await this.childrenDeletedWith(parent.objectApiName);
      if (children.has(`${objectApiName}.${field}`)) return parent;
    }
    return undefined;
  }

  /** The lookups, each `Child.Field`, whose record the target deletes with one of the object. */
  private childrenDeletedWith(objectApiName: string): Promise<ReadonlySet<string>> {
    let children = this.deletedWith.get(objectApiName);
    if (!children) {
      const inCopy = this.asked.describes.get(objectApiName);
      children = (inCopy ? Promise.resolve(inCopy) : this.asked.describeTarget(objectApiName)).then(
        ({ childRelationships = [] }) =>
          new Set(
            childRelationships
              .filter(({ cascadeDelete }) => cascadeDelete === true)
              .map(({ childSObject, field }) => `${childSObject}.${field}`),
          ),
        // Not told, the lookup is one the record may go without.
        () => new Set<string>(),
      );
      this.deletedWith.set(objectApiName, children);
    }
    return children;
  }
}

/** Why the record a row belongs to did not go in, as the row's error says it. */
const NOT_WRITTEN: Readonly<Record<Exclude<Why, 'refused' | 'outside'>, (of: string) => string>> = {
  leftToThePlatform: () => 'the platform writes it itself, or what it depends on',
  waiting: () => 'it goes in after the tasks',
  unread: (of) => `this copy could not read ${of}`,
};

/** The error of a row held back: the page words it from `CloneUnwrittenParent`. */
function heldMessage({ field, objectApiName: of, why }: Lost): string {
  const named = `the ${of} record its ${field} names`;
  const without = `without it this record would stand without its ${of}. [${field}]`;
  if (why === 'refused') {
    return `PARENT_REFUSED: ${named} was refused in this run, and written ${without}`;
  }
  if (why === 'outside') {
    return (
      `PARENT_OUTSIDE_RUN: ${named} is not one this copy reads, and the target shows none ` +
      `under its Id: written ${without}`
    );
  }
  return `PARENT_NOT_WRITTEN: ${named} was not written: ${NOT_WRITTEN[why](of)}, and written ${without}`;
}
