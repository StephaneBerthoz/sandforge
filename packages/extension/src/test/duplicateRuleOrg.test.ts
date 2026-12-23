import { describe, it, expect } from 'vitest';
import { DUPLICATE_RULE_MESSAGE, MATCHING_RULE, duplicateRuleOrg } from './duplicateRuleOrg.js';

/** A job the org opens, run to its end with `csv` uploaded. */
async function runJob(org: ReturnType<typeof duplicateRuleOrg>, csv: string) {
  const job = org.connection.bulk2.createJob({ operation: 'insert', object: 'Account' }) as {
    open: () => Promise<void>;
    uploadData: (csv: string) => Promise<void>;
    close: () => Promise<void>;
    getAllResults: () => Promise<Array<{ success: boolean; id?: string; errors?: string[] }>>;
  };
  await job.open();
  await job.uploadData(csv);
  await job.close();
  return job.getAllResults();
}

describe('duplicateRuleOrg', () => {
  it('refuses a twin in a Bulk API job and saves the other rows, keeping what each job was sent', async () => {
    const org = duplicateRuleOrg();

    const results = await runJob(org, 'Name\n"Acme"\n"Twin Acme"\n');

    expect(results[0]).toMatchObject({ success: true });
    expect(results[1]).toEqual({
      success: false,
      errors: [`DUPLICATES_DETECTED:${DUPLICATE_RULE_MESSAGE}:--`],
    });
    expect(org.jobs).toEqual([
      { object: 'Account', rows: [{ Name: 'Acme' }, { Name: 'Twin Acme' }] },
    ]);
  });

  it('saves a twin over REST with the duplicate-rule header, and refuses it without', async () => {
    const org = duplicateRuleOrg();
    const accounts = org.connection.sobject('Account');

    const withHeader = await accounts.create([{ Name: 'Twin Acme' }], {
      headers: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true' },
    });
    const without = await accounts.create([{ Name: 'Twin Acme' }]);

    expect(withHeader[0]).toMatchObject({ success: true });
    expect(without[0]).toMatchObject({
      success: false,
      errors: [{ statusCode: 'DUPLICATES_DETECTED', message: DUPLICATE_RULE_MESSAGE }],
    });
    expect(org.rest.map((call) => call.headers)).toEqual([
      { 'Sforce-Duplicate-Rule-Header': 'allowSave=true' },
      undefined,
    ]);
  });

  it('refuses a twin over REST whatever the header when the rule blocks, a lead by its last name too', async () => {
    const org = duplicateRuleOrg({ blocks: true });

    const answer = await org.connection
      .sobject('Lead')
      .create([{ LastName: 'Twin Doe' }, { LastName: 'Doe' }], {
        headers: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true' },
      });

    expect(answer[0]).toMatchObject({ success: false });
    expect(answer[1]).toMatchObject({ success: true });
  });

  it('saves a twin under any header that holds allowSave=true among its pairs', async () => {
    const org = duplicateRuleOrg();

    const [saved] = await org.connection.sobject('Account').create([{ Name: 'Twin Acme' }], {
      headers: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true; includeRecordDetails=true' },
    });

    expect(saved).toMatchObject({ success: true });
  });

  /** What the org throws at a record created on its own, as jsforce hands its error over. */
  async function refusalOf(
    org: ReturnType<typeof duplicateRuleOrg>,
    row: Record<string, unknown>,
    header: string,
  ) {
    const thrown: unknown = await org.connection
      .sobject('Contact')
      .create(row, { headers: { 'Sforce-Duplicate-Rule-Header': header } })
      .catch((err: unknown) => err);
    return thrown as {
      errorCode: string;
      data: {
        errorCode: string;
        duplicateResut: {
          matchResults: Array<{
            rule: string;
            matchRecords: Array<{ fieldDiffs: unknown[]; record: { Id: string } }>;
          }>;
        };
      };
    };
  }

  it('names neither the rule nor the record it matched in a call of records, whatever the header', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: '003Fk00000AbCdEIAV' });

    const answer = await org.connection
      .sobject('Contact')
      .create([{ LastName: 'Twin Doe' }, { LastName: 'Twin Roe' }], {
        headers: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true; includeRecordDetails=true' },
      });
    const [one] = await org.connection.sobject('Contact').create([{ LastName: 'Twin Doe' }], {
      headers: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true; includeRecordDetails=true' },
    });

    const said = {
      success: false,
      errors: [{ statusCode: 'DUPLICATES_DETECTED', message: DUPLICATE_RULE_MESSAGE, fields: [] }],
    };
    expect(answer).toEqual([said, said]);
    expect(one).toEqual(said);
  });

  it('names the record it matched to one created on its own, and the fields it compared when the header asks', async () => {
    const twinOf = '003Fk00000AbCdEIAV';
    const org = duplicateRuleOrg({ blocks: true, twinOf });

    const plain = await refusalOf(org, { LastName: 'Twin Doe' }, 'allowSave=true');
    const detailed = await refusalOf(
      org,
      { LastName: 'Twin Doe' },
      'allowSave=true; includeRecordDetails=true',
    );

    expect(plain.errorCode).toBe('DUPLICATES_DETECTED');
    expect(plain.data.duplicateResut.matchResults[0]).toMatchObject({
      rule: MATCHING_RULE,
      matchRecords: [{ fieldDiffs: [], record: { Id: twinOf } }],
    });
    expect(detailed.data.duplicateResut.matchResults[0].matchRecords[0].fieldDiffs).toEqual([
      { name: 'LastName', difference: 'Same' },
    ]);
    expect(org.rest.every((call) => call.alone === true)).toBe(true);
  });

  it('saves a record created on its own under a rule that only alerts', async () => {
    const org = duplicateRuleOrg({ twinOf: '003Fk00000AbCdEIAV' });

    const saved = await org.connection
      .sobject('Contact')
      .create(
        { LastName: 'Twin Doe' },
        { headers: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true' } },
      );

    expect(saved).toEqual({ id: expect.any(String), success: true, errors: [] });
  });

  it('says Different of a field it compares that the record it matched holds otherwise', async () => {
    const org = duplicateRuleOrg({
      blocks: true,
      twinOf: '003Fk00000AbCdEIAV',
      compares: ['LastName', 'Phone'],
      differs: ['Phone'],
    });

    const refused = await refusalOf(
      org,
      { LastName: 'Twin Doe', Phone: '0639981234' },
      'allowSave=true; includeRecordDetails=true',
    );

    expect(refused.data.duplicateResut.matchResults[0].matchRecords[0].fieldDiffs).toEqual([
      { name: 'LastName', difference: 'Same' },
      { name: 'Phone', difference: 'Different' },
    ]);
  });

  it('holding nothing at first, matches a twin to the record of its name a call before took', async () => {
    const org = duplicateRuleOrg({ blocks: true, matchesItsOwn: true });
    const visitors = org.connection.sobject('Visitor__c');

    const [first] = (await visitors.create([{ Name: 'Twin A' }])) as Array<{ id: string }>;
    const later = (await visitors.create([{ Name: 'Twin A' }, { Name: 'Twin B' }])) as Array<{
      success: boolean;
    }>;

    expect(first.id).toHaveLength(18);
    expect(later.map(({ success }) => success)).toEqual([false, true]);
    await expect(visitors.create({ Name: 'Twin A' })).rejects.toMatchObject({
      data: {
        duplicateResut: { matchResults: [{ matchRecords: [{ record: { Id: first.id } }] }] },
      },
    });
  });

  it('makes a new id for every record it saves', async () => {
    const org = duplicateRuleOrg();

    const results = await runJob(org, 'Name\n"A"\n"B"\n');
    const rest = await org.connection.sobject('Account').create([{ Name: 'C' }]);
    const ids = [...results.map((r) => r.id), (rest[0] as { id: string }).id];

    expect(new Set(ids).size).toBe(3);
    expect(ids.every((id) => typeof id === 'string' && id.length === 18)).toBe(true);
  });
});
