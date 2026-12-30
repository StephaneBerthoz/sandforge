/**
 * The picklist values of a plan's records its run will not write as read, as a
 * dry run and Review say them: Autopilot's rule (`autopilotPicklists.ts`) on
 * the records themselves, read from the source for the fields it checks and
 * nothing else. A plan said nothing of them, and its run wrote no email.
 *
 * A value left out of a field the target takes no record without costs the
 * record, REQUIRED_FIELD_MISSING: told apart, for the records under it to be
 * counted with it (`requiredInTarget.ts`).
 */

import {
  isCopiedByThePlatform,
  type AutopilotPlanPicklists,
  type AutopilotRequiredField,
  type ForgePicklistValuesChanged,
} from '@sandforge/shared';
import { CURRENCY_FIELD } from '../../core/common/recordCurrencies.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import {
  describePicklistChange,
  mayAskItsRecordType,
  picklistFieldsOf,
} from '../forge/stages/RecordTypePicklists.js';
import type { RecordTypeMapping } from '../sync/RecordTypeMapper.js';
import {
  AutopilotPicklists,
  targetFieldInfosOf,
  type DescribedTargetField,
  type PicklistReads,
} from './autopilotPicklists.js';
import type { PlanRows } from './planRows.js';
import type { SchemaScanResult } from './SchemaScanner.js';

const RECORD_TYPE = 'RecordTypeId';

/** What the picklists of a plan are read through. */
export interface PlanPicklistReads extends Pick<
  PicklistReads,
  'recordTypePicklists' | 'describeRecordTypes'
> {
  /**
   * The record types of the two orgs matched, asked once a record carries
   * one: absent, or failing, none is known in the target.
   */
  readonly recordTypeMappings?: () => Promise<readonly RecordTypeMapping[]>;
}

/** The records of one object the target refuses for a value it does not take. */
export interface RefusedForAValue {
  readonly fields: readonly AutopilotRequiredField[];
  /** The ids of those records, on fifteen characters. */
  readonly ids: ReadonlySet<string>;
}

/** What the plan says of its picklists, and the records refused for them. */
export interface PlanPicklists {
  readonly list: AutopilotPlanPicklists;
  readonly refused: ReadonlyMap<string, RefusedForAValue>;
}

/**
 * The most requests a run sends the target for what its record types allow of
 * an object's picklists: one a record type besides Master, or the master's
 * alone of an object without any, when a list of it is restricted; and the
 * master's too when the target requires such a list, for a record without a
 * record type.
 *
 * @param recordTypes - The target's record types of the object, Master aside.
 */
function picklistReadsAtMost(
  objectApiName: string,
  fields: readonly DescribedTargetField[],
  recordTypes: number,
): number {
  const infos = targetFieldInfosOf(fields);
  const written = new Set(infos.filter(({ createable }) => createable).map(({ name }) => name));
  const restricted = [...picklistFieldsOf(infos, objectApiName)].filter(
    ([name, field]) =>
      mayAskItsRecordType(field) &&
      written.has(name) &&
      name !== CURRENCY_FIELD &&
      !isCopiedByThePlatform(objectApiName, name),
  );
  const required = restricted.some(([, field]) => field.required);
  if (written.has(RECORD_TYPE)) {
    return restricted.length > 0 ? recordTypes + (required ? 1 : 0) : 0;
  }
  return required || restricted.some(([, field]) => field.controllerName !== undefined) ? 1 : 0;
}

/**
 * {@link picklistReadsAtMost} over the objects a plan writes records of: what
 * its gate counts among the run's requests. An object the target would not
 * describe counts for none: the run reads nothing of its lists either.
 */
export async function picklistReadsOf(
  objects: ReadonlyArray<{ readonly objectApiName: string; readonly rows: number }>,
  describe: (objectApiName: string) => Promise<{
    readonly fields: readonly DescribedTargetField[];
    /** The target's record types of the object, Master aside. */
    readonly recordTypes: number;
  }>,
): Promise<number> {
  const reads = await Promise.all(
    objects
      .filter(({ rows }) => rows > 0)
      .map(async ({ objectApiName }) => {
        const said = await describe(objectApiName).catch(() => undefined);
        return said ? picklistReadsAtMost(objectApiName, said.fields, said.recordTypes) : 0;
      }),
  );
  return reads.reduce((sum, count) => sum + count, 0);
}

/** The fields of an object the rule reads of its records: those checked, and what decides for them. */
function fieldsToRead(
  objectApiName: string,
  infos: readonly FieldInfo[],
  scan: Pick<SchemaScanResult, 'objectDescribes'>,
  ruled: ReadonlySet<string>,
): { checked: string[]; beside: string[] } {
  const inSource = new Set(scan.objectDescribes.get(objectApiName)?.fields.map((f) => f.name));
  const read = new Set(
    infos.filter(({ name, createable }) => createable && inSource.has(name)).map((f) => f.name),
  );
  const picklists = picklistFieldsOf(infos, objectApiName);
  const checked = [...picklists]
    .filter(
      ([name, field]) =>
        field.anyValue !== true &&
        name !== CURRENCY_FIELD &&
        !isCopiedByThePlatform(objectApiName, name) &&
        read.has(name) &&
        !ruled.has(name),
    )
    .map(([name]) => name);
  const controllers = checked.flatMap((name) => picklists.get(name)?.controllerName ?? []);
  return {
    checked,
    beside: [...controllers, RECORD_TYPE].filter((name) => read.has(name)),
  };
}

