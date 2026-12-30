import { describe, it, expect, vi } from 'vitest';
import {
  BatchWriter,
  addWrittenWithoutFields,
  emptyBatchWriteResult,
  fieldsToLeaveOut,
  resolveWriteBatching,
  summarizeRecordForError,
  writtenWithoutFieldsNote,
  type WriteNodeInput,
} from './BatchWriter.js';
import { REFUSALS, REFUSED_VALUES, answersInTurn, ordersOf } from '../../../test/refusesInTurn.js';
import type { ForgeBatchStrategy, ResolvedBatchStrategy } from '../ForgeBatchStrategy.js';
import { IdRemapper } from '../IdRemapper.js';
import { ForgeRunStore, memoryRunFile } from '../ForgeRunStore.js';
import { insertCallsIn } from '../insertCallJournal.js';
import { logger } from '../../../logger.js';
import { goesAgainByItsSender, tellOneMoreSend } from '../../../core/engine/sameSentTwice.js';
import { refusedByProxy } from '../../../core/common/orgNotReached.js';
import { OrgConnectionError } from '../../../core/connection/OrgConnectionError.js';
import { toSaveOutcome } from '../../../core/common/existingRecordMatch.js';
import { OwnRecords } from '../../../core/common/ownRecords.js';
import { SharedOrg } from '../../../test/sharedOrg.js';
import { flagsNotKeptNote } from '../../../core/common/platformRecords.js';
import { KeysAsRead, notLinkedNote } from '../uniquePersonalFields.js';
import type { CleanedRecord } from './RecordCleaner.js';
import type { PicklistField } from './RecordTypePicklists.js';
import type {
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  InsertResult,
} from '../ForgeExecutor.js';
import type { ForgeGraphNode } from '@sandforge/shared';

type WriterDeps = Pick<ForgeExecutorDeps, 'insertRecords' | 'upsertRecords'>;

function makeNode(objectApiName: string, recordCount: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount,
    fieldCount: 5,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 0,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'rest',
  };
}

const FIELDS: FieldInfo[] = [
  { name: 'Id', queryable: true, createable: false, isReference: false },
  { name: 'Name', queryable: true, createable: true, isReference: false },
];

function toCleaned(records: Record<string, unknown>[]): CleanedRecord[] {
  return records.map((r) => ({
    source: r,
    cleaned: { ...r },
    nullifiedFks: [],
  }));
}

function makeInput(
  records: Record<string, unknown>[],
  overrides?: Partial<WriteNodeInput>,
): WriteNodeInput {
  return {
    node: makeNode('Account', records.length),
    records: records.map((r) => ({ ...r })),
    cleanedRecords: toCleaned(records),
    fieldInfos: FIELDS,
    creatableFields: new Set(['Name']),
    upsertMode: 'off',
    targetOrgId: 'tgt',
    remapper: new IdRemapper(),
    waitIfPaused: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    onProgress: vi.fn<(e: ForgeProgressEvent) => void>(),
    ...overrides,
  };
}

function makeDeps(insertImpl?: InsertImpl): WriterDeps {
  return {
    insertRecords: vi
      .fn<InsertImpl>()
      .mockImplementation(
        insertImpl ??
          (async (_orgId, _obj, recs) =>
            recs.map((_, i) => ({ id: `001NEW${i}`, success: true, errors: [] }))),
      ),
  };
}

type InsertImpl = WriterDeps['insertRecords'];
type UpsertFn = NonNullable<WriterDeps['upsertRecords']>;

/** An error the org answered a whole call with, as jsforce's `HttpApiError` carries it. */
function refusedCall(errorCode: string, message: string): Error {
  return Object.assign(new Error(message), { name: errorCode, errorCode });
}

/** A socket error as node-fetch hands it on, with the system error's code. */
function socketError(code: string, message = code): Error {
  return Object.assign(new Error(message), { name: 'FetchError', type: 'system', code });
}

/** A wait that returns at once, and keeps what it was asked to wait. */
function noWait() {
  return vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
}

/** What a sample says of a call whose answer never came back, after the error. */
const MAY_HAVE_BEEN_WRITTEN =
  'The call was sent and its answer never came back: the target may hold any of these records, ' +
  'and which of them is unknown. Counted as failed and never sent again, they are not among the ' +
  'records the run created, which its removal deletes.';

