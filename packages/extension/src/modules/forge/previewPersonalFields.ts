/**
 * The personal fields of the object a record preview shows, by the rule a
 * clone goes by. The page told them from a list of its own, twelve words of
 * an API name: it marked a city the mode `standard` copies as it did an
 * email, and left a last name, an account's name and a birthdate typed in
 * German unmarked.
 */

import type { ForgePreviewPersonalField } from '@sandforge/shared';

import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';
import { everythingFieldNames, type EverythingCandidate } from '../dataops/everyPersonalField.js';

/**
 * The fields of an object SandForge recognizes as personal from its describe
 * alone, in the describe's order: those a clone that anonymizes replaces in
 * either mode, and, marked, those the mode `everything` alone replaces. What
 * the org classifies in Setup is read by discovery, and is not among them.
 */
export function previewPersonalFields(
  objectApiName: string,
  fields: ReadonlyArray<EverythingCandidate & { externalId?: boolean; unique?: boolean }>,
): ForgePreviewPersonalField[] {
  const named = personalFieldsByApiName(new PIIDetector(), fields);
  const inBoth = new Set(named);
  const besides = new Set(everythingFieldNames(objectApiName, fields, named));
  return fields
    .filter(({ name }) => inBoth.has(name) || besides.has(name))
    .map(({ name }) => (inBoth.has(name) ? { name } : { name, everythingOnly: true }));
}
