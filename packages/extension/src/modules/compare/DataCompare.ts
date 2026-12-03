/**
 * The records of two orgs compared, for Org overview's Data section and
 * `sandforge compare --op data`: what the target lacks of the source's data
 * to work with, said by counts and names, never by a value.
 *
 * Compare read the two orgs' metadata, their objects, the names of their
 * permission sets and five fields of their Organization, and none of their
 * records. A developer sandbox with no record, without the record types the
 * source's records use, its custom settings empty and person accounts off
 * came out alike on everything that fails a test there; the gaps were found
 * by a clone, object by object, once a root was picked.
 *
 * Four reads, each of both orgs:
 *
 * - each object's records, by the org's own figures (`/limits/recordCount`,
 *   one request): equal to a `SELECT COUNT()` on an org at rest, as read on a
 *   test org, and not known to keep up with a write, so they are said
 *   approximate. The objects listed are those a clone of the whole org
 *   writes (`wholeOrgCandidates`): the org's own bookkeeping, setup and logs
 *   lead the raw figures and are no data anybody fills. An object the source
 *   holds records of and the target none is counted again in both
 *   (`SELECT COUNT()`), the most records first, up to {@link RECOUNT_BOUND};
 * - the features that decide whether a record goes in, from the fields of
 *   Account's describe: person accounts (`IsPersonAccount`), several
 *   currencies (`CurrencyIsoCode`) and state and country picklists
 *   (`BillingCountryCode`, `BillingStateCode`); and, when both hold several
 *   currencies, those the source holds active and the target does not;
 * - the record types the source's records use (`GROUP BY RecordTypeId`, an
 *   object with records and record types at a time, up to
 *   {@link RECORD_TYPE_OBJECTS_BOUND}) that the target lacks or holds
 *   inactive, by developer name: an id never leaves this module. That the
 *   target lacks one is already in a diff of `RecordType`; that the source's
 *   records use it is what only the records say;
 * - the rows of each custom setting, which the global describe flags, by a
 *   count in each org: configuration a clone writes only when asked, whose
 *   emptiness a count is enough to see.
 *
 * Nothing is written, and nothing is kept between two reads.
 */

import type { Connection } from 'jsforce';
import { COMPARE_DATA_BOUNDS } from '@sandforge/shared';
import type {
  CompareDataComparison,
  CompareDataCustomSetting,
  CompareDataFeature,
  CompareDataFeatureName,
  CompareDataFeatureState,
  CompareDataObject,
  CompareDataRecordType,
  CompareDataTraits,
} from '@sandforge/shared';
import { queryAll } from '../../core/common/soqlQueryHelper.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { CURRENCY_TYPES_SOQL, orgCurrenciesOf } from '../../core/common/recordCurrencies.js';
import { ACCOUNT } from '../../core/common/platformRecords.js';
import { globalObjectSchema, type GlobalObject } from '../checkpoint/checkpointScope.js';
import { inPool } from '../dataops/RecordRemoval.js';
import { recordCountsOf } from '../forge/WholeOrgDiscovery.js';
import { wholeOrgCandidates } from '../forge/wholeOrgScope.js';

/** The objects the source holds records of and the target none, counted again in both. */
const RECOUNT_BOUND = COMPARE_DATA_BOUNDS.recounted;

/** The objects whose records the source groups by record type, most records first. */
const RECORD_TYPE_OBJECTS_BOUND = COMPARE_DATA_BOUNDS.groupedByRecordType;

/** The custom settings counted, by name. */
const CUSTOM_SETTINGS_BOUND = COMPARE_DATA_BOUNDS.customSettings;

/** Counts and groupings in flight in one org at a time. */
const IN_FLIGHT = 5;

/** What a comparison of the data reads of one org. */
export interface DataCompareOrg {
  /** The org's global describe. */
  describeGlobal(): Promise<readonly GlobalObject[]>;
  /** The org's answer to `/limits/recordCount`, as it gave it. */
  recordCounts(): Promise<unknown>;
  /** The names of the fields of an object's describe. */
  fieldsOf(objectApiName: string): Promise<readonly string[]>;
  /** Every row a query answers. */
  query(soql: string): Promise<ReadonlyArray<Record<string, unknown>>>;
  /** What a `SELECT COUNT()` answers. */
  count(soql: string): Promise<number>;
}

