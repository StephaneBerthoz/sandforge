/**
 * The fields the target requires and an Autopilot run does not write, as its
 * plan names them, with the records that stay out for want of one: those of
 * the object, and those under them.
 *
 * Run for real into a sandbox that required one field more than its source, a
 * plan of 1,287 records said a real run would go and named no field: the run
 * wrote 2. The 41 accounts were refused, REQUIRED_FIELD_MISSING, and their
 * 1,201 contacts and 43 cases were held back with them. Forge's gaps had named
 * such a field for weeks (`TargetGapReader`).
 *
 * The fields come from the describes of both orgs. The records under a refused
 * one are told as the run tells them (`AutopilotExecutor`'s
 * `holdBehindRefusedParents`): a record whose lookup names a record refused is
 * held back with it, and those naming it in turn. Their lookups are read from
 * the source, and nothing is read of a plan the target asks no more of than
 * the source. Every count is the most the run may leave out: it links a record
 * the target already holds, and writes nothing for it. Where those lookups were
 * not read, it comes with the least too (`AutopilotHeldBack.atLeast`): a dry
 * run that took the most for a fact said of a run that wrote records that it
 * would write none.
 *
 * With them, the records refused for a value of theirs: one the target's list
 * does not take, in a field it takes no record without (`planPicklists.ts`),
 * or none at all in a field the source has too (`emptyInSource.ts`).
 */

import type {
  AutopilotAnonymizationRule,
  AutopilotEdge,
  AutopilotGraph,
  AutopilotHeldBack,
  AutopilotPlanPicklists,
  AutopilotPlanRequiredFields,
  AutopilotRequiredField,
  ExecutionPlan,
} from '@sandforge/shared';
import { isPersonAccountField } from '../../core/common/platformRecords.js';
import { takesOneOfItsList } from '../dataops/requiredValues.js';
import { inFlight } from '../forge/TargetAutomationReader.js';
import type { DescribedTargetField } from './autopilotPicklists.js';
import { mayBeEmpty, readEmptyInSource, type FieldToCount } from './emptyInSource.js';
import {
  readPlanPicklists,
  type PlanPicklistReads,
  type PlanPicklists,
  type RefusedForAValue,
} from './planPicklists.js';
import {
  ENCRYPTED_FIELD_TYPE,
  maskedEncryptedFields,
  viewsEncryptedDataOnce,
} from '../sync/encryptedFields.js';
import { planRowsOf, type PlanSource } from './planRows.js';
import type { SchemaScanResult } from './SchemaScanner.js';

/** Describes of the target asked at a time. */
const DESCRIBES_IN_FLIGHT = 5;

const ACCOUNT = 'Account';
const PERSON_FLAG = 'IsPersonAccount';

/** What a field of the target's describe says of whether a record may go without it. */
export type TargetField = Omit<DescribedTargetField, 'type'> & { readonly type?: string };

/** What the plan's required fields are read through. */
export interface RequiredFieldsReads {
  /** The target's fields of an object, as the user the run writes as sees them. */
  targetFields: (objectApiName: string) => Promise<readonly TargetField[]>;
  /** The source, for the lookups of the records under a refused one. */
  source: PlanSource;
  /**
   * What the records are read through for the picklist values the target does
   * not take: absent, none is read, and nothing is told of them.
   */
  picklists?: PlanPicklistReads;
}

/** The plan under review, what it copies and how it is anonymized. */
export interface RequiredFieldsPlan {
  plan: Pick<ExecutionPlan, 'waves'>;
  graph: Pick<AutopilotGraph, 'edges'>;
  scan: Pick<
    SchemaScanResult,
    'objectDescribes' | 'recordCounts' | 'parentIds' | 'personAccounts' | 'scope'
  >;
  rules: ReadonlyArray<
    Pick<AutopilotAnonymizationRule, 'objectApiName' | 'fieldApiName'> & {
      readonly method: AutopilotAnonymizationRule['method'];
      readonly required?: true;
    }
  >;
}

const idKey = (id: string): string => id.slice(0, 15);
const wordsOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Whether each object a lookup may name is written after the record that holds
 * it: the run sends the record without the lookup, and fills it afterwards.
 *
 * @param order - The objects of the plan that hold records, in the order the run writes them.
 */