describe('BatchWriter', () => {
  it('splits records into REST batches of 200 and checkpoints between batches', async () => {
    const records = Array.from({ length: 500 }, (_, i) => ({ Id: `001OLD${i}`, Name: `R${i}` }));
    const deps = makeDeps();
    const input = makeInput(records);
    const result = await new BatchWriter(deps).writeNode(input);

    expect(vi.mocked(deps.insertRecords).mock.calls.map((c) => c[2].length)).toEqual([
      200, 200, 100,
    ]);
    expect(input.waitIfPaused).toHaveBeenCalledTimes(3);
    expect(result.successCount).toBe(500);
    expect(result.failureCount).toBe(0);

    const running = vi
      .mocked(input.onProgress)
      .mock.calls.map((c) => c[0])
      .filter((e) => e.status === 'running');
    expect(running[0].message).toContain('Inserting 500 Account records in 3 batch(es)');
    expect(running[running.length - 1].progress).toBe(100);
  });

  it('makes no insert call for a node that read no rows', async () => {
    // Held to one batch at least, the node sent the target an insert with
    // nothing in it.
    const deps = makeDeps();
    const input = makeInput([]);

    const result = await new BatchWriter(deps).writeNode(input);

    expect(deps.insertRecords).not.toHaveBeenCalled();
    expect(result).toEqual(emptyBatchWriteResult());
  });

  it('registers source→target mappings and queues nullified FKs for pass 2', async () => {
    const deps = makeDeps();
    const cleanedRecords: CleanedRecord[] = [
      {
        source: { Id: '001OLD1', Name: 'A' },
        cleaned: { Name: 'A' },
        nullifiedFks: [{ field: 'ContactId', sourceRefId: '003OLD', targetObjects: ['Contact'] }],
      },
    ];
    const input = makeInput([{ Id: '001OLD1', Name: 'A' }], {
      records: [{ Name: 'A' }],
      cleanedRecords,
    });
    const result = await new BatchWriter(deps).writeNode(input);

    expect(input.remapper.get('001OLD1')).toBe('001NEW0');
    expect(result.pendingFkUpdates).toEqual([
      {
        objectApiName: 'Account',
        newId: '001NEW0',
        sourceId: '001OLD1',
        fieldName: 'ContactId',
        sourceRefId: '003OLD',
      },
    ]);
  });

  it('stops at a call that throws, keeping what the calls before it wrote and the lookups those rows owe', async () => {
    // Thrown on, the error took the node down whole: the row the first call
    // had written was counted as failed, and its lookup never reached pass 2.
    const oneByOne: ForgeBatchStrategy = {
      resolve: (): ResolvedBatchStrategy => ({ api: 'rest', batchSize: 1, batchCount: 3 }),
    };
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([{ id: '001NEW0', success: true, errors: [] }])
      .mockRejectedValueOnce(refusedCall('INVALID_SESSION_ID', 'Session expired or invalid'));
    const records = [0, 1, 2].map((i) => ({ Id: `001OLD${i}`, Name: `R${i}` }));
    const cleanedRecords: CleanedRecord[] = records.map((r, i) => ({
      source: r,
      cleaned: { Name: r.Name },
      nullifiedFks:
        i === 0 ? [{ field: 'ParentId', sourceRefId: '001OLD9', targetObjects: ['Account'] }] : [],
    }));
    const input = makeInput(records, { cleanedRecords });

    const result = await new BatchWriter({ insertRecords }, oneByOne, noWait()).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(2);
    expect(input.remapper.get('001OLD0')).toBe('001NEW0');
    expect(result).toMatchObject({ successCount: 1, failureCount: 2 });
    expect(result.mayHaveBeenWritten).toBeUndefined();
    expect(result.pendingFkUpdates).toEqual([
      {
        objectApiName: 'Account',
        newId: '001NEW0',
        sourceId: '001OLD0',
        fieldName: 'ParentId',
        sourceRefId: '001OLD9',
      },
    ]);
    expect(result.errorSamples).toEqual([
      {
        recordSummary: 'Account batch 2/3: 2 records not written',
        messages: ['INVALID_SESSION_ID: Session expired or invalid'],
      },
    ]);
  });

  describe('a call that throws', () => {
    const oneByOne: ForgeBatchStrategy = {
      resolve: (): ResolvedBatchStrategy => ({ api: 'rest', batchSize: 1, batchCount: 3 }),
    };
    const accounts = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ Id: `001OLD${i}`, Name: `R${i}` }));

    it('never sends again a call that threw after the target committed its rows, and says which rows it may hold', async () => {
      // The target commits each row of a call on its own, then the connection
      // is reset before its answer comes back: sent again, the row it wrote
      // would be written twice.
      const committed: string[] = [];
      const insertRecords = vi.fn<InsertImpl>(async (_org, _object, rows) => {
        committed.push(...rows.map((row) => String(row['Name'])));
        if (rows.some((row) => row['Name'] === 'R1'))
          throw socketError('ECONNRESET', 'read ECONNRESET');
        return rows.map((_, i) => ({ id: `001NEW${i}`, success: true, errors: [] }));
      });
      const wait = noWait();
      const input = makeInput(accounts(3));

      const result = await new BatchWriter({ insertRecords }, oneByOne, wait).writeNode(input);

      expect(committed).toEqual(['R0', 'R1']);
      expect(wait).not.toHaveBeenCalled();
      expect(input.remapper.get('001OLD1')).toBeUndefined();
      expect(result).toMatchObject({ successCount: 1, failureCount: 2 });
      expect(result.mayHaveBeenWritten).toEqual(['001OLD1']);
      expect(result.errorSamples).toEqual([
        {
          recordSummary: 'Account batch 2/3: 1 record may have been written',
          messages: ['read ECONNRESET', MAY_HAVE_BEEN_WRITTEN, '1 record after them not sent.'],
        },
      ]);
    });

    it('keeps first the sample of a call that may have written, past three rows the target refused', async () => {
      const threeAtATime: ForgeBatchStrategy = {
        resolve: (): ResolvedBatchStrategy => ({ api: 'rest', batchSize: 3, batchCount: 2 }),
      };
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockResolvedValueOnce(
          [0, 1, 2].map(() => ({ id: '', success: false, errors: ['STRING_TOO_LONG: too long'] })),
        )
        .mockRejectedValueOnce(socketError('ETIMEDOUT'));

      const result = await new BatchWriter({ insertRecords }, threeAtATime, noWait()).writeNode(
        makeInput(accounts(4)),
      );

      expect(result.errorSamples).toHaveLength(3);
      expect(result.errorSamples[0]?.recordSummary).toBe(
        'Account batch 2/2: 1 record may have been written',
      );
      expect(result.mayHaveBeenWritten).toEqual(['001OLD3']);
      expect(result.failureCount).toBe(4);
    });

    it('sends again, after a wait that doubles, a call that never reached the target, and counts what it wrote', async () => {
      const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockRejectedValueOnce(socketError('ECONNREFUSED', 'connect ECONNREFUSED 10.0.0.1:443'))
        .mockRejectedValueOnce(socketError('EAI_AGAIN', 'getaddrinfo EAI_AGAIN'))
        .mockResolvedValueOnce([
          { id: '001NEW0', success: true, errors: [] },
          { id: '001NEW1', success: true, errors: [] },
        ]);
      const wait = noWait();
      const input = makeInput(accounts(2));
      // Its waits are said: the connection does not wait before them on its own.
      const bySender: boolean[] = [];
      const known: InsertImpl = (...given) => {
        bySender.push(goesAgainByItsSender());
        return insertRecords(...given);
      };

      const result = await new BatchWriter({ insertRecords: known }, undefined, wait).writeNode(
        input,
      );
      random.mockRestore();
      expect(bySender).toEqual([true, true, true]);

      const sent = accounts(2);
      expect(insertRecords.mock.calls.map((call) => call[2])).toEqual([sent, sent, sent]);
      // Half of each wait is left to chance: 2 s, then 4 s, three quarters of each here.
      expect(wait.mock.calls.map(([ms]) => ms)).toEqual([1_500, 3_000]);
      // The checkpoint each call has, before each send.
      expect(input.waitIfPaused).toHaveBeenCalledTimes(3);
      expect(input.remapper.get('001OLD1')).toBe('001NEW1');
      expect(result).toMatchObject({ successCount: 2, failureCount: 0, errorSamples: [] });
    });

    it('sends again a call whose session a proxy kept from being checked, and writes it', async () => {
      const refused = refusedByProxy(502, 'acme.my.salesforce.com', undefined);
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockRejectedValueOnce(
          new OrgConnectionError(
            'PROXY_REFUSED',
            'org-1',
            `"DEV" was not reached. ${refused.said} ${refused.fix}`,
            { cause: refused },
          ),
        )
        .mockResolvedValueOnce([
          { id: '001NEW0', success: true, errors: [] },
          { id: '001NEW1', success: true, errors: [] },
        ]);

      const result = await new BatchWriter({ insertRecords }, undefined, noWait()).writeNode(
        makeInput(accounts(2)),
      );

      expect(insertRecords).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({ successCount: 2, failureCount: 0, errorSamples: [] });
      expect(result.mayHaveBeenWritten).toBeUndefined();
    });

    it('stops sending a call that never reached the target after three more tries, nothing of it written', async () => {
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockRejectedValue(socketError('ENOTFOUND', 'getaddrinfo ENOTFOUND example.invalid'));
      const wait = noWait();

      const result = await new BatchWriter({ insertRecords }, undefined, wait).writeNode(
        makeInput(accounts(2)),
      );

      expect(insertRecords).toHaveBeenCalledTimes(4);
      expect(wait).toHaveBeenCalledTimes(3);
      expect(result.mayHaveBeenWritten).toBeUndefined();
      expect(result).toMatchObject({
        successCount: 0,
        failureCount: 2,
        neverSent: { notSent: 2, code: 'ORG_TEMPORARILY_UNREACHABLE' },
      });
      expect(result.errorSamples).toEqual([
        {
          recordSummary: 'Account batch 1/1: 2 records not written',
          messages: [
            'getaddrinfo ENOTFOUND example.invalid',
            'Sent 4 times, the call never reached the target: it holds none of them.',
          ],
        },
      ]);
    });

    it('sends nothing more once the run is cancelled while a call that never reached the target waits', async () => {
      // The rows were never written, nor counted: the run counts them as the
      // rows its cancel kept from the target.
      const insertRecords = vi.fn<InsertImpl>().mockRejectedValue(socketError('ECONNREFUSED'));
      const waitIfPaused = vi
        .fn<() => Promise<void>>()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('cancelled'));
      const tally = emptyBatchWriteResult();

      await expect(
        new BatchWriter({ insertRecords }, undefined, noWait()).writeNode(
          makeInput(accounts(2), { waitIfPaused }),
          tally,
        ),
      ).rejects.toThrow('cancelled');

      expect(insertRecords).toHaveBeenCalledTimes(1);
      expect(tally).toMatchObject({ successCount: 0, failureCount: 0, errorSamples: [] });
    });

    it("stops at the target's API request limit without sending again, and says so", async () => {
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockResolvedValueOnce([{ id: '001NEW0', success: true, errors: [] }])
        .mockRejectedValue(refusedCall('REQUEST_LIMIT_EXCEEDED', 'TotalRequests Limit exceeded.'));
      const wait = noWait();

      const result = await new BatchWriter({ insertRecords }, oneByOne, wait).writeNode(
        makeInput(accounts(3)),
      );

      expect(insertRecords).toHaveBeenCalledTimes(2);
      expect(wait).not.toHaveBeenCalled();
      expect(result).toMatchObject({ successCount: 1, failureCount: 2 });
      expect(result.errorSamples).toEqual([
        {
          recordSummary: 'Account batch 2/3: 2 records not written',
          messages: [
            'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
            'The target refused the call for its API request limit, which no retry gets past: ' +
              'the node stopped there.',
          ],
        },
      ]);
    });
  });

  describe('a row the target could not lock a record for', () => {
    const LOCKED = 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record';
    const locked = (): InsertResult => ({ id: '', success: false, errors: [LOCKED] });
    const written = (id: string): InsertResult => ({ id, success: true, errors: [] });

    it('sends it again after a wait, alone, and counts it written', async () => {
      const random = vi.spyOn(Math, 'random').mockReturnValue(0);
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockResolvedValueOnce([locked(), written('001NEW1')])
        .mockResolvedValueOnce([written('001NEW0')]);
      const wait = noWait();
      const input = makeInput([
        { Id: '001OLD0', Name: 'R0' },
        { Id: '001OLD1', Name: 'R1' },
      ]);

      const result = await new BatchWriter({ insertRecords }, undefined, wait).writeNode(input);
      random.mockRestore();

      expect(insertRecords.mock.calls.map((call) => call[2])).toEqual([
        [
          { Id: '001OLD0', Name: 'R0' },
          { Id: '001OLD1', Name: 'R1' },
        ],
        [{ Id: '001OLD0', Name: 'R0' }],
      ]);
      expect(wait.mock.calls.map(([ms]) => ms)).toEqual([1_000]);
      expect(input.waitIfPaused).toHaveBeenCalledTimes(2);
      expect(input.remapper.get('001OLD0')).toBe('001NEW0');
      expect(result).toMatchObject({ successCount: 2, failureCount: 0, errorSamples: [] });
    });

    it('sends it again before the next batch', async () => {
      const oneByOne: ForgeBatchStrategy = {
        resolve: (): ResolvedBatchStrategy => ({ api: 'rest', batchSize: 1, batchCount: 2 }),
      };
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockResolvedValueOnce([locked()])
        .mockResolvedValueOnce([written('001NEW0')])
        .mockResolvedValueOnce([written('001NEW1')]);

      await new BatchWriter({ insertRecords }, oneByOne, noWait()).writeNode(
        makeInput([
          { Id: '001OLD0', Name: 'R0' },
          { Id: '001OLD1', Name: 'R1' },
        ]),
      );

      expect(insertRecords.mock.calls.map((call) => call[2])).toEqual([
        [{ Id: '001OLD0', Name: 'R0' }],
        [{ Id: '001OLD0', Name: 'R0' }],
        [{ Id: '001OLD1', Name: 'R1' }],
      ]);
    });

    it('fails it, saying so, when the record stays locked through three more sends', async () => {
      const insertRecords = vi.fn<InsertImpl>().mockResolvedValue([locked()]);
      const wait = noWait();

      const result = await new BatchWriter({ insertRecords }, undefined, wait).writeNode(
        makeInput([{ Id: '001OLD0', Name: 'R0' }]),
      );

      expect(insertRecords).toHaveBeenCalledTimes(4);
      expect(wait).toHaveBeenCalledTimes(3);
      expect(result).toMatchObject({ successCount: 0, failureCount: 1 });
      expect(result.errorSamples).toEqual([
        {
          recordSummary: 'Id=001OLD0 Name=R0',
          messages: [
            LOCKED,
            'Sent again 3 times, the target still could not lock a record the write needed.',
          ],
        },
      ]);
    });

    it("sends again a row a trigger's update refused for the lock it met, by code or by text", async () => {
      // How the platform words a lock a trigger's own update met: the
      // trigger threw, under its own code, and the lock is in its message.
      const message =
        'ParentRollup: execution of AfterInsert caused by: System.DmlException: Update failed. ' +
        'First exception on row 0 with id 001000000000009AAA; first error: UNABLE_TO_LOCK_ROW, ' +
        'unable to obtain exclusive access to this record: []';
      const nested: InsertResult[] = [
        {
          id: '',
          success: false,
          errors: [`CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: ${message}`],
          errorDetails: [
            { statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY', message, fields: [] },
          ],
        },
        // As a Bulk API job's `sf__Error` reads it, with no detail to go by.
        { id: '', success: false, errors: [`CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY:${message}:--`] },
      ];
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockResolvedValueOnce(nested)
        .mockResolvedValueOnce([written('001NEW0'), written('001NEW1')]);

      const result = await new BatchWriter({ insertRecords }, undefined, noWait()).writeNode(
        makeInput([
          { Id: '001OLD0', Name: 'R0' },
          { Id: '001OLD1', Name: 'R1' },
        ]),
      );

      expect(insertRecords).toHaveBeenCalledTimes(2);
      expect(insertRecords.mock.calls[1]?.[2]).toEqual([
        { Id: '001OLD0', Name: 'R0' },
        { Id: '001OLD1', Name: 'R1' },
      ]);
      expect(result).toMatchObject({ successCount: 2, failureCount: 0, errorSamples: [] });
    });

    it('never sends again a row refused for a lock and for something else', async () => {
      const insertRecords = vi.fn<InsertImpl>().mockResolvedValue([
        {
          id: '',
          success: false,
          errors: [LOCKED, 'STRING_TOO_LONG: Name: data value too large'],
        },
      ]);

      const result = await new BatchWriter({ insertRecords }, undefined, noWait()).writeNode(
        makeInput([{ Id: '001OLD0', Name: 'R0' }]),
      );

      expect(insertRecords).toHaveBeenCalledTimes(1);
      expect(result.failureCount).toBe(1);
    });

    it('leaves it failed with its refusal when the run is cancelled while it waits', async () => {
      const insertRecords = vi.fn<InsertImpl>().mockResolvedValueOnce([locked()]);
      const waitIfPaused = vi
        .fn<() => Promise<void>>()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('cancelled'));
      const tally = emptyBatchWriteResult();

      await expect(
        new BatchWriter({ insertRecords }, undefined, noWait()).writeNode(
          makeInput([{ Id: '001OLD0', Name: 'R0' }], { waitIfPaused }),
          tally,
        ),
      ).rejects.toThrow('cancelled');

      expect(insertRecords).toHaveBeenCalledTimes(1);
      expect(tally).toMatchObject({ successCount: 0, failureCount: 1 });
      expect(tally.errorSamples).toEqual([
        { recordSummary: 'Id=001OLD0 Name=R0', messages: [LOCKED, 'Not sent again: cancelled'] },
      ]);
    });

    it('says which rows the target may hold when the call that sends them again breaks once out', async () => {
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockResolvedValueOnce([locked(), written('001NEW1')])
        .mockRejectedValueOnce(socketError('ECONNRESET'));

      const result = await new BatchWriter({ insertRecords }, undefined, noWait()).writeNode(
        makeInput([
          { Id: '001OLD0', Name: 'R0' },
          { Id: '001OLD1', Name: 'R1' },
        ]),
      );

      expect(insertRecords).toHaveBeenCalledTimes(2);
      expect(result.mayHaveBeenWritten).toEqual(['001OLD0']);
      expect(result).toMatchObject({ successCount: 1, failureCount: 1 });
      expect(result.errorSamples[0]?.recordSummary).toBe(
        'Account, sent again: 1 record may have been written',
      );
    });
  });

  it('counts each call in the tally it is given, so a cancel before the next call keeps what the first wrote', async () => {
    // The cancel is thrown by the checkpoint before the second call: the
    // result this would have returned never is, and the tally is all the
    // caller has of the row the first call created.
    const oneByOne: ForgeBatchStrategy = {
      resolve: (): ResolvedBatchStrategy => ({ api: 'rest', batchSize: 1, batchCount: 3 }),
    };
    const records = [0, 1, 2].map((i) => ({ Id: `001OLD${i}`, Name: `R${i}` }));
    const waitIfPaused = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('cancelled'));
    const input = makeInput(records, { waitIfPaused });
    const tally = emptyBatchWriteResult();

    await expect(new BatchWriter(makeDeps(), oneByOne).writeNode(input, tally)).rejects.toThrow(
      'cancelled',
    );

    expect(input.remapper.createdByObject()).toEqual([
      { objectApiName: 'Account', sourceIds: ['001OLD0'] },
    ]);
    expect(tally).toMatchObject({ successCount: 1, failureCount: 0 });
  });

  it('counts API-truncated results as failures with an explicit sample', async () => {
    const deps = makeDeps(async () => [{ id: '001NEW0', success: true, errors: [] }]);
    const input = makeInput([
      { Id: '001A', Name: 'A' },
      { Id: '001B', Name: 'B' },
    ]);
    const result = await new BatchWriter(deps).writeNode(input);

    expect(result.successCount).toBe(1);
    expect(result.failureCount).toBe(1);
    expect(result.errorSamples[0].messages[0]).toContain('API truncated batch: 1/2');
  });

  describe('a row the target already holds', () => {
    /** Fake Account ids: the source record, and the one the target already holds. */
    const SOURCE_ID = '001Fk00000QrStUIAV';
    const EXISTING_15 = '001Fk00000AbCdE';
    const EXISTING_18 = '001Fk00000AbCdEIAV';

    /** One Account refused the way `toSaveOutcome` reads a unique index refusal. */
    function refusedWith(errors: string[], duplicateMatchIds?: string[]): WriterDeps {
      return makeDeps(async () => [
        { id: '', success: false, errors, ...(duplicateMatchIds ? { duplicateMatchIds } : {}) },
      ]);
    }

    function accountInput(overrides?: Partial<WriteNodeInput>): WriteNodeInput {
      return makeInput([{ Id: SOURCE_ID, Name: 'Acme' }], {
        records: [{ Name: 'Acme' }],
        cleanedRecords: [
          {
            source: { Id: SOURCE_ID, Name: 'Acme' },
            cleaned: { Name: 'Acme' },
            nullifiedFks: [
              { field: 'ParentId', sourceRefId: '001Fk00000ZzYxWIAV', targetObjects: ['Account'] },
            ],
          },
        ],
        targetKeyPrefix: '001',
        ...overrides,
      });
    }

    it('links the row to the record a unique index names, and counts it apart', async () => {
      const deps = refusedWith([
        `DUPLICATE_VALUE: duplicate value found: ExternalKey__c duplicates value on record with id: ${EXISTING_15}`,
      ]);
      const input = accountInput();

      const result = await new BatchWriter(deps).writeNode(input);

      expect(input.remapper.get(SOURCE_ID)).toBe(EXISTING_18);
      expect(input.remapper.isExisting(SOURCE_ID)).toBe(true);
      expect(result).toMatchObject({
        successCount: 0,
        linkedExistingCount: 1,
        failureCount: 0,
        unidentifiedExistingCount: 0,
        errorSamples: [],
      });
    });

    it('never links a row the target refuses for a value the run wrote: the record it names is another person’s', async () => {
      // A pseudonym met a value the target held, drawn by an earlier run with
      // another key: the row was linked to that record, children and all.
      const deps = refusedWith([
        `DUPLICATE_VALUE: duplicate value found: Customer_SSN__c duplicates value on record with id: ${EXISTING_15}`,
      ]);
      const input = accountInput({
        records: [{ Name: 'Acme', Customer_SSN__c: 'k3v9q0x1m2z' }],
        cleanedRecords: [
          {
            source: { Id: SOURCE_ID, Name: 'Acme', Customer_SSN__c: '123-45-6789' },
            cleaned: { Name: 'Acme', Customer_SSN__c: '123-45-6789' },
            nullifiedFks: [],
          },
        ],
      });

      const result = await new BatchWriter(deps).writeNode(input);

      expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
      expect(result).toMatchObject({
        linkedExistingCount: 0,
        failureCount: 1,
        // Not one the target holds: its children are left without it.
        alreadyExistsCount: 0,
      });
      expect(result.errorSamples[0]?.messages).toContain(notLinkedNote('Customer_SSN__c'));
    });

    it('links a row refused for a value it holds as read, beside one the run wrote', async () => {
      const deps = refusedWith([
        `DUPLICATE_VALUE: duplicate value found: ExternalKey__c duplicates value on record with id: ${EXISTING_15}`,
      ]);
      const input = accountInput({
        records: [{ Name: 'Acme', ExternalKey__c: 'K-1', Customer_SSN__c: 'k3v9q0x1m2z' }],
        cleanedRecords: [
          {
            source: { Id: SOURCE_ID, Name: 'Acme' },
            cleaned: { Name: 'Acme', ExternalKey__c: 'K-1', Customer_SSN__c: '123-45-6789' },
            nullifiedFks: [],
          },
        ],
      });

      const result = await new BatchWriter(deps).writeNode(input);

      expect(input.remapper.get(SOURCE_ID)).toBe(EXISTING_18);
      expect(result.linkedExistingCount).toBe(1);
    });

    it('never links a row refused on a field the run writes itself, its pseudonym the value read', async () => {
      // On a field of one character, a pseudonym fell on the value read: taken
      // for one written as read, the row was linked to the copy of another
      // person, which the run before had given the same letter.
      const deps = refusedWith([
        `DUPLICATE_VALUE: duplicate value found: W_C__c duplicates value on record with id: ${EXISTING_15}`,
      ]);
      const input = accountInput({
        records: [{ Name: 'Acme', W_C__c: 'o' }],
        cleanedRecords: [
          {
            source: { Id: SOURCE_ID, Name: 'Acme', W_C__c: 'o' },
            cleaned: { Name: 'Acme', W_C__c: 'o' },
            nullifiedFks: [],
          },
        ],
        writtenByTheRun: new Set(['W_C__c']),
      });

      const result = await new BatchWriter(deps).writeNode(input);

      expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
      expect(result).toMatchObject({
        linkedExistingCount: 0,
        failureCount: 1,
        alreadyExistsCount: 0,
      });
      expect(result.errorSamples[0]?.messages).toContain(notLinkedNote('W_C__c'));
    });

    it('links a row refused on a field the run writes as read, beside one it writes itself', async () => {
      const deps = refusedWith([
        `DUPLICATE_VALUE: duplicate value found: ExternalKey__c duplicates value on record with id: ${EXISTING_15}`,
      ]);
      const input = accountInput({
        records: [{ Name: 'Acme', ExternalKey__c: 'K-1', W_C__c: 'o' }],
        cleanedRecords: [
          {
            source: { Id: SOURCE_ID, Name: 'Acme' },
            cleaned: { Name: 'Acme', ExternalKey__c: 'K-1', W_C__c: 'o' },
            nullifiedFks: [],
          },
        ],
        writtenByTheRun: new Set(['W_C__c']),
      });

      const result = await new BatchWriter(deps).writeNode(input);

      expect(input.remapper.get(SOURCE_ID)).toBe(EXISTING_18);
      expect(result.linkedExistingCount).toBe(1);
    });

    it('never queues a pass-2 update against a record the run did not create', async () => {
      const deps = refusedWith([
        `DUPLICATE_VALUE: duplicate value found: ExternalKey__c duplicates value on record with id: ${EXISTING_15}`,
      ]);

      const result = await new BatchWriter(deps).writeNode(accountInput());

      expect(result.pendingFkUpdates).toEqual([]);
    });

    it('links the row to the single record a blocking duplicate rule matched', async () => {
      const deps = refusedWith(['DUPLICATES_DETECTED: Use one of these records?'], [EXISTING_18]);
      const input = accountInput();

      const result = await new BatchWriter(deps).writeNode(input);

      expect(input.remapper.get(SOURCE_ID)).toBe(EXISTING_18);
      expect(result.linkedExistingCount).toBe(1);
    });

    it('counts a duplicate Salesforce does not name as a failure it could not identify', async () => {
      const deps = refusedWith([
        'DUPLICATE_VALUE: duplicate value found: <unknown> duplicates value on record with id: <unknown>',
      ]);
      const input = accountInput();

      const result = await new BatchWriter(deps).writeNode(input);

      expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
      expect(result).toMatchObject({
        linkedExistingCount: 0,
        failureCount: 1,
        alreadyExistsCount: 1,
        unidentifiedExistingCount: 1,
      });
      expect(result.errorSamples).toHaveLength(1);
    });

    it('does not link to an id of another object', async () => {
      const deps = refusedWith([
        'DUPLICATE_VALUE: duplicate value found: ExternalKey__c duplicates value on record with id: 003Fk00000MnOpQ',
      ]);
      const input = accountInput();

      const result = await new BatchWriter(deps).writeNode(input);

      expect(input.remapper.get(SOURCE_ID)).toBeUndefined();
      expect(result.unidentifiedExistingCount).toBe(1);
    });

    it('leaves a row refused for another reason as it was', async () => {
      const deps = refusedWith(['FIELD_CUSTOM_VALIDATION_EXCEPTION: Region is required']);

      const result = await new BatchWriter(deps).writeNode(accountInput());

      expect(result).toMatchObject({
        failureCount: 1,
        alreadyExistsCount: 0,
        unidentifiedExistingCount: 0,
        linkedExistingCount: 0,
      });
    });
  });

  it('caps error samples at 3 per node', async () => {
    const deps = makeDeps(async (_orgId, _obj, recs) =>
      recs.map(() => ({ id: '', success: false, errors: ['FAIL'] })),
    );
    const records = Array.from({ length: 10 }, (_, i) => ({ Id: `001${i}`, Name: `R${i}` }));
    const result = await new BatchWriter(deps).writeNode(makeInput(records));

    expect(result.failureCount).toBe(10);
    expect(result.errorSamples).toHaveLength(3);
  });

  it('upserts on a unique external Id field when upsertMode=auto', async () => {
    const upsertRecords = vi
      .fn<UpsertFn>()
      .mockResolvedValue([{ id: '001UP1', success: true, errors: [] }]);
    const deps: WriterDeps = { ...makeDeps(), upsertRecords };
    const infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const fields: FieldInfo[] = [
      ...FIELDS,
      {
        name: 'ExternalKey__c',
        queryable: true,
        createable: true,
        isReference: false,
        externalId: true,
      },
    ];
    const input = makeInput([{ Id: '001OLD', ExternalKey__c: 'KEY-1' }], {
      records: [{ ExternalKey__c: 'KEY-1' }],
      cleanedRecords: [
        {
          source: { Id: '001OLD', ExternalKey__c: 'KEY-1' },
          cleaned: { ExternalKey__c: 'KEY-1' },
          nullifiedFks: [],
        },
      ],
      fieldInfos: fields,
      creatableFields: new Set(['ExternalKey__c']),
      upsertMode: 'auto',
    });
    await new BatchWriter(deps).writeNode(input);

    expect(upsertRecords).toHaveBeenCalledWith('tgt', 'Account', 'ExternalKey__c', [
      { ExternalKey__c: 'KEY-1' },
    ]);
    expect(deps.insertRecords).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('ExternalKey__c'));
    infoSpy.mockRestore();
  });

  it('keeps an upsert call before it goes, with the external id it matches by, and closes it once answered', async () => {
    const told: string[] = [];
    const upsertRecords = vi.fn<UpsertFn>().mockImplementation(async () => {
      told.push('upsert');
      return [{ id: '001UP1', success: true, created: true, errors: [] }];
    });
    const deps: WriterDeps = { ...makeDeps(), upsertRecords };
    const fields: FieldInfo[] = [
      ...FIELDS,
      {
        name: 'ExternalKey__c',
        queryable: true,
        createable: true,
        isReference: false,
        externalId: true,
      },
    ];
    const input = makeInput([{ Id: '001OLD', ExternalKey__c: 'KEY-1' }], {
      records: [{ ExternalKey__c: 'KEY-1' }],
      cleanedRecords: [
        {
          source: { Id: '001OLD', ExternalKey__c: 'KEY-1' },
          cleaned: { ExternalKey__c: 'KEY-1' },
          nullifiedFks: [],
        },
      ],
      fieldInfos: fields,
      creatableFields: new Set(['ExternalKey__c']),
      upsertMode: 'auto',
      calls: {
        sending: (objectApiName, rows, upsertField) => {
          told.push(
            `sending ${objectApiName} ${rows.map((row) => row.sourceId).join(',')} by ${String(upsertField)}`,
          );
          return 'call-1';
        },
        answered: (callId) => told.push(`answered ${callId}`),
      },
    });

    await new BatchWriter(deps).writeNode(input);

    // Kept before it went: a removal of a run cut short during it reads it back.
    expect(told).toEqual(['sending Account 001OLD by ExternalKey__c', 'upsert', 'answered call-1']);
  });

  it('names an upsert that goes on with one more send by both, and sends nothing the journal does not take', async () => {
    const lines: string[] = [];
    let full = false;
    const store = ForgeRunStore.open({
      ...memoryRunFile(),
      append: (text) => {
        if (full) throw new Error('ENOSPC: no space left on device');
        const written = String(text).split('\n');
        lines.push(...written.filter((line) => line.startsWith('["x"')));
      },
    });
    store.beginPart(new Date());
    const sends: string[] = [];
    /** Rows a SOAP call takes, then those it does not carry, through REST, five minutes later. */
    const upsertRecords = vi.fn<UpsertFn>().mockImplementation(async () => {
      sends.push('first');
      vi.setSystemTime(Date.now() + 5 * 60_000);
      const refused = await tellOneMoreSend().then(
        () => void sends.push('second'),
        (err: Error) => err.message,
      );
      return [
        { id: '001UP1', success: true, created: true, errors: [] },
        refused === undefined
          ? { id: '001UP2', success: true, created: true, errors: [] }
          : { id: '', success: false, errors: [refused] },
      ];
    });
    const key = { name: 'ExternalKey__c', queryable: true, createable: true, externalId: true };
    const input = () =>
      makeInput(
        [1, 2].map((n) => ({ Id: `001000000000${n}00AAA`, ExternalKey__c: `KEY-${n}` })),
        {
          records: [1, 2].map((n) => ({ ExternalKey__c: `KEY-${n}` })),
          fieldInfos: [...FIELDS, { ...key, isReference: false }],
          creatableFields: new Set(['ExternalKey__c']),
          upsertMode: 'auto',
          calls: insertCallsIn(store),
        },
      );
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T08:00:00.000Z') });
    try {
      await new BatchWriter({ ...makeDeps(), upsertRecords }).writeNode(input());
      expect(sends).toEqual(['first', 'second']);
      const [first, second, ...others] = lines.map((line) => JSON.parse(line) as unknown[]);
      expect(others).toEqual([]);
      expect(first[3]).toBe('2026-12-01T08:00:00.000Z');
      // The same call, its rows and what it matches them by: its date alone is another.
      expect(second).toEqual([...first.slice(0, 3), '2026-12-01T08:05:00.000Z', ...first.slice(4)]);

      // The disk fills up while a call is out: what it goes on with is not sent.
      upsertRecords.mockClear();
      const upsert = upsertRecords.getMockImplementation() as UpsertFn;
      upsertRecords.mockImplementation((...sent) => {
        full = true;
        return upsert(...sent);
      });
      const cut = await new BatchWriter({ ...makeDeps(), upsertRecords }).writeNode(input());
      expect(sends).toEqual(['first', 'second', 'first']);
      expect(cut).toMatchObject({ successCount: 1, failureCount: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts a row the upsert matched by its external id as updated, never as one the run created', async () => {
    const upsertRecords = vi.fn<UpsertFn>().mockResolvedValue([
      { id: '001NEW1', success: true, created: true, errors: [] },
      { id: '001HELD', success: true, created: false, errors: [] },
    ]);
    const deps: WriterDeps = { ...makeDeps(), upsertRecords };
    const infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const fields: FieldInfo[] = [
      ...FIELDS,
      {
        name: 'ExternalKey__c',
        queryable: true,
        createable: true,
        isReference: false,
        externalId: true,
      },
    ];
    const source = [
      { Id: '001OLD1', ExternalKey__c: 'KEY-1' },
      { Id: '001OLD2', ExternalKey__c: 'KEY-2' },
    ];
    const remapper = new IdRemapper();
    const input = makeInput(source, {
      records: source.map((r) => ({ ExternalKey__c: r.ExternalKey__c })),
      fieldInfos: fields,
      creatableFields: new Set(['ExternalKey__c']),
      upsertMode: 'auto',
      remapper,
    });
    const result = await new BatchWriter(deps).writeNode(input);

    expect(result.successCount).toBe(1);
    expect(result.updatedCount).toBe(1);
    // Its children still point at the record the upsert wrote over.
    expect(remapper.get('001OLD2')).toBe('001HELD');
    expect(remapper.createdByObject()).toEqual([
      { objectApiName: 'Account', sourceIds: ['001OLD1'] },
    ]);
    infoSpy.mockRestore();
  });

  it('tells of each row it created without a record type, and of none that went with one or failed', async () => {
    const deps = makeDeps(async (_org, _object, rows) =>
      rows.map((row, i) =>
        row['Name'] === 'Refused'
          ? {
              id: '',
              success: false,
              errors: ['REQUIRED_FIELD_MISSING: Required fields are missing'],
            }
          : { id: `006NEW${i}`, success: true, errors: [] },
      ),
    );
    const source = [
      { Id: '006OLD0', Name: 'On Master', RecordTypeId: null },
      { Id: '006OLD1', Name: 'Typed', RecordTypeId: '012000000000101AAA' },
      { Id: '006OLD2', Name: 'Refused', RecordTypeId: null },
    ];
    const told: Array<[unknown, string]> = [];
    const input = makeInput(source, {
      node: makeNode('Opportunity', 3),
      // As the write sends them: the one on Master without the field.
      records: [
        { Name: 'On Master' },
        { Name: 'Typed', RecordTypeId: '012000000000101AAA' },
        { Name: 'Refused' },
      ],
      creatableFields: new Set(['Name', 'RecordTypeId']),
      onCreatedWithoutRecordType: (built, targetId) => told.push([built?.source['Id'], targetId]),
    });

    await new BatchWriter(deps).writeNode(input);

    expect(told).toEqual([['006OLD0', '006NEW0']]);
  });

  it('tells of no row an upsert wrote over: the record keeps the record type it had', async () => {
    const upsertRecords = vi.fn<UpsertFn>().mockResolvedValue([
      { id: '006NEW1', success: true, created: true, errors: [] },
      { id: '006HELD', success: true, created: false, errors: [] },
    ]);
    const deps: WriterDeps = { ...makeDeps(), upsertRecords };
    const fields: FieldInfo[] = [
      ...FIELDS,
      {
        name: 'ExternalKey__c',
        queryable: true,
        createable: true,
        isReference: false,
        externalId: true,
      },
    ];
    const source = [
      { Id: '006OLD1', ExternalKey__c: 'KEY-1' },
      { Id: '006OLD2', ExternalKey__c: 'KEY-2' },
    ];
    const told: string[] = [];
    const input = makeInput(source, {
      node: makeNode('Opportunity', 2),
      records: source.map((r) => ({ ExternalKey__c: r.ExternalKey__c })),
      fieldInfos: fields,
      creatableFields: new Set(['ExternalKey__c']),
      upsertMode: 'auto',
      onCreatedWithoutRecordType: (_built, targetId) => told.push(targetId),
    });

    await new BatchWriter(deps).writeNode(input);

    expect(told).toEqual(['006NEW1']);
  });

  it('falls back to insert when no external Id candidate is unique across the batch', async () => {
    const upsertRecords = vi.fn<UpsertFn>().mockResolvedValue([]);
    const deps: WriterDeps = { ...makeDeps(), upsertRecords };
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const fields: FieldInfo[] = [
      ...FIELDS,
      {
        name: 'ExternalKey__c',
        queryable: true,
        createable: true,
        isReference: false,
        externalId: true,
      },
    ];
    const dupes = [
      { Id: '001A', ExternalKey__c: 'SAME' },
      { Id: '001B', ExternalKey__c: 'SAME' },
    ];
    const input = makeInput(dupes, {
      records: dupes.map((d) => ({ ExternalKey__c: d.ExternalKey__c })),
      fieldInfos: fields,
      creatableFields: new Set(['ExternalKey__c']),
      upsertMode: 'auto',
    });
    await new BatchWriter(deps).writeNode(input);

    expect(upsertRecords).not.toHaveBeenCalled();
    expect(deps.insertRecords).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('falling back to insert'));
    warnSpy.mockRestore();
  });

  describe('the key a simulation says the writer upserts by (`UpsertOfThePage.writerKey`)', () => {
    /** An External ID of the rows. */
    const key = (name: string): FieldInfo => ({
      name,
      queryable: true,
      createable: true,
      isReference: false,
      externalId: true,
    });

    /**
     * The key the writer upserts `read` by, written as `written`, and the key
     * a simulation of the same page says, the personal key `personal` chosen
     * on the rows as read when one is.
     */
    async function bothKeys(options: {
      fields: FieldInfo[];
      creatable: string[];
      read: Array<Record<string, unknown>>;
      written: Array<Record<string, unknown>>;
      personal?: string;
      cut?: string[];
    }): Promise<{ writer: string | undefined; simulated: string | undefined }> {
      const upsertRecords = vi
        .fn<UpsertFn>()
        .mockImplementation(async (_org, _object, _key, rows) =>
          rows.map((_, i) => ({ id: `001UP${i}`, success: true, created: true, errors: [] })),
        );
      const deps: WriterDeps = { ...makeDeps(), upsertRecords };
      const creatable = new Set(options.creatable);
      const page = new KeysAsRead().page('Account', {
        upserts: true,
        creatable,
        ...(options.cut ? { cut: new Set(options.cut) } : {}),
      });
      if (options.personal !== undefined) {
        page.keyAsRead([options.personal], options.read, options.fields, {});
      }
      const input = makeInput(options.read, {
        records: options.written,
        fieldInfos: [...FIELDS, ...options.fields],
        creatableFields: creatable,
        upsertMode: 'auto',
        ...page.writes(),
      });
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      await new BatchWriter(deps).writeNode(input);
      warnSpy.mockRestore();

      return {
        writer: upsertRecords.mock.calls[0]?.[2],
        simulated: page.writerKey(input.fieldInfos, input.records, input.cleanedRecords),
      };
    }

    it('names the key the writer upserts by, or none where it inserts, whatever the page', async () => {
      const rows = (...values: Array<Record<string, string>>) =>
        values.map((value, i) => ({ Id: `001OLD${i}`, ...value }));
      const cases = {
        // Two keys: the first in the alphabet whose value each row holds once.
        twoKeys: {
          fields: [key('B_Key__c'), key('A_Key__c')],
          creatable: ['A_Key__c', 'B_Key__c'],
          read: rows({ A_Key__c: 'A-1', B_Key__c: 'B-1' }, { A_Key__c: 'A-2', B_Key__c: 'B-2' }),
        },
        // The first not createable in the target: the second.
        notCreatable: {
          fields: [key('A_Key__c'), key('B_Key__c')],
          creatable: ['B_Key__c'],
          read: rows({ A_Key__c: 'A-1', B_Key__c: 'B-1' }),
        },
        // No External ID: inserted.
        noKey: { fields: [], creatable: ['Name'], read: rows({ Name: 'Acme' }) },
        // The personal key the run chose on the rows as read, alone.
        personal: {
          fields: [key('P_Key__c')],
          creatable: ['P_Key__c'],
          read: rows({ P_Key__c: 'P-1' }),
          personal: 'P_Key__c',
        },
        // Chosen over a key the run cuts, which the writer is not told of:
        // the personal key alone, not the first in the alphabet.
        personalOverACutKey: {
          fields: [key('A_Key__c'), key('P_Key__c')],
          creatable: ['A_Key__c', 'P_Key__c'],
          read: rows({ A_Key__c: 'A-1', P_Key__c: 'P-1' }),
          personal: 'P_Key__c',
          cut: ['A_Key__c'],
        },
      };
      for (const [name, page] of Object.entries(cases)) {
        const { writer, simulated } = await bothKeys({ ...page, written: page.read });
        expect({ name, simulated }).toEqual({ name, simulated: writer });
      }
      expect((await bothKeys({ ...cases.twoKeys, written: cases.twoKeys.read })).writer).toBe(
        'A_Key__c',
      );
      expect(
        (await bothKeys({ ...cases.notCreatable, written: cases.notCreatable.read })).writer,
      ).toBe('B_Key__c');
      expect((await bothKeys({ ...cases.personal, written: cases.personal.read })).writer).toBe(
        'P_Key__c',
      );
      expect(
        (await bothKeys({ ...cases.personalOverACutKey, written: cases.personalOverACutKey.read }))
          .writer,
      ).toBe('P_Key__c');

      // A key the anonymization wrote is none, for either.
      const anonymized = await bothKeys({
        fields: [key('A_Key__c')],
        creatable: ['A_Key__c'],
        read: rows({ A_Key__c: 'A-1' }),
        written: [{ A_Key__c: '[REDACTED]' }],
      });
      expect(anonymized).toEqual({ writer: undefined, simulated: undefined });
    });
  });

  describe('the key of a run, chosen on the values read before the anonymization', () => {
    const keyField: FieldInfo = {
      name: 'ExternalKey__c',
      queryable: true,
      createable: true,
      isReference: false,
      externalId: true,
    };
    /** Rows as read, and as the anonymization wrote their key. */
    const anonymizedKeys = (read: string[], written: string[]) =>
      makeInput(
        read.map((key, i) => ({ Id: `001OLD${i}`, ExternalKey__c: key })),
        {
          records: written.map((key) => ({ ExternalKey__c: key })),
          fieldInfos: [...FIELDS, keyField],
          creatableFields: new Set(['ExternalKey__c']),
          upsertMode: 'auto',
        },
      );

    it("upserts by no key a row writes anonymized: one row's [REDACTED] keyed the copy of another record", async () => {
      const upsertRecords = vi.fn<UpsertFn>().mockResolvedValue([]);
      const deps: WriterDeps = { ...makeDeps(), upsertRecords };
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      await new BatchWriter(deps).writeNode(anonymizedKeys(['KEY-1'], ['[REDACTED]']));

      expect(upsertRecords).not.toHaveBeenCalled();
      expect(deps.insertRecords).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('"ExternalKey__c" is not written as read'),
      );
      warnSpy.mockRestore();
    });

    it("upserts by no key whose values the run drew, unique as they are: the next run's match none", async () => {
      const upsertRecords = vi.fn<UpsertFn>().mockResolvedValue([]);
      const deps: WriterDeps = { ...makeDeps(), upsertRecords };

      await new BatchWriter(deps).writeNode(
        anonymizedKeys(['KEY-1', 'KEY-2'], ['3f9a0c1e', '77b2d410']),
      );

      expect(upsertRecords).not.toHaveBeenCalled();
      expect(deps.insertRecords).toHaveBeenCalledTimes(1);
    });

    it('upserts by the personal key the run chose, and by no other candidate, as it went as read for it alone', async () => {
      // A_Key__c comes first in the alphabet and is unique on these rows: the
      // run chose on a whole object's rows, and the key it wrote as read is
      // the one the rows go by, or none.
      const upsertRecords = vi.fn<UpsertFn>().mockResolvedValue([]);
      const deps: WriterDeps = { ...makeDeps(), upsertRecords };
      const other: FieldInfo = { ...keyField, name: 'A_Key__c' };
      const rows = [
        { Id: '001OLD0', A_Key__c: 'A-1', ExternalKey__c: 'KEY-1' },
        { Id: '001OLD1', A_Key__c: 'A-2', ExternalKey__c: 'KEY-2' },
      ];
      const input = (upsertKey?: string): WriteNodeInput =>
        makeInput(rows, {
          records: rows.map(({ A_Key__c, ExternalKey__c }) => ({ A_Key__c, ExternalKey__c })),
          fieldInfos: [...FIELDS, other, keyField],
          creatableFields: new Set(['A_Key__c', 'ExternalKey__c']),
          upsertMode: 'auto',
          ...(upsertKey ? { upsertKey } : {}),
        });

      await new BatchWriter(deps).writeNode(input('ExternalKey__c'));
      await new BatchWriter(deps).writeNode(input());

      expect(upsertRecords.mock.calls.map((call) => call[2])).toEqual([
        'ExternalKey__c',
        'A_Key__c',
      ]);
    });

    it('inserts a page of a node read a page at a time whose key the anonymization wrote', async () => {
      const upsertRecords = vi.fn<UpsertFn>().mockResolvedValue([]);
      const deps: WriterDeps = { ...makeDeps(), upsertRecords };
      const tableKeys = { unique: new Set(['ExternalKey__c']), sent: new Set<string>() };

      await new BatchWriter(deps).writeNode({
        ...anonymizedKeys(['KEY-1'], ['[REDACTED]']),
        tableKeys,
      });

      expect(upsertRecords).not.toHaveBeenCalled();
      expect(tableKeys.sent.size).toBe(0);
    });
  });

  describe('a node written a page at a time, its keys judged on every row read', () => {
    const keyed = (name: string): FieldInfo => ({
      name,
      queryable: true,
      createable: true,
      isReference: false,
      externalId: true,
    });
    const fields: FieldInfo[] = [...FIELDS, keyed('A_Key__c'), keyed('B_Key__c')];
    const page = (rows: Array<Record<string, unknown>>) =>
      makeInput(rows, {
        records: rows.map(({ Id: _id, ...payload }) => payload),
        fieldInfos: fields,
        creatableFields: new Set(['Name', 'A_Key__c', 'B_Key__c']),
        upsertMode: 'auto',
      });
    const created = async (_org: string, _object: string, _field: string, rows: unknown[]) =>
      rows.map((_, i) => ({ id: `001UP${i}`, success: true, created: true, errors: [] }));

    it('upserts every page by the first key unique on every row, though another is unique on the page', async () => {
      const upsertRecords = vi.fn<UpsertFn>().mockImplementation(created);
      const writer = new BatchWriter({ ...makeDeps(), upsertRecords });
      // A_Key__c repeats across pages: judged on the rows read, only B_Key__c is a key.
      const tableKeys = { unique: new Set(['B_Key__c']), sent: new Set<string>() };

      await writer.writeNode({
        ...page([{ Id: '001A', A_Key__c: 'A-1', B_Key__c: 'B-1' }]),
        tableKeys,
      });
      await writer.writeNode({
        ...page([{ Id: '001B', A_Key__c: 'A-1', B_Key__c: 'B-2' }]),
        tableKeys,
      });

      expect(upsertRecords.mock.calls.map(([, , field]) => field)).toEqual([
        'B_Key__c',
        'B_Key__c',
      ]);
    });

    it('inserts a page whose row, as written, repeats a value of the key an earlier page sent', async () => {
      const upsertRecords = vi.fn<UpsertFn>().mockImplementation(created);
      const deps: WriterDeps = { ...makeDeps(), upsertRecords };
      const writer = new BatchWriter(deps);
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const tableKeys = { unique: new Set(['A_Key__c']), sent: new Set<string>() };

      await writer.writeNode({ ...page([{ Id: '001A', A_Key__c: 'CUT' }]), tableKeys });
      // Unique as read, the same once cut to the target's length: upserted, it
      // would write over the record the first page created.
      await writer.writeNode({ ...page([{ Id: '001B', A_Key__c: 'CUT' }]), tableKeys });

      expect(upsertRecords).toHaveBeenCalledTimes(1);
      expect(deps.insertRecords).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('an earlier page sent'));
      warnSpy.mockRestore();
    });

    it('inserts a page whose row, as written, leaves the key empty', async () => {
      const upsertRecords = vi.fn<UpsertFn>().mockImplementation(created);
      const deps: WriterDeps = { ...makeDeps(), upsertRecords };
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const tableKeys = { unique: new Set(['A_Key__c']), sent: new Set<string>() };

      await new BatchWriter(deps).writeNode({
        ...page([
          { Id: '001A', A_Key__c: 'A-1' },
          { Id: '001B', A_Key__c: '' },
        ]),
        tableKeys,
      });

      expect(upsertRecords).not.toHaveBeenCalled();
      expect(deps.insertRecords).toHaveBeenCalledTimes(1);
      expect(tableKeys.sent.size).toBe(0);
      warnSpy.mockRestore();
    });

    it('inserts every page when no key is unique on every row read', async () => {
      const upsertRecords = vi.fn<UpsertFn>().mockImplementation(created);
      const deps: WriterDeps = { ...makeDeps(), upsertRecords };
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

      await new BatchWriter(deps).writeNode({
        ...page([{ Id: '001A', A_Key__c: 'A-1', B_Key__c: 'B-1' }]),
        tableKeys: { unique: new Set(), sent: new Set() },
      });

      expect(upsertRecords).not.toHaveBeenCalled();
      expect(deps.insertRecords).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('across the rows read'));
      warnSpy.mockRestore();
    });
  });

  // ForgeBatchStrategy.resolve() returns api:'bulk' + batchSize:10_000
  // above 200 records, but insertRecords/upsertRecords are wired (in
  // composition/forgeComposition.ts) to conn.sobject(x).create/upsert, i.e.
  // REST sObject Collections, which rejects more than 200 records per call.
  it('caps batches at the REST limit when the strategy resolves to bulk', async () => {
    const records = Array.from({ length: 450 }, (_, i) => ({ Id: `001OLD${i}`, Name: `R${i}` }));
    const deps = makeDeps();
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const input = makeInput(records, {
      node: { ...makeNode('Account', 450), batchStrategy: 'auto' },
    });

    const result = await new BatchWriter(deps).writeNode(input);

    expect(vi.mocked(deps.insertRecords).mock.calls.map((c) => c[2].length)).toEqual([
      200, 200, 50,
    ]);
    expect(result.successCount).toBe(450);
    expect(input.waitIfPaused).toHaveBeenCalledTimes(3);

    const running = vi
      .mocked(input.onProgress)
      .mock.calls.map((c) => c[0])
      .filter((e) => e.status === 'running');
    expect(running[0].message).toContain('in 3 batch(es)');
    expect(running[running.length - 1].progress).toBe(100);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('max 200'));
    warnSpy.mockRestore();
  });

  it('clamps any strategy that asks for more than the write API accepts', async () => {
    const records = Array.from({ length: 300 }, (_, i) => ({ Id: `001OLD${i}`, Name: `R${i}` }));
    const deps = makeDeps();
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const strategy: ForgeBatchStrategy = {
      resolve: (): ResolvedBatchStrategy => ({ api: 'bulk', batchSize: 10_000, batchCount: 1 }),
    };

    await new BatchWriter(deps, strategy).writeNode(makeInput(records));

    expect(vi.mocked(deps.insertRecords).mock.calls.map((c) => c[2].length)).toEqual([200, 100]);
    warnSpy.mockRestore();
  });
});

