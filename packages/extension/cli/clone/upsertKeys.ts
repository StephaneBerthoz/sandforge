/**
 * The external ids `--upsert` may match the target's records by, as a clone
 * names them before it writes: each object's, the key taken as read as well
 * as one the run writes neutralized. Only those that hold an email address or
 * a phone number were named: a run that upserted by another key said nothing
 * of it, in its lines or its journal, and its records were read as created
 * or updated with no word of what matched them.
 *
 * In a module of its own so that the clone only calls it.
 */
import type { ForgeContactPointKind } from '@sandforge/shared';
import { contactPointOf } from '../../src/core/precheck/PIIDetector.js';
import { extractErrorMessage } from '../../src/core/common/extractErrorMessage.js';
import { upsertKeyNames } from '../../src/modules/forge/uniquePersonalFields.js';
import { asksWhatIsHeld } from '../../src/modules/forge/stages/UpsertedOver.js';
import { mappedUnder, writtenUnder } from '../../src/modules/forge/stages/mappedNames.js';

/** A field as the source describes it, what the keys are read from. */
export interface UpsertKeyField {
  name: string;
  type: string;
  externalId?: boolean;
  createable?: boolean;
  updateable?: boolean;
}

/** An external id `--upsert` may match the target's records by. */
export interface UpsertKey {
  objectApiName: string;
  field: string;
  /** The contact point it holds, which the run writes neutralized unless `--keep-contact-points`. */
  kind?: ForgeContactPointKind;
  /** The source fields `--map` writes under its name: the key holds their values. */
  mappedFrom?: string[];
  /** Set when the target holds the field, but does not describe it as an External ID. */
  notExternalIdInTarget?: true;
}

/** A key that holds an email address or a phone number: what `neutralizedUpsertKeys` gives a CI job. */
export interface NeutralizedUpsertKey {
  objectApiName: string;
  field: string;
  kind: ForgeContactPointKind;
}

/**
 * Why an external id of the source is no key the run matches by: the run
 * leaves it out of the records it writes (`--exclude`, or the file of its
 * choices), writes it under another name (`--map`), or the target holds no
 * field of that name the run may set. The writer sets each of them aside
 * (`BatchWriter.pickUpsertField`, `ForgeExecutor.keysOfTheTable`), and
 * inserts what it would have matched by it.
 */
export type SetAsideWhy = { excluded: true } | { renamedTo: string } | { notInTarget: true };

/** The keys of the objects a run writes, those set aside, and the objects whose fields could not be read. */
export interface UpsertKeys {
  /** The objects whose keys were read, those with none too. */
  objects: string[];
  keys: UpsertKey[];
  /** An external id the run does not match by, with why. */
  setAside: Array<{ objectApiName: string; field: string; why: SetAsideWhy }>;
  /** An object whose fields the source would not say, with why: its keys are not known, not none. */
  unread: Array<{ objectApiName: string; reason: string }>;
  /**
   * An object of keys whose fields the target would not say, with why: its
   * keys named as the source describes them, as the writer then takes them.
   */
  targetUnread: Array<{ objectApiName: string; reason: string }>;
}

