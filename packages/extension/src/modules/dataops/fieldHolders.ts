/**
 * Which records of an object can hold a field, where not every one can.
 *
 * An account of an org with person accounts carries the fields of its person
 * accounts beside its own -- the name parts, `PersonEmail`, the custom fields
 * of the contact as `__pc` --, and a company holds none of them: null, and
 * refused from a write. Counted among every account, a field the org requires
 * of its contacts read as a required field left empty by each company, and a
 * lookup nearly every person fills made orphans of the companies, which a
 * cleanup offers to delete.
 */

import {
  ACCOUNT,
  isPersonAccountField,
  PERSON_ACCOUNT_FLAG,
} from '../../core/common/platformRecords.js';
import type { DescribedObject } from './DataQualityScanner.js';

/**
 * The SOQL condition of the records that can hold a field, or undefined when
 * every record can. An org without person accounts has no flag to tell them
 * by, and none of these fields.
 */
export function holdersOf(
  object: Pick<DescribedObject, 'name' | 'fields'>,
  fieldApiName: string,
): string | undefined {
  if (object.name !== ACCOUNT || !isPersonAccountField(fieldApiName)) return undefined;
  const flag = object.fields.find((f) => f.name === PERSON_ACCOUNT_FLAG);
  return flag?.filterable === true ? `${PERSON_ACCOUNT_FLAG} = true` : undefined;
}