describe('resolveWriteBatching', () => {
  it('clamps a bulk-sized batch down to the REST write limit', () => {
    expect(resolveWriteBatching({ api: 'bulk', batchSize: 10_000, batchCount: 1 }, 5_000)).toEqual({
      api: 'rest',
      batchSize: 200,
      batchCount: 25,
      clamped: true,
    });
  });

  it('honors a strategy asking for smaller batches than the write limit', () => {
    expect(resolveWriteBatching({ api: 'rest', batchSize: 50, batchCount: 2 }, 90)).toEqual({
      api: 'rest',
      batchSize: 50,
      batchCount: 2,
      clamped: false,
    });
  });

  it('makes no batch for a node with no record to write', () => {
    expect(resolveWriteBatching({ api: 'rest', batchSize: 200, batchCount: 1 }, 0).batchCount).toBe(
      0,
    );
  });
});

describe('summarizeRecordForError', () => {
  it('summarizes up to 4 fields with truncation and type handling', () => {
    const summary = summarizeRecordForError({
      a: null,
      b: undefined,
      c: 'x'.repeat(40),
      d: { nested: 'y'.repeat(40) },
      e: 'ignored',
    });
    const parts = summary.split(' ');
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe('a=null');
    expect(parts[1]).toBe('b=undefined');
    expect(parts[2]).toBe(`c=${'x'.repeat(30)}…`);
    expect(parts[3]).toContain('d=');
    expect(parts[3].length).toBeLessThanOrEqual(33); // 'd=' + 30 chars + ellipsis
  });

  it('returns (empty) for empty records', () => {
    expect(summarizeRecordForError({})).toBe('(empty)');
  });
});

