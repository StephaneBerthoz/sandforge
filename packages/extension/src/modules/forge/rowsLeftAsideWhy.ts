/**
 * Why a clone of the whole org or a sample leaves a row aside: a lookup it may
 * not leave empty names a record that is not in the target, and what became of
 * that record.
 */

import type { UnavailableRecordTypeUse } from '../../core/metadata/recordTypeAvailability.js';

/** A row held back for want of its parent: the lookup, and the object its parent belongs to. */
export interface ParentNotWritten {
  field: string;
  parentObject: string;
  /**
   * Set when the parent is outside the run, and the target holds no record of
   * the id the lookup names: see `rowsWhoseParentTheTargetLacks`.
   */
  notInTarget?: true;
  /**
   * Why, when the run looked for the parent in the target itself and found
   * none to write the row with: the user of an opportunity's team member or
   * split, and a split's type (`opportunityTeamOf`).
   */
  reason?: string;
  /**
   * Set on a row of a clone of the whole org held back for its record type,
   * closed to the user the run writes as or one the target has none of
   * (`unmapped`): the record type, `parentObject` its API name. Said as the
   * whole object held back for it is.
   */
  recordType?: UnavailableRecordTypeUse;
  /** The record it needs, and what the target refused that one with: see `RecordsNotWritten`. */
  parentRefused?: string;
}

/**
 * What `heldInTheOrg` holds of an id the source does not hold: rows naming it
 * are left aside (`rowsHeldInTheWholeOrg`).
 */
export const NOT_IN_THE_SOURCE: ParentNotWritten = {
  field: '',
  parentObject: '',
  reason: 'the source does not hold it',
};

/** Why a row whose `field` names a record the source does not hold is left aside. */
export function notInTheSource(field: string, parent: string): string {
  return `${field} may not be left empty, and names a ${parent} record the source does not hold`;
}

/**
 * What `heldInTheOrg` holds of an id the source holds outside the filter its
 * object is read through, which the run does not copy: rows naming it are
 * left aside (`rowsHeldInTheWholeOrg`).
 */
export const OUTSIDE_THE_FILTER: ParentNotWritten = {
  field: '',
  parentObject: '',
  reason: "the source holds it outside its object's filter",
};

/** Why a row whose `field` names a record outside the filter of its object `parent` is left aside. */
export function outsideTheFilter(field: string, parent: string): string {
  return `${field} may not be left empty, and names a ${parent} record outside the ${parent} filter`;
}

/** Why a row of a sample whose `field` names a record outside its plan is held back. */
export function changedSinceTheSample(field: string, parent: string): string {
  return (
    `${field} may not be left empty, and names a ${parent} record outside the sample: ` +
    'changed since the sample'
  );
}

/** Why a row of a sample whose `field` names a record gone from the source since its plan is left aside. */
export function goneSinceTheSample(field: string, parent: string): string {
  return `${field} may not be left empty, and names a ${parent} record gone from the source since the sample`;
}

/** Why a row whose `field` names a record left aside is left aside with it. */
export function leftAsideUnder(field: string, parent: string): string {
  return `${field} may not be left empty, and names a ${parent} record left aside`;
}