/** What the keys of a run are read from, and what of the records it changes. */
export interface UpsertKeysRun {
  /** An object's fields, as the source describes them. */
  sourceFields: (objectApiName: string) => Promise<readonly UpsertKeyField[]>;
  /** An object's fields, as the target describes them: read for an object with a key alone. */
  targetFields: (objectApiName: string) => Promise<readonly UpsertKeyField[]>;
  /** Per object, the fields the run leaves out (`fieldExclusions`). */
  excluded: Readonly<Record<string, readonly string[]>>;
  /** Per object, source to target field names (`fieldMappings`). */
  renamed: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** The fields of one object as an org described them, or why it would not. */
type ObjectFields =
  | { objectApiName: string; fields: readonly UpsertKeyField[] }
  | { objectApiName: string; reason: string };

/** The fields of `objectApiName` as `fieldsOf` reads them, or why it would not. */
async function fieldsRead(
  objectApiName: string,
  fieldsOf: (objectApiName: string) => Promise<readonly UpsertKeyField[]>,
): Promise<ObjectFields> {
  try {
    return { objectApiName, fields: await fieldsOf(objectApiName) };
  } catch (err: unknown) {
    return { objectApiName, reason: extractErrorMessage(err) };
  }
}

/**
 * The external ids `--upsert` may match the target's records by: of each
 * object the run writes, in its order, the createable external ids the source
 * describes, the fields the writer picks its key among, in the order it tries
 * them (`upsertKeyNames`); those that hold an email address or a phone number
 * with their kind. One the run leaves out, writes under another name, or that
 * the target holds no field of the run may set is set aside, with why: it was
 * said a key the run matched by, and the writer inserted what it would have
 * matched. The target's fields are read for an object that has a key; read
 * in vain, the keys are named as the source describes them, as the writer,
 * which then writes by the source's describe, takes them.
 */
export async function upsertKeysOf(
  objects: readonly string[],
  run: UpsertKeysRun,
): Promise<UpsertKeys> {
  const read = await Promise.all(
    objects.map((objectApiName) => fieldsRead(objectApiName, run.sourceFields)),
  );
  const result: UpsertKeys = {
    objects: [...objects],
    keys: [],
    setAside: [],
    unread: [],
    targetUnread: [],
  };
  for (const each of read) {
    if ('reason' in each) {
      result.unread.push({ objectApiName: each.objectApiName, reason: each.reason });
      continue;
    }
    const object = each.objectApiName;
    const candidates = each.fields.filter(
      (field) => field.externalId === true && field.createable !== false,
    );
    const named = upsertKeyNames(candidates).flatMap(
      (name) => candidates.find((field) => field.name === name) ?? [],
    );
    if (named.length === 0) continue;
    // The writer picks its key among the names the rows go under: a name
    // `--map` writes another field under is one, its own values left out or
    // written elsewhere. Of two keys swapped, the line said every record
    // inserted, and the run matched by one and wrote over what it held.
    const renamed = run.renamed[object] ?? {};
    const choices = { excluded: new Set(run.excluded[object] ?? []), renamed };
    const mapped = mappedUnder(new Set(each.fields.map((field) => field.name)), choices);
    const target = await fieldsRead(object, run.targetFields);
    if ('reason' in target)
      result.targetUnread.push({ objectApiName: object, reason: target.reason });
    const inTarget =
      'reason' in target ? undefined : new Map(target.fields.map((field) => [field.name, field]));
    const keys: UpsertKey[] = [];
    const goesWithout: UpsertKeyField[] = [];
    for (const field of named) {
      if (writtenUnder(field.name, mapped, choices).length === 0) {
        goesWithout.push(field);
        continue;
      }
      const held = inTarget?.get(field.name);
      if (inTarget !== undefined && held?.createable !== true) {
        result.setAside.push({
          objectApiName: object,
          field: field.name,
          why: { notInTarget: true },
        });
        continue;
      }
      const kind = contactPointOf(field.name, String(field.type).toLowerCase());
      const mappedFrom = mapped.get(field.name);
      keys.push({
        objectApiName: object,
        field: field.name,
        ...(kind ? { kind } : {}),
        ...(mappedFrom ? { mappedFrom: [...mappedFrom] } : {}),
        ...(held && held.externalId !== true ? { notExternalIdInTarget: true as const } : {}),
      });
    }
    // One left out, or written under another name with none written under its
    // own: set aside, unless the run matches by the name its values go under.
    for (const { name } of goesWithout) {
      const to = choices.excluded.has(name) ? undefined : renamed[name];
      if (to !== undefined && keys.some((key) => key.field === to)) continue;
      result.setAside.push({
        objectApiName: object,
        field: name,
        why: to === undefined ? { excluded: true } : { renamedTo: to },
      });
    }
    result.keys.push(...keys);
  }
  return result;
}

/**
 * Add to `keys`, read of the objects discovery reached, those of the objects
 * the run writes besides — the prices its lines name, their products, the
 * schedules of an opportunity's products —, which it adds as it starts: read
 * as the first were, once its rows are read and before it writes one. Said
 * nowhere, a clone whose products alone had an external id ended on every
 * record inserted, and wrote over the products the target held.
 *
 * @param written - The objects the run is about to write, as its gate is handed them.
 * @returns The lines that say them, none for a run that does not upsert or adds no object with an external id.
 */
export async function addKeysOf(
  keys: UpsertKeys | undefined,
  written: ReadonlyArray<{ objectApiName: string }>,
  run: UpsertKeysRun,
  { target, keepContactPoints }: { target: string; keepContactPoints: boolean },
): Promise<string[]> {
  if (keys === undefined) return [];
  const known = new Set(keys.objects);
  const added = [...new Set(written.map(({ objectApiName }) => objectApiName))].filter(
    (objectApiName) => !known.has(objectApiName),
  );
  if (added.length === 0) return [];
  const read = await upsertKeysOf(added, run);
  keys.objects.push(...read.objects);
  keys.keys.push(...read.keys);
  keys.setAside.push(...read.setAside);
  keys.unread.push(...read.unread);
  keys.targetUnread.push(...read.targetUnread);
  return upsertKeyLines(read, target, keepContactPoints, ' of the objects the clone adds');
}

/** Per object, the names of the keys the run matches by: what `gapLines` says of a duplicate rule that blocks. */
export function keyNamesOf(keys: UpsertKeys | undefined): Map<string, string[]> {
  const names = new Map<string, string[]>();
  for (const { objectApiName, field } of keys?.keys ?? []) {
    names.set(objectApiName, [...(names.get(objectApiName) ?? []), field]);
  }
  return names;
}

/**
 * The objects whose rows the target is asked for by their key before each
 * write (`fitToTheRecordsHeld`), which the gate counts a request per 180 rows
 * of. An object whose fields the target will not say is asked for none.
 */
export async function objectsReadFirst(
  keys: UpsertKeys | undefined,
  describeTarget: (objectApiName: string) => Promise<{ fields: readonly UpsertKeyField[] }>,
): Promise<Set<string>> {
  const readFirst = new Set<string>();
  for (const object of new Set(keys?.keys.map(({ objectApiName }) => objectApiName))) {
    const target = await fieldsRead(object, async (name) => (await describeTarget(name)).fields);
    if ('fields' in target && asksWhatIsHeld(object, target.fields)) readFirst.add(object);
  }
  return readFirst;
}

/**
 * Of the keys the run matches by, those that hold an email address or a
 * phone number, which it writes neutralized unless `--keep-contact-points`.
 */
export function neutralizedUpsertKeys(keys: UpsertKeys): NeutralizedUpsertKey[] {
  return keys.keys.flatMap(({ objectApiName, field, kind }) =>
    kind ? [{ objectApiName, field, kind }] : [],
  );
}

/** Why a key set aside is no key, on its line. */
function setAsideWords(why: SetAsideWhy, target: string): string {
  if ('excluded' in why) return 'left out of the records the run writes';
  if ('renamedTo' in why) {
    return `written as ${why.renamedTo} (--map), which the run matches by under neither name`;
  }
  return `${target} holds no such field the run may set`;
}

/**
 * What a run that upserts is told before it writes: each external id it
 * matches the target's records by, object and field, those written
 * neutralized marked, and what an upsert by one of those misses — the key it
 * writes is not the address the target's own copy holds, so that copy is not
 * matched, and the run creates a record beside it; a copy an earlier
 * neutralized run wrote is matched, the key written the same from one run to
 * the next. Then those set aside, each with why, and none of them under the
 * line that says what the run matches by; and the objects whose keys could
 * not be read. Nothing for a run that does not upsert, or writes no object
 * with an external id.
 *
 * @param keepContactPoints - `--keep-contact-points`: every key written as read.
 * @param whose - Whose keys the lines are, said when they are not those of the objects discovered.
 */
export function upsertKeyLines(
  keys: UpsertKeys | undefined,
  target: string,
  keepContactPoints: boolean,
  whose = '',
): string[] {
  if (keys === undefined) return [];
  const neutralized = keepContactPoints ? [] : neutralizedUpsertKeys(keys);
  const lines: string[] = [];
  if (keys.keys.length > 0) {
    lines.push(
      `upsert keys${whose}: --upsert matches the records of ${target} by these external ids, of each ` +
        'object one every row of a page holds a value of, each value once; a page none fits is ' +
        'inserted',
      ...keys.keys.map(({ objectApiName, field, kind, mappedFrom, notExternalIdInTarget }) => {
        const said = [
          ...(kind && !keepContactPoints ? [`${kind}, written neutralized`] : []),
          ...(mappedFrom ? [`where --map writes ${mappedFrom.join(', ')}`] : []),
          ...(notExternalIdInTarget
            ? [
                `not an External ID in ${target}, which may refuse the records sent by it: make ` +
                  'it one there, or leave it out with --exclude',
              ]
            : []),
        ];
        return `  ${objectApiName}.${field}${said.length > 0 ? ` (${said.join('; ')})` : ''}`;
      }),
    );
    if (neutralized.length > 0) {
      lines.push(
        '  a key written neutralized (emails under .invalid, phone numbers in a fictional ' +
          `range) matches no record of ${target} holding the real address or number, and the ` +
          'run creates another beside it; one an earlier run wrote neutralized is matched. ' +
          '--keep-contact-points matches the real ones',
      );
    }
  } else if (keys.setAside.length > 0) {
    lines.push(
      `upsert keys${whose}: none --upsert can match the records of ${target} by: every record ` +
        `${whose ? 'of theirs ' : ''}is inserted`,
    );
  }
  if (keys.setAside.length > 0) {
    lines.push(
      `upsert keys set aside, by which no record of ${target} is matched:`,
      ...keys.setAside.map(
        ({ objectApiName, field, why }) =>
          `  ${objectApiName}.${field}: ${setAsideWords(why, target)}`,
      ),
    );
  }
  for (const { objectApiName, reason } of keys.unread) {
    lines.push(
      `upsert keys of ${objectApiName}: not named, its fields could not be read (${reason})`,
    );
  }
  for (const { objectApiName, reason } of keys.targetUnread) {
    lines.push(
      `upsert keys of ${objectApiName}: named as the source describes them, ${target}’s fields ` +
        `could not be read (${reason}), as the run then takes them`,
    );
  }
  return lines;
}

/**
 * How the rows an upsert matches go in, as the dry run's line of each object
 * says it beside the key.
 */
const INSERTED_OR_UPDATED = '(inserted, or updated where the target holds the value)';

/**
 * The summary's line of the rows a dry run counts it would write: of a clone
 * that upserts, those it matches by an external id inserted or written over,
 * which a dry run cannot tell apart, asking the target nothing of the values,
 * and the others inserted. It said "would be inserted" of rows the run then
 * updated, then "would be upserted" of them all when one object alone had a
 * key.
 *
 * @param count - The rows, `wouldInsertCount` in the JSON.
 * @param upserted - Of them, those matched by a key, `wouldUpsertCount`.
 */
export function wouldBeWrittenLine(count: number, upserted = 0): string {
  const inserted = count - upserted;
  const parts = [
    ...(upserted > 0 ? [`would be upserted ${INSERTED_OR_UPDATED}: ${upserted}`] : []),
    ...(inserted > 0 ? [`would be inserted: ${inserted}`] : []),
  ];
  return `${parts.join(', ')} (dry run, nothing written)`;
}