describe('BatchWriter — relations the platform creates', () => {
  it('links an account-contact relation to the direct one the platform made instead of inserting it', async () => {
    // Inserted with its account, a contact gets its direct relation from
    // Salesforce; inserted again it is refused — "the contact already has a
    // relationship with this account" — with no record named to link to.
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockImplementation(async (_org, _obj, recs) =>
        recs.map((_, i) => ({ id: `07kNEW${i}`, success: true, errors: [] })),
      );
    const queryRecords = vi.fn(async (_org: string, _soql: string) => [
      { Id: '07kDIRECT', AccountId: '001T', ContactId: '003T' },
    ]);
    const payloads = [
      { AccountId: '001T', ContactId: '003T' },
      { AccountId: '001OTHER', ContactId: '003T' },
    ];
    const input = makeInput([], {
      node: makeNode('AccountContactRelation', 2),
      records: payloads,
      cleanedRecords: [
        { source: { Id: '07kSRC1' }, cleaned: payloads[0], nullifiedFks: [] },
        { source: { Id: '07kSRC2' }, cleaned: payloads[1], nullifiedFks: [] },
      ],
    });

    const result = await new BatchWriter({ insertRecords, queryRecords }).writeNode(input);

    expect(queryRecords).toHaveBeenCalledWith(
      'tgt',
      "SELECT Id, AccountId, ContactId FROM AccountContactRelation WHERE IsDirect = true AND ContactId IN ('003T')",
    );
    // Only the indirect relation is written.
    expect(insertRecords.mock.calls[0][2]).toEqual([payloads[1]]);
    expect(input.remapper.get('07kSRC1')).toBe('07kDIRECT');
    expect(input.remapper.get('07kSRC2')).toBe('07kNEW0');
    expect(result).toMatchObject({ successCount: 1, linkedExistingCount: 1, failureCount: 0 });
    // The run's lineage counts both rows under their object.
    expect(input.remapper.countsByObject()).toEqual([
      { objectApiName: 'AccountContactRelation', created: 1, linked: 1 },
    ]);
  });

  it('says which direct relations go with a contact the run created, and not those of a contact the target held', async () => {
    // Counted as kept, a removal's confirmation said they stayed in the org:
    // the platform deletes a direct relation with its contact.
    const queryRecords = vi.fn(async (_org: string, _soql: string) => [
      { Id: '07kDIRECT1', AccountId: '001T', ContactId: '003T1' },
      { Id: '07kDIRECT2', AccountId: '001T', ContactId: '003T2' },
    ]);
    const payloads = [
      { AccountId: '001T', ContactId: '003T1' },
      { AccountId: '001T', ContactId: '003T2' },
    ];
    const remapper = new IdRemapper();
    remapper.add('003SRC1', '003T1', 'Contact');
    remapper.addExisting('003SRC2', '003T2', 'Contact');
    const input = makeInput([], {
      node: makeNode('AccountContactRelation', 2),
      records: payloads,
      cleanedRecords: payloads.map((cleaned, i) => ({
        source: { Id: `07kSRC${i + 1}`, ContactId: `003SRC${i + 1}` },
        cleaned,
        nullifiedFks: [],
      })),
      remapper,
    });

    const result = await new BatchWriter({
      insertRecords: vi.fn<InsertImpl>(),
      queryRecords,
    }).writeNode(input);

    expect(result.linkedExistingCount).toBe(2);
    expect(result.withTheirRecord).toEqual(['07kSRC1']);
    // Of the two linked, the one the platform wrote with the run's contact:
    // the other was in the target before the run.
    expect(result.writtenByThePlatformCount).toBe(1);
  });

  it('counts apart, of the relations it links, those the platform wrote with an event the run created, not those of an event the target held', async () => {
    // Said "linked to records already in the target", a relation the
    // platform wrote for the who of an event the run had just inserted read
    // as one the target held before the run.
    const queryRecords = vi.fn(async (_org: string, _soql: string) => [
      { Id: '0REPLATFORM1', EventId: '00UE1', RelationId: '003WHO' },
      { Id: '0REHELD2', EventId: '00UE2', RelationId: '003WHO' },
    ]);
    const payloads = [
      { EventId: '00UE1', RelationId: '003WHO', IsParent: true },
      { EventId: '00UE2', RelationId: '003WHO', IsParent: true },
    ];
    const remapper = new IdRemapper();
    remapper.add('00USRC1', '00UE1', 'Event');
    remapper.addExisting('00USRC2', '00UE2', 'Event');
    const input = makeInput([], {
      node: makeNode('EventRelation', 2),
      records: payloads,
      cleanedRecords: payloads.map((cleaned, i) => ({
        source: { Id: `0RESRC${i + 1}`, EventId: `00USRC${i + 1}` },
        cleaned,
        nullifiedFks: [],
      })),
      remapper,
    });

    const result = await new BatchWriter({
      insertRecords: vi.fn<InsertImpl>(),
      queryRecords,
    }).writeNode(input);

    expect(result.linkedExistingCount).toBe(2);
    expect(result.writtenByThePlatformCount).toBe(1);
    // It goes with its event: counted as kept, a removal said it stayed.
    expect(result.withTheirRecord).toEqual(['0RESRC1']);
  });

  it('says the relations that go with a task the run created, and with the one the platform wrote with an email of the run, not those of a task the target held', async () => {
    const whos = ['00TT1', '00TT2', '00TT3'];
    const queryRecords = vi.fn(async (_org: string, _soql: string) =>
      whos.map((TaskId, i) => ({ Id: `0RTPLATFORM${i + 1}`, TaskId, RelationId: '003WHO' })),
    );
    const payloads = whos.map((TaskId) => ({ TaskId, RelationId: '003WHO', IsWhat: false }));
    const remapper = new IdRemapper();
    remapper.add('00TSRC1', '00TT1', 'Task');
    remapper.addExisting('00TSRC2', '00TT2', 'Task');
    remapper.addExisting('00TSRC3', '00TT3', 'Task');
    const input = makeInput([], {
      node: makeNode('TaskRelation', 3),
      records: payloads,
      cleanedRecords: payloads.map((cleaned, i) => ({
        source: { Id: `0RTSRC${i + 1}`, TaskId: `00TSRC${i + 1}` },
        cleaned,
        nullifiedFks: [],
      })),
      remapper,
      // The second task is an email's, which the platform wrote with it.
      goesWithTheRun: (sourceId) => sourceId === '00TSRC2',
    });

    const result = await new BatchWriter({
      insertRecords: vi.fn<InsertImpl>(),
      queryRecords,
    }).writeNode(input);

    expect(result.linkedExistingCount).toBe(3);
    expect(result.withTheirRecord).toEqual(['0RTSRC1', '0RTSRC2']);
    expect(result.writtenByThePlatformCount).toBe(2);
  });

  it('says the direct relations of the contacts an earlier part of the run created go with them too, as those of this part', async () => {
    // Run for real, a clone stopped half way through its contacts and taken
    // up: the relations of the first part's 1400 contacts were linked as
    // records the target held, its verification said 1400 more than the run
    // wrote, and its removal said they stayed, where they went with their
    // contacts.
    const file = memoryRunFile();
    const first = ForgeRunStore.open(file);
    first.beginPart(new Date('2026-11-17T12:00:00Z'));
    new IdRemapper(first).add('003SRC1', '003T1', 'Contact');
    first.close();
    const store = ForgeRunStore.open(memoryRunFile(file.text()));
    store.beginPart(new Date('2026-11-17T12:05:00Z'));
    const remapper = new IdRemapper(store);
    remapper.add('003SRC2', '003T2', 'Contact');
    remapper.addExisting('003SRC3', '003T3', 'Contact');
    const queryRecords = vi.fn(async (_org: string, _soql: string) => [
      { Id: '07kDIRECT1', AccountId: '001T', ContactId: '003T1' },
      { Id: '07kDIRECT2', AccountId: '001T', ContactId: '003T2' },
      { Id: '07kDIRECT3', AccountId: '001T', ContactId: '003T3' },
    ]);
    const payloads = [1, 2, 3].map((n) => ({ AccountId: '001T', ContactId: `003T${n}` }));
    const input = makeInput([], {
      node: makeNode('AccountContactRelation', 3),
      records: payloads,
      cleanedRecords: payloads.map((cleaned, i) => ({
        source: { Id: `07kSRC${i + 1}`, ContactId: `003SRC${i + 1}` },
        cleaned,
        nullifiedFks: [],
      })),
      remapper,
    });

    const result = await new BatchWriter({
      insertRecords: vi.fn<InsertImpl>(),
      queryRecords,
    }).writeNode(input);
    store.close();

    expect(result.linkedExistingCount).toBe(3);
    // The first part's contact and this part's: not the contact the target held.
    expect(result.withTheirRecord).toEqual(['07kSRC1', '07kSRC2']);
  });

  it('makes no insert call when every relation is one the platform made', async () => {
    const insertRecords = vi.fn<InsertImpl>();
    const queryRecords = vi.fn(async (_org: string, _soql: string) => [
      { Id: '07kDIRECT', AccountId: '001T', ContactId: '003T' },
    ]);
    const payload = { AccountId: '001T', ContactId: '003T' };
    const input = makeInput([], {
      node: makeNode('AccountContactRelation', 1),
      records: [payload],
      cleanedRecords: [{ source: { Id: '07kSRC1' }, cleaned: payload, nullifiedFks: [] }],
    });

    const result = await new BatchWriter({ insertRecords, queryRecords }).writeNode(input);

    expect(insertRecords).not.toHaveBeenCalled();
    expect(input.remapper.get('07kSRC1')).toBe('07kDIRECT');
    expect(result).toMatchObject({ successCount: 0, linkedExistingCount: 1, failureCount: 0 });
  });

  it('links a selling model option the target holds for the product and model instead of inserting it', async () => {
    // The product was one the target already held; its option came with it.
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockImplementation(async (_org, _obj, recs) =>
        recs.map((_, i) => ({ id: `0iONEW${i}`, success: true, errors: [] })),
      );
    const queryRecords = vi.fn(async (_org: string, _soql: string) => [
      { Id: '0iOHELD', Product2Id: '01tHELD', ProductSellingModelId: '0jPONCE' },
    ]);
    const payloads = [
      { Product2Id: '01tHELD', ProductSellingModelId: '0jPONCE', IsDefault: true },
      { Product2Id: '01tNEW', ProductSellingModelId: '0jPONCE', IsDefault: true },
    ];
    const input = makeInput([], {
      node: makeNode('ProductSellingModelOption', 2),
      records: payloads,
      cleanedRecords: [
        { source: { Id: '0iOSRC1' }, cleaned: payloads[0], nullifiedFks: [] },
        { source: { Id: '0iOSRC2' }, cleaned: payloads[1], nullifiedFks: [] },
      ],
    });

    const result = await new BatchWriter({ insertRecords, queryRecords }).writeNode(input);

    expect(insertRecords.mock.calls[0][2]).toEqual([payloads[1]]);
    expect(input.remapper.get('0iOSRC1')).toBe('0iOHELD');
    expect(input.remapper.existingSourceIds()).toEqual(['0iOSRC1']);
    expect(result).toMatchObject({ successCount: 1, linkedExistingCount: 1, failureCount: 0 });
  });

  it('links the relation the platform wrote for a task’s who instead of sending it twice, and sends one to another contact', async () => {
    // A task inserted with its who gets its relation to it from the platform:
    // in a real source org every relation was created the second its task was.
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockImplementation(async (_org, _obj, recs) =>
        recs.map((_, i) => ({ id: `0RTNEW${i}`, success: true, errors: [] })),
      );
    const queryRecords = vi.fn(async (_org: string, _soql: string) => [
      { Id: '0RTPLATFORM', TaskId: '00TT', RelationId: '003WHO' },
    ]);
    const payloads = [
      { TaskId: '00TT', RelationId: '003WHO', IsWhat: false },
      { TaskId: '00TT', RelationId: '003SHARED', IsWhat: false },
    ];
    const input = makeInput([], {
      node: makeNode('TaskRelation', 2),
      records: payloads,
      cleanedRecords: [
        { source: { Id: '0RTSRC1' }, cleaned: payloads[0], nullifiedFks: [] },
        { source: { Id: '0RTSRC2' }, cleaned: payloads[1], nullifiedFks: [] },
      ],
    });

    const result = await new BatchWriter({ insertRecords, queryRecords }).writeNode(input);

    expect(queryRecords).toHaveBeenCalledWith(
      'tgt',
      "SELECT Id, TaskId, RelationId FROM TaskRelation WHERE TaskId IN ('00TT')",
    );
    expect(insertRecords.mock.calls[0][2]).toEqual([payloads[1]]);
    expect(input.remapper.get('0RTSRC1')).toBe('0RTPLATFORM');
    expect(input.remapper.existingSourceIds()).toEqual(['0RTSRC1']);
    expect(result).toMatchObject({ successCount: 1, linkedExistingCount: 1, failureCount: 0 });
  });

  it('links the relation the platform wrote for an event’s who instead of sending it twice, and sends one to an invitee', async () => {
    // An event inserted with its who gets its relation to it from the
    // platform, as a task does.
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockImplementation(async (_org, _obj, recs) =>
        recs.map((_, i) => ({ id: `0RENEW${i}`, success: true, errors: [] })),
      );
    const queryRecords = vi.fn(async (_org: string, _soql: string) => [
      { Id: '0REPLATFORM', EventId: '00UE', RelationId: '003WHO' },
    ]);
    const payloads = [
      { EventId: '00UE', RelationId: '003WHO', IsParent: true, IsWhat: false },
      { EventId: '00UE', RelationId: '005INVITED', IsInvitee: true, IsWhat: false },
    ];
    const input = makeInput([], {
      node: makeNode('EventRelation', 2),
      records: payloads,
      cleanedRecords: [
        { source: { Id: '0RESRC1' }, cleaned: payloads[0], nullifiedFks: [] },
        { source: { Id: '0RESRC2' }, cleaned: payloads[1], nullifiedFks: [] },
      ],
    });

    const result = await new BatchWriter({ insertRecords, queryRecords }).writeNode(input);

    expect(queryRecords).toHaveBeenCalledWith(
      'tgt',
      "SELECT Id, EventId, RelationId FROM EventRelation WHERE EventId IN ('00UE')",
    );
    expect(insertRecords.mock.calls[0][2]).toEqual([payloads[1]]);
    expect(input.remapper.get('0RESRC1')).toBe('0REPLATFORM');
    expect(input.remapper.existingSourceIds()).toEqual(['0RESRC1']);
    expect(result).toMatchObject({ successCount: 1, linkedExistingCount: 1, failureCount: 0 });
  });

  describe("an event's who the event also invites", () => {
    /**
     * Write the relation of an event to its who, one relation that is a
     * parent and an invitee at once, which the target holds as the platform
     * wrote it with the event: not an invitee. The target describes
     * `IsInvitee` as `updateable`.
     */
    async function writeTheWhoInvited(updateable: boolean) {
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockImplementation(async (_org, _obj, recs) =>
          recs.map((_, i) => ({ id: `0RENEW${i}`, success: true, errors: [] })),
        );
      const updateRecords = vi.fn<NonNullable<ForgeExecutorDeps['updateRecords']>>(
        async (_org, _obj, recs) =>
          recs.map((r) => ({ id: String(r['Id']), success: true, errors: [] })),
      );
      const describeFields = vi.fn<ForgeExecutorDeps['describeFields']>(async () => [
        { name: 'IsInvitee', queryable: true, createable: true, isReference: false, updateable },
      ]);
      const queryRecords = vi.fn(async (_org: string, _soql: string) => [
        { Id: '0REPLATFORM', EventId: '00UE', RelationId: '003WHO' },
      ]);
      const payload = {
        EventId: '00UE',
        RelationId: '003WHO',
        IsParent: true,
        IsInvitee: true,
        IsWhat: false,
      };
      const input = makeInput([], {
        node: makeNode('EventRelation', 1),
        records: [payload],
        cleanedRecords: [
          { source: { Id: '0RESRC1', ...payload }, cleaned: payload, nullifiedFks: [] },
        ],
      });

      const result = await new BatchWriter({
        insertRecords,
        queryRecords,
        updateRecords,
        describeFields,
      }).writeNode(input);
      return { insertRecords, updateRecords, describeFields, input, result };
    }

    it('gives the relation it links to the invitee flag its row carried', async () => {
      // Linked to in place of the row, the who was no longer invited.
      const { insertRecords, updateRecords, describeFields, input, result } =
        await writeTheWhoInvited(true);

      expect(insertRecords).not.toHaveBeenCalled();
      expect(describeFields).toHaveBeenCalledWith('tgt', 'EventRelation');
      expect(updateRecords).toHaveBeenCalledWith('tgt', 'EventRelation', [
        { Id: '0REPLATFORM', IsInvitee: true },
      ]);
      expect(input.remapper.get('0RESRC1')).toBe('0REPLATFORM');
      expect(result).toMatchObject({ successCount: 0, linkedExistingCount: 1, failureCount: 0 });
      expect(result.flagsNotKept).toBeUndefined();
    });

    it('leaves the answer someone gave for it since, and gives it the flag', async () => {
      const org = new SharedOrg(1, 'EventRelation');
      const [relation] = org.records.keys();
      const own = new OwnRecords(org.query, org.clock);
      const payload = {
        EventId: '00UE',
        RelationId: '003WHO',
        IsInvitee: true,
        Status: 'Accepted',
      };
      org.edit(relation, { IsInvitee: false, Status: 'Declined' });
      const input = makeInput([], {
        node: makeNode('EventRelation', 1),
        records: [payload],
        cleanedRecords: [
          { source: { Id: '0RESRC1', ...payload }, cleaned: payload, nullifiedFks: [] },
        ],
        own,
      });

      const result = await new BatchWriter({
        insertRecords: makeDeps().insertRecords,
        queryRecords: async () => [{ Id: relation, EventId: '00UE', RelationId: '003WHO' }],
        updateRecords: async (_org, _object, rows, held) =>
          (await org.send(rows, held)).map((answer) => ({ id: relation, ...answer })),
      }).writeNode(input);

      expect(org.sent).toEqual([{ Id: relation, IsInvitee: true }]);
      expect(org.records.get(relation)).toMatchObject({ IsInvitee: true, Status: 'Declined' });
      expect(own.said().valuesSetSince).toEqual([
        { objectApiName: 'EventRelation', field: 'Status', count: 1, recordIds: [relation] },
      ]);
      expect(result.flagsNotKept).toBeUndefined();
    });

    it('writes nothing to it and says so when the target does not let the flag be updated', async () => {
      const { updateRecords, result } = await writeTheWhoInvited(false);

      expect(updateRecords).not.toHaveBeenCalled();
      expect(result.linkedExistingCount).toBe(1);
      expect(flagsNotKeptNote(result.flagsNotKept)).toBe(
        '1 linked without IsInvitee: the target does not let it be updated',
      );
    });

    it('sends no update after the run is cancelled while the one giving the flag back is sent', async () => {
      // The updates go before the node's first batch and its checkpoint: a
      // cancel that came while the target was refusing the flag with its
      // answer sent the flag and each field of the answer again after it.
      const TENTATIVE =
        'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Tentative';
      let cancelled = false;
      const updateRecords = vi.fn<NonNullable<ForgeExecutorDeps['updateRecords']>>(
        async (_org, _obj, recs) => {
          cancelled = true;
          return recs.map((r) => ({ id: String(r['Id']), success: false, errors: [TENTATIVE] }));
        },
      );
      const queryRecords = vi.fn(async (_org: string, _soql: string) => [
        { Id: '0REPLATFORM', EventId: '00UE', RelationId: '003WHO' },
      ]);
      const payload = {
        EventId: '00UE',
        RelationId: '003WHO',
        IsInvitee: true,
        Status: 'Tentative',
      };
      const input = makeInput([], {
        node: makeNode('EventRelation', 1),
        records: [payload],
        cleanedRecords: [
          { source: { Id: '0RESRC1', ...payload }, cleaned: payload, nullifiedFks: [] },
        ],
        stopped: () => cancelled,
      });

      const result = await new BatchWriter({
        insertRecords: makeDeps().insertRecords,
        queryRecords,
        updateRecords,
      }).writeNode(input);

      expect(updateRecords).toHaveBeenCalledTimes(1);
      expect(flagsNotKeptNote(result.flagsNotKept)).toBe(
        `1 linked without IsInvitee: the target refused the update, ${TENTATIVE}, ` +
          `1 linked without Status: the target refused the update, ${TENTATIVE}`,
      );
    });
  });
});