/**
 * Read the records of a plan for the picklist values the target does not
 * take. What an org would not say is said of the object, and never stops the
 * plan: its run checks each record all the same.
 *
 * @param of.objects - The objects of the plan that hold records.
 * @param of.targetFields - The target's fields of an object.
 * @param of.rules - The rules of the plan: a field one rewrites goes in with
 *   another value, and is not told here.
 */
export async function readPlanPicklists(
  reads: PlanPicklistReads,
  rows: Pick<PlanRows, 'rowsOf'>,
  of: {
    readonly objects: readonly string[];
    readonly targetFields: (objectApiName: string) => Promise<readonly DescribedTargetField[]>;
    readonly scan: Pick<SchemaScanResult, 'objectDescribes'>;
    readonly rules: ReadonlyArray<{
      readonly objectApiName: string;
      readonly fieldApiName: string;
    }>;
  },
): Promise<PlanPicklists> {
  const described = new Map<string, readonly FieldInfo[]>();
  const picklists = new AutopilotPicklists({
    describeFields: async (name) => described.get(name) ?? [],
    ...(reads.recordTypePicklists ? { recordTypePicklists: reads.recordTypePicklists } : {}),
    ...(reads.describeRecordTypes ? { describeRecordTypes: reads.describeRecordTypes } : {}),
  });
  let mappings: Promise<readonly RecordTypeMapping[] | undefined> | undefined;
  const refused = new Map<string, RefusedForAValue>();
  const notRead: Array<{ objectApiName: string; why: string }> = [];
  for (const objectApiName of of.objects) {
    let infos: readonly FieldInfo[];
    try {
      infos = targetFieldInfosOf(await of.targetFields(objectApiName));
    } catch {
      // Said with the fields the target requires of it, which were not read either.
      continue;
    }
    described.set(objectApiName, infos);
    const ruled = new Set(
      of.rules.filter((r) => r.objectApiName === objectApiName).map((r) => r.fieldApiName),
    );
    const { checked, beside } = fieldsToRead(objectApiName, infos, of.scan, ruled);
    if (checked.length === 0) continue;
    try {
      const records = await rows.rowsOf(objectApiName, [...checked, ...beside]);
      const types = records.map((record) => record[RECORD_TYPE]);
      if (types.some((type) => typeof type === 'string')) {
        mappings ??= (reads.recordTypeMappings?.() ?? Promise.resolve(undefined)).catch(
          () => undefined,
        );
      }
      await picklists.settle(objectApiName, records, {
        recordTypeIdOf: (index) => types[index],
        writable: new Set([...checked, ...beside]),
        recordTypeMappings: await mappings,
      });
      const ids = new Set<string>();
      const costs = new Map<string, number>();
      for (const record of records) {
        picklists.wrote(objectApiName, record);
        for (const { field } of await picklists.requiredLeftOutOf(objectApiName, record)) {
          ids.add(String(record['Id']).slice(0, 15));
          costs.set(field, (costs.get(field) ?? 0) + 1);
        }
      }
      if (ids.size === 0) continue;
      refused.set(objectApiName, {
        ids,
        fields: [...costs].map(([field, count]) => ({
          objectApiName,
          field,
          type: infos.find(({ name }) => name === field)?.type ?? '',
          reason: 'valueNotInTarget' as const,
          records: count,
        })),
      });
    } catch (err: unknown) {
      notRead.push({ objectApiName, why: err instanceof Error ? err.message : String(err) });
    }
  }
  notRead.push(...picklists.notRead);
  return {
    list: { changes: picklists.list(), ...(notRead.length > 0 ? { notRead } : {}) },
    refused,
  };
}

/**
 * What the command's lines say of a plan's picklists: each field with its
 * records, the values the target does not take and what they go in with
 * instead, then the objects it could not say it of.
 *
 * @param target - The target, as the command names it.
 */
export function planPicklistLines(list: AutopilotPlanPicklists, target: string): string[] {
  const lines: string[] = [];
  if (list.changes.length > 0) {
    lines.push(`picklist values ${target} does not take, which the run does not write as read:`);
    for (const change of list.changes) lines.push(`  ${picklistChangeLine(change)}`);
  }
  for (const { objectApiName, why } of list.notRead ?? []) {
    lines.push(
      `picklist values of ${objectApiName}: not told, the run checks each record as it goes (${why})`,
    );
  }
  return lines;
}

/** One entry with its object: `Case.Level__c on 2 rows: …`. */
export function picklistChangeLine(change: ForgePicklistValuesChanged): string {
  return `${change.objectApiName}.${describePicklistChange(change)}`;
}
