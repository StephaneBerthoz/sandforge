import { describe, expect, it } from 'vitest';
import { DENIED, STEWARD, regionConn } from './regionWorld.js';

const read = (object: string): string =>
  'SELECT QualifiedApiName FROM FieldDefinition ' +
  `WHERE EntityDefinition.QualifiedApiName IN ('${object}')`;

describe('the org whose accounts each name a region', () => {
  it('describes the lookup its accounts cannot go without, and holds the region they name', async () => {
    const { conn } = regionConn('personal');
    const { fields } = await conn.sobject('Account').describe();
    expect(fields.at(-1)).toMatchObject({ name: 'Region__c', nillable: false });
    const accounts = await conn.query<{ Region__c: string }>('SELECT Id, Region__c FROM Account');
    const regions = await conn.query<{ Id: string }>('SELECT Id, Origin_Note__c FROM Region__c');
    expect(regions.records).toEqual([expect.objectContaining({ Origin_Note__c: STEWARD })]);
    expect(new Set(accounts.records.map((row) => row.Region__c))).toEqual(
      new Set([regions.records[0].Id]),
    );
  });

  it('classifies the steward of a region, or refuses to say, and keeps what it was asked', async () => {
    const said = regionConn('personal');
    const { records } = await said.conn.tooling.query<{ ComplianceGroup: string | null }>(
      read('Region__c'),
    );
    expect(records.filter((row) => row.ComplianceGroup === 'GDPR')).toHaveLength(1);
    expect(said.asked).toEqual([['Region__c']]);

    const refused = regionConn('refused');
    await expect(refused.conn.tooling.query(read('Region__c'))).rejects.toThrow(DENIED);
    await expect(refused.conn.tooling.query(read('Account'))).resolves.toBeDefined();
  });
});