/** The fields of Account that say each feature is on, any one of them. */
const FEATURE_FIELDS: Readonly<Record<CompareDataFeatureName, readonly string[]>> = {
  personAccounts: ['IsPersonAccount'],
  multiCurrency: ['CurrencyIsoCode'],
  stateCountryPicklists: ['BillingCountryCode', 'BillingStateCode'],
};

/** Every record type of an org: what its records' ids name, by object and developer name. */
const RECORD_TYPES_SOQL =
  'SELECT Id, SobjectType, DeveloperName, NamespacePrefix, IsActive FROM RecordType';

/**
 * {@link DataCompareOrg} over a jsforce connection.
 *
 * @param conn - The org's connection.
 */
export function dataCompareOrgOf(conn: Connection): DataCompareOrg {
  return {
    describeGlobal: async () => {
      const described = await conn.describeGlobal();
      const objects: GlobalObject[] = [];
      for (const entry of described.sobjects as unknown[]) {
        const read = globalObjectSchema.safeParse(entry);
        if (read.success) objects.push(read.data);
      }
      return objects;
    },
    recordCounts: () => conn.request<unknown>(`/services/data/v${conn.version}/limits/recordCount`),
    fieldsOf: async (objectApiName) =>
      (await conn.describe(objectApiName)).fields.map((field) => field.name),
    query: (soql) => queryAll(conn, soql),
    count: async (soql) => (await conn.query(soql)).totalSize,
  };
}

/** Each object's figure in an org, by its name in lower case. */
function figuresOf(answer: unknown, side: 'source' | 'target'): ReadonlyMap<string, number> {
  const figures = recordCountsOf(answer);
  if (!figures) {
    throw new Error(
      `The ${side} org answered its record counts in no form known: nothing was compared.`,
    );
  }
  return new Map([...figures].map(([name, count]) => [name.toLowerCase(), count]));
}

/** Most records in the source first, then by name, so the same orgs give the same list. */
function bySourceRecords(a: CompareDataObject, b: CompareDataObject): number {
  return b.source - a.source || (a.objectApiName < b.objectApiName ? -1 : 1);
}

/**
 * Count again, in both orgs, each object the source holds records of and the
 * target none, up to {@link RECOUNT_BOUND}, the most records first. An object
 * either org would not count keeps both figures, approximate.
 *
 * @returns How many such objects keep their approximations.
 */
async function recountGaps(
  objects: CompareDataObject[],
  source: DataCompareOrg,
  target: DataCompareOrg,
): Promise<number> {
  const gaps = objects.filter((o) => o.source > 0 && o.target === 0).sort(bySourceRecords);
  const recounted = gaps.slice(0, RECOUNT_BOUND);
  const done = await inPool(
    recounted.map((object) => async (): Promise<boolean> => {
      const soql = `SELECT COUNT() FROM ${assertSoqlIdentifier(object.objectApiName)}`;
      try {
        const [inSource, inTarget] = await Promise.all([source.count(soql), target.count(soql)]);
        object.source = inSource;
        object.target = inTarget;
        object.counted = true;
        return true;
      } catch {
        return false;
      }
    }),
    IN_FLIGHT,
  );
  return gaps.length - done.filter(Boolean).length;
}

/** Whether `fields` say a feature is on, or unread when the describe was refused. */
function featureOf(
  fields: readonly string[] | undefined,
  names: readonly string[],
): CompareDataFeatureState {
  if (fields === undefined) return 'unread';
  return names.some((name) => fields.includes(name)) ? 'on' : 'off';
}

/** The fields of Account's describe, or nothing when the org refused it. */
async function accountFieldsOf(org: DataCompareOrg): Promise<readonly string[] | undefined> {
  try {
    return await org.fieldsOf(ACCOUNT);
  } catch {
    return undefined;
  }
}

/** The currencies an org holds active, or nothing when it would not say. */
async function activeCurrenciesOf(org: DataCompareOrg): Promise<ReadonlySet<string> | undefined> {
  try {
    return orgCurrenciesOf(await org.query(CURRENCY_TYPES_SOQL))?.active;
  } catch {
    return undefined;
  }
}

