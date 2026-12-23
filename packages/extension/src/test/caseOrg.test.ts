import { describe, expect, it } from 'vitest';
import { CASE, CASE_GRAPH, PERSONAL, ROWS, caseOrg } from './caseOrg.js';

describe('the org of one case', () => {
  it('holds the personal values the tests look for, so that finding none says something', () => {
    const held = Object.values(ROWS).flatMap((row) => Object.values(row).map(String));
    // `1984, 2, 9` is the birth date as Apex writes it: no row spells it so.
    for (const value of PERSONAL.filter((v) => v !== '1984, 2, 9')) {
      expect(held.some((text) => text.includes(value))).toBe(true);
    }
  });

  it('answers a read by the record it names, and refuses every write', async () => {
    const org = caseOrg();
    const read = await org.queryRecords('dev', `SELECT Id FROM Case WHERE Id = '${CASE}'`);
    expect(read).toEqual([ROWS['Case']]);
    expect(await org.queryRecords('dev', "SELECT Id FROM Case WHERE Id = '500'")).toEqual([]);
    await expect(org.insertRecords('dev', 'Case', [{}])).rejects.toThrow('was written to');
    await expect(org.updateRecords?.('dev', 'Case', [{}])).rejects.toThrow('was written to');
  });

  it('refuses a column the real object lacks, as the org does', async () => {
    const read = caseOrg().queryRecords('dev', 'SELECT Id, LastName FROM Case LIMIT 1');
    await expect(read).rejects.toMatchObject({ errorCode: 'INVALID_FIELD' });
  });

  it('gives each object of the clone its personal fields to anonymize', () => {
    const fields = Object.fromEntries(
      CASE_GRAPH.nodes.map((n) => [n.objectApiName, n.anonymizeFields]),
    );
    expect(fields['Contact']).toEqual(expect.arrayContaining(['LastName', 'Email', 'MobilePhone']));
    expect(fields['Account']).toEqual(expect.arrayContaining(['Name', 'Phone']));
  });
});
