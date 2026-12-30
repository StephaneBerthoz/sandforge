import { describe, expect, it } from 'vitest';
import type { Connection } from 'jsforce';

import { contactId, writtenOverOrgs } from '../../test/writtenOverOrgs.js';
import type { ExecutionSummary } from './ForgeExecutor.js';
import { CloneWrittenOver, cloneLeftReads } from './cloneWrittenOver.js';

const UPSERTS = { upsert: true, anonymize: true, dryRun: false, applyAssignmentRules: false };

/** What a run that anonymized the last name, and read a text renamed in the target, says of itself. */
const SUMMARY = {
  updatedCount: 2,
  anonymizedAsWritten: [{ objectApiName: 'Contact', fields: ['Surname__c'] }],
  shortTexts: [{ objectApiName: 'Contact', fields: ['Email'] }],
} as unknown as ExecutionSummary;
const RENAMED = { Contact: { Surname__c: 'LastName' } };

describe('CloneWrittenOver', () => {
  it('is there only for a run that upserts, anonymizes and writes', () => {
    const target = {} as Connection;
    const of = (more: Partial<typeof UPSERTS>): boolean =>
      CloneWrittenOver.of(target, { ...UPSERTS, ...more }, () => {}) !== undefined;
    expect(of({})).toBe(true);
    expect([{ upsert: false }, { anonymize: false }, { dryRun: true }].map(of)).toEqual([
      ...[false, false, false],
    ]);
  });

  it('upserts with no post, two hundred rows a call, and counts what is left under the names of the target', async () => {
    const orgs = writtenOverOrgs(201);
    const over = CloneWrittenOver.of(orgs.target as never as Connection, UPSERTS, () => {});
    const rows = Array.from({ length: 201 }, (_, n) => ({
      ...{ Key__c: `K-${n + 1}`, LastName: `Lee ${n + 1}` },
    }));
    const outcomes = await over!.upsert('Contact', 'Key__c', [
      ...rows,
      { Key__c: 'K-new', LastName: 'Lee' },
    ]);
    expect(outcomes).toHaveLength(202);
    expect(outcomes[0]).toMatchObject({ id: contactId(1), success: true, created: false });
    expect(outcomes[201]).toMatchObject({ success: true, created: true });
    expect(orgs.followed.soapCalls).toHaveLength(2);
    expect(orgs.followed.posts).toEqual([]);

    // The history of the 201 it wrote over; the record it created holds nothing from before.
    expect(await over!.said(SUMMARY, RENAMED)).toEqual({
      ...SUMMARY,
      historyLeft: [{ objectApiName: 'Contact', historyObject: 'ContactHistory', left: 201 }],
    });
    expect(orgs.asked.some((soql) => soql.includes("'Surname__c'"))).toBe(false);
    expect(orgs.asked.some((soql) => /'Email'/.test(soql))).toBe(true);
  });

  it('creates a record that leaves a field empty no record is created with, and empties it in one held', async () => {
    const orgs = writtenOverOrgs(1);
    // An org lists the record type among the fields of an object that has some.
    const target = orgs.target as unknown as Connection;
    const described = target.describe.bind(target);
    const recordType = { name: 'RecordTypeId', type: 'reference' };
    const describe = async (name: string): Promise<unknown> => {
      const of = await described(name);
      return { ...of, fields: [...of.fields, recordType] };
    };
    const over = CloneWrittenOver.of(Object.assign(target, { describe }), UPSERTS, () => {});
    const outcomes = await over!.upsert('Contact', 'Key__c', [
      { Key__c: 'K-1', LastName: 'Lee', RecordTypeId: null },
      { Key__c: 'K-new', LastName: 'Lee', RecordTypeId: null },
    ]);
    expect(outcomes).toMatchObject([
      { success: true, created: false },
      { success: true, created: true },
    ]);
    expect(orgs.held.get(contactId(1))).toMatchObject({ RecordTypeId: null });
    expect(orgs.followed.soapCalls).toHaveLength(1);
    expect(orgs.followed.posts).toEqual([]);
  });

  it('leaves the summary as it was when nothing is left', async () => {
    const orgs = writtenOverOrgs(1);
    const over = CloneWrittenOver.of(orgs.target as never as Connection, UPSERTS, () => {});
    expect(await over!.said(SUMMARY)).toBe(SUMMARY);
  });

  it('prices the reads of a run and of its dry run alike', () => {
    expect(cloneLeftReads(UPSERTS, [{ rows: 250 }, { rows: 0 }])).toBe(10);
    expect(cloneLeftReads({ ...UPSERTS, upsert: false }, [{ rows: 250 }])).toBe(0);
  });
});
