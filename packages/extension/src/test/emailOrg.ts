/**
 * Emails and their relations, beside the objects of the fit's fake org
 * (`fitOrg.ts`): two emails to one contact, five relations of them, three of
 * which name the contact.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */

import { fitOrg, lookupField } from './fitOrg.js';
import type { LargeOrg, LargeOrgField, LargeOrgObject, LargeOrgRow } from './largeOrg.js';

const KIM = '003000000000001AAA';
const EMAILS = ['02s000000000001AAA', '02s000000000002AAA'];

const relation = (n: number, email: string, type: string, to: string | null): LargeOrgRow => ({
  Id: `0CZ00000000000${n}AAA`,
  EmailMessageId: email,
  RelationId: to,
  RelationType: type,
  RelationAddress: 'kim@example.com',
});

/** The contact, its emails and their relations: two by a `ToAddress` that names it, one by a `CcAddress`. */
export const EMAIL_ORG_ROWS: Readonly<Record<string, LargeOrgRow[]>> = {
  Contact: [{ Id: KIM, Name: 'Kim' }],
  EmailMessage: EMAILS.map((Id) => ({ Id, ToAddress: 'kim@example.com' })),
  EmailMessageRelation: [
    relation(1, EMAILS[0], 'FromAddress', null),
    relation(2, EMAILS[0], 'ToAddress', KIM),
    relation(3, EMAILS[0], 'CcAddress', KIM),
    relation(4, EMAILS[1], 'ToAddress', KIM),
    relation(5, EMAILS[1], 'ToAddress', null),
  ],
};

const text = (name: string, createable = true): LargeOrgField => ({
  ...lookupField(name, []),
  type: 'string',
  relationshipName: null,
  createable,
});

const objectOf = (name: string, keyPrefix: string, fields: LargeOrgField[]): LargeOrgObject => ({
  name,
  label: name,
  custom: false,
  keyPrefix,
  queryable: true,
  createable: true,
  fields: [{ ...text('Id', false), type: 'id', nillable: false, updateable: false }, ...fields],
});

/**
 * An org of contacts, emails and email relations.
 *
 * @param rows - Each object's rows; none for a target.
 * @param closed - The lists of addresses its user may not write.
 */
export function emailOrg(
  rows: Readonly<Record<string, LargeOrgRow[]>> = {},
  closed: readonly string[] = [],
): LargeOrg {
  const org = fitOrg({ ...rows });
  const lists = ['FromAddress', 'ToAddress', 'CcAddress', 'BccAddress'];
  const email = lists.map((list) => text(list, !closed.includes(list)));
  org.objects.set('EmailMessage', objectOf('EmailMessage', '02s', email));
  org.objects.set(
    'EmailMessageRelation',
    objectOf('EmailMessageRelation', '0CZ', [
      lookupField('EmailMessageId', ['EmailMessage'], true),
      lookupField('RelationId', ['Contact']),
      text('RelationType'),
      text('RelationAddress'),
    ]),
  );
  return org;
}
