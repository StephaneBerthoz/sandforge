/**
 * The record types of a plan's objects matched between its two orgs, by
 * object, namespace and API name: what a record's `RecordTypeId` goes in as,
 * and what says which picklist values it may go in with.
 */

import { sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import {
  RECORD_TYPES_SOQL,
  RecordTypeMapper,
  namespaceMismatches,
  namespaceMismatchWarning,
  parseRecordTypeRows,
  type RecordTypeInfo,
  type RecordTypeMapping,
} from '../sync/RecordTypeMapper.js';

/** A query of an org, its rows in one page. */
type Query = (soql: string) => Promise<readonly Record<string, unknown>[]>;

/** The record types two orgs hold of the same objects, matched. */
export interface MatchedRecordTypes {
  /** Source record type to target record type. */
  readonly mappings: RecordTypeMapping[];
  /** The target's, with their namespace. */
  readonly targetTypes: RecordTypeInfo[];
  /** Those the two orgs hold under another namespace, each in a sentence. */
  readonly warnings: string[];
}

/**
 * Match the record types of `objects` between two orgs, in one request of each.
 *
 * @throws When either org cannot say.
 */
export async function matchRecordTypes(
  objects: readonly string[],
  source: Query,
  target: Query,
): Promise<MatchedRecordTypes> {
  // Bounded to the plan's objects: each query then answers in one page.
  const soql =
    `${RECORD_TYPES_SOQL} AND SobjectType IN ` +
    `(${objects.map((name) => `'${sanitizeSoqlValue(name)}'`).join(', ')})`;
  const [sourceRows, targetRows] = await Promise.all([source(soql), target(soql)]);
  const sourceTypes = parseRecordTypeRows(sourceRows);
  const targetTypes = parseRecordTypeRows(targetRows);
  return {
    mappings: new RecordTypeMapper().buildMapping(sourceTypes, targetTypes),
    targetTypes,
    warnings: namespaceMismatches(sourceTypes, targetTypes).map(namespaceMismatchWarning),
  };
}
