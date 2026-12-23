/**
 * The Apex test class of a clone of one record, from the org that holds it:
 * the clone's rows read and prepared as a run would, anonymized, into a
 * rehearsal's writer, which writes nothing, then written as a class
 * (`apexTestClassOf`). The org is read and never written.
 */
import {
  RECORD_TYPE_NAMES_SOQL,
  parseNamespacedRecordTypes,
} from '../../../core/metadata/recordTypeNames.js';
import { RehearsalWriter, type RehearsedRow } from '../rehearsal/RehearsalWriter.js';
import {
  APEX_TEST_CLASS_MAX_ROWS,
  apexTestClassOf,
  type ApexFieldFacts,
  type ApexTestClass,
} from './apexTestClass.js';

/** The standard price book, which a test reaches by `Test.getStandardPricebookId()`. */
export const STANDARD_PRICEBOOK_SOQL = 'SELECT Id FROM Pricebook2 WHERE IsStandard = true LIMIT 1';

/** What the class of a record is made with: the org's reads, and the clone run on a writer. */
export interface RecordAsApexDeps {
  /**
   * Run the clone of the record into `writer` as a run would, anonymizing
   * every personal field; resolve with what the run said it anonymized,
   * absent when it anonymized nothing.
   */
  prepare: (writer: RehearsalWriter) => Promise<{ anonymizedAsWritten?: unknown }>;
  /** The org's key prefix of an object; `null` when it gives none. */
  keyPrefixOf: (objectApiName: string) => Promise<string | null>;
  /** The org's fields of an object, as the run's describe gives them. */
  describeFields: (objectApiName: string) => Promise<readonly ApexFieldFacts[]>;
  /** One statement read from the org. */
  query: (soql: string) => Promise<Record<string, unknown>[]>;
  /** The org's API version, `62.0`. */
  apiVersion: string;
}

/** Whether a value of one of the rows names `field` with a record the class does not create. */
function namesAnOrgRecord(
  rows: readonly RehearsedRow[],
  updated: ReadonlyArray<{ fields: Record<string, unknown> }>,
  field: string,
  writer: RehearsalWriter,
): boolean {
  return [...rows, ...updated].some(({ fields }) => {
    const value = fields[field];
    return typeof value === 'string' && value !== '' && !writer.rowOf(value);
  });
}

/**
 * The Apex test class named `className` of what the clone `deps.prepare`
 * runs would create, or why none: a clone that anonymized nothing is
 * refused, a class holding the org's personal data as read going into a
 * repository.
 */
export async function recordAsApexClass(
  deps: RecordAsApexDeps,
  className: string,
): Promise<ApexTestClass> {
  const writer = new RehearsalWriter(deps.keyPrefixOf);
  const run = await deps.prepare(writer);
  const { rows, updated } = writer;
  if (run.anonymizedAsWritten === undefined) {
    return {
      ok: false,
      code: 'APEX_NOT_ANONYMIZED',
      message:
        'The clone did not anonymize the records, and the class would hold the personal data of ' +
        'the org as read. No class was written.',
    };
  }
  const base = {
    className,
    apiVersion: deps.apiVersion,
    rows,
    updated,
    personContactOf: (value: unknown) => writer.personContactOf(value),
  };
  // Refused on its rows alone, before any describe is sent.
  if (rows.length === 0 || rows.length > APEX_TEST_CLASS_MAX_ROWS) {
    return apexTestClassOf({ ...base, fieldsOf: new Map(), recordTypes: [] });
  }
  const objects = [...new Set([...rows, ...updated].map((row) => row.objectApiName))];
  const fieldsOf = new Map<string, readonly ApexFieldFacts[]>();
  for (const objectApiName of objects) {
    fieldsOf.set(objectApiName, await deps.describeFields(objectApiName));
  }
  // Read only when a row names one; unread, each is left out and named.
  const recordTypes = namesAnOrgRecord(rows, updated, 'RecordTypeId', writer)
    ? parseNamespacedRecordTypes(await deps.query(RECORD_TYPE_NAMES_SOQL).catch(() => []))
    : [];
  const pricebook = namesAnOrgRecord(rows, updated, 'Pricebook2Id', writer)
    ? (await deps.query(STANDARD_PRICEBOOK_SOQL).catch(() => []))[0]?.['Id']
    : undefined;
  return apexTestClassOf({
    ...base,
    fieldsOf,
    recordTypes,
    ...(typeof pricebook === 'string' ? { standardPricebookId: pricebook } : {}),
  });
}