function namesRecordsWrittenLater(
  objectApiName: string,
  fieldApiName: string,
  order: readonly string[],
  edges: readonly AutopilotEdge[],
): boolean {
  const named = edges.filter(
    (edge) => edge.to === objectApiName && edge.fieldApiName === fieldApiName,
  );
  const own = order.indexOf(objectApiName);
  return named.length > 0 && named.every(({ from }) => order.indexOf(from) > own);
}

/**
 * The fields of an object the target takes no record without: those the run
 * does not write, with how many records it refuses for each, and those it
 * writes that a record of the source may leave empty (`mayBeEmpty`).
 *
 * The run sends what the source answers under the target's own names, so a
 * field is written when the source describes one of that name; one the
 * framework empties goes in empty, but for a picklist, which takes a value of
 * its list, and so does a lookup at records written later. The run writes first
 * what the target requires, so such a lookup is left where a cycle requires one
 * the other way too, which no order fills. A person account's field (`…__pc`)
 * is asked of person accounts alone. An encrypted field the source's user reads
 * masked is one it does not give: the run leaves the mask out, but where the
 * framework makes a value up (`fieldsReadMasked.ts`).
 *
 * @param order - The objects of the plan that hold records, in the order the run writes them.
 * @param masked - The encrypted fields of the object its user reads masked,
 *   asked for one the target requires alone.
 */
async function missingOf(
  objectApiName: string,
  target: readonly TargetField[],
  { scan, rules, graph }: RequiredFieldsPlan,
  order: readonly string[],
  masked: (objectApiName: string) => Promise<readonly string[]>,
): Promise<{ missing: AutopilotRequiredField[]; written: FieldToCount[] }> {
  const records = scan.recordCounts.get(objectApiName) ?? 0;
  const persons = scan.personAccounts.get(ACCOUNT) ?? 0;
  const inSource = new Map(
    scan.objectDescribes.get(objectApiName)?.fields.map((field) => [field.name, field]),
  );
  const emptied = new Set(
    rules
      .filter(
        (rule) =>
          rule.objectApiName === objectApiName && rule.method === 'nullify' && !rule.required,
      )
      .map((rule) => rule.fieldApiName),
  );
  const ruled = new Set(
    rules
      .filter((rule) => rule.objectApiName === objectApiName)
      .map(({ fieldApiName }) => fieldApiName),
  );
  const missing: AutopilotRequiredField[] = [];
  const written: FieldToCount[] = [];
  for (const { name, type, createable, nillable, defaultedOnCreate, picklistValues } of target) {
    if (createable !== true || nillable !== false || defaultedOnCreate === true) continue;
    const personAccountsOnly = objectApiName === ACCOUNT && isPersonAccountField(name);
    if (personAccountsOnly && persons === 0) continue;
    const field: FieldToCount = {
      field: name,
      type: typeof type === 'string' ? type : '',
      ...(personAccountsOnly ? { personAccountsOnly: true as const } : {}),
    };
    const sourced = inSource.get(name);
    // Emptied, a picklist takes the first value of its list the target allows.
    const given =
      takesOneOfItsList(field.type) && picklistValues?.some(({ active }) => active !== false);
    const hidden =
      sourced?.type === ENCRYPTED_FIELD_TYPE &&
      !ruled.has(name) &&
      (await masked(objectApiName)).includes(name);
    const reason =
      !sourced || hidden
        ? 'notInSource'
        : emptied.has(name) && !given
          ? 'emptied'
          : namesRecordsWrittenLater(objectApiName, name, order, graph.edges)
            ? 'requiredCycle'
            : undefined;
    if (reason !== undefined) {
      const of = personAccountsOnly ? persons : records;
      missing.push({ objectApiName, ...field, reason, records: of });
    } else if (sourced && mayBeEmpty(sourced)) {
      written.push(field);
    }
  }
  return { missing, written };
}

/** What of an object's records the run leaves out: all of them, or those whose ids are known. */
type Refused = 'every record' | ReadonlySet<string>;

/**
 * Read the fields only the target requires on the objects of a plan that hold
 * records, and count what stays out of the run for them. What an org would
 * not say is said, and never stops a plan.
 *
 * @returns What the plan says of them, what it says of its picklist values
 *   when those were read, and the requests its reads sent the source: for the
 *   records that leave such a field empty and those under the ones refused,
 *   and for the picklist values.
 */
