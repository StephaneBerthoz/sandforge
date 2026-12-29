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
 */

import type {
  AutopilotAnonymizationRule,
  AutopilotEdge,
  AutopilotGraph,
  AutopilotHeldBack,
  AutopilotPlanRequiredFields,
  AutopilotRequiredField,
  ExecutionPlan,
} from '@sandforge/shared';
import { isPersonAccountField } from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { inFlight } from '../forge/TargetAutomationReader.js';
import { queryAllPages, type QueryPage } from '../forge/queryAllPages.js';
import { IDS_PER_READ, type SchemaScanResult } from './SchemaScanner.js';

/** The records of an object read for their lookups at most: past them, any of it may be held back. */
export const ROWS_READ_FOR_HELD_BACK = 50_000;

/** Describes of the target asked at a time. */
const DESCRIBES_IN_FLIGHT = 5;

const ACCOUNT = 'Account';
const PERSON_FLAG = 'IsPersonAccount';

/** What a field of the target's describe says of whether a record may go without it. */
export interface TargetField {
  readonly name: string;
  readonly type?: unknown;
  readonly createable?: boolean | null;
  readonly nillable?: boolean | null;
  readonly defaultedOnCreate?: boolean | null;
}

/** What the plan's required fields are read through. */
export interface RequiredFieldsReads {
  /** The target's fields of an object, as the user the run writes as sees them. */
  targetFields: (objectApiName: string) => Promise<readonly TargetField[]>;
  /** The source, for the lookups of the records under a refused one. */
  source: {
    query: (soql: string) => PromiseLike<QueryPage<Record<string, unknown>>>;
    queryMore?: (url: string) => PromiseLike<QueryPage<Record<string, unknown>>>;
  };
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
 * The fields of an object the target takes no record without and the run does
 * not write, with how many records it refuses for each.
 *
 * The run sends what the source answers under the target's own names, so a
 * field is written when the source describes one of that name; one the
 * framework empties goes in empty. A person account's field (`…__pc`) is
 * asked of person accounts alone.
 */
function missingOf(
  objectApiName: string,
  target: readonly TargetField[],
  { scan, rules }: RequiredFieldsPlan,
): AutopilotRequiredField[] {
  const records = scan.recordCounts.get(objectApiName) ?? 0;
  const persons = scan.personAccounts.get(ACCOUNT) ?? 0;
  const inSource = new Set(scan.objectDescribes.get(objectApiName)?.fields.map((f) => f.name));
  const emptied = new Set(
    rules
      .filter(
        (rule) =>
          rule.objectApiName === objectApiName && rule.method === 'nullify' && !rule.required,
      )
      .map((rule) => rule.fieldApiName),
  );
  return target.flatMap((field): AutopilotRequiredField[] => {
    if (field.createable !== true || field.nillable !== false || field.defaultedOnCreate === true) {
      return [];
    }
    const reason = !inSource.has(field.name)
      ? 'notInSource'
      : emptied.has(field.name)
        ? 'emptied'
        : undefined;
    if (reason === undefined) return [];
    const personAccountsOnly = objectApiName === ACCOUNT && isPersonAccountField(field.name);
    if (personAccountsOnly && persons === 0) return [];
    return [
      {
        objectApiName,
        field: field.name,
        type: typeof field.type === 'string' ? field.type : '',
        reason,
        records: personAccountsOnly ? persons : records,
        ...(personAccountsOnly ? { personAccountsOnly: true as const } : {}),
      },
    ];
  });
}

/** What of an object's records the run leaves out: all of them, or those whose ids are known. */
type Refused = 'every record' | ReadonlySet<string>;

/**
 * Read the fields only the target requires on the objects of a plan that hold
 * records, and count what stays out of the run for them. What an org would
 * not say is said, and never stops a plan.
 *
 * @returns What the plan says of them, and the requests its reads sent the source.
 */
export async function readRequiredInTarget(
  reads: RequiredFieldsReads,
  of: RequiredFieldsPlan,
): Promise<{ list: AutopilotPlanRequiredFields; requests: number }> {
  const { plan, graph, scan } = of;
  const objects = [...new Set(plan.waves.flatMap((wave) => wave.objects))].filter(
    (name) => (scan.recordCounts.get(name) ?? 0) > 0,
  );
  const notRead: Array<{ objectApiName: string; why: string }> = [];
  const notCounted: Array<{ objectApiName: string; why: string }> = [];
  const missing = new Map<string, AutopilotRequiredField[]>();
  await inFlight(
    objects.map((name) => async () => {
      try {
        const fields = missingOf(name, await reads.targetFields(name), of);
        if (fields.length > 0) missing.set(name, fields);
      } catch (err: unknown) {
        notRead.push({ objectApiName: name, why: wordsOf(err) });
      }
    }),
    DESCRIBES_IN_FLIGHT,
  );

  let requests = 0;
  /** The rows of an object the run copies, with `fields`: its table's first by Id, or those read by id. */
  const rowsOf = async (
    name: string,
    fields: readonly string[],
  ): Promise<Record<string, unknown>[]> => {
    const copied = scan.recordCounts.get(name) ?? 0;
    if (copied > ROWS_READ_FOR_HELD_BACK) {
      throw new Error(`${copied} records, more than the ${ROWS_READ_FOR_HELD_BACK} read for it`);
    }
    const select =
      `SELECT ${[...new Set(['Id', ...fields])].map(assertSoqlIdentifier).join(', ')} ` +
      `FROM ${assertSoqlIdentifier(name)}`;
    const { source } = reads;
    const paged = {
      query: async (soql: string) => {
        requests++;
        return source.query(soql);
      },
      queryMore: async (url: string) => {
        if (!source.queryMore) throw new Error('the source gave no way to its next page');
        requests++;
        return source.queryMore(url);
      },
    };
    const ids = scan.parentIds.get(name);
    if (!ids) return (await queryAllPages(paged, `${select} ORDER BY Id`, copied)).records;
    const rows: Record<string, unknown>[] = [];
    for (let at = 0; at < ids.length; at += IDS_PER_READ) {
      const list = ids.slice(at, at + IDS_PER_READ).map((id) => `'${sanitizeSoqlValue(id)}'`);
      const read = await queryAllPages(paged, `${select} WHERE Id IN (${list.join(', ')})`);
      for (const row of read.records) rows.push(row);
    }
    return rows;
  };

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
    if (under.length === 0 && own.length === 0) continue;
    // Its own records name one another too: a contact under one held back.
    const read = edges.filter((edge) => refused.has(edge.from) || edge.from === name);
    try {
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
        const refusedItself = own.length > 0 && row[PERSON_FLAG] === true;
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
      const atLeast = Math.max(0, ...own.map((field) => field.records));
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
      fields: objects.flatMap((name) => missing.get(name) ?? []),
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
    requests,
  };
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Why the run does not write a field, as a line says it. */
const REASON_WORDS: Readonly<Record<AutopilotRequiredField['reason'], string>> = {
  notInSource: 'the source has no field of that name, or hides it from the user the run reads as',
  emptied: 'the framework empties it',
};

/**
 * What the command's lines say of a plan's required fields: each field with
 * why the run does not write it, then the records that stay out, object by
 * object, and what keeps them. Nothing when the target asks no more than the
 * source, and could be asked.
 *
 * @param target - The target, as the command names it.
 */
export function requiredInTargetLines(list: AutopilotPlanRequiredFields, target: string): string[] {
  const lines: string[] = [];
  if (list.fields.length > 0) {
    lines.push(
      `fields ${target} requires that the run does not write: it refuses each record without ` +
        'one, REQUIRED_FIELD_MISSING, and the run holds back the records that name it',
    );
    for (const field of list.fields) {
      const of = field.personAccountsOnly ? ', of person accounts' : '';
      lines.push(
        `  ${field.objectApiName}.${field.field}${field.type === '' ? '' : ` (${field.type})`}` +
          `${of}: ${REASON_WORDS[field.reason]}`,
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
      `  to keep them, make the field optional in ${target}, or copy with sandforge clone, which ` +
        'takes a value for it (defaultValues, in its --config)',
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
