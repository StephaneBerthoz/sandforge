/**
 * The objects an org's own team built — custom objects, not a managed
 * package's — with the records each holds, counted up to a bound.
 *
 * They are what a developer building an app in a Developer Edition or a
 * scratch org works in, and what no Seed template writes: CRM Starter fills
 * accounts, contacts and opportunities, and the org's invoices stayed empty.
 * The recommendation counted five standard objects, and the wizard listed a
 * custom object somewhere in the six hundred the org lets a user create.
 */

import { SAMPLE_DATA_CEILING } from './smart-action.types.js';

/**
 * The most records counted of each object: a read of this many rows at most.
 * An object holding this many holds at least as many, and is no object to
 * fill, as the recommendation's ceiling says of a standard one. Not the org's
 * `/limits/recordCount`, whose figure lags behind a write and cannot say alone
 * that an object is empty.
 */
export const OWN_OBJECT_COUNT_BOUND = SAMPLE_DATA_CEILING;

/**
 * The most objects whose records are counted, in name order: one request of
 * the org's day for every five. Past them an object is listed without its
 * records.
 */
export const OWN_OBJECTS_COUNTED = 50;

/** One of the org's own objects, as the org describes it, with its records counted. */
export interface OrgOwnObject {
  /** Its API name: `Invoice__c`. */
  apiName: string;
  /** Its label, as the org gives it. */
  label: string;
  /**
   * Its records, up to {@link OWN_OBJECT_COUNT_BOUND}, which then means as
   * many or more; absent when they were not counted — past
   * {@link OWN_OBJECTS_COUNTED} objects, or a read the org refused.
   */
  records?: number;
}

/**
 * The objects among `objects` counted at no record, in the order given:
 * those a fill of the org opens Seed's wizard on. An object whose records were
 * not counted is not one of them.
 */
export function emptyOwnObjects(objects: readonly OrgOwnObject[]): string[] {
  return objects.filter((object) => object.records === 0).map((object) => object.apiName);
}
