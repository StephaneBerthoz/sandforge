import { describe, expect, it, vi } from 'vitest';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import { removalOutcome } from './RecordRemoval.js';
import { erasureWrittenOf, prepareErasure, runErasure } from './SubjectErasure.js';

const DRAFT = '02s000000000001AAA';
const SENT = '02s000000000002AAA';
const RECEIVED = '02s000000000003AAA';

const text = (name: string, type = 'string') => ({
  name,
  label: name,
  type,
  updateable: true,
  nillable: true,
});
const emailDescribe = {
  name: 'EmailMessage',
  label: 'Email Message',
  queryable: true,
  updateable: true,
  deletable: true,
  fields: [
    { name: 'Id', label: 'Email Message ID', type: 'id', updateable: false },
    text('FromAddress', 'email'),
    text('ToAddress'),
    text('Status', 'picklist'),
    text('Reviewer_Email__c', 'email'),
  ],
  childRelationships: [],
};

/** An org of emails, which lets the drafts alone change, as Salesforce does. */
function orgOf(records: ReadonlyArray<Record<string, unknown>>) {
  const update = vi.fn(async (_name: string, sent: Array<Record<string, unknown>>) =>
    sent.map((row) =>
      records.find(({ Id }) => Id === row.Id)?.Status === '5'
        ? { success: true, id: row.Id }
        : {
            success: false,
            errors: [{ statusCode: 'INVALID_OPERATION', message: 'operation is not allowed' }],
          },
    ),
  );
  return {
    describe: vi.fn(async () => emailDescribe),
    describeGlobal: vi.fn(async () => ({ sobjects: [] })),
    query: vi.fn(async (soql: string) => {
      const asked = soql.slice('SELECT '.length, soql.indexOf(' FROM ')).split(', ');
      return {
        totalSize: records.length,
        records: records.map((record) =>
          Object.fromEntries(asked.map((field) => [field, record[field] ?? null])),
        ),
      };
    }),
    update,
    destroy: vi.fn(async () => []),
  };
}

const email = (Id: string, Status: string, more: Record<string, unknown> = {}) => ({
  Id,
  Status,
  FromAddress: 'jane@example.com',
  ToAddress: 'support@example.com',
  ...more,
});

const planned = (conn: ReturnType<typeof orgOf>, ids: string[]) =>
  prepareErasure(conn as never, new PIIDetector(), 'anonymize', [
    { objectApiName: 'EmailMessage', ids },
  ]);
const engine = () => new AnonymizationEngine({ maskingKey: 'k' } as never);

describe('an erasure in place of emails', () => {
  it('says before it writes how many Salesforce lets no one change, and plans the drafts alone', async () => {
    const conn = orgOf([email(DRAFT, '5'), email(SENT, '3'), email(RECEIVED, '0')]);
    const prepared = await planned(conn, [DRAFT, SENT, RECEIVED]);

    expect(prepared[0].plan).toMatchObject({ records: 1, neverChanged: 2 });
    expect(erasureWrittenOf(prepared.map(({ plan }) => plan))).toEqual([
      { objectApiName: 'EmailMessage', records: 1 },
    ]);
  });

  it('sends the drafts alone, and counts the others as not erased, each with the way out', async () => {
    const conn = orgOf([email(DRAFT, '5'), email(SENT, '3')]);
    const outcome = removalOutcome(
      await runErasure(conn as never, engine(), await planned(conn, [DRAFT, SENT])),
    );

    expect(conn.update.mock.calls.flatMap(([, rows]) => rows.map(({ Id }) => Id))).toEqual([DRAFT]);
    expect(outcome).toEqual({
      status: 'partial',
      done: 1,
      failed: 1,
      objects: [{ objectApiName: 'EmailMessage', done: 1, failed: 1 }],
      errors: [
        {
          objectApiName: 'EmailMessage',
          recordId: SENT,
          message:
            'Salesforce lets no one change an email sent or received, nor its addresses: delete ' +
            'the email instead.',
        },
      ],
    });
  });

  it('sends nothing and still counts them where none is a draft', async () => {
    const conn = orgOf([email(SENT, '3')]);
    const outcome = removalOutcome(
      await runErasure(conn as never, engine(), await planned(conn, [SENT])),
    );
    expect(conn.update).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ status: 'failure', done: 0, failed: 1 });
  });

  it('leaves to the org an email whose own fields hold nothing, or whose status is hidden', async () => {
    // Of a field the org added, nothing says that Salesforce refuses it.
    const custom = {
      FromAddress: null,
      ToAddress: null,
      Reviewer_Email__c: 'jane@example.com',
    };
    const conn = orgOf([email(SENT, '3', custom), { ...email(RECEIVED, '0'), Status: undefined }]);
    const [{ plan }] = await planned(conn, [SENT, RECEIVED]);
    expect(plan).toMatchObject({ records: 2 });
    expect(plan.neverChanged).toBeUndefined();
  });
});