/** The features of both orgs, and the currencies the source holds active and the target does not. */
async function traitsOf(
  source: DataCompareOrg,
  target: DataCompareOrg,
): Promise<CompareDataTraits> {
  const [inSource, inTarget] = await Promise.all([
    accountFieldsOf(source),
    accountFieldsOf(target),
  ]);
  const feature = (names: readonly string[]): CompareDataFeature => ({
    source: featureOf(inSource, names),
    target: featureOf(inTarget, names),
  });
  const traits = {
    personAccounts: feature(FEATURE_FIELDS.personAccounts),
    multiCurrency: feature(FEATURE_FIELDS.multiCurrency),
    stateCountryPicklists: feature(FEATURE_FIELDS.stateCountryPicklists),
  };
  let currenciesInactiveInTarget: string[] | null = null;
  if (traits.multiCurrency.source === 'on' && traits.multiCurrency.target === 'on') {
    const [active, held] = await Promise.all([
      activeCurrenciesOf(source),
      activeCurrenciesOf(target),
    ]);
    if (active && held) currenciesInactiveInTarget = [...active].filter((c) => !held.has(c)).sort();
  }
  return { ...traits, currenciesInactiveInTarget };
}

/** A record type of an org, as its rows of `RecordType` name it. */
interface RecordTypeRow {
  id: string;
  objectApiName: string;
  name: string;
  active: boolean;
}

/** The record types of an org's rows, those that name an object and a developer name. */
function recordTypeRowsOf(rows: ReadonlyArray<Record<string, unknown>>): RecordTypeRow[] {
  const read: RecordTypeRow[] = [];
  for (const row of rows) {
    const { Id, SobjectType, DeveloperName, NamespacePrefix, IsActive } = row;
    if (typeof Id !== 'string' || typeof SobjectType !== 'string') continue;
    if (typeof DeveloperName !== 'string') continue;
    const prefix =
      typeof NamespacePrefix === 'string' && NamespacePrefix !== '' ? NamespacePrefix : '';
    read.push({
      id: Id,
      objectApiName: SobjectType,
      name: prefix ? `${prefix}__${DeveloperName}` : DeveloperName,
      active: IsActive === true || IsActive === 'true',
    });
  }
  return read;
}

/** A record type's key in either org: its object and its name, in lower case. */
function recordTypeKey(objectApiName: string, name: string): string {
  return `${objectApiName.toLowerCase()}|${name.toLowerCase()}`;
}

/** A count a grouping answers, as jsforce gives it: a number, or its text. */
function countOf(value: unknown): number {
  const read = typeof value === 'string' ? Number(value) : value;
  return typeof read === 'number' && Number.isFinite(read) ? read : 0;
}

/**
 * The record types the source's records use that the target lacks or holds
 * inactive, and the objects whose records were not grouped; none when either
 * org's record types could not be read.
 *
 * @param objects - The objects listed, the source's records of each.
 */
async function recordTypesOf(
  objects: readonly CompareDataObject[],
  source: DataCompareOrg,
  target: DataCompareOrg,
): Promise<Pick<CompareDataComparison, 'recordTypes' | 'recordTypesUnread'>> {
  let inSource: RecordTypeRow[];
  let inTarget: RecordTypeRow[];
  try {
    [inSource, inTarget] = (
      await Promise.all([source.query(RECORD_TYPES_SOQL), target.query(RECORD_TYPES_SOQL)])
    ).map(recordTypeRowsOf);
  } catch {
    return { recordTypes: null, recordTypesUnread: [] };
  }
  const sourceById = new Map(inSource.map((rt) => [rt.id, rt]));
  const targetByKey = new Map(inTarget.map((rt) => [recordTypeKey(rt.objectApiName, rt.name), rt]));
  const typed = new Set(inSource.map((rt) => rt.objectApiName.toLowerCase()));
  const grouped = objects
    .filter((o) => o.source > 0 && typed.has(o.objectApiName.toLowerCase()))
    .sort(bySourceRecords);
  const unread = grouped.slice(RECORD_TYPE_OBJECTS_BOUND).map((o) => o.objectApiName);
  const found: CompareDataRecordType[] = [];
  await inPool(
    grouped.slice(0, RECORD_TYPE_OBJECTS_BOUND).map((object) => async (): Promise<void> => {
      let rows: ReadonlyArray<Record<string, unknown>>;
      try {
        rows = await source.query(
          `SELECT RecordTypeId, COUNT(Id) n FROM ${assertSoqlIdentifier(object.objectApiName)} ` +
            'GROUP BY RecordTypeId',
        );
      } catch {
        unread.push(object.objectApiName);
        return;
      }
      for (const row of rows) {
        const used =
          typeof row.RecordTypeId === 'string' ? sourceById.get(row.RecordTypeId) : undefined;
        const records = countOf(row.n);
        if (used === undefined || records === 0) continue;
        const held = targetByKey.get(recordTypeKey(used.objectApiName, used.name));
        if (held?.active === true) continue;
        found.push({
          objectApiName: object.objectApiName,
          recordType: used.name,
          sourceRecords: records,
          inTarget: held === undefined ? 'absent' : 'inactive',
        });
      }
    }),
    IN_FLIGHT,
  );
  found.sort(
    (a, b) => a.objectApiName.localeCompare(b.objectApiName) || b.sourceRecords - a.sourceRecords,
  );
  return { recordTypes: found, recordTypesUnread: unread.sort() };
}

