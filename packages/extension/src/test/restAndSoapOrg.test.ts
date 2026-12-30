import { describe, expect, it } from 'vitest';

import { updateEnvelope } from '../core/connection/updateWithoutPost.js';
import { restAndSoapOrg, type RestAndSoapOptions } from './restAndSoapOrg.js';

const ID = '006000000000901AAA';

const ORG: RestAndSoapOptions = {
  objectApiName: 'Opportunity',
  fields: [
    { name: 'Name' },
    { name: 'ContactId', type: 'reference', updateable: false },
    { name: 'Stage__c', default: 'New' },
    { name: 'Seen__c', type: 'datetime' },
  ],
  records: [{ Id: ID, Name: 'Held', ContactId: '003000000000001AAA' }],
};

type Answer = { statusCode: number; body: string };

/** Sends `row` through the SOAP API, as an update or an upsert by name. */
const soap = (
  org: Awaited<ReturnType<typeof restAndSoapOrg>>,
  row: object,
  externalIdField?: string,
) => {
  const body = updateEnvelope(
    ...(['Opportunity', [row as never], { accessToken: 't' }] as const),
    externalIdField === undefined ? {} : { externalIdField },
  );
  const transport = org.conn._transport as never as {
    httpRequest: (request: object) => Promise<Answer>;
  };
  return transport.httpRequest({ url: 'https://x/services/Soap/u/66.0', body, headers: {} });
};

describe('restAndSoapOrg', () => {
  it('refuses a field set at a creation alone named empty there, by the SOAP API, and takes it by REST', async () => {
    const org = await restAndSoapOrg(ORG);
    const row = { Name: 'New one', ContactId: null };
    expect((await soap(org, row, 'Name')).body).toContain(
      '<fields>ContactId</fields><message>Required fields are missing: [ContactId]</message>' +
        '<statusCode>REQUIRED_FIELD_MISSING</statusCode>',
    );
    expect(org.held.size).toBe(1);
    expect(await org.conn.sobject('Opportunity').upsert([row], 'Name')).toMatchObject([
      { success: true, created: true },
    ]);
    // Of a record it holds, both take it.
    expect((await soap(org, { Name: 'held', ContactId: null }, 'Name')).body).toContain(
      `<created>false</created><id>${ID}</id>`,
    );
    expect(org.held.get(ID)).toMatchObject({ ContactId: null });
  });

  it('gives a record created the default of a field its row does not say, and none of one named empty', async () => {
    const org = await restAndSoapOrg(ORG);
    await soap(org, { Name: 'a' }, 'Name');
    await soap(org, { Name: 'b', Stage__c: null }, 'Name');
    expect([...org.held.values()].map(({ Stage__c }) => Stage__c)).toEqual([
      undefined,
      'New',
      null,
    ]);
  });

  it('refuses the whole call for a value XML does not write so, and makes a post unless asked for none', async () => {
    const org = await restAndSoapOrg(ORG);
    const at = '2026-01-31T10:00:00.000+0000';
    expect(await soap(org, { Id: ID, Seen__c: at })).toMatchObject({ statusCode: 500 });
    await org.conn.sobject('Opportunity').update([{ Id: ID, Seen__c: at }]);
    expect(org.held.get(ID)).toMatchObject({ Seen__c: '2026-01-31T10:00:00.000Z' });
    expect(org.posts).toEqual([ID]);
    await soap(org, { Id: ID, Name: 'x' });
    expect(org.posts).toEqual([ID]);
    expect(org.calls).toEqual(['soap update 1', 'rest update 1', 'soap update 1']);
  });

  it('says which records it holds under some keys, or refuses to', async () => {
    const soql = "SELECT Name FROM Opportunity WHERE Name IN ('HELD', 'other')";
    expect(await (await restAndSoapOrg(ORG)).conn.query(soql)).toMatchObject({
      records: [{ Name: 'Held' }],
    });
    const refusing = await restAndSoapOrg({ ...ORG, queriesRefused: true });
    await expect(refusing.conn.query(soql)).rejects.toThrow('filtered');
  });
});