export async function readRequiredInTarget(
  reads: RequiredFieldsReads,
  of: RequiredFieldsPlan,
): Promise<{
  list: AutopilotPlanRequiredFields;
  picklists?: AutopilotPlanPicklists;
  requests: number;
  picklistRequests: number;
}> {
  const { plan, graph, scan } = of;
  const objects = [...new Set(plan.waves.flatMap((wave) => wave.objects))].filter(
    (name) => (scan.recordCounts.get(name) ?? 0) > 0,
  );
  const notRead: Array<{ objectApiName: string; why: string }> = [];
  const notCounted: Array<{ objectApiName: string; why: string }> = [];
  const missing = new Map<string, AutopilotRequiredField[]>();
  const written = new Map<string, FieldToCount[]>();
  let permissionReads = 0;
  const masked = maskedEncryptedFields(
    viewsEncryptedDataOnce(async (soql) => {
      permissionReads++;
      return [...(await reads.source.query(soql)).records];
    }),
    async (name) => scan.objectDescribes.get(name) ?? { fields: [] },
  );
  await inFlight(
    objects.map((name) => async () => {
      try {
        const fields = await missingOf(name, await reads.targetFields(name), of, objects, masked);
        if (fields.missing.length > 0) missing.set(name, fields.missing);
        if (fields.written.length > 0) written.set(name, fields.written);
      } catch (err: unknown) {
        notRead.push({ objectApiName: name, why: wordsOf(err) });
      }
    }),
    DESCRIBES_IN_FLIGHT,
  );

  const rows = planRowsOf(reads.source, scan);
  const picklists: PlanPicklists | undefined =
    reads.picklists &&
    (await readPlanPicklists(reads.picklists, rows, {
      objects,
      targetFields: reads.targetFields,
      scan,
      rules: of.rules,
    }));
  const picklistRequests = rows.requests();
  const valueRefused: ReadonlyMap<string, RefusedForAValue> = picklists?.refused ?? new Map();
  const empty = await readEmptyInSource(rows, scan, written);
  const { rowsOf } = rows;

  // In the order the run writes them: a lookup at a record written later
  // holds nothing back, its record is written and the lookup filled after.
  // What stays out for sure and what may are the same, but past records that
  // were not read.
  const sure = new Map<string, Refused>();
  const refused = new Map<string, Refused>();
  const leaveOut = (name: string, out: Refused, forSure: Refused = out): void => {
    refused.set(name, out);
    sure.set(name, forSure);
  };
  /** Of an object not read: any of its records may stay out, and which do is not known. */
  const notKnown = (name: string, err: unknown): void => {
    notCounted.push({ objectApiName: name, why: wordsOf(err) });
    leaveOut(name, 'every record', new Set());
  };
  const heldBack: AutopilotHeldBack[] = [];
  const prefixOf = (name: string): string | null | undefined =>
    scan.objectDescribes.get(name)?.keyPrefix;
  const cut = new Set((scan.scope.cutShort ?? []).map((c) => c.objectApiName));
  /** Whether a lookup's value is a record of its parent among those `left` out. */
  const names = (
    left: ReadonlyMap<string, Refused>,
    edge: AutopilotEdge,
    value: unknown,
  ): boolean => {
    const out = left.get(edge.from);
    if (out === undefined || typeof value !== 'string' || value === '') return false;
    if (out !== 'every record') return out.has(idKey(value));
    // A lookup at several objects holds the id of one of them.
    const prefix = prefixOf(edge.from);
    return typeof prefix !== 'string' || prefix === '' || value.startsWith(prefix);
  };
  for (const name of objects) {
    const own = missing.get(name) ?? [];
    const copied = scan.recordCounts.get(name) ?? 0;
    const whole = own.some((field) => field.personAccountsOnly !== true);
    const named = graph.edges.some(
      (edge) => edge.from === name && edge.to !== name && objects.includes(edge.to),
    );
    const edges = graph.edges.filter((edge) => edge.to === name);
    const under = edges.filter((edge) => refused.has(edge.from));
    if (whole) {
      heldBack.push({ objectApiName: name, records: copied });
      // Of a table cut to its first records, or fitted, a lookup may name one
      // the run does not copy, which holds nothing back: told by their ids.
      const ids = scan.parentIds.get(name);
      if (ids) leaveOut(name, new Set(ids.map(idKey)));
      else if (!cut.has(name) || !named) leaveOut(name, 'every record');
      else {
        try {
          const rows = await rowsOf(name, []);
          leaveOut(name, new Set(rows.map((row) => idKey(String(row['Id'])))));
        } catch (err: unknown) {
          notKnown(name, err);
        }
      }
      continue;
    }
    const unread = empty.get(name)?.unread;
    const byValue = new Set([
      ...(valueRefused.get(name)?.ids ?? []),
      ...(empty.get(name)?.ids ?? []),
    ]);
    if (under.length === 0 && own.length === 0 && byValue.size === 0 && !unread) continue;
    // Its own records name one another too: a contact under one held back.
    const read = edges.filter((edge) => refused.has(edge.from) || edge.from === name);
    if (!unread && read.length === 0 && own.length === 0) {
      leaveOut(name, byValue);
      heldBack.push({ objectApiName: name, records: byValue.size });
      continue;
    }
    try {
      if (unread) throw new Error(unread.why);
      const rows = await rowsOf(name, [
        ...read.map((edge) => edge.fieldApiName),
        ...(own.length > 0 ? [PERSON_FLAG] : []),
      ]);
      const out = new Set<string>();
      const forSure = new Set<string>();
      const parents = new Set<string>();
      leaveOut(name, out, forSure);
      for (const row of rows) {
        const id = idKey(String(row['Id']));
        const refusedItself = byValue.has(id) || (own.length > 0 && row[PERSON_FLAG] === true);
        const by = read.find((edge) => names(refused, edge, row[edge.fieldApiName]));
        if (!by && !refusedItself) continue;
        if (by) parents.add(by.from);
        out.add(id);
        if (refusedItself || read.some((edge) => names(sure, edge, row[edge.fieldApiName]))) {
          forSure.add(id);
        }
      }
      if (out.size === 0) refused.delete(name);
      else {
        heldBack.push({
          objectApiName: name,
          records: out.size,
          ...(forSure.size < out.size ? { atLeast: forSure.size } : {}),
          ...(parents.size > 0 ? { under: [...parents] } : {}),
        });
      }
    } catch (err: unknown) {
      // Any of them may name one: all of it at most, and at least those the
      // target refuses for a field of their own, which the scan counted.
      notKnown(name, err);
      const atLeast = Math.max(
        byValue.size,
        unread?.atLeast ?? 0,
        ...own.map((field) => field.records),
      );
      heldBack.push({
        objectApiName: name,
        records: copied,
        ...(atLeast < copied ? { atLeast } : {}),
        ...(under.length > 0 ? { under: [...new Set(under.map((edge) => edge.from))] } : {}),
      });
    }
  }
  const order = new Map(objects.map((name, at) => [name, at]));
  return {
    list: {
      fields: objects.flatMap((name) => [
        ...(missing.get(name) ?? []),
        ...(empty.get(name)?.fields ?? []),
        ...(valueRefused.get(name)?.fields ?? []),
      ]),
      heldBack,
      ...(notRead.length > 0
        ? {
            notRead: notRead.sort(
              (a, b) => (order.get(a.objectApiName) ?? 0) - (order.get(b.objectApiName) ?? 0),
            ),
          }
        : {}),
      ...(notCounted.length > 0 ? { notCounted } : {}),
    },
    ...(picklists ? { picklists: picklists.list } : {}),
    requests: rows.requests() - picklistRequests + permissionReads,
    picklistRequests,
  };
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Why records go without a field, as a line says it. */
const REASON_WORDS: Readonly<Record<AutopilotRequiredField['reason'], string>> = {
  notInSource: 'the source has no field of that name, or hides it from the user the run reads as',
  emptyInSource: 'the source has it too, and leaves it empty',
  emptyNotRead: 'the source has it too, and SandForge could not read which records leave it empty',
  emptied: 'the framework empties it',
  valueNotInTarget: 'the records hold a value its list does not take there',
  requiredCycle:
    'the records it names cannot go in before: the target requires a lookup the other way too, ' +
    'and no order writes both',
};

/**
 * What the command's lines say of a plan's required fields: each field with
 * why records go without it, then the records that stay out, object by
 * object, and what keeps them. Nothing when the target asks no more than the
 * source, and could be asked.
 *
 * @param target - The target, as the command names it.
 */
export function requiredInTargetLines(list: AutopilotPlanRequiredFields, target: string): string[] {
  const lines: string[] = [];
  if (list.fields.length > 0) {
    lines.push(
      `fields ${target} requires that records of this run would go without: it refuses each of ` +
        'them, REQUIRED_FIELD_MISSING, and the run holds back the records that name one',
    );
    for (const field of list.fields) {
      const of = field.personAccountsOnly ? ', of person accounts' : '';
      lines.push(
        `  ${field.objectApiName}.${field.field}${field.type === '' ? '' : ` (${field.type})`}` +
          `${of}: ${REASON_WORDS[field.reason]}` +
          (field.reason === 'valueNotInTarget'
            ? `, on ${plural(field.records, 'record')}`
            : field.reason === 'emptyInSource'
              ? `, on up to ${plural(field.records, 'record')}`
              : field.reason === 'emptyNotRead'
                ? `: ${plural(field.records, 'record')} at most`
                : ''),
      );
    }
    lines.push(
      `  left out for them: ${list.heldBack
        .map(({ objectApiName, records, under }) =>
          under
            ? `up to ${plural(records, `${objectApiName} record`)} naming ${under.join(' or ')}`
            : `up to ${plural(records, `${objectApiName} record`)}`,
        )
        .join('; ')}`,
    );
    for (const { objectApiName, why } of list.notCounted ?? []) {
      lines.push(
        `  the records of ${objectApiName} were not read (${why}): of them, and of those that ` +
          'name one, the count is the most that may stay out',
      );
    }
    lines.push(
      `  to keep them, make the field optional in ${target}, ` +
        (list.fields.some(({ reason }) => reason === 'emptyInSource' || reason === 'emptyNotRead')
          ? 'fill it in the source on the records that leave it empty, '
          : '') +
        (list.fields.some(({ reason }) => reason === 'valueNotInTarget')
          ? 'add to its list the values it does not take, '
          : '') +
        'or copy with sandforge clone, which takes a value for it (defaultValues, in its --config)',
    );
  }
  for (const { objectApiName, why } of list.notRead ?? []) {
    lines.push(
      `fields ${target} requires of ${objectApiName}: not told, it would not describe it (${why})`,
    );
  }
  return lines;
}

/** Records counted per object. */
type ObjectCounts = Array<{ objectApiName: string; count: number }>;

/** What a plan writes once the records left out for a required field are. */
export interface WrittenWithout {
  /** The records written of each object: the least, with `atBest`. */
  objects: ObjectCounts;
  /** The records left out: the most, with `atBest`. */
  leftOut: number;
  /**
   * Set where records that say what stays out were not read: the most the
   * plan writes of each object, the least it leaves out, and the objects
   * whose records were not read.
   */
  atBest?: { objects: ObjectCounts; leftOut: number; notRead: string[] };
}

/** The records a plan writes of each object once those left out for a required field are. */
export function writtenWithout(
  objects: ReadonlyArray<{ objectApiName: string; rows: number }>,
  list: Pick<AutopilotPlanRequiredFields, 'heldBack' | 'notCounted'> | undefined,
): WrittenWithout {
  const held = new Map((list?.heldBack ?? []).map((of) => [of.objectApiName, of]));
  const without = (outOf: (of: AutopilotHeldBack) => number) => {
    const left = objects.map(({ objectApiName, rows }) => {
      const of = held.get(objectApiName);
      return { objectApiName, count: Math.max(0, rows - (of ? outOf(of) : 0)) };
    });
    const leftOut = objects.reduce((sum, { rows }, at) => sum + rows - left[at].count, 0);
    return { objects: left, leftOut };
  };
  const least = without(({ records }) => records);
  const most = without(({ records, atLeast }) => atLeast ?? records);
  if (most.leftOut === least.leftOut) return least;
  const notRead = (list?.notCounted ?? []).map(({ objectApiName }) => objectApiName);
  return { ...least, atBest: { ...most, notRead } };
}
