/**
 * Which objects a masking addresses, and which of their rows it holds to, as
 * its request and the rules of its template say: a run, its preview, its verification and whoever counts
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

/**
 * Objects a masking run addresses: the ones the request names, otherwise
 * the ones the template's rules address — and Account, in an org with person
 * accounts, when the template masks on a contact what a person account holds
 * as its own (`personAccountRules`). Planned from the rules alone, a run of
 * the CCPA template, whose rules name Contact and Lead, masked every contact
 * of such an org and left each person account's name, email, phone, address
 * and birthdate in clear. Empty for an unknown template — such a request
 * stops at the template lookup, before any write.
 *
 * An object is the same whatever its case, as Salesforce takes it, and goes
 * under the name the template's rules give it: asked for `contact`, a run of
 * rules naming `Contact` counted nothing, said there was nothing to mask and
 * exited 0 on an org full of contacts.
 *
 * @param personAccounts - Whether the org has person accounts; read only for
 *   a request that names no object.
 */
export function plannedAnonymizeObjects(
  payload: { objects?: readonly string[] },
  template: RuledBy | undefined,
  personAccounts = false,
): string[] {
  const named = (template?.rules ?? [])
    .map((r) => r.fieldPattern.split('.')[0])
    .filter((v, i, a) => a.findIndex((w) => sameObject(w, v)) === i);
  if (payload.objects) {
    return payload.objects.map(
      (o) => named.find((n) => sameObject(n, o)) ?? (sameObject(o, ACCOUNT) ? ACCOUNT : o),
    );
  }
  if (!template) return [];
  const objects = [...named];
  if (personAccounts && personRowsOnly(payload, template, ACCOUNT)) objects.push(ACCOUNT);
  return objects;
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