describe('BatchWriter — duplicates found by their natural key', () => {
  it('links a product selling model the target holds under the same key', async () => {
    // "A product selling model already exists for this combination" — and
    // the refusal names no record.
    const insertRecords = vi.fn<InsertImpl>().mockResolvedValue([
      {
        id: '',
        success: false,
        errors: [
          'DUPLICATE_VALUE: a product selling model already exists for this combination of selling model type, pricing term or pricing term unit.',
        ],
      },
    ]);
    const queryRecords = vi.fn(async (_org: string, _soql: string) => [{ Id: '0jPEXISTING' }]);
    const payload = {
      Name: 'One-time',
      SellingModelType: 'OneTime',
      PricingTerm: 1,
      PricingTermUnit: 'Months',
    };
    const input = makeInput([], {
      node: makeNode('ProductSellingModel', 1),
      records: [payload],
      cleanedRecords: [{ source: { Id: '0jPSOURCE' }, cleaned: payload, nullifiedFks: [] }],
    });

    const result = await new BatchWriter({ insertRecords, queryRecords }).writeNode(input);

    expect(queryRecords).toHaveBeenCalledWith(
      'tgt',
      "SELECT Id FROM ProductSellingModel WHERE SellingModelType = 'OneTime' AND PricingTerm = 1 AND PricingTermUnit = 'Months' LIMIT 2",
    );
    expect(input.remapper.get('0jPSOURCE')).toBe('0jPEXISTING');
    expect(result).toMatchObject({
      linkedExistingCount: 1,
      failureCount: 0,
      unidentifiedExistingCount: 0,
    });
    expect(result.errorSamples).toEqual([]);
    // The run's lineage counts the link under its object.
    expect(input.remapper.countsByObject()).toEqual([
      { objectApiName: 'ProductSellingModel', created: 0, linked: 1 },
    ]);
  });

  it('keeps the duplicate a failure it could not identify when the lookup of its key throws, and what the call wrote', async () => {
    const insertRecords = vi.fn<InsertImpl>().mockResolvedValue([
      { id: '0jPNEW', success: true, errors: [] },
      { id: '', success: false, errors: ['DUPLICATE_VALUE: already exists'] },
    ]);
    const queryRecords = vi.fn(async (_org: string, _soql: string) => {
      throw new Error('REQUEST_LIMIT_EXCEEDED');
    });
    const monthly = { SellingModelType: 'TermDefined', PricingTerm: 1, PricingTermUnit: 'Months' };
    const once = { SellingModelType: 'OneTime', PricingTerm: null, PricingTermUnit: null };
    const input = makeInput([], {
      node: makeNode('ProductSellingModel', 2),
      records: [monthly, once],
      cleanedRecords: [
        { source: { Id: '0jPMONTHLY' }, cleaned: monthly, nullifiedFks: [] },
        { source: { Id: '0jPONCE' }, cleaned: once, nullifiedFks: [] },
      ],
    });

    const result = await new BatchWriter({ insertRecords, queryRecords }).writeNode(input);

    expect(input.remapper.get('0jPMONTHLY')).toBe('0jPNEW');
    expect(input.remapper.get('0jPONCE')).toBeUndefined();
    // Still the target holding the row, which takes no child down.
    expect(result).toMatchObject({
      successCount: 1,
      linkedExistingCount: 0,
      failureCount: 1,
      alreadyExistsCount: 1,
      unidentifiedExistingCount: 1,
    });
    expect(result.errorSamples[0]?.messages).toEqual([
      'DUPLICATE_VALUE: already exists',
      'The record the target holds under the same key could not be looked up: REQUEST_LIMIT_EXCEEDED',
    ]);
  });

  it('counts a duplicate still waiting for its key as a failure it could not identify when a cancel stops the node', async () => {
    // Refused without the record named, the row waits for the lookup made
    // once the calls are through. A cancel before the next call ended the
    // node there, and the row was neither linked nor counted.
    const oneByOne: ForgeBatchStrategy = {
      resolve: (): ResolvedBatchStrategy => ({ api: 'rest', batchSize: 1, batchCount: 2 }),
    };
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValue([{ id: '', success: false, errors: ['DUPLICATE_VALUE: already exists'] }]);
    const queryRecords = vi.fn(async (_org: string, _soql: string) => [{ Id: '0jPEXISTING' }]);
    const once = { SellingModelType: 'OneTime', PricingTerm: null, PricingTermUnit: null };
    const monthly = { SellingModelType: 'TermDefined', PricingTerm: 1, PricingTermUnit: 'Months' };
    const waitIfPaused = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('cancelled'));
    const input = makeInput([], {
      node: makeNode('ProductSellingModel', 2),
      records: [once, monthly],
      cleanedRecords: [
        { source: { Id: '0jPONCE' }, cleaned: once, nullifiedFks: [] },
        { source: { Id: '0jPMONTHLY' }, cleaned: monthly, nullifiedFks: [] },
      ],
      waitIfPaused,
    });
    const tally = emptyBatchWriteResult();

    await expect(
      new BatchWriter({ insertRecords, queryRecords }, oneByOne).writeNode(input, tally),
    ).rejects.toThrow('cancelled');

    // Told to stop, the run looks nothing more up.
    expect(queryRecords).not.toHaveBeenCalled();
    expect(insertRecords).toHaveBeenCalledTimes(1);
    expect(input.remapper.get('0jPONCE')).toBeUndefined();
    expect(tally).toMatchObject({
      successCount: 0,
      linkedExistingCount: 0,
      failureCount: 1,
      alreadyExistsCount: 1,
      unidentifiedExistingCount: 1,
    });
    expect(tally.errorSamples).toEqual([
      {
        recordSummary: 'SellingModelType=OneTime PricingTerm=null PricingTermUnit=null',
        messages: [
          'DUPLICATE_VALUE: already exists',
          'The record the target holds under the same key was not looked up: cancelled',
        ],
      },
    ]);
  });

  it('keeps the duplicate a failure when the key matches more than one record', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValue([{ id: '', success: false, errors: ['DUPLICATE_VALUE: already exists'] }]);
    const queryRecords = vi.fn(async (_org: string, _soql: string) => [
      { Id: '0jPA' },
      { Id: '0jPB' },
    ]);
    const payload = { SellingModelType: 'OneTime', PricingTerm: null, PricingTermUnit: null };
    const input = makeInput([], {
      node: makeNode('ProductSellingModel', 1),
      records: [payload],
      cleanedRecords: [{ source: { Id: '0jPSOURCE' }, cleaned: payload, nullifiedFks: [] }],
    });

    const result = await new BatchWriter({ insertRecords, queryRecords }).writeNode(input);

    expect(queryRecords.mock.calls[0][1]).toContain('PricingTerm = null');
    expect(input.remapper.get('0jPSOURCE')).toBeUndefined();
    expect(result).toMatchObject({
      linkedExistingCount: 0,
      failureCount: 1,
      unidentifiedExistingCount: 1,
    });
    expect(result.errorSamples).toHaveLength(1);
  });
});

