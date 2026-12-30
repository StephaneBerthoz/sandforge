/**
 * Which rows of an object a masking holds to, as its request and the rules of
 * its template say: a run, its preview, its verification and whoever counts
 * what a stopped one left read the same ones.
 */

import type { AnonymizationTemplateRule } from '@sandforge/shared';
import { ACCOUNT } from '../../core/common/platformRecords.js';
import { neverChangedWhere, onesThatChange } from './neverChanged.js';
import { PERSON_ACCOUNT_FLAG, personAccountRules } from './personAccountMasking.js';

/** The rules a run masks by: its template's, or those drawn from the org. */
export interface RuledBy {
  rules: readonly AnonymizationTemplateRule[];
}

/** Whether two API names name one object: Salesforce reads them whatever their case. */
export function sameObject(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** The filter that holds the rows of Account to its person accounts. */
const PERSON_ROWS = `${PERSON_ACCOUNT_FLAG} = true`;

/**
 * The rules of a template a masking run applies to one object: those naming
 * it, whatever the case they name it in, and a wildcard.
 */
export function rulesOfObject(template: RuledBy, objectName: string): AnonymizationTemplateRule[] {
  const prefix = `${objectName.toLowerCase()}.`;
  return template.rules.filter(
    (r) => r.fieldPattern.toLowerCase().startsWith(prefix) || (r.fieldPattern as string) === '*',
  );
}

/**
 * Whether a run masks an object's person accounts and nothing else: Account,
 * planned for them alone — the request names no object and the template no
 * rule of its own on Account, but derives rules for its person accounts. Its
 * business accounts hold none of what those rules mask, and are neither
 * counted, read, nor kept in the snapshot.
 */
export function personRowsOnly(
  payload: { objects?: readonly string[] },
  template: RuledBy,
  objectName: string,
): boolean {
  return (
    payload.objects === undefined &&
    sameObject(objectName, ACCOUNT) &&
    rulesOfObject(template, ACCOUNT).length === 0 &&
    personAccountRules(template.rules).length > 0
  );
}

/** A run's filter as it was given, or undefined for none: a blank one filters nothing. */
export function filterOf(payload: { where?: string }): string | undefined {
  const where = payload.where?.trim();
  return where ? where : undefined;
}

/**
 * The rows of one object a masking run holds to: the request's filter, which
 * goes with one object alone; the person accounts, for Account planned for
 * them (`personRowsOnly`); every row otherwise. Of the emails, the drafts
 * alone: no one may change the others (`neverChanged.ts`).
 */
export function whereOfObject(
  payload: { objects?: readonly string[]; where?: string },
  template: RuledBy,
  objectName: string,
): string | undefined {
  if (personRowsOnly(payload, template, objectName)) return PERSON_ROWS;
  return onesThatChange(objectName, rulesOfObject(template, objectName), filterOf(payload));
}

/** The rows of one object the same request asks for that no one may change; undefined where none is told apart. */
export function neverChangedOfObject(
  payload: { objects?: readonly string[]; where?: string },
  template: RuledBy,
  objectName: string,
): string | undefined {
  return neverChangedWhere(objectName, rulesOfObject(template, objectName), filterOf(payload));
}
