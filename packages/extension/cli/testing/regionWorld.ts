/**
 * The world of `cloneRootsWorld.ts` whose accounts each name a region they
 * cannot be created without: a clone of a contact, one level from it, reaches
 * the account, and meets its region only as it reads its records. The region
 * names its steward in a field its own name says nothing of.
 */
import type { Connection } from 'jsforce';
import type { SampleSourceOrg } from '../../src/test/sampleSourceOrg.js';
import { fieldsClassified } from '../../src/test/noFieldClassified.js';
import {
  DESCRIBES,
  ROWS,
  lookup,
  object,
  rootsSource,
  sourceConn,
  sourceId,
  type Describes,
} from './cloneRootsWorld.js';

/** The person a region names, whom the org alone tells as personal. */
export const STEWARD = 'Zelda Quartz';

/** What the org answers of an object whose classification it does not give. */
export const DENIED = 'INSUFFICIENT_ACCESS: View Setup and Configuration';

const REGION = 'Region__c';

/** What both orgs describe: every account names a region. */
export const REGION_DESCRIBES: Describes = {
  ...DESCRIBES,
  Account: {
    ...DESCRIBES['Account'],
    fields: [
      ...DESCRIBES['Account'].fields,
      ...object('Account', '001', [
        { ...lookup(REGION, REGION, 'Region__r'), nillable: false },
      ]).fields.slice(-1),
    ],
  },
  [REGION]: object(REGION, 'a0R', [{ name: 'Name' }, { name: 'Origin_Note__c' }]),
};

/** The source, each of its accounts in the one region. */
function regionSource(): SampleSourceOrg {
  const org = rootsSource();
  for (const name of ['Account', REGION]) {
    org.columns.set(
      name,
      REGION_DESCRIBES[name].fields.map((field) => field.name),
    );
  }
  const region = sourceId('a0R', 1);
  org.add(REGION, { Id: region, Name: 'North', Origin_Note__c: STEWARD, IsDeleted: false });
  org.rows.set(
    'Account',
    (org.rows.get('Account') ?? []).map((account) => ({ ...account, [REGION]: region })),
  );
  return org;
}

/**
 * The source as the command reaches it. `ofTheRegion` is what the org says of
 * how it classifies the region: its steward personal, or a refusal.
 */
export function regionConn(ofTheRegion: 'personal' | 'refused'): {
  conn: Connection;
  /** The objects each read of the classification named. */
  asked: string[][];
} {
  const conn = sourceConn(regionSource(), REGION_DESCRIBES);
  const asked: string[][] = [];
  conn.tooling.query = (async (soql: string) => {
    const named = [...soql.matchAll(/'(\w+)'/g)].map(([, name]) => name);
    if (/ FROM FieldDefinition /.test(soql)) asked.push(named);
    if (ofTheRegion === 'refused' && named.includes(REGION)) throw new Error(DENIED);
    return fieldsClassified(soql, { [REGION]: ['Origin_Note__c'] }, 'GDPR');
  }) as unknown as Connection['tooling']['query'];
  return { conn, asked };
}

/** The contact whose clone, one level from it, meets the region. */
export const CONTACT_OF_THE_REGION = ROWS.contactOfRetail;
