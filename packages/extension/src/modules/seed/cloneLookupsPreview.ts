/**
 * What the preview of a copy from another org says of the lookups at a record
 * the target will not hold: the rule of the run (`cloneParents.ts`), on the
 * lookups of the records themselves, before any is written.
 *
 * The case of a contact the copy leaves out went to a preview that counted it
 * among the records to create, and the target refused it. The run writes it
 * without that contact, or, of a record that belongs to the one missing, does
 * not send it: the preview says which, and how many, for the choice to be made
 * while it can be.
 *
 * The objects are settled in the order the run writes them, by their ids and
 * their lookups alone. A record held back takes with it those that belong to
 * it, as in the run. What the target will refuse for another reason, no
 * preview knows: the records under it are counted among those that go.
 */

import type { ClonePreviewResult } from '@sandforge/shared';
import { EMAIL_RELATION, TIED_TO, untiedRelations } from '../../core/common/emailRelations.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { isNeverCopiedWhenPicked } from '../forge/excludedObjects.js';
import { idsTheTargetLacks } from '../forge/stages/TargetHolds.js';
import { fieldsACloneReads, type CloneField } from './cloneFields.js';
import {
  CloneParents,
  type CloneParentsAsked,
  type CloneRowHeld,
  type ParentDescribe,
} from './cloneParents.js';

type Row = Record<string, unknown>;
type PreviewedObject = ClonePreviewResult['objects'][number];

/** The relations of emails the clone will leave to the platform, for whom they name. */
export interface CloneRelationsNotSent {
  readonly rows: number;
  /** Of them, those of a contact, a lead or a user neither the clone nor the target holds. */
  readonly untied: number;
}

/** What the preview says of an object's lookups: nothing of one whose records all go with theirs. */
export type CloneObjectLookups = Pick<
  PreviewedObject,
  'lookupsNotCarried' | 'heldForLookups' | 'lookupsUnread'
> & { readonly relationsNotSent?: CloneRelationsNotSent };

/** An object as an org describes it. */
interface Described extends ParentDescribe {
  readonly fields: ReadonlyArray<CloneField & ParentDescribe['fields'][number]>;
}

/** What {@link lookupsPreviewed} reads. */
export interface CloneLookupsPreviewInput {
  /** The objects counted, in the order the clone writes them. */
  readonly objects: ReadonlyArray<Pick<PreviewedObject, 'objectApiName'>>;
  readonly describes: {
    readonly source: ReadonlyMap<string, Described>;
    readonly target: ReadonlyMap<string, Described>;
  };
  /** Reads some columns of the records of an object the clone would send. */
  readonly rowsOf: (objectApiName: string, columns: string[]) => Promise<Row[]>;
  /** Whether a record of an object is held back for its record type; absent, none is. */
  readonly typeHeldBack: (objectApiName: string) => ((recordTypeId: string) => boolean) | undefined;
  /** The records as the clone sends them, without what the platform or its second pass fills in. */
  readonly asSent: (objectApiName: string, rows: readonly Row[]) => Promise<Row[]>;
  /** How the target is asked whether it holds a record, and the source of which object an id is. */
  readonly ask: Pick<CloneParentsAsked, 'holds' | 'query' | 'describeTarget' | 'sourceObjects'>;
  /** Told what could not be read, which the preview says too. */
  readonly log: (line: string) => void;
}

/** The records held back, counted per lookup and reason. */
function counted(held: Iterable<CloneRowHeld>): NonNullable<CloneObjectLookups['heldForLookups']> {
  const byLookup = new Map<string, NonNullable<CloneObjectLookups['heldForLookups']>[number]>();
  for (const { parent } of held) {
    if (!parent) continue;
    const { field, objectApiName: of } = parent;
    const why = parent.why === 'outside' ? 'outside' : 'notWritten';
    const key = `${why} ${field} ${of}`;
    byLookup.set(key, { field, of, why, records: (byLookup.get(key)?.records ?? 0) + 1 });
  }
  return [...byLookup.values()];
}

/**
 * Per object, the lookups the clone will write its records without, and the
 * records it will not send for want of the one they belong to; of the
 * relations of emails, those of whom neither the clone nor the target holds,
 * which it leaves to the platform rather than send without them. A read the
 * source refuses leaves the preview standing and is said on the object: the
 * run asks all the same.
 */
