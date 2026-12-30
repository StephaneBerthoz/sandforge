/**
 * The lines a Sync run, or a Real-Time session, keeps one record in
 * (`syncOverwrites`): one for each call that wrote fields of it no line held
 * yet, and one more when the target refused a call and what the record held
 * had changed by the one that went in its place. That one holds what the run
 * wrote over: the value someone gave the record meanwhile was in no backup, and
 * the removal of the run put back the one before it.
 *
 * So each field is given back as the last line that holds it kept it, by the
 * removal of the run (`SyncRunRestore`) and the Restore tab of DataOps
 * (`mergedById`) alike. But for a relation of a contact to another account,
 * kept whole before the run deleted it (`relationsTaken`): what that line holds
 * may be what the run had written.
 */

import { ACCOUNT_FIELD } from '../../core/common/directRelations.js';
import { CONTACT_FIELD } from '../../core/common/platformRecords.js';

/** The ids of `AccountContactRelation`, in every org. */
const RELATION_PREFIX = '07k';

/** Whether the values of `line` take the place of those an earlier line holds of its record. */
export function laterStands(line: Readonly<Record<string, unknown>>): boolean {
  const whole = typeof line[CONTACT_FIELD] === 'string' && typeof line[ACCOUNT_FIELD] === 'string';
  return !whole || !String(line['Id']).startsWith(RELATION_PREFIX);
}