describe('BatchWriter — a row a validation rule refused on fields it named', () => {
  /** The words of the rule that refuses a phone, as the target would give them. */
  const RULE = 'Enter the phone in international format';

  /** A refusal as the writers hand it on: read from the platform's save result. */
  function refused(
    ...errors: Array<{ statusCode: string; message: string; fields: string[] }>
  ): InsertResult {
    return toSaveOutcome({ success: false, errors }, 'Contact');
  }

  const byRule = (fields: string[], message = RULE): InsertResult =>
    refused({ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message, fields });

  const written = (id: string): InsertResult => ({ id, success: true, errors: [] });

  /** Contacts as the cleaning stage hands them on: the payload, and the row it came from. */
  function contacts(
    rows: Array<Record<string, unknown>>,
    overrides?: Partial<WriteNodeInput>,
  ): WriteNodeInput {
    const payloadOf = (row: Record<string, unknown>): Record<string, unknown> =>
      Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'Id'));
    return makeInput(rows, {
      node: makeNode('Contact', rows.length),
      records: rows.map(payloadOf),
      cleanedRecords: rows.map((row) => ({
        source: { ...row },
        cleaned: payloadOf(row),
        nullifiedFks: [],
      })),
      ...overrides,
    });
  }

  it('writes it once more without the field, and counts it written, its children finding it', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule(['Phone']), written('003NEW2')])
      .mockResolvedValueOnce([written('003NEW1')]);
    const input = contacts([
      { Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' },
      { Id: '003OLD2', LastName: 'Roe', Phone: '+1 555-0101' },
    ]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(2);
    expect(insertRecords.mock.calls[1]).toEqual(['tgt', 'Contact', [{ LastName: 'Doe' }]]);
    // The payload the first call sent is left as it was.
    expect(input.records[0]).toEqual({ LastName: 'Doe', Phone: '555-0100' });
    // A call like any other: the checkpoint before it, as before each batch.
    expect(input.waitIfPaused).toHaveBeenCalledTimes(2);
    expect(input.remapper.get('003OLD1')).toBe('003NEW1');
    expect(input.remapper.createdByObject()).toEqual([
      { objectApiName: 'Contact', sourceIds: ['003OLD2', '003OLD1'] },
    ]);
    expect(result).toMatchObject({ successCount: 2, failureCount: 0, errorSamples: [] });
    expect(result.writtenWithoutFields).toEqual({
      rows: 1,
      fields: [
        {
          field: 'Phone',
          refusedBy: 'validation-rule',
          reason: `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE}`,
          rows: 1,
        },
      ],
    });
  });

  it('leaves it failed, sent no second time, saying the rule named no field it could go without', async () => {
    const insertRecords = vi.fn<InsertImpl>().mockResolvedValue([byRule([])]);
    const input = contacts([{ Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' }]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(1);
    expect(input.remapper.get('003OLD1')).toBeUndefined();
    expect(result).toMatchObject({ successCount: 0, failureCount: 1 });
    expect(result.writtenWithoutFields).toBeUndefined();
    expect(result.errorSamples[0]?.messages).toEqual([
      `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE}`,
      'A validation rule of the target, or a trigger with its code, refused the row without ' +
        'naming a field: there was none to send it again without.',
    ]);
  });

  it('says the rule named no field beside another error, still sending the row once', async () => {
    const insertRecords = vi.fn<InsertImpl>().mockResolvedValue([
      refused(
        { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: RULE, fields: [] },
        {
          statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
          message: 'Bad phone',
          fields: ['Phone'],
        },
      ),
    ]);
    const input = contacts([{ Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' }]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(1);
    expect(result.errorSamples[0]?.messages.at(-1)).toBe(
      'A validation rule of the target, or a trigger with its code, refused the row without ' +
        'naming a field: there was none to send it again without.',
    );
  });

  it('leaves it failed when the rule names only a field the row gives no value to', async () => {
    // Left out, a field the row leaves empty changes nothing the rule reads.
    const insertRecords = vi.fn<InsertImpl>().mockResolvedValue([byRule(['MobilePhone'])]);
    const input = contacts([
      { Id: '003OLD1', LastName: 'Doe', Phone: '555-0100', MobilePhone: null },
    ]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(1);
    expect(result.failureCount).toBe(1);
  });

  it('leaves it failed when another error refuses it beside the rule, each naming its field', async () => {
    const insertRecords = vi.fn<InsertImpl>().mockResolvedValue([
      refused(
        { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: RULE, fields: ['Phone'] },
        {
          statusCode: 'STRING_TOO_LONG',
          message: 'Title: data value too large',
          fields: ['Title'],
        },
      ),
    ]);
    const input = contacts([
      { Id: '003OLD1', LastName: 'Doe', Phone: '555-0100', Title: 'Head of a long title' },
    ]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(1);
    expect(result.failureCount).toBe(1);
    expect(result.errorSamples[0]?.messages).toEqual([
      `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE} [Phone]`,
      'STRING_TOO_LONG: Title: data value too large [Title]',
    ]);
  });

  it('keeps a row refused again a failure, with the second refusal and what the first said', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule(['LastName'], 'Write the last name in capitals')])
      .mockResolvedValueOnce([
        refused({
          statusCode: 'REQUIRED_FIELD_MISSING',
          message: 'Required fields are missing: [LastName]',
          fields: ['LastName'],
        }),
      ]);
    const input = contacts([{ Id: '003OLD1', LastName: 'Doe' }]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(2);
    expect(input.remapper.get('003OLD1')).toBeUndefined();
    expect(result).toMatchObject({ successCount: 0, failureCount: 1 });
    expect(result.writtenWithoutFields).toBeUndefined();
    expect(result.errorSamples).toEqual([
      {
        recordSummary: 'LastName=Doe',
        messages: [
          'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
          'Sent again without LastName after the first refusal: ' +
            'FIELD_CUSTOM_VALIDATION_EXCEPTION: Write the last name in capitals [LastName]',
        ],
      },
    ]);
  });

  it('counts a row the call that writes it again gives no answer for as failed', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule(['Phone'])])
      .mockResolvedValueOnce([]);
    const input = contacts([{ Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' }]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(result).toMatchObject({ successCount: 0, failureCount: 1 });
    expect(result.errorSamples[0]?.messages).toEqual([
      'No result returned for record (API truncated batch: 0/1)',
      `Sent again without Phone after the first refusal: FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE} [Phone]`,
    ]);
  });

  it('sends a row again without a second field a rule refuses, in a round of its own, and counts both', async () => {
    // Two rules of a real target refused one contact in turn: the second
    // speaks only once the first is out of the way.
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule(['Phone'])])
      .mockResolvedValueOnce([byRule(['Email'], 'Use the company domain')])
      .mockResolvedValue([written('003NEW1')]);
    const input = contacts([
      { Id: '003OLD1', LastName: 'Doe', Phone: '555-0100', Email: 'm@example.com' },
    ]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords.mock.calls.map((call) => call[2])).toEqual([
      [{ LastName: 'Doe', Phone: '555-0100', Email: 'm@example.com' }],
      [{ LastName: 'Doe', Email: 'm@example.com' }],
      [{ LastName: 'Doe' }],
    ]);
    expect(input.waitIfPaused).toHaveBeenCalledTimes(3);
    expect(input.remapper.get('003OLD1')).toBe('003NEW1');
    expect(result).toMatchObject({ successCount: 1, failureCount: 0, errorSamples: [] });
    expect(result.writtenWithoutFields).toEqual({
      rows: 1,
      fields: [
        {
          field: 'Phone',
          refusedBy: 'validation-rule',
          reason: `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE}`,
          rows: 1,
        },
        {
          field: 'Email',
          refusedBy: 'validation-rule',
          reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Use the company domain',
          rows: 1,
        },
      ],
    });
  });

  it('writes a row refused for four values, one a round, without each, whatever the order', async () => {
    for (const [name, order] of ordersOf(['list', 'address', 'sender', 'price'])) {
      const answer = answersInTurn(order.map((each) => REFUSALS[each]));
      const insertRecords = vi.fn<InsertImpl>(async (_org, _object, rows) => rows.map(answer));

      const result = await new BatchWriter({ insertRecords }).writeNode(
        contacts([{ Id: '003OLD1', LastName: 'Doe', ...REFUSED_VALUES }]),
      );

      expect(insertRecords.mock.calls.at(-1)?.[2], name).toEqual([{ LastName: 'Doe' }]);
      expect(result, name).toMatchObject({ successCount: 1, failureCount: 0 });
      expect(
        result.writtenWithoutFields?.fields.map(({ field }) => field),
        name,
      ).toEqual(order.map((each) => REFUSALS[each].fields[0]));
    }
  });

  it('gives up on a row a list refuses for one value after another, past the most a run tries', async () => {
    const fields = Array.from({ length: 21 }, (_, at) => `List${at}__c`);
    const answer = answersInTurn(fields.map((field) => ({ ...REFUSALS.list, fields: [field] })));
    const insertRecords = vi.fn<InsertImpl>(async (_org, _object, rows) => rows.map(answer));

    const result = await new BatchWriter({ insertRecords }).writeNode(
      contacts([{ Id: '003OLD1', ...Object.fromEntries(fields.map((field) => [field, 'Gold'])) }]),
    );

    expect(insertRecords).toHaveBeenCalledTimes(21);
    expect(result).toMatchObject({ successCount: 0, failureCount: 1 });
    expect(result.errorSamples[0]?.messages.at(-1)).toBe(
      'Not sent again: a row goes again without the fields the target refused 20 times at most.',
    );
  });

  it('sends a row no fifth time for its rules: three rounds at most, each refusal said', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule(['Phone'], 'Phone rule')])
      .mockResolvedValueOnce([byRule(['Email'], 'Email rule')])
      .mockResolvedValueOnce([byRule(['Title'], 'Title rule')])
      .mockResolvedValueOnce([byRule(['Department'], 'Department rule')])
      .mockResolvedValue([written('003NEW1')]);
    const input = contacts([
      {
        Id: '003OLD1',
        LastName: 'Doe',
        Phone: '555-0100',
        Email: 'm@example.com',
        Title: 'Lead',
        Department: 'Ops',
      },
    ]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(4);
    expect(insertRecords.mock.calls[3]?.[2]).toEqual([{ LastName: 'Doe', Department: 'Ops' }]);
    expect(result).toMatchObject({ successCount: 0, failureCount: 1 });
    expect(result.writtenWithoutFields).toBeUndefined();
    expect(result.errorSamples[0]?.messages).toEqual([
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Department rule [Department]',
      'Sent again without Phone after the first refusal: FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone rule [Phone]',
      'Sent again without Email too after the second refusal: FIELD_CUSTOM_VALIDATION_EXCEPTION: Email rule [Email]',
      'Sent again without Title too after the third refusal: FIELD_CUSTOM_VALIDATION_EXCEPTION: Title rule [Title]',
      'Not sent again: a row goes again 3 times at most without the fields the validation rules ' +
        'of the target refused, or its lookup filters.',
    ]);
  });

  it('leaves a row in its second round a failure, with each refusal, when a cancel comes before it', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule(['Phone'], 'Phone rule')])
      .mockResolvedValueOnce([byRule(['Email'], 'Email rule')]);
    const waitIfPaused = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('cancelled'));
    const input = contacts(
      [{ Id: '003OLD1', LastName: 'Doe', Phone: '555-0100', Email: 'm@example.com' }],
      { waitIfPaused },
    );
    const tally = emptyBatchWriteResult();

    await expect(new BatchWriter({ insertRecords }).writeNode(input, tally)).rejects.toThrow(
      'cancelled',
    );

    expect(tally).toMatchObject({ successCount: 0, failureCount: 1 });
    expect(tally.errorSamples[0]?.messages).toEqual([
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Email rule [Email]',
      'Sent again without Phone after the first refusal: FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone rule [Phone]',
      'Not written again without Phone, Email: cancelled',
    ]);
  });

  it('leaves out the field the platform named whatever its case, as the payload spells it', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule(['phone'])])
      .mockResolvedValueOnce([written('003NEW1')]);
    const input = contacts([{ Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' }]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords.mock.calls[1]?.[2]).toEqual([{ LastName: 'Doe' }]);
    expect(result.writtenWithoutFields?.fields.map((f) => f.field)).toEqual(['Phone']);
  });

  it('writes the rows of every batch again together, through the upsert that first wrote them', async () => {
    const twoByTwo: ForgeBatchStrategy = {
      resolve: (): ResolvedBatchStrategy => ({ api: 'rest', batchSize: 2, batchCount: 2 }),
    };
    const upsertRecords = vi
      .fn<UpsertFn>()
      .mockResolvedValueOnce([written('003NEW1'), byRule(['Phone'])])
      .mockResolvedValueOnce([byRule(['Phone'])])
      .mockResolvedValueOnce([written('003NEW2'), written('003NEW3')]);
    const fields: FieldInfo[] = [
      ...FIELDS,
      { name: 'Key__c', queryable: true, createable: true, isReference: false, externalId: true },
    ];
    const infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const input = contacts(
      [
        { Id: '003OLD1', Key__c: 'K1', Phone: '+1 555-0101' },
        { Id: '003OLD2', Key__c: 'K2', Phone: '555-0102' },
        { Id: '003OLD3', Key__c: 'K3', Phone: '555-0103' },
      ],
      { fieldInfos: fields, creatableFields: new Set(['Key__c', 'Phone']), upsertMode: 'auto' },
    );

    const result = await new BatchWriter({ ...makeDeps(), upsertRecords }, twoByTwo).writeNode(
      input,
    );
    infoSpy.mockRestore();

    // Two batches, then one call for the row each of them had refused.
    expect(upsertRecords).toHaveBeenCalledTimes(3);
    expect(upsertRecords.mock.calls[2]).toEqual([
      'tgt',
      'Contact',
      'Key__c',
      [{ Key__c: 'K2' }, { Key__c: 'K3' }],
    ]);
    expect(input.remapper.get('003OLD3')).toBe('003NEW3');
    expect(result.successCount).toBe(3);
    expect(result.writtenWithoutFields).toEqual({
      rows: 2,
      fields: [
        {
          field: 'Phone',
          refusedBy: 'validation-rule',
          reason: `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE}`,
          rows: 2,
        },
      ],
    });
  });

  it('writes them again as many to a call as the first write sent', async () => {
    const oneByOne: ForgeBatchStrategy = {
      resolve: (): ResolvedBatchStrategy => ({ api: 'rest', batchSize: 1, batchCount: 2 }),
    };
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule(['Phone'])])
      .mockResolvedValueOnce([byRule(['Phone'])])
      .mockResolvedValueOnce([written('003NEW1')])
      .mockResolvedValueOnce([written('003NEW2')]);
    const input = contacts([
      { Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' },
      { Id: '003OLD2', LastName: 'Roe', Phone: '555-0102' },
    ]);

    const result = await new BatchWriter({ insertRecords }, oneByOne).writeNode(input);

    expect(insertRecords.mock.calls.map((call) => call[2].length)).toEqual([1, 1, 1, 1]);
    expect(input.waitIfPaused).toHaveBeenCalledTimes(4);
    expect(result.successCount).toBe(2);
  });

  it('never leaves out the external id an upsert matches the row by', async () => {
    const upsertRecords = vi.fn<UpsertFn>().mockResolvedValue([byRule(['Key__c'])]);
    const fields: FieldInfo[] = [
      ...FIELDS,
      { name: 'Key__c', queryable: true, createable: true, isReference: false, externalId: true },
    ];
    const infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const input = contacts([{ Id: '003OLD1', Key__c: 'K1' }], {
      fieldInfos: fields,
      creatableFields: new Set(['Key__c']),
      upsertMode: 'auto',
    });

    const result = await new BatchWriter({ ...makeDeps(), upsertRecords }).writeNode(input);
    infoSpy.mockRestore();

    expect(upsertRecords).toHaveBeenCalledTimes(1);
    expect(result.failureCount).toBe(1);
  });

  it('owes the second pass the lookups of a row written again', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule(['Phone'])])
      .mockResolvedValueOnce([written('003NEW1')]);
    const input = contacts([{ Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' }], {
      cleanedRecords: [
        {
          source: { Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' },
          cleaned: { LastName: 'Doe', Phone: '555-0100' },
          nullifiedFks: [
            { field: 'ReportsToId', sourceRefId: '003OLD9', targetObjects: ['Contact'] },
          ],
        },
      ],
    });

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(result.pendingFkUpdates).toEqual([
      {
        objectApiName: 'Contact',
        newId: '003NEW1',
        sourceId: '003OLD1',
        fieldName: 'ReportsToId',
        sourceRefId: '003OLD9',
      },
    ]);
  });

  it('links a row written again to the record the target then names as holding it', async () => {
    const existing = '003Fk00000AbCdEIAV';
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule(['Phone'])])
      .mockResolvedValueOnce([
        refused({
          statusCode: 'DUPLICATE_VALUE',
          message: `duplicate value found: Key__c duplicates value on record with id: ${existing}`,
          fields: [],
        }),
      ]);
    const input = contacts([{ Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' }], {
      targetKeyPrefix: '003',
    });

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(input.remapper.get('003OLD1')).toBe(existing);
    expect(result).toMatchObject({ linkedExistingCount: 1, failureCount: 0 });
  });

  it('leaves the row a failure, saying why, when a cancel comes before the call that writes it again', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule(['Phone']), written('003NEW2')]);
    const waitIfPaused = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('cancelled'));
    const input = contacts(
      [
        { Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' },
        { Id: '003OLD2', LastName: 'Roe', Phone: '+1 555-0101' },
      ],
      { waitIfPaused },
    );
    const tally = emptyBatchWriteResult();

    await expect(new BatchWriter({ insertRecords }).writeNode(input, tally)).rejects.toThrow(
      'cancelled',
    );

    expect(insertRecords).toHaveBeenCalledTimes(1);
    expect(tally).toMatchObject({ successCount: 1, failureCount: 1 });
    expect(tally.errorSamples).toEqual([
      {
        recordSummary: 'LastName=Doe Phone=555-0100',
        messages: [
          `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE} [Phone]`,
          'Not written again without Phone: cancelled',
        ],
      },
    ]);
  });

  it('leaves the rows a failure when a cancel stops the node before its next batch', async () => {
    const oneByOne: ForgeBatchStrategy = {
      resolve: (): ResolvedBatchStrategy => ({ api: 'rest', batchSize: 1, batchCount: 2 }),
    };
    const insertRecords = vi.fn<InsertImpl>().mockResolvedValue([byRule(['Phone'])]);
    const waitIfPaused = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('cancelled'));
    const input = contacts(
      [
        { Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' },
        { Id: '003OLD2', LastName: 'Roe', Phone: '+1 555-0101' },
      ],
      { waitIfPaused },
    );
    const tally = emptyBatchWriteResult();

    await expect(
      new BatchWriter({ insertRecords }, oneByOne).writeNode(input, tally),
    ).rejects.toThrow('cancelled');

    expect(insertRecords).toHaveBeenCalledTimes(1);
    expect(tally).toMatchObject({ successCount: 0, failureCount: 1 });
    expect(tally.errorSamples[0]?.messages).toEqual([
      `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE} [Phone]`,
      'Not written again without Phone: cancelled',
    ]);
  });

  it('sends no row again once a call of the first write throws, which stops the node there', async () => {
    const oneByOne: ForgeBatchStrategy = {
      resolve: (): ResolvedBatchStrategy => ({ api: 'rest', batchSize: 1, batchCount: 2 }),
    };
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule(['Phone'])])
      .mockRejectedValueOnce(refusedCall('UNKNOWN_EXCEPTION', 'An unexpected error occurred'))
      .mockResolvedValue([written('003NEW1')]);
    const input = contacts([
      { Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' },
      { Id: '003OLD2', LastName: 'Roe', Phone: '+1 555-0101' },
    ]);

    const result = await new BatchWriter({ insertRecords }, oneByOne).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ successCount: 0, failureCount: 2 });
    expect(result.errorSamples.map((s) => s.messages)).toEqual([
      ['UNKNOWN_EXCEPTION: An unexpected error occurred'],
      [
        `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE} [Phone]`,
        'Not written again without Phone: UNKNOWN_EXCEPTION: An unexpected error occurred',
      ],
    ]);
  });

  it('leaves the rows a failure when the call that writes them again throws, keeping what the first wrote', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule(['Phone']), written('003NEW2')])
      .mockRejectedValueOnce(refusedCall('UNKNOWN_EXCEPTION', 'An unexpected error occurred'));
    const input = contacts([
      { Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' },
      { Id: '003OLD2', LastName: 'Roe', Phone: '+1 555-0101' },
    ]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(input.remapper.get('003OLD2')).toBe('003NEW2');
    expect(result).toMatchObject({ successCount: 1, failureCount: 1 });
    expect(result.mayHaveBeenWritten).toBeUndefined();
    expect(result.errorSamples[0]?.messages).toEqual([
      `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE} [Phone]`,
      'Not written again without Phone: UNKNOWN_EXCEPTION: An unexpected error occurred',
    ]);
  });

  it('says the target may hold the rows of a call that writes them again and breaks once out, never sending it again', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule(['Phone']), written('003NEW2')])
      .mockRejectedValueOnce(socketError('ECONNRESET', 'socket hang up'));
    const input = contacts([
      { Id: '003OLD1', LastName: 'Doe', Phone: '555-0100' },
      { Id: '003OLD2', LastName: 'Roe', Phone: '+1 555-0101' },
    ]);

    const result = await new BatchWriter({ insertRecords }, undefined, noWait()).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ successCount: 1, failureCount: 1 });
    expect(result.mayHaveBeenWritten).toEqual(['003OLD1']);
    expect(result.errorSamples).toEqual([
      {
        recordSummary: 'Contact, sent again: 1 record may have been written',
        messages: ['socket hang up', MAY_HAVE_BEEN_WRITTEN],
      },
    ]);
  });
});

