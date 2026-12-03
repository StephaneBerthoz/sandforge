/**
 * The objects an org's own team built, with the records each holds: read for
 * the Seed wizard, which pins them under the objects an empty org is seeded
 * with first, for Home's recommendation, which counts them beside the five
 * standard ones, and for a fill of the org, which opens the wizard on those
 * that hold no record.
 *
 * A developer building an app in a Developer Edition or a scratch org has
 * custom objects of their own, and they stay empty whatever Seed's templates
 * write: CRM Starter fills accounts, contacts and opportunities, and the org's
 * invoices are not among them.
 *
 * One of the org's own objects is a custom object (`__c`) a user may create
 * and query, that is no custom setting and belongs to no managed package —
 * or to the package the org itself builds, whose namespace a namespaced
 * scratch org gives every object of its own. Events, big, external and
 * Data Cloud objects, metadata types, shares and change events end otherwise
 * than in `__c`, and no seed writes them as records.
 *
 * Its records are read, not counted: `SELECT Id … LIMIT` the bound, five
 * statements to a composite. A count of a large object reads all its rows to
 * say a number past which nothing here differs, and the org's
 * `/limits/recordCount` lags behind a write — it cannot say alone that an
 * object is empty.
 */

import type { Connection } from 'jsforce';
import { OWN_OBJECT_COUNT_BOUND, OWN_OBJECTS_COUNTED, type OrgOwnObject } from '@sandforge/shared';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { namespaceOf } from '../checkpoint/checkpointScope.js';
import { compositeConnectionOf, compositeReader } from '../checkpoint/compositeQueries.js';
import { sweepCountsOf } from '../forge/ForgeRunSweep.js';

/** An object of the org's global describe, with the flags read here. */
export interface GlobalObjectEntry {
  name: string;
  label: string;
  custom?: boolean;
  createable?: boolean;
  queryable?: boolean;
  customSetting?: boolean;
}

/** What the read needs of the org. */
export interface OwnObjectsOrg {
  /** Its global describe. */
  describeGlobal(): Promise<{ sobjects: readonly GlobalObjectEntry[] }>;
  /** A query's first page: the org's namespace, from `Organization`. */
  query(soql: string): Promise<{ records: ReadonlyArray<Record<string, unknown>> }>;
  /** The rows each statement reads, in their order, or why the org refused it. */
  counts(statements: readonly string[]): Promise<Array<number | { reason: string }>>;
}

/**
 * The org's own objects in its global describe, in code-unit order of their
 * names, so that the same org lists them alike on any machine.
 *
 * @param namespace - The namespace the org builds its own package under, if any.
 */
export function ownObjectsOf(
  sobjects: readonly GlobalObjectEntry[],
  namespace?: string,
): Array<{ apiName: string; label: string }> {
  const own = namespace?.toLowerCase();
  return sobjects
    .filter(
      (object) =>
        object.custom === true &&
        object.createable === true &&
        object.queryable !== false &&
        object.customSetting !== true &&
        object.name.endsWith('__c'),
    )
    .filter((object) => {
      const prefix = namespaceOf(object.name);
      return prefix === undefined || prefix.toLowerCase() === own;
    })
    .map((object) => ({ apiName: object.name, label: object.label }))
    .sort((a, b) => (a.apiName < b.apiName ? -1 : a.apiName > b.apiName ? 1 : 0));
}

/** The namespace the org builds its own package under, or undefined: none, or the org would not say. */
async function orgNamespace(org: OwnObjectsOrg): Promise<string | undefined> {
  try {
    const answer = await org.query('SELECT NamespacePrefix FROM Organization LIMIT 1');
    const prefix = answer.records[0]?.['NamespacePrefix'];
    return typeof prefix === 'string' && prefix !== '' ? prefix : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The org's own objects, the first {@link OWN_OBJECTS_COUNTED} with their
 * records read up to {@link OWN_OBJECT_COUNT_BOUND}, the others listed
 * without them. An object the org refused to read is listed without its
 * records too: an unknown count is no empty object.
 */
export async function readOrgOwnObjects(org: OwnObjectsOrg): Promise<OrgOwnObject[]> {
  const [{ sobjects }, namespace] = await Promise.all([org.describeGlobal(), orgNamespace(org)]);
  const own = ownObjectsOf(sobjects, namespace);
  if (own.length === 0) return [];
  const counted = own.slice(0, OWN_OBJECTS_COUNTED);
  const rows = await org.counts(
    counted.map(
      ({ apiName }) =>
        `SELECT Id FROM ${assertSoqlIdentifier(apiName)} LIMIT ${OWN_OBJECT_COUNT_BOUND}`,
    ),
  );
  return own.map((object, index) => {
    const read = rows[index];
    return typeof read === 'number'
      ? { ...object, records: Math.min(read, OWN_OBJECT_COUNT_BOUND) }
      : object;
  });
}

/**
 * The org a jsforce connection reaches, as the read needs it: its counts five
 * to a composite, which costs the org one request of its day as one query
 * does, three composites in flight.
 */
export function ownObjectsOrgOf(conn: Connection, signal?: AbortSignal): OwnObjectsOrg {
  return {
    describeGlobal: async () => await conn.describeGlobal(),
    query: async (soql) => await conn.query<Record<string, unknown>>(soql),
    counts: sweepCountsOf(compositeReader(compositeConnectionOf(conn), signal)),
  };
}
