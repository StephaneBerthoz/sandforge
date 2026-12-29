/**
 * The records a run updates that keep a value of the target's own in a field
 * it takes only as a record is created: the parent of a detail that may not
 * move, a line's opportunity.
 *
 * An update leaves those fields out, and an upsert the target refuses for one
 * sends the record again without it: the record is written, and stays where
 * it is. Of 949 details synced again on a real org, 948 stood under another
 * account than the source's, and the run said `success` and nothing of them.
 * Nothing can move them but a delete and a new record, which is not a sync's
 * to do: they are counted, a run and its simulation alike.
 *
 * The target is read for what it holds, two hundred records a statement: of
 * every record an update leaves such a field out of, and of those an upsert
 * was refused for one. A field is compared where two orgs' values can be: a
 * lookup by the record it names, a text, a picklist, a whole number, a
 * checkbox, a date (`matchKeyKindOf`). No value is ever said, only the fields.
 */

import {
  sanitizeSoqlObjectName,
  syncMatchKeyOf,
  type SyncCreateOnlyKept,
  type SyncObjectConfig,
  type SyncObjectResult,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { CURRENCY_FIELD } from '../../core/common/recordCurrencies.js';
import { lookupsNotHeld } from './lookupsNotHeld.js';
import { addressedBy, applyMappingsAndAddOns } from './syncRowPreparation.js';
import { keyBatches } from './SyncSimulation.js';
import { keyPartOf } from './syncMatchKeys.js';
import {
  createOnlyFieldsOf,
  matchKeyKindOf,
  type MatchKeyField,
  type TargetWriteFields,
} from './targetWriteFields.js';

/** The audit fields a user may be let set as a record is created: every copy holds its own. */
const AUDIT_FIELDS: ReadonlySet<string> = new Set([
  'CreatedById',
  'CreatedDate',
  'LastModifiedById',
  'LastModifiedDate',
]);

/** An id by its first fifteen characters, which name the record in either form. */
const idKey = (id: string): string => id.slice(0, 15);

/** The records one read of the target names, at most (`keyBatches`). */
const RECORDS_PER_READ = 200;

/** What a run asks the target with, and whether its cancel came. */
export interface CreateOnlyReads {
  query: (soql: string) => Promise<readonly unknown[]>;
  cancelled?: () => boolean;
}

/** One record an update left fields out of: where the target holds it, and what the source has there. */
export interface CreateOnlyLeft {
  /** Its value of the field the target is read by: its id there, unless told otherwise. */
  key: unknown;
  /** What the run would have written in the fields left out, by field. */
  values: Readonly<Record<string, unknown>>;
  /**
   * Of the lookups among them, those the run did not point at a copy: they
   * hold the source's id, which says something of the target only where it
   * holds a record of that id.
   */
  unsettled?: ReadonlySet<string>;
}

/**
 * The fields the target takes only as a record is created whose values can be
 * compared with what it holds, but those the object is matched on and the
 * audit fields. None when the describe did not say what may be edited.
 */
export function createOnlyCompared(
  target: Pick<TargetWriteFields, 'creatable' | 'updatable' | 'fields'> | null | undefined,
  matchedOn: readonly string[] = [],
): MatchKeyField[] {
  if (!target?.fields) return [];
  const createOnly = createOnlyFieldsOf(target);
  if (createOnly.size === 0) return [];
  const key = new Set(matchedOn.map((field) => field.toLowerCase()));
  return target.fields.flatMap((field) => {
    if (!createOnly.has(field.name) || AUDIT_FIELDS.has(field.name) || !field.queryable) return [];
    if (key.has(field.name.toLowerCase())) return [];
    const kind = matchKeyKindOf(field);
    return 'kind' in kind ? [{ name: field.name, kind: kind.kind }] : [];
  });
}

/**
 * How a run reads the target for what an object's records keep: of `each`
 * record it updates, an update by id or a write matched on fields leaving the
 * fields out of all of them; or of those `refused` for one, an upsert by a
 * key of the target, which takes the value a record holds already. Undefined
 * for a write that updates none, or an object with no field to compare.
 */
export function createOnlyReadOf(
  objectConfig: SyncObjectConfig,
  target: Pick<TargetWriteFields, 'creatable' | 'updatable' | 'fields'> | undefined,
): 'each' | 'refused' | undefined {
  if (objectConfig.operation !== 'update' && objectConfig.operation !== 'upsert') return undefined;
  const key = syncMatchKeyOf(objectConfig);
  if (createOnlyCompared(target, key).length === 0) return undefined;
  return key || objectConfig.operation === 'update' ? 'each' : 'refused';
}

/**
 * The field of a key other than the id a simulation reads the target's
 * records by, with its kind; undefined for one no statement can compare.
 */
export function stoodUnder(
  target: Pick<TargetWriteFields, 'fields'>,
  keyField: string,
): MatchKeyField | undefined {
  const field = target.fields?.find(({ name }) => name === keyField);
  const kind = field ? matchKeyKindOf(field) : undefined;
  return kind && 'kind' in kind ? { name: keyField, kind: kind.kind } : undefined;
}

/** The statements that read what `rows` records hold, at most. */
export function createOnlyReadsFor(rows: number): number {
  return Math.ceil(Math.max(0, rows) / RECORDS_PER_READ);
}

/**
 * What an update by id leaves out of a record: the fields the target takes
 * only as a record is created, as the run would have written them, a lookup
 * at a record the run knows the copy of naming that copy. Its currency is not
 * among them: a price goes in the one the run settles.
 */
function createOnlyOfRecord(
  record: Record<string, unknown>,
  config: Pick<SyncObjectConfig, 'fieldMappings' | 'addOnFields'>,
  target: Pick<TargetWriteFields, 'creatable' | 'updatable' | 'references'>,
  copyOf: (sourceId: string) => string | undefined,
): Record<string, unknown> {
  const values = applyMappingsAndAddOns(
    record,
    config.fieldMappings,
    config.addOnFields,
    createOnlyFieldsOf(target),
    null,
  );
  delete values[CURRENCY_FIELD];
  for (const [field, value] of Object.entries(values)) {
    if (target.references.has(field) && typeof value === 'string') {
      values[field] = copyOf(value) ?? value;
    }
  }
  return values;
}

/**
 * Of `records`, those the target holds another value of, in one of the fields
 * left out of them or more; undefined when it holds what the source does.
 *
 * A field the source leaves empty is not compared: the target may give a
 * record it creates a value of its own there. A lookup at a record the target
 * does not hold is not either, unless the run settled it. A record the read
 * does not find, or finds twice under a key that is no id, is not counted.
 *
 * @param by - The field `records` are read by; the id when absent.
 * @returns With `unread`, why the target could not be asked: how many records
 *   went without which fields, whatever it holds.
 */
export async function createOnlyKept(input: {
  objectApiName: string;
  target: TargetWriteFields;
  fields: readonly MatchKeyField[];
  records: readonly CreateOnlyLeft[];
  reads: CreateOnlyReads;
  by?: MatchKeyField;
}): Promise<SyncCreateOnlyKept | undefined> {
  const { objectApiName, target, reads, by = { name: 'Id', kind: 'reference' } } = input;
  const asked = new Map<string, { literal: string; record: CreateOnlyLeft; held?: Held }>();
  const named = new Set<string>();
  for (const record of input.records) {
    const key = keyPartOf(by.kind, record.key);
    if (key === null) continue;
    const carried = input.fields.filter(
      ({ name, kind }) => keyPartOf(kind, record.values[name]) !== null,
    );
    if (carried.length === 0) continue;
    for (const { name } of carried) named.add(name);
    asked.set(key.compared, { literal: key.literal, record });
  }
  if (asked.size === 0) return undefined;
  const fields = input.fields.filter(({ name }) => named.has(name));
  const columns = [by, ...fields].map(({ name }) => assertSoqlIdentifier(name));
  try {
    for (const batch of keyBatches([...asked.values()].map(({ literal }) => literal))) {
      if (reads.cancelled?.()) throw new Error('the run was cancelled');
      const rows = await reads.query(
        `SELECT ${[...new Set(columns)].join(', ')} FROM ${sanitizeSoqlObjectName(objectApiName)} ` +
          `WHERE ${columns[0]} IN (${batch.join(', ')})`,
      );
      for (const row of rows as ReadonlyArray<Record<string, unknown>>) {
        const found = asked.get(keyPartOf(by.kind, row[by.name])?.compared ?? '');
        if (found) found.held = found.held === undefined ? row : 'several';
      }
    }
    const differing = [...asked.values()].flatMap(({ record, held }) => {
      if (held === undefined || held === 'several') return [];
      const other = fields.filter(({ name, kind }) => {
        const source = keyPartOf(kind, record.values[name]);
        return source !== null && source.compared !== keyPartOf(kind, held[name])?.compared;
      });
      return other.length > 0 ? [{ record, other: other.map(({ name }) => name) }] : [];
    });
    const elsewhere = await namingNothingThere(differing, target, reads);
    const kept = differing
      .map(({ record, other }) =>
        other.filter(
          (field) =>
            !record.unsettled?.has(field) || !elsewhere.has(idKey(String(record.values[field]))),
        ),
      )
      .filter((other) => other.length > 0);
    return kept.length > 0
      ? { records: kept.length, fields: [...new Set(kept.flat())].sort() }
      : undefined;
  } catch (err: unknown) {
    return {
      records: asked.size,
      fields: fields.map(({ name }) => name).sort(),
      unread: err instanceof Error ? err.message : String(err),
    };
  }
}

/** What the target holds of a record asked by its key: its fields, or several records under it. */
type Held = Record<string, unknown> | 'several';

/** The ids the lookups the run did not settle name that the target holds no record of. */
async function namingNothingThere(
  differing: ReadonlyArray<{ record: CreateOnlyLeft; other: readonly string[] }>,
  target: TargetWriteFields,
  { query, cancelled }: CreateOnlyReads,
): Promise<ReadonlySet<string>> {
  const payloads = differing.flatMap(({ record, other }) =>
    other
      .filter((field) => record.unsettled?.has(field))
      .map((field) => ({ [field]: record.values[field] })),
  );
  if (payloads.length === 0 || cancelled?.()) return new Set();
  const { notHeld } = await lookupsNotHeld({
    writes: payloads.map((_, at) => at),
    payloads,
    settled: [],
    target,
    query,
  });
  return notHeld;
}

/** One record an update left fields out of, as the run or its simulation prepared it. */
export interface CreateOnlyRow extends Pick<CreateOnlyLeft, 'key'> {
  /** The record as handed to the write. */
  record: Record<string, unknown>;
  /** What it would have been written with, the fields left out of it still in it. */
  payload: Readonly<Record<string, unknown>>;
  /** The lookups of it the run settled. */
  settled: ReadonlySet<string>;
}

/**
 * What {@link createOnlyKept} says of `rows`, the records of an object a
 * write updated, or a simulation would.
 *
 * @param copyOf - The run's copy of a source record, for a lookup at it.
 * @param stoodFor - Of a simulation, the target's records its lookups stand for.
 */
export async function createOnlyKeptOf(input: {
  config: SyncObjectConfig;
  target: TargetWriteFields;
  rows: readonly CreateOnlyRow[];
  copyOf: (sourceId: string) => string | undefined;
  reads: CreateOnlyReads;
  by?: MatchKeyField;
  stoodFor?: RecordsStoodFor;
}): Promise<SyncCreateOnlyKept | undefined> {
  const { config, target, rows, reads, by, stoodFor } = input;
  if (rows.length === 0) return undefined;
  const fields = createOnlyCompared(target, syncMatchKeyOf(config));
  if (fields.length === 0) return undefined;
  const left = createOnlyLeftOf(config, target, rows, input.copyOf);
  return createOnlyKept({
    objectApiName: config.objectApiName,
    target,
    fields,
    records: stoodFor ? await stoodFor.settled(left, fields) : left,
    reads,
    ...(by ? { by } : {}),
  });
}

/**
 * What {@link createOnlyKept} compares of `rows`: as each was prepared; or,
 * of an update by id, whose rows are prepared without those fields, from the
 * record itself. Between orgs a record is written by its own id in, a lookup
 * at a record names the same one in both.
 */
function createOnlyLeftOf(
  config: SyncObjectConfig,
  target: TargetWriteFields,
  rows: readonly CreateOnlyRow[],
  copyOf: (sourceId: string) => string | undefined,
): CreateOnlyLeft[] {
  const byId = addressedBy(config)?.toLowerCase() === 'id';
  const prepared = config.operation !== 'update' || syncMatchKeyOf(config) !== undefined;
  return rows.map(({ key, record, payload, settled }) => {
    const values = prepared ? payload : createOnlyOfRecord(record, config, target, copyOf);
    return {
      key,
      values,
      ...(byId
        ? {}
        : {
            unsettled: new Set([...target.references].filter((field) => !settled.has(field))),
          }),
    };
  });
}

/**
 * Of a simulation, the target's record each record it would write stands for,
 * where only its key names it: a run knows a parent's id once written, and a
 * simulation holds the source's in its place. Read once a detail is compared.
 */
export class RecordsStoodFor {
  /** By source id, the object, the field and the value the target holds the record under. */
  private readonly byKey = new Map<
    string,
    { objectApiName: string; by: MatchKeyField; key: unknown }
  >();
  private readonly ids = new Map<string, string | undefined>();
  /** Why the target would not say the ids of an object's records, by object. */
  private readonly notRead = new Map<string, string>();

  constructor(private readonly query: CreateOnlyReads['query']) {}

  /** Why the records of one of `objects` could not be read, where one could not. */
  unreadOf(objects: readonly string[]): string | undefined {
    return objects.map((object) => this.notRead.get(object)).find((why) => why !== undefined);
  }

  /** A record the simulation would update, which the target holds under `key`. */
  note(sourceId: string, objectApiName: string, by: MatchKeyField, key: unknown): void {
    this.byKey.set(idKey(sourceId), { objectApiName, by, key });
  }

  /**
   * `records`, their lookups at a record noted naming the target's, and
   * without those at one the target could not be asked of, or holds twice.
   */
  async settled(
    records: readonly CreateOnlyLeft[],
    fields: readonly MatchKeyField[],
  ): Promise<CreateOnlyLeft[]> {
    const lookups = fields.filter(({ kind }) => kind === 'reference').map(({ name }) => name);
    await this.read(
      records.flatMap(({ values }) =>
        lookups.flatMap((field) => {
          const value = values[field];
          return typeof value === 'string' && this.byKey.has(idKey(value)) ? [idKey(value)] : [];
        }),
      ),
    );
    return records.map((record) => {
      const values = { ...record.values };
      for (const field of lookups) {
        const value = values[field];
        if (typeof value !== 'string' || !this.byKey.has(idKey(value))) continue;
        const id = this.ids.get(idKey(value));
        if (id === undefined) delete values[field];
        else values[field] = id;
      }
      return { ...record, values };
    });
  }

  /** Read the ids of the target's records noted under `sourceIds`, each asked for once. */
  private async read(sourceIds: readonly string[]): Promise<void> {
    // Per object and field: a product may stand for one the target holds under
    // the key of the run, and another for one under a value it keeps unique.
    const byField = new Map<
      string,
      {
        objectApiName: string;
        by: MatchKeyField;
        keys: Map<string, { literal: string; sources: string[] }>;
      }
    >();
    for (const sourceId of new Set(sourceIds)) {
      const noted = this.byKey.get(sourceId);
      if (!noted || this.ids.has(sourceId)) continue;
      this.ids.set(sourceId, undefined);
      const part = keyPartOf(noted.by.kind, noted.key);
      if (part === null) continue;
      const { objectApiName, by } = noted;
      const { keys } = byField.get(`${objectApiName}.${by.name}`) ?? { keys: new Map() };
      const { sources } = keys.get(part.compared) ?? { sources: [] };
      keys.set(part.compared, { literal: part.literal, sources: [...sources, sourceId] });
      byField.set(`${objectApiName}.${by.name}`, { objectApiName, by, keys });
    }
    for (const { objectApiName, by, keys } of byField.values()) {
      const field = assertSoqlIdentifier(by.name);
      const found = new Map<string, string[]>();
      try {
        for (const batch of keyBatches([...keys.values()].map(({ literal }) => literal))) {
          const rows = await this.query(
            `SELECT Id, ${field} FROM ${sanitizeSoqlObjectName(objectApiName)} ` +
              `WHERE ${field} IN (${batch.join(', ')})`,
          );
          for (const row of rows as ReadonlyArray<Record<string, unknown>>) {
            const part = keyPartOf(by.kind, row[by.name]);
            if (part === null || typeof row['Id'] !== 'string') continue;
            found.set(part.compared, [...(found.get(part.compared) ?? []), row['Id']]);
          }
        }
      } catch (err: unknown) {
        // Not known: a lookup at one of them is left out of what is compared.
        this.notRead.set(objectApiName, extractErrorMessage(err));
        continue;
      }
      for (const [key, { sources }] of keys) {
        const ids = found.get(key) ?? [];
        if (ids.length === 1) for (const source of sources) this.ids.set(source, ids[0]);
      }
    }
  }
}

/** An object's result, or its simulation, with the records that keep the target's own value. */
export function withCreateOnlyKept<T extends Pick<SyncObjectResult, 'createOnlyKept'>>(
  result: T,
  kept: SyncCreateOnlyKept | undefined,
): T {
  return kept ? { ...result, createOnlyKept: kept } : result;
}

/** The line the command prints of them, of a run or of its simulation. */
export function createOnlyKeptLines(
  kept: SyncCreateOnlyKept | undefined,
  simulated = false,
): string[] {
  if (!kept) return [];
  const { records, fields, unread } = kept;
  const names = fields.join(', ');
  if (unread !== undefined) {
    return [
      `${records} record(s) ${simulated ? 'would be ' : ''}updated without ${names}, which the ` +
        'target takes only as a record is created; whether it holds another value there could ' +
        `not be read (${unread}).`,
    ];
  }
  return [
    `${records} record(s) ${simulated ? 'would be updated and keep' : 'updated, which keep'} the ` +
      `target's own value of ${names}, not the source's: the target takes it only as a record is ` +
      "created, and only a record deleted there and created again has the source's.",
  ];
}
