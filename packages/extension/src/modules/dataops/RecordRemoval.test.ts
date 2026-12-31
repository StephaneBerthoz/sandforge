import { describe, it, expect, vi } from 'vitest';
import type { Connection } from 'jsforce';

import { emailNobodyDeletes } from '../../core/removal/undeletableEmails.js';
import { archivingOrg } from '../../test/archivingOrg.js';
import type { DescribedObject } from './DataQualityScanner.js';
import {
  countRelated,
  deleteRecords,
  idLists,
  isRecordId,
  orgSession,
  readRecordsById,
  recordsPerRead,
  RECORDS_PER_CALL,
  RELATED_COUNT_LIMIT,
  removalOutcome,
  updateRecords,
  workedObjects,
  writeStatus,
} from './RecordRemoval.js';

/** An org asked nothing. */
const query = async (): Promise<{ totalSize: number; records: unknown[] }> => ({
  totalSize: 0,
  records: [],
});

/** Ids that look like a contact's. */
function contactIds(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `003${String(i).padStart(12, '0')}AAA`);
}

const account: DescribedObject = {
  name: 'Account',
  label: 'Account',
  fields: [],
  childRelationships: [
    { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'AccountHistory', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Case', field: 'AccountId', cascadeDelete: false },
    { childSObject: 'Partner', field: 'AccountFromId', cascadeDelete: true },
    { childSObject: 'Partner', field: 'AccountToId', cascadeDelete: true },
  ],
};

const worked = new Map([
  ['Contact', 'Contact'],
  ['Opportunity', 'Opportunity'],
  ['Case', 'Case'],
  ['Partner', 'Partner'],
]);

describe('record removal', () => {
  it('tells a record Id from anything else before it reaches a query', () => {
    expect(isRecordId('003000000000001AAA')).toBe(true);
    expect(isRecordId('003000000000001')).toBe(true);
    expect(isRecordId("003' OR Id != '")).toBe(false);
    expect(isRecordId(42)).toBe(false);
  });

  it('names Ids in lists the org takes', () => {
    const lists = idLists(contactIds(RECORDS_PER_CALL + 1));

    expect(lists).toHaveLength(2);
    expect(lists[1]).toBe(`'003${String(RECORDS_PER_CALL).padStart(12, '0')}AAA'`);
  });

  it('counts only the objects people work with: not the history the org keeps', async () => {
    const answer = await workedObjects({
      describeGlobal: async () => ({
        sobjects: [
          {
            name: 'Contact',
            label: 'Contact',
            queryable: true,
            createable: true,
            layoutable: true,
          },
          { name: 'ContactHistory', label: 'Contact History', queryable: true, createable: false },
          { name: 'ContactShare', label: 'Contact Share', queryable: true, createable: true },
        ],
      }),
    });

    expect([...answer.keys()]).toEqual(['Contact']);
  });

  it('counts, per object, the records the org deletes along with the ones deleted', async () => {
    const query = vi.fn(async (soql: string) => ({
      totalSize: soql.includes('FROM Contact') ? 4 : soql.includes('AccountToId') ? 1 : 0,
      records: [],
    }));

    const result = await countRelated({ query }, account, contactIds(2), worked);

    expect(result.related).toEqual([
      { objectApiName: 'Contact', label: 'Contact', records: 4 },
      { objectApiName: 'Partner', label: 'Partner', records: 1 },
    ]);
    // No cascade to Case, and the history is not worked with: neither is asked.
    const asked = query.mock.calls.map(([soql]) => soql);
    expect(asked.some((soql) => soql.includes('FROM Case'))).toBe(false);
    expect(asked.some((soql) => soql.includes('AccountHistory'))).toBe(false);
  });

  it('counts the tasks and events the org archived with the others a delete takes along', async () => {
    const query = archivingOrg({
      Task: [
        { Id: '00T000000000001AAA', IsArchived: true },
        { Id: '00T000000000002AAA' },
        { Id: '00T000000000003AAA', IsArchived: true, IsDeleted: true },
      ],
      Event: [{ Id: '00U000000000001AAA', IsArchived: true }],
    });
    const contact: DescribedObject = {
      name: 'Contact',
      label: 'Contact',
      fields: [],
      childRelationships: [
        { childSObject: 'Task', field: 'WhoId', cascadeDelete: true },
        { childSObject: 'Event', field: 'WhoId', cascadeDelete: true },
      ],
    };
    const people = new Map([
      ['Task', 'Task'],
      ['Event', 'Event'],
    ]);

    const result = await countRelated({ query }, contact, contactIds(1), people);

    expect(result.related).toEqual([
      { objectApiName: 'Task', label: 'Task', records: 2 },
      { objectApiName: 'Event', label: 'Event', records: 1 },
    ]);
  });

  it('names the related objects it could not count rather than count them as none', async () => {
    const query = vi.fn(async (soql: string) => {
      if (soql.includes('FROM Opportunity')) throw new Error('MALFORMED_QUERY');
      return { totalSize: 0, records: [] };
    });

    const result = await countRelated({ query }, account, contactIds(1), worked);

    expect(result.uncounted).toEqual(['Opportunity']);
  });

  it('stops counting past its limit and names what it left', async () => {
    const many: DescribedObject = {
      ...account,
      childRelationships: Array.from({ length: RELATED_COUNT_LIMIT + 1 }, (_, i) => ({
        childSObject: `Child${i}__c`,
        field: 'Parent__c',
        cascadeDelete: true,
      })),
    };
    const everything = new Map(
      Array.from({ length: RELATED_COUNT_LIMIT + 1 }, (_, i) => [`Child${i}__c`, `Child ${i}`]),
    );
    const query = vi.fn(async () => ({ totalSize: 0, records: [] }));

    const result = await countRelated({ query }, many, contactIds(1), everything);

    expect(query).toHaveBeenCalledTimes(RELATED_COUNT_LIMIT);
    expect(result.uncounted).toEqual([`Child ${RELATED_COUNT_LIMIT}`]);
  });

  it('reads records by Id without the attributes the API adds', async () => {
    const query = vi.fn(async (_soql: string) => ({
      totalSize: 1,
      records: [{ attributes: { type: 'Contact' }, Id: '003000000000001AAA', Email: 'a@b.co' }],
    }));

    const records = await readRecordsById({ query }, 'Contact', ['Email'], ['003000000000001AAA']);

    expect(query.mock.calls[0][0]).toBe(
      "SELECT Id, Email FROM Contact WHERE Id IN ('003000000000001AAA')",
    );
    expect(records).toEqual([{ Id: '003000000000001AAA', Email: 'a@b.co' }]);
  });

  it('reads with them a field of a record they name, and the other records a condition picks', async () => {
    const query = vi.fn(async (_soql: string) => ({ totalSize: 0, records: [] }));

    await readRecordsById(
      { query },
      'Contact',
      ['Account.LastModifiedDate'],
      ['003000000000001AAA'],
      1,
      (list) => `ReportsToId IN (${list})`,
    );

    expect(query.mock.calls[0][0]).toBe(
      'SELECT Id, Account.LastModifiedDate FROM Contact ' +
        "WHERE Id IN ('003000000000001AAA') OR (ReportsToId IN ('003000000000001AAA'))",
    );
  });

  it('names fewer records per query for a wide object, so the query stays short', async () => {
    const query = vi.fn(async () => ({ totalSize: 0, records: [] }));
    const fields = Array.from({ length: 150 }, (_, i) => `F${i}__c`);

    await readRecordsById({ query }, 'Contact', fields, contactIds(RECORDS_PER_CALL));

    expect(query).toHaveBeenCalledTimes(4);
    // The Id each query asks counts among its columns.
    expect(RECORDS_PER_CALL / recordsPerRead(fields.length + 1)).toBe(4);
    expect(recordsPerRead(2)).toBe(RECORDS_PER_CALL);
  });

  it('deletes in calls the org takes and counts every refusal', async () => {
    const destroy = vi.fn(async (_name: string, ids: string[]) =>
      ids.map((id, i) =>
        i === 0
          ? { success: false, errors: [{ message: 'ENTITY_IS_DELETED' }] }
          : { success: true, id },
      ),
    );

    const counts = await deleteRecords(
      { destroy, query },
      'Contact',
      contactIds(RECORDS_PER_CALL + 2),
    );

    expect(destroy).toHaveBeenCalledTimes(2);
    expect(counts.done).toBe(RECORDS_PER_CALL);
    expect(counts.failed).toBe(2);
    // The org's answer to a refused row names no record: the one sent in its place is named.
    expect(counts.errors).toEqual([
      { objectApiName: 'Contact', message: 'ENTITY_IS_DELETED', recordId: contactIds(1)[0] },
      {
        objectApiName: 'Contact',
        message: 'ENTITY_IS_DELETED',
        recordId: contactIds(RECORDS_PER_CALL + 1)[RECORDS_PER_CALL],
      },
    ]);
  });

  it('deletes the emails of a call one of them had refused, and names that one', async () => {
    const [first, beyond, third] = [1, 2, 3].map((n) => `02s${String(n).padStart(12, '0')}AAA`);
    const unknown = {
      statusCode: 'UNKNOWN_EXCEPTION',
      message: 'An unknown exception',
      fields: [],
    };
    const destroy = vi.fn(async (_name: string, ids: string[]) =>
      ids.map((id) =>
        ids.includes(beyond) ? { success: false, errors: [unknown] } : { success: true, id },
      ),
    );
    const asked = vi.fn(async (soql: string) => ({
      totalSize: 1,
      records: soql.includes('FROM EmailMessage')
        ? [{ Id: beyond, ActivityId: '00T000000000009AAA' }]
        : [],
    }));
    const answered = vi.fn();

    const counts = await deleteRecords(
      { destroy, query: asked },
      'EmailMessage',
      [first, beyond, third],
      undefined,
      answered,
    );

    expect(destroy.mock.calls.map(([, ids]) => ids)).toEqual([
      [first, beyond, third],
      [first, third],
      [beyond],
    ]);
    expect(counts).toEqual({
      done: 2,
      failed: 1,
      errors: [
        {
          objectApiName: 'EmailMessage',
          message: emailNobodyDeletes(beyond),
          recordId: beyond,
        },
      ],
    });
    // Told once of each record, as it ended.
    expect(answered).toHaveBeenCalledTimes(1);
    expect(answered.mock.calls[0][1]).toMatchObject([{ success: true }, {}, { success: true }]);
  });

  it('counts what went apart from an email when the last of its calls gets no answer', async () => {
    const [first, beyond, third] = [1, 2, 3].map((n) => `02s${String(n).padStart(12, '0')}AAA`);
    const unknown = { statusCode: 'UNKNOWN_EXCEPTION', message: 'An unknown exception' };
    const destroy = vi.fn(async (_name: string, ids: string[]) => {
      if (ids.length === 1) throw new Error('ECONNRESET');
      return ids.map((id) =>
        ids.includes(beyond) ? { success: false, errors: [unknown] } : { success: true, id },
      );
    });
    const asked = async (soql: string) => ({
      totalSize: 1,
      records: soql.includes('FROM EmailMessage')
        ? [{ Id: beyond, ActivityId: '00T000000000009AAA' }]
        : [],
    });

    expect(
      await deleteRecords({ destroy, query: asked }, 'EmailMessage', [first, beyond, third]),
    ).toMatchObject({ done: 2, failed: 1 });
  });

  it('counts deleted a record the org says is gone, as a copy of an event goes with it', async () => {
    const gone = { statusCode: 'ENTITY_IS_DELETED', message: 'entity is deleted', fields: [] };
    const destroy = vi.fn(async (_name: string, ids: string[]) =>
      ids.map((id, i) => (i === 0 ? { success: true, id } : { success: false, errors: [gone] })),
    );
    const update = vi.fn(async (_name: string, records: unknown[]) =>
      records.map(() => ({ success: false, errors: [gone] })),
    );
    const [first, second] = contactIds(2);

    expect(await deleteRecords({ destroy, query }, 'Event', [first, second])).toEqual({
      done: 2,
      failed: 0,
      errors: [],
    });
    // An overwrite of a record that is gone wrote nothing.
    expect(await updateRecords({ update }, 'Event', [{ Id: first }])).toMatchObject({ failed: 1 });
  });

  it('sends no call once its cancel is aborted, and counts what the calls before did', async () => {
    const cancel = new AbortController();
    const destroy = vi.fn(async (_name: string, ids: string[]) => {
      cancel.abort();
      return ids.map((id) => ({ success: true, id }));
    });
    const update = vi.fn(async (_n: string, records: Array<{ Id: string }>) => {
      cancel.abort();
      return records.map((r) => ({ success: true, id: r.Id }));
    });

    const deleted = await deleteRecords(
      { destroy, query },
      'Contact',
      contactIds(RECORDS_PER_CALL * 2 + 1),
      cancel.signal,
    );
    const second = new AbortController();
    const records = contactIds(RECORDS_PER_CALL + 1).map((Id) => ({ Id, Email: null }));
    const overwritten = await updateRecords(
      {
        update: async (n: string, batch: Array<{ Id: string }>) => {
          const answer = await update(n, batch);
          second.abort();
          return answer;
        },
      },
      'Contact',
      records,
      second.signal,
    );

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(deleted).toMatchObject({ done: RECORDS_PER_CALL, failed: 0 });
    expect(update).toHaveBeenCalledTimes(1);
    expect(overwritten).toMatchObject({ done: RECORDS_PER_CALL, failed: 0 });
  });

  it('counts a call the org refuses whole as refused records, and goes on', async () => {
    const update = vi
      .fn()
      .mockRejectedValueOnce(new Error('REQUEST_LIMIT_EXCEEDED'))
      .mockImplementation(async (_n: string, records: Array<{ Id: string }>) =>
        records.map((r) => ({ success: true, id: r.Id })),
      );
    const records = contactIds(RECORDS_PER_CALL + 1).map((Id) => ({ Id, Email: null }));

    const counts = await updateRecords({ update }, 'Contact', records);

    expect(counts).toMatchObject({ done: 1, failed: RECORDS_PER_CALL });
    expect(counts.errors).toEqual([
      { objectApiName: 'Contact', message: 'REQUEST_LIMIT_EXCEEDED' },
    ]);
  });

  it('says a refusal by its code and on one line, whatever its admin wrote', async () => {
    // Without its code, no reader of the answer could tell that the words
    // were an admin's, which may quote the record.
    const update = vi.fn(async () => [
      {
        success: false,
        errors: [
          {
            statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            message: 'The phone is not valid.\r\n\r\n  Ask Mrs Quokka.',
            fields: ['Phone'],
          },
        ],
      },
    ]);

    const counts = await updateRecords({ update }, 'Contact', [{ Id: '003000000000001AAA' }]);

    expect(counts.errors).toEqual([
      {
        objectApiName: 'Contact',
        recordId: '003000000000001AAA',
        message:
          'FIELD_CUSTOM_VALIDATION_EXCEPTION: The phone is not valid. Ask Mrs Quokka. [Phone]',
      },
    ]);
  });

  it('overwrites records in the org with the duplicate-rule waiver and the assignment rules off', async () => {
    // An erasure, or an order a removal drafts and gives its status back, is
    // an edit, and a duplicate rule can block an edit as it blocks a create.
    // An edit over REST also has the target's assignment rules reassign a
    // case or a lead, unless it says not to.
    const update = vi.fn().mockResolvedValue([{ success: true, id: '003000000000001AAA' }]);
    const conn = { sobject: vi.fn(() => ({ update })) } as unknown as Connection;

    await orgSession(conn, 'erasure').update('Contact', [
      { Id: '003000000000001AAA', Email: null },
    ]);

    expect(update).toHaveBeenCalledWith([{ Id: '003000000000001AAA', Email: null }], {
      headers: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true', 'Sforce-Auto-Assign': 'FALSE' },
    });
  });

  it('holds an update to the date it is given, and never a delete, which the org then fails whole', async () => {
    const update = vi.fn().mockResolvedValue([]);
    const destroy = vi.fn().mockResolvedValue([]);
    const conn = { sobject: vi.fn(() => ({ update, destroy })) } as unknown as Connection;
    const session = orgSession(conn, 'removal');
    const id = '003000000000001AAA';

    await session.update('Contact', [{ Id: id, Email: null }], {
      unmodifiedSince: Date.parse('2026-11-05T09:00:07.000Z'),
    });
    await session.destroy('Contact', [id]);

    expect(update).toHaveBeenCalledWith([{ Id: id, Email: null }], {
      headers: {
        'Sforce-Duplicate-Rule-Header': 'allowSave=true',
        'Sforce-Auto-Assign': 'FALSE',
        'If-Unmodified-Since': 'Thu, 05 Nov 2026 09:00:07 GMT',
      },
    });
    expect(destroy).toHaveBeenCalledWith([id]);
  });

  it('calls a write that partly landed partial, and sums the objects', () => {
    expect(writeStatus(3, 0)).toBe('success');
    expect(writeStatus(3, 1)).toBe('partial');
    expect(writeStatus(0, 1)).toBe('failure');
    expect(
      removalOutcome([
        { objectApiName: 'Contact', counts: { done: 2, failed: 0, errors: [] } },
        {
          objectApiName: 'Lead',
          counts: { done: 0, failed: 1, errors: [{ objectApiName: 'Lead', message: 'X' }] },
        },
      ]),
    ).toEqual({
      status: 'partial',
      done: 2,
      failed: 1,
      objects: [
        { objectApiName: 'Contact', done: 2, failed: 0 },
        { objectApiName: 'Lead', done: 0, failed: 1 },
      ],
      errors: [{ objectApiName: 'Lead', message: 'X' }],
    });
  });

  it('says once an object whose texts were written over before records of it were deleted', () => {
    expect(
      removalOutcome([
        { objectApiName: 'Case', counts: { done: 2, failed: 1, errors: [], writesOver: true } },
        { objectApiName: 'Contact', counts: { done: 1, failed: 0, errors: [] } },
        { objectApiName: 'Case', counts: { done: 4, failed: 0, errors: [] } },
      ]).objects,
    ).toEqual([
      { objectApiName: 'Case', done: 6, failed: 1 },
      { objectApiName: 'Contact', done: 1, failed: 0 },
    ]);
  });
});