describe('BatchWriter — a row the lookup filter of a lookup refused', () => {
  /** The filter's words, as a real target gives them. */
  const FILTER = 'Value does not exist or does not match filter criteria.';
  const REASON = `FIELD_FILTER_VALIDATION_EXCEPTION: ${FILTER}`;

  const byFilter = (field = 'Preferred_Account__c'): InsertResult =>
    toSaveOutcome(
      {
        success: false,
        errors: [
          { statusCode: 'FIELD_FILTER_VALIDATION_EXCEPTION', message: FILTER, fields: [field] },
        ],
      },
      'Contact',
    );

  const written = (id: string): InsertResult => ({ id, success: true, errors: [] });

  /** The target's describe of the contact: whether it lets the lookup be empty. */
  function describing(nillable: boolean) {
    return vi.fn<ForgeExecutorDeps['describeFields']>(async () => [
      { name: 'LastName', queryable: true, createable: true, isReference: false, nillable: false },
      {
        name: 'Preferred_Account__c',
        queryable: true,
        createable: true,
        isReference: true,
        referenceTo: ['Account'],
        nillable,
      },
    ]);
  }

  function contactsNaming(...accounts: string[]): WriteNodeInput {
    const rows = accounts.map((account, i) => ({
      Id: `003OLD${i + 1}`,
      LastName: `L${i + 1}`,
      Preferred_Account__c: account,
    }));
    return makeInput(rows, {
      node: makeNode('Contact', rows.length),
      records: rows.map(({ Id: _id, ...payload }) => payload),
    });
  }

  it('writes it again without the lookup when the target lets the lookup be empty, and says a lookup filter refused it', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byFilter(), written('003NEW2')])
      .mockResolvedValueOnce([written('003NEW1')]);
    const describeFields = describing(true);
    const input = contactsNaming('001PROSPECT', '001CUSTOMER');

    const result = await new BatchWriter({ insertRecords, describeFields }).writeNode(input);

    expect(insertRecords.mock.calls[1]?.[2]).toEqual([{ LastName: 'L1' }]);
    expect(describeFields).toHaveBeenCalledTimes(1);
    expect(describeFields).toHaveBeenCalledWith('tgt', 'Contact');
    expect(input.remapper.get('003OLD1')).toBe('003NEW1');
    expect(result).toMatchObject({ successCount: 2, failureCount: 0, errorSamples: [] });
    expect(result.writtenWithoutFields).toEqual({
      rows: 1,
      fields: [
        { field: 'Preferred_Account__c', refusedBy: 'lookup-filter', reason: REASON, rows: 1 },
      ],
    });
    expect(writtenWithoutFieldsNote(result.writtenWithoutFields)).toBe(
      `, 1 written without Preferred_Account__c: a lookup filter of the target refused the ` +
        `record it names, ${REASON}`,
    );
    expect(vi.mocked(input.onProgress).mock.calls.map(([event]) => event.message)).toContain(
      'Writing 1 Contact record again without the fields a lookup filter of the target refused...',
    );
  });

  it('names the record it wrote without the lookup, by its id in the target, for a verification', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byFilter(), written('003NEW2')])
      .mockResolvedValueOnce([written('003NEW1')]);

    const result = await new BatchWriter({
      insertRecords,
      describeFields: describing(true),
    }).writeNode(contactsNaming('001PROSPECT', '001CUSTOMER'));

    // The second row went in whole: only the first is left empty by the filter.
    expect(result.leftEmptyByFilter).toEqual([
      { field: 'Preferred_Account__c', recordId: '003NEW1' },
    ]);
  });

  it('leaves it failed, sent once, when the target requires the lookup: left out, it would be missing', async () => {
    const insertRecords = vi.fn<InsertImpl>().mockResolvedValue([byFilter()]);

    const result = await new BatchWriter({
      insertRecords,
      describeFields: describing(false),
    }).writeNode(contactsNaming('001PROSPECT'));

    expect(insertRecords).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ successCount: 0, failureCount: 1 });
    expect(result.writtenWithoutFields).toBeUndefined();
  });

  it('leaves it failed, sent once, when the target cannot be described, or is not asked', async () => {
    const unread = vi.fn<ForgeExecutorDeps['describeFields']>(async () => {
      throw new Error('INVALID_TYPE: sObject type is not supported');
    });
    for (const describeFields of [unread, undefined]) {
      const insertRecords = vi.fn<InsertImpl>().mockResolvedValue([byFilter()]);

      const result = await new BatchWriter({ insertRecords, describeFields }).writeNode(
        contactsNaming('001PROSPECT'),
      );

      expect(insertRecords).toHaveBeenCalledTimes(1);
      expect(result.failureCount).toBe(1);
    }
  });

  it('names a validation rule and a lookup filter on the line of a round that leaves out both fields', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([
        toSaveOutcome(
          {
            success: false,
            errors: [
              {
                statusCode: 'FIELD_FILTER_VALIDATION_EXCEPTION',
                message: FILTER,
                fields: ['Preferred_Account__c'],
              },
              {
                statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
                message: 'Bad phone',
                fields: ['Phone'],
              },
            ],
          },
          'Contact',
        ),
      ])
      .mockResolvedValueOnce([written('003NEW1')]);
    const row = { Id: '003OLD1', LastName: 'L1', Phone: '555-0100', Preferred_Account__c: '001P' };
    const input = makeInput([row], {
      node: makeNode('Contact', 1),
      records: [{ LastName: 'L1', Phone: '555-0100', Preferred_Account__c: '001P' }],
    });

    await new BatchWriter({ insertRecords, describeFields: describing(true) }).writeNode(input);

    expect(insertRecords.mock.calls[1]?.[2]).toEqual([{ LastName: 'L1' }]);
    expect(vi.mocked(input.onProgress).mock.calls.map(([event]) => event.message)).toContain(
      'Writing 1 Contact record again without the fields a validation rule or a lookup filter ' +
        'of the target refused...',
    );
  });
});

describe('BatchWriter — a row a restricted picklist refused for its value', () => {
  /** The record type the rows go in with, and another of the same object, in the target. */
  const VISIT = '012TG0000000001AAA';
  const OTHER = '012TG0000000002AAA';
  /** The target's words, which name the value and not the field. */
  const BAD_YES = 'bad value for restricted picklist field: Yes';
  const REASON = `INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: ${BAD_YES}`;
  const RULE = 'Enter the phone in international format';

  /** A refusal as the writers hand it on: read from the platform's save result. */
  function refused(
    ...errors: Array<{ statusCode: string; message: string; fields: string[] }>
  ): InsertResult {
    return toSaveOutcome({ success: false, errors }, 'Visit__c');
  }

  /** The target refusing a value of a restricted picklist, the field named after it. */
  const byPicklist = (field = 'Rating__c', value = 'Yes'): InsertResult =>
    refused({
      statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
      message: `bad value for restricted picklist field: ${value}`,
      fields: [field],
    });

  const written = (id: string): InsertResult => ({ id, success: true, errors: [] });

  /** What the target's describe says of the picklists: Grade__c depends on Rating__c. */
  const PICKLISTS = new Map<string, PicklistField>([
    ['Rating__c', { multi: false, restricted: true, required: false }],
    ['Grade__c', { multi: false, restricted: true, required: false, controllerName: 'Rating__c' }],
  ]);

  /** One row to a call, so that what a call learns reaches the next. */
  const oneByOne: ForgeBatchStrategy = {
    resolve: (): ResolvedBatchStrategy => ({ api: 'rest', batchSize: 1, batchCount: 1 }),
  };

  /** Rows of a custom object as the cleaning stage hands them on, with the target's picklists. */
  function visits(
    rows: Array<Record<string, unknown>>,
    overrides?: Partial<WriteNodeInput>,
  ): WriteNodeInput {
    const payloadOf = (row: Record<string, unknown>): Record<string, unknown> =>
      Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'Id'));
    return makeInput(rows, {
      node: makeNode('Visit__c', rows.length),
      records: rows.map(payloadOf),
      cleanedRecords: rows.map((row) => ({
        source: { ...row },
        cleaned: payloadOf(row),
        nullifiedFks: [],
      })),
      picklistFields: PICKLISTS,
      ...overrides,
    });
  }

  const progressOf = (input: WriteNodeInput): string[] =>
    vi.mocked(input.onProgress).mock.calls.map(([event]) => event.message);

  it('writes it once more without the field, and says a restricted picklist refused its value', async () => {
    // Run for real, the target refused every row of a record type that was
    // never given values of the field, though the UI API answered them all.
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byPicklist()])
      .mockResolvedValueOnce([written('a01NEW1')]);
    const input = visits([{ Id: 'a01OLD1', Name: 'V1', RecordTypeId: VISIT, Rating__c: 'Yes' }]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords.mock.calls[1]).toEqual([
      'tgt',
      'Visit__c',
      [{ Name: 'V1', RecordTypeId: VISIT }],
    ]);
    expect(input.remapper.get('a01OLD1')).toBe('a01NEW1');
    expect(result).toMatchObject({ successCount: 1, failureCount: 0, errorSamples: [] });
    expect(result.writtenWithoutFields).toEqual({
      rows: 1,
      fields: [{ field: 'Rating__c', refusedBy: 'restricted-picklist', reason: REASON, rows: 1 }],
    });
    expect(writtenWithoutFieldsNote(result.writtenWithoutFields)).toBe(
      `, 1 written without Rating__c: a restricted picklist of the target refused its value, ${REASON}`,
    );
    expect(progressOf(input)).toContain(
      'Writing 1 Visit__c record again without the fields a restricted picklist of the target refused...',
    );
  });

  it("leaves out every field a refusal names when it holds a validation rule's error and a restricted picklist's", async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([
        refused(
          { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: RULE, fields: ['Phone__c'] },
          {
            statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
            message: BAD_YES,
            fields: ['Rating__c'],
          },
        ),
      ])
      .mockResolvedValueOnce([written('a01NEW1')]);
    const input = visits([
      { Id: 'a01OLD1', Name: 'V1', RecordTypeId: VISIT, Phone__c: '555-0100', Rating__c: 'Yes' },
    ]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords.mock.calls[1]?.[2]).toEqual([{ Name: 'V1', RecordTypeId: VISIT }]);
    expect(result.successCount).toBe(1);
    expect(result.writtenWithoutFields).toEqual({
      rows: 1,
      fields: [
        {
          field: 'Phone__c',
          refusedBy: 'validation-rule',
          reason: `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE}`,
          rows: 1,
        },
        { field: 'Rating__c', refusedBy: 'restricted-picklist', reason: REASON, rows: 1 },
      ],
    });
    expect(progressOf(input)).toContain(
      'Writing 1 Visit__c record again without the fields a validation rule or a restricted ' +
        'picklist of the target refused...',
    );
  });

  it('leaves it failed, sent once, when the picklist the refusal names is one the row gives no value to', async () => {
    // A required restricted picklist left empty is refused with the same
    // code; left out, it stays empty, and the row would be refused again.
    const insertRecords = vi.fn<InsertImpl>().mockResolvedValue([byPicklist('Rating__c', '')]);
    const input = visits([{ Id: 'a01OLD1', Name: 'V1', RecordTypeId: VISIT }]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ successCount: 0, failureCount: 1 });
    expect(result.writtenWithoutFields).toBeUndefined();
  });

  describe('a value it refused under a record type, in a later call', () => {
    it('sends the row without it from its first call, and counts it as a row the target refused for it', async () => {
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockResolvedValueOnce([byPicklist()])
        .mockResolvedValueOnce([written('a01NEW2')])
        .mockResolvedValueOnce([written('a01NEW1')]);
      const input = visits([
        { Id: 'a01OLD1', Name: 'V1', RecordTypeId: VISIT, Rating__c: 'Yes' },
        { Id: 'a01OLD2', Name: 'V2', RecordTypeId: VISIT, Rating__c: 'Yes' },
      ]);

      const result = await new BatchWriter({ insertRecords }, oneByOne).writeNode(input);

      expect(insertRecords.mock.calls.map((call) => call[2])).toEqual([
        [{ Name: 'V1', RecordTypeId: VISIT, Rating__c: 'Yes' }],
        [{ Name: 'V2', RecordTypeId: VISIT }],
        [{ Name: 'V1', RecordTypeId: VISIT }],
      ]);
      // The payload the cleaning stage built is left as it was.
      expect(input.records[1]).toEqual({ Name: 'V2', RecordTypeId: VISIT, Rating__c: 'Yes' });
      expect(input.remapper.get('a01OLD2')).toBe('a01NEW2');
      expect(result).toMatchObject({ successCount: 2, failureCount: 0, errorSamples: [] });
      expect(result.writtenWithoutFields).toEqual({
        rows: 2,
        fields: [{ field: 'Rating__c', refusedBy: 'restricted-picklist', reason: REASON, rows: 2 }],
      });
    });

    it('sends as read the value under another record type, another value, a row naming no record type, and a field that depends on another', async () => {
      // The refusal is of one value under one record type: a record type
      // that takes some of a field's values refuses only the others, and a
      // dependent value is refused for its controlling value too.
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockResolvedValueOnce([
          refused(
            {
              statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
              message: BAD_YES,
              fields: ['Rating__c'],
            },
            {
              statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
              message: 'bad value for restricted picklist field: A',
              fields: ['Grade__c'],
            },
          ),
        ])
        .mockImplementation(async (_org, _object, rows) => rows.map(() => written('a01NEW')));
      const later = [
        { Id: 'a01OLD2', Name: 'V2', RecordTypeId: OTHER, Rating__c: 'Yes' },
        { Id: 'a01OLD3', Name: 'V3', RecordTypeId: VISIT, Rating__c: 'No' },
        { Id: 'a01OLD4', Name: 'V4', Rating__c: 'Yes' },
        { Id: 'a01OLD5', Name: 'V5', RecordTypeId: VISIT, Grade__c: 'A' },
      ];
      const input = visits([
        { Id: 'a01OLD1', Name: 'V1', RecordTypeId: VISIT, Rating__c: 'Yes', Grade__c: 'A' },
        ...later,
      ]);

      await new BatchWriter({ insertRecords }, oneByOne).writeNode(input);

      expect(insertRecords.mock.calls.slice(1, 5).map((call) => call[2])).toEqual(
        later.map(({ Id: _id, ...payload }) => [payload]),
      );
    });

    it("remembers nothing when it is not given the target's picklist fields", async () => {
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockResolvedValueOnce([byPicklist()])
        .mockImplementation(async (_org, _object, rows) => rows.map(() => written('a01NEW')));
      const input = visits(
        [
          { Id: 'a01OLD1', Name: 'V1', RecordTypeId: VISIT, Rating__c: 'Yes' },
          { Id: 'a01OLD2', Name: 'V2', RecordTypeId: VISIT, Rating__c: 'Yes' },
        ],
        { picklistFields: undefined },
      );

      await new BatchWriter({ insertRecords }, oneByOne).writeNode(input);

      expect(insertRecords.mock.calls[1]?.[2]).toEqual([
        { Name: 'V2', RecordTypeId: VISIT, Rating__c: 'Yes' },
      ]);
    });

    it('keeps the row its one second call for what else the target refuses it on, counting both fields', async () => {
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockResolvedValueOnce([byPicklist()])
        .mockResolvedValueOnce([
          refused({
            statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            message: RULE,
            fields: ['Phone__c'],
          }),
        ])
        .mockResolvedValueOnce([written('a01NEW1')])
        .mockResolvedValueOnce([written('a01NEW2')]);
      const input = visits([
        { Id: 'a01OLD1', Name: 'V1', RecordTypeId: VISIT, Rating__c: 'Yes' },
        { Id: 'a01OLD2', Name: 'V2', RecordTypeId: VISIT, Rating__c: 'Yes', Phone__c: '555-0100' },
      ]);

      const result = await new BatchWriter({ insertRecords }, oneByOne).writeNode(input);

      // Sent without the value, refused on its phone, the second row goes
      // again without both, after the first — never a third time.
      expect(insertRecords.mock.calls.map((call) => call[2])).toEqual([
        [{ Name: 'V1', RecordTypeId: VISIT, Rating__c: 'Yes' }],
        [{ Name: 'V2', RecordTypeId: VISIT, Phone__c: '555-0100' }],
        [{ Name: 'V1', RecordTypeId: VISIT }],
        [{ Name: 'V2', RecordTypeId: VISIT }],
      ]);
      expect(result).toMatchObject({ successCount: 2, failureCount: 0 });
      expect(result.writtenWithoutFields).toEqual({
        rows: 2,
        fields: [
          { field: 'Rating__c', refusedBy: 'restricted-picklist', reason: REASON, rows: 2 },
          {
            field: 'Phone__c',
            refusedBy: 'validation-rule',
            reason: `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE}`,
            rows: 1,
          },
        ],
      });
    });

    it('says why the row went without the value when the target refuses it all the same', async () => {
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockResolvedValueOnce([byPicklist()])
        .mockResolvedValueOnce([
          refused({
            statusCode: 'REQUIRED_FIELD_MISSING',
            message: 'Required fields are missing: [Rating__c]',
            fields: ['Rating__c'],
          }),
        ])
        .mockResolvedValueOnce([written('a01NEW1')]);
      const input = visits([
        { Id: 'a01OLD1', Name: 'V1', RecordTypeId: VISIT, Rating__c: 'Yes' },
        { Id: 'a01OLD2', Name: 'V2', RecordTypeId: VISIT, Rating__c: 'Yes' },
      ]);

      const result = await new BatchWriter({ insertRecords }, oneByOne).writeNode(input);

      expect(insertRecords).toHaveBeenCalledTimes(3);
      expect(result).toMatchObject({ successCount: 1, failureCount: 1 });
      expect(result.errorSamples).toEqual([
        {
          recordSummary: `Name=V2 RecordTypeId=${VISIT}`,
          messages: [
            'REQUIRED_FIELD_MISSING: Required fields are missing: [Rating__c]',
            'Sent without Rating__c: the target refused the same value under the same record ' +
              `type earlier in the run, ${REASON}`,
          ],
        },
      ]);
    });

    it('keeps it for the run: a later write of the object through the same writer sends it no more', async () => {
      // A price book entry goes in two rounds, an email that waited for its
      // task in a write of its own: one writer for the run serves them all.
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockResolvedValueOnce([byPicklist()])
        .mockResolvedValueOnce([written('a01NEW1')])
        .mockResolvedValueOnce([written('a01NEW2')]);
      const writer = new BatchWriter({ insertRecords });

      await writer.writeNode(
        visits([{ Id: 'a01OLD1', Name: 'V1', RecordTypeId: VISIT, Rating__c: 'Yes' }]),
      );
      const result = await writer.writeNode(
        visits([{ Id: 'a01OLD2', Name: 'V2', RecordTypeId: VISIT, Rating__c: 'Yes' }]),
      );

      expect(insertRecords).toHaveBeenCalledTimes(3);
      expect(insertRecords.mock.calls[2]?.[2]).toEqual([{ Name: 'V2', RecordTypeId: VISIT }]);
      expect(result.writtenWithoutFields?.rows).toBe(1);
    });
  });
});