/** A count, or nothing when the org refused it. */
async function countOrNothing(
  org: DataCompareOrg,
  objectApiName: string,
): Promise<number | undefined> {
  try {
    return await org.count(`SELECT COUNT() FROM ${assertSoqlIdentifier(objectApiName)}`);
  } catch {
    return undefined;
  }
}

/**
 * The custom settings the source holds rows of, with the target's rows of
 * each, those it lacks or holds none of first; and how many of the source's
 * were left uncounted, past {@link CUSTOM_SETTINGS_BOUND} or refused.
 */
async function customSettingsOf(
  sourceObjects: readonly GlobalObject[],
  targetObjects: readonly GlobalObject[],
  source: DataCompareOrg,
  target: DataCompareOrg,
): Promise<Pick<CompareDataComparison, 'customSettings' | 'customSettingsUncounted'>> {
  const settings = sourceObjects
    .filter((o) => o.customSetting === true && o.queryable !== false)
    .map((o) => o.name)
    .sort();
  const inTarget = new Set(
    targetObjects.filter((o) => o.customSetting === true).map((o) => o.name.toLowerCase()),
  );
  const counted = settings.slice(0, CUSTOM_SETTINGS_BOUND);
  let uncounted = settings.length - counted.length;
  const read = await inPool(
    counted.map((name) => async (): Promise<CompareDataCustomSetting | undefined> => {
      const rows = await countOrNothing(source, name);
      if (rows === undefined) {
        uncounted += 1;
        return undefined;
      }
      if (rows === 0) return undefined;
      if (!inTarget.has(name.toLowerCase()))
        return { objectApiName: name, source: rows, target: 'absent' };
      return {
        objectApiName: name,
        source: rows,
        target: (await countOrNothing(target, name)) ?? 'unread',
      };
    }),
    IN_FLIGHT,
  );
  const lacking = (s: CompareDataCustomSetting): boolean => s.target === 'absent' || s.target === 0;
  const customSettings = read
    .filter((s): s is CompareDataCustomSetting => s !== undefined)
    .sort(
      (a, b) =>
        Number(lacking(b)) - Number(lacking(a)) || (a.objectApiName < b.objectApiName ? -1 : 1),
    );
  return { customSettings, customSettingsUncounted: uncounted };
}

/**
 * Compare the records of `source` and `target`.
 *
 * @param now - The clock the comparison is dated by.
 */
export async function compareData(
  source: DataCompareOrg,
  target: DataCompareOrg,
  now: () => Date = () => new Date(),
): Promise<CompareDataComparison> {
  const [sourceObjects, targetObjects, sourceCounts, targetCounts] = await Promise.all([
    source.describeGlobal(),
    target.describeGlobal(),
    source.recordCounts(),
    target.recordCounts(),
  ]);
  const inSource = figuresOf(sourceCounts, 'source');
  const inTarget = figuresOf(targetCounts, 'target');
  const { candidates } = wholeOrgCandidates(sourceObjects, targetObjects, []);
  const objects: CompareDataObject[] = candidates
    .map((objectApiName) => ({
      objectApiName,
      source: inSource.get(objectApiName.toLowerCase()) ?? 0,
      target: inTarget.get(objectApiName.toLowerCase()) ?? 0,
      counted: false,
    }))
    .filter((o) => o.source > 0 || o.target > 0);
  const notRecounted = await recountGaps(objects, source, target);
  const empty = (o: CompareDataObject): boolean => o.source > 0 && o.target === 0;
  objects.sort((a, b) => Number(empty(b)) - Number(empty(a)) || bySourceRecords(a, b));

  const [traits, recordTypes, customSettings] = await Promise.all([
    traitsOf(source, target),
    recordTypesOf(objects, source, target),
    customSettingsOf(sourceObjects, targetObjects, source, target),
  ]);
  return {
    objects,
    notRecounted,
    traits,
    ...recordTypes,
    ...customSettings,
    readAt: now().toISOString(),
  };
}