export async function lookupsPreviewed(
  input: CloneLookupsPreviewInput,
): Promise<Map<string, CloneObjectLookups>> {
  const { objects, describes, ask } = input;
  const said = new Map<string, CloneObjectLookups>();
  const copied = new Set(objects.map(({ objectApiName }) => objectApiName));

  const lookupsOf = (objectApiName: string): Described['fields'] => {
    const source = describes.source.get(objectApiName);
    const target = describes.target.get(objectApiName);
    if (!source || !target) return [];
    const columns = new Set(fieldsACloneReads(source.fields, target.fields));
    return target.fields.filter(
      ({ name, type, createable, referenceTo = [] }) =>
        type === 'reference' &&
        createable !== false &&
        name !== 'RecordTypeId' &&
        referenceTo.length > 0 &&
        columns.has(name),
    );
  };
  const named = new Set(
    objects.flatMap(({ objectApiName }) =>
      lookupsOf(objectApiName).flatMap(({ referenceTo = [] }) => referenceTo),
    ),
  );

  /** The records of each object read, all before any is settled: an email names a task written after it. */
  const rowsOf = new Map<string, Row[]>();
  for (const { objectApiName } of objects) {
    const lookups = lookupsOf(objectApiName);
    if (lookups.length === 0 && !named.has(objectApiName)) continue;
    const typed = input.typeHeldBack(objectApiName) ? ['RecordTypeId'] : [];
    try {
      rowsOf.set(
        objectApiName,
        await input.rowsOf(objectApiName, ['Id', ...lookups.map(({ name }) => name), ...typed]),
      );
    } catch (err: unknown) {
      const lookupsUnread = extractErrorMessage(err);
      input.log(`${objectApiName}: its lookups could not be read: ${lookupsUnread}`);
      if (lookups.length > 0) said.set(objectApiName, { lookupsUnread });
    }
  }
  /** The lookups of an object but those that may name one of an object not read: whether it goes is not known. */
  const judged = (objectApiName: string): Described['fields'] =>
    lookupsOf(objectApiName).filter(({ referenceTo = [] }) =>
      referenceTo.every((of) => rowsOf.has(of) || !copied.has(of)),
    );

  const read = new Set<string>();
  /** The records that will not go: of a record type held back, or for a lookup. */
  const stays = new Set<string>();
  const parents = new CloneParents({
    ...ask,
    describes: new Map(
      [...rowsOf.keys()].map((name) => [
        name,
        { ...describes.target.get(name), fields: judged(name) },
      ]),
    ),
    writtenAs: (id) => (read.has(id) && !stays.has(id) ? id : undefined),
  });
  for (const [objectApiName, rows] of rowsOf) {
    parents.read(objectApiName, rows);
    const heldType = input.typeHeldBack(objectApiName);
    for (const { Id: id, RecordTypeId: type } of rows) {
      read.add(String(id));
      if (typeof type === 'string' && heldType?.(type)) stays.add(String(id));
    }
  }

  /** The relations of emails the run leaves to the platform, by its own rule: each then stays. */
  const leaveUntied = async (rows: readonly Row[]): Promise<CloneRelationsNotSent | undefined> => {
    const ties = ({ name }: { name: string }): boolean => name === TIED_TO;
    const carried = lookupsOf(EMAIL_RELATION).some(ties);
    if (carried && !judged(EMAIL_RELATION).some(ties)) return undefined;
    const untied = await untiedRelations(
      rows.map(({ [TIED_TO]: named }) => {
        const inTheClone = typeof named === 'string' && read.has(named);
        const goes = inTheClone && !stays.has(named);
        // One the clone read and will not write is never taken for the target's own of its id.
        return { sent: goes ? { [TIED_TO]: 'written' } : {}, read: inTheClone ? undefined : named };
      }),
      ask.query,
      carried,
    );
    for (const at of untied.keys()) stays.add(String(rows[at]['Id']));
    const unnamed = [...untied.values()].filter(({ untied: missing }) => missing !== undefined);
    return untied.size > 0 ? { rows: untied.size, untied: unnamed.length } : undefined;
  };

  for (const [objectApiName, all] of rowsOf) {
    const goesIn = ({ Id: id }: Row): boolean => !stays.has(String(id));
    const relationsNotSent =
      objectApiName === EMAIL_RELATION ? await leaveUntied(all.filter(goesIn)) : undefined;
    if (relationsNotSent) said.set(objectApiName, { relationsNotSent });
    const lookups = judged(objectApiName);
    if (lookups.length === 0) continue;
    const rows = all.filter(goesIn);
    const sent = await input.asSent(objectApiName, rows);
    const held = await parents.settle({ objectApiName, read: rows, rows: sent });
    for (const id of held.keys()) stays.add(id);
    const goes = rows.flatMap(({ Id: id }, at) => (held.has(String(id)) ? [] : [{ id, at }]));
    for (const { id } of goes) parents.wrote(objectApiName, String(id));
    const without = new Map<string, number>();
    for (const { field, records } of parents.saidOf(objectApiName).lookupsLeftEmpty ?? []) {
      without.set(field, (without.get(field) ?? 0) + records);
    }
    // And the users and queues, which the platform fills.
    const users = await idsTheTargetLacks({
      lookups,
      rows: goes.map(({ at }) => sent[at]),
      known: ask.holds,
      query: ask.query,
      neverCopied: isNeverCopiedWhenPicked,
    });
    for (const { at } of goes) {
      for (const { name } of lookups) {
        if (users.has(String(sent[at][name]))) without.set(name, (without.get(name) ?? 0) + 1);
      }
    }
    if (without.size === 0 && held.size === 0) continue;
    said.set(objectApiName, {
      ...said.get(objectApiName),
      ...(without.size > 0
        ? { lookupsNotCarried: [...without].map(([field, records]) => ({ field, records })) }
        : {}),
      ...(held.size > 0 ? { heldForLookups: counted(held.values()) } : {}),
    });
  }
  return said;
}