describe('BatchWriter — a row the target refused for an email address it does not take', () => {
  /** An address as Salesforce put one itself on a contact of its sample data. */
  const ADDRESS = 'someone@expressl&t.net';
  const REASON = 'INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>';

  /** A target that refuses the address wherever a row holds it, and names it as a contact's. */
  function target() {
    let next = 0;
    return vi.fn<InsertImpl>(async (_org, object, rows) =>
      rows.map((row): InsertResult =>
        row.Email === ADDRESS || row.PersonEmail === ADDRESS
          ? toSaveOutcome(
              {
                success: false,
                errors: [
                  {
                    statusCode: 'INVALID_EMAIL_ADDRESS',
                    message: `Email: invalid email address: ${ADDRESS}`,
                    fields: ['Email'],
                  },
                ],
              },
              object,
            )
          : { id: `003NEW${++next}`, success: true, errors: [] },
      ),
    );
  }

  function people(objectApiName: string, row: Record<string, unknown>): WriteNodeInput {
    const payload = Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'Id'));
    return makeInput([row], {
      node: makeNode(objectApiName, 1),
      records: [payload],
      cleanedRecords: [{ source: { ...row }, cleaned: { ...payload }, nullifiedFks: [] }],
      creatableFields: new Set(Object.keys(payload)),
    });
  }

  it('writes it once more without the address, every other field as read, and does not say the address', async () => {
    const insertRecords = target();
    const input = people('Contact', {
      Id: '003OLD1',
      LastName: 'Doe',
      Email: ADDRESS,
      Phone: '+33 1 23 45 67 89',
    });

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords.mock.calls.map((call) => call[2])).toEqual([
      [{ LastName: 'Doe', Email: ADDRESS, Phone: '+33 1 23 45 67 89' }],
      [{ LastName: 'Doe', Phone: '+33 1 23 45 67 89' }],
    ]);
    expect(input.remapper.get('003OLD1')).toBe('003NEW1');
    expect(result).toMatchObject({ successCount: 1, failureCount: 0, errorSamples: [] });
    expect(result.writtenWithoutFields).toEqual({
      rows: 1,
      fields: [{ field: 'Email', refusedBy: 'invalid-email', reason: REASON, rows: 1 }],
    });
    expect(writtenWithoutFieldsNote(result.writtenWithoutFields)).toBe(
      `, 1 written without Email: the target does not take its value as an email address, ${REASON}`,
    );
    expect(vi.mocked(input.onProgress).mock.calls.map(([event]) => event.message)).toContain(
      'Writing 1 Contact record again without the fields the target, the email address being ' +
        'none it takes, refused...',
    );
  });

  it("writes a person account without the address the target names as its contact's", async () => {
    const insertRecords = target();
    const input = people('Account', { Id: '001OLD1', LastName: 'Doe', PersonEmail: ADDRESS });

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords.mock.calls[1]?.[2]).toEqual([{ LastName: 'Doe' }]);
    expect(result).toMatchObject({ successCount: 1, failureCount: 0 });
    expect(result.writtenWithoutFields?.fields).toEqual([
      { field: 'PersonEmail', refusedBy: 'invalid-email', reason: REASON, rows: 1 },
    ]);
  });
});

describe('BatchWriter — a row the target refused for an owner inactive there', () => {
  /** The owner as the source gave it, on 18 characters, and as the target names it, on 15. */
  const OWNER = '005000000000001AAA';
  const NAMED = '005000000000001';
  /** Another owner, active in the target. */
  const ACTIVE = '005000000000002AAA';
  /**
   * The refusal as a target answered an insert of an account whose owner it
   * holds inactive: the user on fifteen characters between brackets, the
   * object in lower case, no field named.
   */
  const MESSAGE = `operation performed with inactive user [${NAMED}] as owner of account`;
  const REASON = `INACTIVE_OWNER_OR_USER: ${MESSAGE}`;

  /** A refusal as the REST writers hand it on: read from the platform's save result. */
  function refused(
    ...errors: Array<{ statusCode: string; message: string; fields: string[] }>
  ): InsertResult {
    return toSaveOutcome({ success: false, errors }, 'Account');
  }

  const byInactiveOwner = (message = MESSAGE): InsertResult =>
    refused({ statusCode: 'INACTIVE_OWNER_OR_USER', message, fields: [] });

  const written = (id: string): InsertResult => ({ id, success: true, errors: [] });

  /** Rows as the cleaning stage hands them on, owned as given. */
  function owned(
    rows: Array<Record<string, unknown>>,
    overrides?: Partial<WriteNodeInput>,
    objectApiName = 'Account',
  ): WriteNodeInput {
    const payloadOf = (row: Record<string, unknown>): Record<string, unknown> =>
      Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'Id'));
    return makeInput(rows, {
      node: makeNode(objectApiName, rows.length),
      records: rows.map(payloadOf),
      cleanedRecords: rows.map((row) => ({
        source: { ...row },
        cleaned: payloadOf(row),
        nullifiedFks: [],
      })),
      creatableFields: new Set(['Name', 'OwnerId']),
      ...overrides,
    });
  }

  const progressOf = (input: WriteNodeInput): string[] =>
    vi.mocked(input.onProgress).mock.calls.map(([event]) => event.message);

  it('writes it once more without its owner, the key gone and not emptied, and says the target held the owner inactive', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byInactiveOwner()])
      .mockResolvedValueOnce([written('001NEW1')]);
    const input = owned([{ Id: '001OLD1', Name: 'Acme', OwnerId: OWNER }]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(2);
    const sentAgain = insertRecords.mock.calls[1]?.[2]?.[0];
    expect(sentAgain).toEqual({ Name: 'Acme' });
    expect(sentAgain).not.toHaveProperty('OwnerId');
    expect(input.remapper.get('001OLD1')).toBe('001NEW1');
    expect(result).toMatchObject({ successCount: 1, failureCount: 0, errorSamples: [] });
    expect(result.writtenWithoutFields).toEqual({
      rows: 1,
      fields: [{ field: 'OwnerId', refusedBy: 'inactive-owner', reason: REASON, rows: 1 }],
    });
    expect(writtenWithoutFieldsNote(result.writtenWithoutFields)).toBe(
      `, 1 written without OwnerId: the target holds the owner it names inactive, ${REASON}`,
    );
    expect(progressOf(input)).toContain(
      'Writing 1 Account record again without the fields the target, the owner being ' +
        'inactive there, refused...',
    );
  });

  it('keeps the owner of a row the target refused for another inactive user: a rule or a Flow of its own', async () => {
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValue([
        byInactiveOwner(
          'operation performed with inactive user [005000000000009] as owner of account',
        ),
      ]);
    const input = owned([{ Id: '001OLD1', Name: 'Acme', OwnerId: OWNER }]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ successCount: 0, failureCount: 1 });
    expect(result.writtenWithoutFields).toBeUndefined();
  });

  it('keeps an owner the run maps to: the row fails with the target words rather than go to the user the run writes as', async () => {
    const insertRecords = vi.fn<InsertImpl>().mockResolvedValue([byInactiveOwner()]);
    const writer = new BatchWriter({ insertRecords });
    const input = owned([{ Id: '001OLD1', Name: 'Acme', OwnerId: OWNER }], {
      ownersMapped: new Set([NAMED]),
    });

    const result = await writer.writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ successCount: 0, failureCount: 1 });
    expect(result.errorSamples[0]?.messages).toEqual([REASON]);
    expect(result.writtenWithoutFields).toBeUndefined();
    // Nor remembered: a later row of the same owner, not mapped, is sent with it.
    await writer.writeNode(owned([{ Id: '001OLD2', Name: 'Beta', OwnerId: OWNER }]));
    expect(insertRecords.mock.calls[1]?.[2]).toEqual([{ Name: 'Beta', OwnerId: OWNER }]);
  });

  it('leaves it failed, sent no third time, when the target refuses it again without its owner', async () => {
    // The owner gone, a Flow of the target gives the record another inactive
    // user: there is no owner left to go, and the row does not loop.
    const flow = 'operation performed with inactive user [005000000000008] as owner of account';
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byInactiveOwner()])
      .mockResolvedValueOnce([byInactiveOwner(flow)]);
    const input = owned([{ Id: '001OLD1', Name: 'Acme', OwnerId: OWNER }]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(2);
    expect(input.remapper.get('001OLD1')).toBeUndefined();
    expect(result).toMatchObject({ successCount: 0, failureCount: 1 });
    expect(result.errorSamples[0]?.messages).toEqual([
      `INACTIVE_OWNER_OR_USER: ${flow}`,
      `Sent again without OwnerId after the first refusal: ${REASON}`,
    ]);
  });

  it('sends a row a fifth time without its owner, refused after three rounds for its rules', async () => {
    const byRule = (field: string): InsertResult =>
      refused({
        statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
        message: `${field} rule`,
        fields: [field],
      });
    const insertRecords = vi
      .fn<InsertImpl>()
      .mockResolvedValueOnce([byRule('Phone')])
      .mockResolvedValueOnce([byRule('Fax')])
      .mockResolvedValueOnce([byRule('Website')])
      .mockResolvedValueOnce([byInactiveOwner()])
      .mockResolvedValue([written('001NEW1')]);
    const input = owned([
      {
        Id: '001OLD1',
        Name: 'Acme',
        OwnerId: OWNER,
        Phone: '0100',
        Fax: '0200',
        Website: 'example.com',
      },
    ]);

    const result = await new BatchWriter({ insertRecords }).writeNode(input);

    expect(insertRecords).toHaveBeenCalledTimes(5);
    expect(insertRecords.mock.calls[4]?.[2]).toEqual([{ Name: 'Acme' }]);
    expect(result).toMatchObject({ successCount: 1, failureCount: 0 });
  });

  it('leaves the row a failure, saying why, when a cancel comes before the call that writes it again', async () => {
    const insertRecords = vi.fn<InsertImpl>().mockResolvedValueOnce([byInactiveOwner()]);
    const waitIfPaused = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('cancelled'));
    const input = owned([{ Id: '001OLD1', Name: 'Acme', OwnerId: OWNER }], { waitIfPaused });
    const tally = emptyBatchWriteResult();

    await expect(new BatchWriter({ insertRecords }).writeNode(input, tally)).rejects.toThrow(
      'cancelled',
    );

    expect(insertRecords).toHaveBeenCalledTimes(1);
    expect(tally).toMatchObject({ successCount: 0, failureCount: 1 });
    expect(tally.errorSamples[0]?.messages).toEqual([
      REASON,
      'Not written again without OwnerId: cancelled',
    ]);
  });

  describe('an owner it refused earlier in the run', () => {
    it('sends a later row of another object without it from its first call, and keeps another owner', async () => {
      // Account then Contact, refused for the same inactive owner: the second
      // object learns it from the first.
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockResolvedValueOnce([byInactiveOwner()])
        .mockResolvedValueOnce([written('001NEW1')])
        .mockResolvedValueOnce([
          written('003NEW1'),
          refused({
            statusCode: 'STRING_TOO_LONG',
            message: 'Name: data value too large',
            fields: ['Name'],
          }),
          written('003NEW3'),
        ]);
      const writer = new BatchWriter({ insertRecords });

      await writer.writeNode(owned([{ Id: '001OLD1', Name: 'Acme', OwnerId: OWNER }]));
      const input = owned(
        [
          { Id: '003OLD1', Name: 'C1', OwnerId: NAMED },
          { Id: '003OLD2', Name: 'C2 with a name too long', OwnerId: OWNER },
          { Id: '003OLD3', Name: 'C3', OwnerId: ACTIVE },
        ],
        undefined,
        'Contact',
      );
      const result = await writer.writeNode(input);

      expect(insertRecords).toHaveBeenCalledTimes(3);
      expect(insertRecords.mock.calls[2]?.[2]).toEqual([
        { Name: 'C1' },
        { Name: 'C2 with a name too long' },
        { Name: 'C3', OwnerId: ACTIVE },
      ]);
      // The payload the cleaning stage built is left as it was.
      expect(input.records[0]).toEqual({ Name: 'C1', OwnerId: NAMED });
      expect(input.remapper.get('003OLD1')).toBe('003NEW1');
      expect(result).toMatchObject({ successCount: 2, failureCount: 1 });
      expect(result.writtenWithoutFields).toEqual({
        rows: 1,
        fields: [{ field: 'OwnerId', refusedBy: 'inactive-owner', reason: REASON, rows: 1 }],
      });
      expect(result.errorSamples[0]?.messages).toEqual([
        'STRING_TOO_LONG: Name: data value too large [Name]',
        'Sent without OwnerId: the target refused the same owner, inactive there, earlier in ' +
          `the run, ${REASON}`,
      ]);
    });

    it('remembers nothing of a refusal that named no user', async () => {
      const unnamed = 'operation performed with inactive user as owner of account';
      const insertRecords = vi
        .fn<InsertImpl>()
        .mockResolvedValueOnce([byInactiveOwner(unnamed)])
        .mockImplementation(async (_org, _object, rows) => rows.map(() => written('001NEW')));
      const writer = new BatchWriter({ insertRecords });

      await writer.writeNode(owned([{ Id: '001OLD1', Name: 'Acme', OwnerId: OWNER }]));
      await writer.writeNode(owned([{ Id: '001OLD2', Name: 'Beta', OwnerId: OWNER }]));

      // Written again without its owner, as the refusal leaves no other cure...
      expect(insertRecords.mock.calls[1]?.[2]).toEqual([{ Name: 'Acme' }]);
      // ...but the next row goes with its owner: nothing said it was this one.
      expect(insertRecords.mock.calls[2]?.[2]).toEqual([{ Name: 'Beta', OwnerId: OWNER }]);
    });
  });

  it('leaves the owner of a parent copied from outside the graph: only the node write asks', () => {
    const result = byInactiveOwner();
    const payload = { Name: 'Acme', OwnerId: OWNER };

    expect(fieldsToLeaveOut(result, payload, undefined)).toBeUndefined();
    expect(
      fieldsToLeaveOut(result, payload, undefined, undefined, { inactiveOwner: true }),
    ).toEqual([{ field: 'OwnerId', refusedBy: 'inactive-owner', reason: REASON }]);
  });
});

describe('addWrittenWithoutFields', () => {
  it('counts a field left out for the same refusal once, with the rows of both, and another apart', () => {
    const into = addWrittenWithoutFields(undefined, {
      rows: 1,
      fields: [{ field: 'Phone', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: A', rows: 1 }],
    });

    const sum = addWrittenWithoutFields(into, {
      rows: 2,
      fields: [
        { field: 'Phone', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: A', rows: 1 },
        { field: 'Phone', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: B', rows: 1 },
      ],
    });

    expect(sum).toBe(into);
    expect(sum).toEqual({
      rows: 3,
      fields: [
        { field: 'Phone', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: A', rows: 2 },
        { field: 'Phone', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: B', rows: 1 },
      ],
    });
  });
});

describe('writtenWithoutFieldsNote', () => {
  it('says each field the rows went without, how many, what refused it and why, for the object line', () => {
    expect(
      writtenWithoutFieldsNote({
        rows: 3,
        fields: [
          {
            field: 'Phone',
            refusedBy: 'validation-rule',
            reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad phone',
            rows: 2,
          },
          {
            field: 'Rating__c',
            refusedBy: 'restricted-picklist',
            reason:
              'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Yes',
            rows: 1,
          },
        ],
      }),
    ).toBe(
      ', 2 written without Phone: a validation rule of the target refused it, ' +
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad phone' +
        ', 1 written without Rating__c: a restricted picklist of the target refused its value, ' +
        'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Yes',
    );
    expect(writtenWithoutFieldsNote(undefined)).toBe('');
  });

  it("reads a field a run recorded before a picklist's refusal was written again as a validation rule's", () => {
    expect(
      writtenWithoutFieldsNote({
        rows: 1,
        fields: [
          { field: 'Email', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad domain', rows: 1 },
        ],
      }),
    ).toBe(
      ', 1 written without Email: a validation rule of the target refused it, ' +
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad domain',
    );
  });
});
