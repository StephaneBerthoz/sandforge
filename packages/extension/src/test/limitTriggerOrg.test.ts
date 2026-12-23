import { describe, it, expect } from 'vitest';
import { JOB_LIMIT_REFUSAL, LIMIT_REFUSAL, limitTriggerOrg } from './limitTriggerOrg.js';

/** A job the org opens, run to its end with `csv` uploaded. */
async function runJob(org: ReturnType<typeof limitTriggerOrg>, csv: string) {
  const job = org.connection.bulk2.createJob({ operation: 'insert', object: 'Account' }) as {
    open: () => Promise<void>;
    uploadData: (csv: string) => Promise<void>;
    close: () => Promise<void>;
    getAllResults: () => Promise<{
      successfulResults: Array<Record<string, string>>;
      failedResults: Array<Record<string, string>>;
    }>;
  };
  await job.open();
  await job.uploadData(csv);
  await job.close();
  return job.getAllResults();
}

/** A CSV upload of `count` accounts, each named by its place. */
function accountsCsv(count: number): string {
  return ['Name', ...Array.from({ length: count }, (_, i) => `"Acme ${i}"`)].join('\n');
}

describe('limitTriggerOrg', () => {
  it('refuses every row of a REST call past the limit for it, writing none, and writes a call within it whole', async () => {
    const org = limitTriggerOrg({ above: 2 });
    const accounts = org.connection.sobject('Account');

    const refused = await accounts.create([{ Name: 'A' }, { Name: 'B' }, { Name: 'C' }]);
    const taken = await accounts.create([{ Name: 'A' }, { Name: 'B' }]);

    expect(refused).toEqual([
      { success: false, errors: [LIMIT_REFUSAL] },
      { success: false, errors: [LIMIT_REFUSAL] },
      { success: false, errors: [LIMIT_REFUSAL] },
    ]);
    expect(taken.every((answer) => (answer as { success: boolean }).success)).toBe(true);
    expect(org.rest).toEqual([3, 2]);
    expect(org.written.map(({ row }) => row['Name'])).toEqual(['A', 'B']);
  });

  it('hands the trigger a job’s rows 200 at a time, a chunk past the limit failed whole in the job’s results', async () => {
    const org = limitTriggerOrg({ above: 100 });

    const results = await runJob(org, accountsCsv(250));

    // The first chunk of 200 passes the limit; the last 50 go in.
    expect(org.jobs).toEqual([250]);
    expect(results.failedResults).toHaveLength(200);
    expect(results.failedResults.every((row) => row['sf__Error'] === JOB_LIMIT_REFUSAL)).toBe(true);
    expect(results.successfulResults.map((row) => row['Name'])).toEqual(
      Array.from({ length: 50 }, (_, i) => `Acme ${200 + i}`),
    );
    expect(org.written).toHaveLength(50);
  });

  it('takes 50 rows a call when no limit is given, and keeps the id an update names', async () => {
    const org = limitTriggerOrg();
    const accounts = org.connection.sobject('Account');

    const fifty = Array.from({ length: 50 }, (_, i) => ({ Id: `001${i}`, Name: `Acme ${i}` }));
    const answers = (await accounts.update(fifty)) as Array<{ success: boolean; id: string }>;
    const refused = (await accounts.update([...fifty, { Id: '001x' }])) as Array<{
      success: boolean;
    }>;

    expect(answers.map((answer) => answer.id)).toEqual(fifty.map((row) => row.Id));
    expect(refused.some((answer) => answer.success)).toBe(false);
  });

  it('refuses the row alone whose field the real org does not have, once told to answer as it does', async () => {
    const org = limitTriggerOrg({ describes: { mode: 'refuse' } });
    const rows = [{ Name: 'A' }, { Name: 'B', NoSuchColumn: 'x' }];

    const answers = (await org.connection.sobject('Account').create(rows)) as Array<{
      success: boolean;
      errors: Array<{ statusCode: string }>;
    }>;
    const job = await runJob(org, 'Name,NoSuchColumn\n"C","x"');

    expect(answers.map((answer) => answer.success)).toEqual([true, false]);
    expect(answers[1].errors[0].statusCode).toBe('INVALID_FIELD');
    expect(job.failedResults[0]['sf__Error']).toMatch(/^INVALID_FIELD:/);
    expect(org.written.map(({ row }) => row['Name'])).toEqual(['A']);
  });
});
