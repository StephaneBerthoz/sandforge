import type { Connection } from 'jsforce';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BulkDataWriter, syncWriterCalls } from './BulkDataWriter.js';
import type { BulkDataWriterDeps, SentAgainOfItself, WriterCalls } from './BulkDataWriter.js';
import { tellOneMoreSend } from '../../core/engine/sameSentTwice.js';
import {
  BulkApiExecutor as RealBulkApiExecutor,
  type BulkApiExecutor,
} from '../../core/engine/BulkApiExecutor.js';
import {
  BulkApiManager as RealBulkApiManager,
  type BulkApiManager,
} from '../../core/engine/BulkApiManager.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { createBulkDmlWriter } from '../frozendataset/BulkDmlWriterAdapter.js';
import {
  duplicateRuleOrg,
  MATCHING_RULE,
  type DuplicateRuleOrg,
} from '../../test/duplicateRuleOrg.js';
import { lockedParentOrg, type LockedParentOrg } from '../../test/lockedParentOrg.js';
import { sayIn } from '../../test/sayIn.js';

/**
 * The streaming path builds its own `ChunkedBulkExecutor`, so the only way to
 * reach it from a unit test is to replace the module. `vi.hoisted` keeps the
 * spies reachable from the hoisted factory.
 */
const streaming = vi.hoisted(() => ({
  executeChunked: vi.fn(),
  createChunkGenerator: vi.fn(),
}));

vi.mock('../../core/engine/ChunkedBulkExecutor.js', () => ({
  ChunkedBulkExecutor: vi.fn().mockImplementation(function (config: unknown) {
    return {
      config,
      executeChunked: streaming.executeChunked,
      createChunkGenerator: streaming.createChunkGenerator,
    };
  }),
}));

import { ChunkedBulkExecutor } from '../../core/engine/ChunkedBulkExecutor.js';
import { mayHaveBeenWrittenWords } from '../../core/engine/brokenCall.js';
import { PauseGate } from './PauseGate.js';
import { limitSplitting } from '../../core/common/governorLimit.js';
import { WriteCancelledError } from './WriteCancelledError.js';

/** Records above this count take the streaming path (STREAMING_THRESHOLD). */
const STREAMING_THRESHOLD = 10_000;

/** Minimal jsforce per-record DML result, as the SObject methods return it. */
type JsforceResult = { success: boolean; id?: string; errors?: Array<{ message: string }> };

/** Spies standing in for the jsforce `sobject(name)` DML surface. */
interface SObjectSpies {
  create: ReturnType<typeof vi.fn>;
  upsert: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
}

interface Harness {
  writer: BulkDataWriter;
  deps: BulkDataWriterDeps;
  sobject: SObjectSpies;
  sobjectFor: ReturnType<typeof vi.fn>;
  describe: ReturnType<typeof vi.fn>;
  shouldUseBulkApi: ReturnType<typeof vi.fn>;
  executeBulk: ReturnType<typeof vi.fn>;
  abort: AbortController;
}

/**
 * Build a writer whose every collaborator is a spy. Retries are configured to
 * zero so the REST failure path resolves without burning real backoff delays.
 */
function createHarness(overrides?: {
  useBulkApi?: boolean;
  describeFields?: Array<{ name: string; type: string; length: number; createable: boolean }>;
}): Harness {
  const sobject: SObjectSpies = {
    create: vi.fn().mockResolvedValue([]),
    upsert: vi.fn().mockResolvedValue([]),
    update: vi.fn().mockResolvedValue([]),
    destroy: vi.fn().mockResolvedValue([]),
  };
  const sobjectFor = vi.fn().mockReturnValue(sobject);
  const describe = vi.fn().mockResolvedValue({
    fields: overrides?.describeFields ?? [
      { name: 'Name', type: 'string', length: 255, createable: true },
    ],
  });
  const shouldUseBulkApi = vi.fn().mockReturnValue(overrides?.useBulkApi ?? false);
  const executeBulk = vi.fn();
  const abort = new AbortController();

  const deps: BulkDataWriterDeps = {
    connection: { sobject: sobjectFor, describe } as unknown as Connection,
    bulkExecutor: { shouldUseBulkApi, executeBulk } as unknown as BulkApiExecutor,
    bulkManager: {} as unknown as BulkApiManager,
    retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
    signal: abort.signal,
    onProgress: vi.fn(),
    log: vi.fn(),
  };

  return {
    writer: new BulkDataWriter(deps),
    deps,
    sobject,
    sobjectFor,
    describe,
    shouldUseBulkApi,
    executeBulk,
    abort,
  };
}

/** N distinct records, so batch slicing is observable in the spy calls. */
function makeRecords(count: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, i) => ({ Name: `Acme ${i}` }));
}

/** N successful jsforce results with predictable IDs. */
function okResults(count: number, offset = 0): JsforceResult[] {
  return Array.from({ length: count }, (_, i) => ({
    success: true,
    id: `001${String(offset + i).padStart(3, '0')}`,
  }));
}

describe('an update held to a date', () => {
  it('goes by calls that carry it where the volume would have it a job, which takes none', async () => {
    const { writer, sobject, executeBulk } = createHarness({ useBulkApi: true });
    sobject.update.mockImplementation(async (rows: Array<{ Id: string }>) =>
      rows.map(({ Id }) => ({ id: Id, success: true })),
    );
    const rows = ['001000000000001AAA', '001000000000002AAA'].map((Id) => ({ Id, Name: 'A' }));

    const outcomes = await writer.update('Account', rows, 200, {
      condition: { unmodifiedSince: Date.parse('2026-10-14T08:00:00.000Z') },
    });

    expect(outcomes.map(({ success }) => success)).toEqual([true, true]);
    expect(executeBulk).not.toHaveBeenCalled();
    const [, { headers }] = sobject.update.mock.calls[0];
    expect(headers).toHaveProperty('If-Unmodified-Since', 'Wed, 14 Oct 2026 08:00:00 GMT');
  });
});

describe('BulkDataWriter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('REST batch path', () => {
    it('slices records into batches of batchSize and flattens results in input order', async () => {
      const h = createHarness();
      h.sobject.create
        .mockResolvedValueOnce(okResults(2, 0))
        .mockResolvedValueOnce(okResults(2, 2))
        .mockResolvedValueOnce(okResults(1, 4));

      const outcomes = await h.writer.insert('Account', makeRecords(5), 2);

      expect(h.sobject.create).toHaveBeenCalledTimes(3);
      expect(h.sobject.create.mock.calls[0][0]).toHaveLength(2);
      expect(h.sobject.create.mock.calls[2][0]).toEqual([{ Name: 'Acme 4' }]);
      expect(outcomes).toHaveLength(5);
      expect(outcomes.map((o) => o.id)).toEqual(['001000', '001001', '001002', '001003', '001004']);
      expect(outcomes.every((o) => o.success)).toBe(true);
    });

    it('carries the first Salesforce error onto the matching outcome', async () => {
      const h = createHarness();
      h.sobject.create.mockResolvedValue([
        { success: true, id: '001000' },
        {
          success: false,
          errors: [{ message: 'REQUIRED_FIELD_MISSING: Name' }, { message: 'second' }],
        },
      ]);

      const outcomes = await h.writer.insert('Account', makeRecords(2), 200);

      expect(outcomes[0]).toEqual({ id: '001000', success: true, errors: [] });
      expect(outcomes[1]).toEqual({
        id: undefined,
        success: false,
        errors: ['REQUIRED_FIELD_MISSING: Name'],
      });
    });

    it('reports a REST refusal with its status code and the record the target already holds', async () => {
      const h = createHarness();
      h.deps.keyPrefixOf = () => '001';
      h.sobject.create.mockResolvedValue([
        {
          success: false,
          errors: [
            {
              statusCode: 'DUPLICATE_VALUE',
              message:
                'duplicate value found: Code__c duplicates value on record with id: 001Fk00000AbCdE',
              fields: [],
            },
          ],
        },
      ]);

      const outcomes = await h.writer.insert('Account', makeRecords(1), 200);

      expect(outcomes[0]).toEqual({
        id: undefined,
        success: false,
        errors: [
          'DUPLICATE_VALUE: duplicate value found: Code__c duplicates value on record with id: 001Fk00000AbCdE',
        ],
        existingId: '001Fk00000AbCdEIAV',
      });
    });

    it('carries every error of a refusal with the fields it named, when one named a field', async () => {
      // Kept as the first error's text alone, a refusal said where it was
      // refused only in words: no writer could send the record again without
      // the field a restricted picklist had refused the value of.
      const h = createHarness();
      h.sobject.create.mockResolvedValue([
        {
          success: false,
          errors: [
            {
              statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
              message: 'Tier: bad value for restricted picklist field: Gold',
              fields: ['Tier__c'],
            },
            {
              statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
              message: 'Phone must be written +33…',
              fields: ['Phone'],
            },
          ],
        },
      ]);

      const [outcome] = await h.writer.insert('Account', makeRecords(1), 200);

      expect(outcome).toEqual({
        id: undefined,
        success: false,
        errors: [
          'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: Tier: bad value for restricted picklist field: Gold [Tier__c]',
        ],
        errorDetails: [
          {
            statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
            message: 'Tier: bad value for restricted picklist field: Gold',
            fields: ['Tier__c'],
          },
          {
            statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            message: 'Phone must be written +33…',
            fields: ['Phone'],
          },
        ],
      });
    });

    it('sends again on its own a row a blocking duplicate rule refused, for the insert that links it alone', async () => {
      // Of a call of several records, the org says the rule refused the row
      // and nothing else: the record it matched comes with a record created on
      // its own.
      const held = '001Fk00000AbCdEIAV';
      const org = duplicateRuleOrg({ blocks: true, twinOf: held });
      const h = createHarness();
      h.deps.connection = org.connection as unknown as Connection;
      h.deps.keyPrefixOf = () => '001';
      const rows = [{ Name: 'Acme' }, { Name: 'Twin' }];

      const [, unlinked] = await h.writer.insert('Account', rows, 200);
      const answers: Array<[number, OperationOutcome]> = [];
      const [, linked] = await h.writer.insert('Account', rows, 200, {
        sending: () => undefined,
        answered: () => undefined,
        ruledAlone: (at, answer) => {
          answers.push([at, answer]);
          return answer;
        },
      });

      expect(unlinked.existingId).toBeUndefined();
      expect(linked.existingId).toBe(held);
      expect(linked.duplicateMatch).toEqual({ fields: ['Name'], rules: [MATCHING_RULE] });
      expect(new Set(answers.map(([at]) => at))).toEqual(new Set([1]));
      expect(org.rest.map((call) => [call.rows.length, call.alone === true])).toEqual([
        [2, false],
        [2, false],
        [1, true],
      ]);
    });

    it('says how far it is as each row a duplicate rule refused goes again', async () => {
      // Up to 200 requests, one after the other, went without a word.
      const org = duplicateRuleOrg({ blocks: true, twinOf: '001Fk00000AbCdEIAV' });
      const h = createHarness();
      h.deps.connection = org.connection as unknown as Connection;
      const rows = [{ Name: 'Twin' }, { Name: 'Acme' }, { Name: 'Twin' }, { Name: 'Twin' }];

      await h.writer.insert('Account', rows, 200, {
        sending: () => undefined,
        answered: () => undefined,
        ruledAlone: (_at, answer) => answer,
      });

      const label = 'Sending again rows a duplicate rule refused, Account';
      expect(vi.mocked(h.deps.onProgress).mock.calls).toEqual([
        [0, 3, label],
        [1, 3, label],
        [2, 3, label],
        [3, 3, label],
      ]);
    });

    it('has what the link needs of the record named read before the answer is taken', async () => {
      const held = '001Fk00000AbCdEIAV';
      const org = duplicateRuleOrg({ blocks: true, twinOf: held });
      const query = vi.fn(async (_soql: string) => ({ records: [{ Id: held, Name: 'Twin' }] }));
      const h = createHarness();
      h.deps.connection = { ...org.connection, query } as unknown as Connection;
      h.deps.keyPrefixOf = () => '001';
      const said: string[] = [];

      const [outcome] = await h.writer.insert('Account', [{ Name: 'Twin' }], 200, {
        sending: () => undefined,
        answered: () => undefined,
        readNamed: async (at, answer, ask) => {
          const [record] = await ask(`SELECT Id, Name FROM Account WHERE Id = '${held}'`);
          said.push(`${at} ${String(answer.existingId)} ${String(record['Name'])}`);
        },
        ruledAlone: (at, answer) => {
          said.push(`${at} taken`);
          return answer;
        },
      });

      expect(outcome.existingId).toBe(held);
      expect(said[0]).toBe(`0 ${held} Twin`);
      expect(new Set(said.slice(1))).toEqual(new Set(['0 taken']));
      expect(query).toHaveBeenCalledTimes(1);
    });

    it('names no record whose id belongs to another object', async () => {
      const h = createHarness();
      h.deps.keyPrefixOf = () => '001';
      h.sobject.create.mockResolvedValue([
        {
          success: false,
          errors: [
            {
              statusCode: 'DUPLICATE_VALUE',
              message:
                'duplicate value found: Code__c duplicates value on record with id: 003Fk00000MnOpQ',
            },
          ],
        },
      ]);

      const outcomes = await h.writer.insert('Account', makeRecords(1), 200);

      expect(outcomes[0].existingId).toBeUndefined();
    });

    it('names no record a trigger of the target met, when it relays what refused it', async () => {
      const h = createHarness();
      h.deps.keyPrefixOf = () => '001';
      h.sobject.create.mockResolvedValue([
        {
          success: false,
          errors: [
            {
              statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
              message:
                'Account_After: execution of AfterInsert caused by: System.DmlException: Insert ' +
                'failed. First exception on row 0; first error: DUPLICATE_VALUE, duplicate value ' +
                'found: Code__c duplicates value on record with id: 001Fk00000AbCdE: []',
            },
          ],
        },
      ]);

      const outcomes = await h.writer.insert('Account', makeRecords(1), 200);

      expect(outcomes[0].existingId).toBeUndefined();
    });

    it('keeps the status code of a refusal ahead of its message', async () => {
      // The code reads the same in every org; the message is in the org's
      // language. Kept to the message, a French org's duplicate never
      // matched `DUPLICATE_VALUE`.
      const h = createHarness();
      h.sobject.create.mockResolvedValue([
        {
          success: false,
          errors: [{ statusCode: 'DUPLICATE_VALUE', message: 'valeur en double trouvée' }],
        },
      ]);

      const outcomes = await h.writer.insert('Account', makeRecords(1), 200);

      expect(outcomes[0].errors).toEqual(['DUPLICATE_VALUE: valeur en double trouvée']);
    });

    it('falls back to "Unknown error" when a failed result carries no error array', async () => {
      const h = createHarness();
      h.sobject.create.mockResolvedValue([{ success: false }]);

      const outcomes = await h.writer.insert('Account', makeRecords(1), 200);

      expect(outcomes[0].errors).toEqual(['Unknown error']);
    });

    it('accepts the single-object result jsforce returns for a one-record batch', async () => {
      const h = createHarness();
      h.sobject.create.mockResolvedValue({ success: true, id: '001SINGLE' });

      const outcomes = await h.writer.insert('Account', makeRecords(1), 200);

      expect(outcomes).toEqual([{ id: '001SINGLE', success: true, errors: [] }]);
    });

    it('marks every record of an exhausted batch as failed with the last error', async () => {
      const h = createHarness();
      h.sobject.create.mockRejectedValue(new Error('UNABLE_TO_LOCK_ROW'));

      const outcomes = await h.writer.insert('Account', makeRecords(3), 3);

      expect(outcomes).toHaveLength(3);
      expect(outcomes.every((o) => !o.success)).toBe(true);
      expect(outcomes.every((o) => o.errors[0] === 'UNABLE_TO_LOCK_ROW')).toBe(true);
    });

    it('stops between two batches on a cancel, and says what the batches before it wrote', async () => {
      // A large object used to be written to its last batch after the run
      // was cancelled.
      const h = createHarness();
      h.sobject.create.mockImplementation(async (batch: unknown[]) => {
        h.abort.abort();
        return okResults(batch.length);
      });

      const writing = h.writer.insert('Account', makeRecords(5), 2);

      await expect(writing).rejects.toBeInstanceOf(WriteCancelledError);
      const stopped = (await writing.catch((err: unknown) => err)) as WriteCancelledError;
      expect(h.sobject.create).toHaveBeenCalledTimes(1);
      expect(stopped.objectApiName).toBe('Account');
      expect(stopped.written.map((o) => o.id)).toEqual(['001000', '001001']);
    });

    it('does not send again a batch the target failed on once the run is cancelled', async () => {
      // The batch went out once more after its backoff, the cancel come
      // during the wait: a write after the run had been stopped.
      const h = createHarness();
      const writer = new BulkDataWriter({
        ...h.deps,
        retryConfig: { maxRetries: 2, initialDelay: 20, jitter: false },
      });
      h.sobject.create.mockImplementation(async () => {
        setTimeout(() => h.abort.abort(), 5);
        throw Object.assign(new Error('UNABLE_TO_LOCK_ROW'), { errorCode: 'UNABLE_TO_LOCK_ROW' });
      });

      const writing = writer.insert('Account', makeRecords(3), 3);

      await expect(writing).rejects.toBeInstanceOf(WriteCancelledError);
      await expect(writing).rejects.toMatchObject({ objectApiName: 'Account', written: [] });
      expect(h.sobject.create).toHaveBeenCalledTimes(1);
    });

    it('sends no batch of a write the cancel came before, and says it wrote nothing', async () => {
      // A caller looks at the cancel before it writes, then waits on the
      // target; a cancel that came meanwhile still sent the first batch.
      const h = createHarness();
      h.abort.abort();
      h.sobject.create.mockResolvedValue(okResults(1));

      const writing = h.writer.insert('Account', makeRecords(1), 200);

      await expect(writing).rejects.toBeInstanceOf(WriteCancelledError);
      await expect(writing).rejects.toMatchObject({ objectApiName: 'Account', written: [] });
      expect(h.sobject.create).not.toHaveBeenCalled();
    });

    it('sends no update, upsert or delete the cancel came before either', async () => {
      const h = createHarness();
      h.abort.abort();

      const stopped = await Promise.all([
        h.writer.update('Account', [{ Id: '001000', Name: 'Renamed' }], 200).catch((e) => e),
        h.writer.upsert('Account', 'External_Id__c', makeRecords(2), 200).catch((e) => e),
        h.writer.delete('Account', ['001000'], 200).catch((e) => e),
      ]);

      expect(stopped.every((err) => err instanceof WriteCancelledError)).toBe(true);
      expect(h.sobject.update).not.toHaveBeenCalled();
      expect(h.sobject.upsert).not.toHaveBeenCalled();
      expect(h.sobject.destroy).not.toHaveBeenCalled();
    });

    it('writes every batch of a write given no cancel, as a real-time batch has to be', async () => {
      const h = createHarness();
      const writer = new BulkDataWriter({ ...h.deps, signal: undefined });
      h.sobject.create.mockImplementation(async (batch: unknown[]) => okResults(batch.length));

      const outcomes = await writer.insert('Account', makeRecords(5), 2);

      expect(h.sobject.create).toHaveBeenCalledTimes(3);
      expect(outcomes).toHaveLength(5);
    });

    it('stops a delete between two batches as well', async () => {
      const h = createHarness();
      h.sobject.destroy.mockImplementation(async (ids: string[]) => {
        h.abort.abort();
        return ids.map((id) => ({ success: true, id }));
      });

      const deleting = h.writer.delete('Account', ['001A', '001B', '001C'], 2);

      const stopped = (await deleting.catch((err: unknown) => err)) as WriteCancelledError;
      expect(stopped).toBeInstanceOf(WriteCancelledError);
      expect(stopped.written.map((o) => o.id)).toEqual(['001A', '001B']);
      expect(h.sobject.destroy).toHaveBeenCalledTimes(1);
    });

    it('holds the write between two batches while the run is paused, and goes on when resumed', async () => {
      const h = createHarness();
      const gate = new PauseGate();
      const writer = new BulkDataWriter({ ...h.deps, pauseGate: gate });
      h.sobject.create.mockImplementation(async (batch: unknown[]) => {
        // The pause comes while the first batch is on its way.
        gate.pause();
        return okResults(batch.length);
      });

      const writing = writer.insert('Account', makeRecords(4), 2);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(h.sobject.create).toHaveBeenCalledTimes(1);

      gate.resume();
      const outcomes = await writing;
      expect(h.sobject.create).toHaveBeenCalledTimes(2);
      expect(outcomes).toHaveLength(4);
    });

    it('stops a paused write when the run is cancelled, with what it wrote before the pause', async () => {
      const h = createHarness();
      const gate = new PauseGate();
      const writer = new BulkDataWriter({ ...h.deps, pauseGate: gate });
      h.sobject.create.mockImplementation(async (batch: unknown[]) => {
        gate.pause();
        return okResults(batch.length);
      });

      const writing = writer.insert('Account', makeRecords(4), 2);
      await new Promise((resolve) => setTimeout(resolve, 10));
      h.abort.abort();

      const stopped = (await writing.catch((err: unknown) => err)) as WriteCancelledError;
      expect(stopped).toBeInstanceOf(WriteCancelledError);
      expect(stopped.written).toHaveLength(2);
      expect(h.sobject.create).toHaveBeenCalledTimes(1);
    });

    it('routes update through sobject.update and delete through sobject.destroy', async () => {
      const h = createHarness();
      h.sobject.update.mockResolvedValue(okResults(1));
      h.sobject.destroy.mockResolvedValue(okResults(1));

      await h.writer.update('Account', [{ Id: '001000', Name: 'Renamed' }], 200);
      await h.writer.delete('Account', ['001000'], 200);

      expect(h.sobject.update).toHaveBeenCalledWith(
        [{ Id: '001000', Name: 'Renamed' }],
        expect.anything(),
      );
      expect(h.sobject.destroy).toHaveBeenCalledWith(['001000']);
    });

    it('tells Salesforce an updated row is meant to look like the ones already there', async () => {
      // A duplicate rule can block an edit as it blocks a create, and an
      // update carries the rows the source holds into an org that holds their
      // likes. Inserts and upserts said so; an update went without the header
      // and the rule refused the row.
      const h = createHarness();
      h.sobject.update.mockResolvedValue(okResults(1));

      await h.writer.update('Account', [{ Id: '001000', Name: 'Renamed' }], 200);

      const updateOptions = h.sobject.update.mock.calls[0][1] as
        | { headers?: Record<string, string> }
        | undefined;
      expect(updateOptions?.headers?.['Sforce-Duplicate-Rule-Header']).toBe('allowSave=true');
    });
  });

  describe('upsert', () => {
    it('writes without describing the target: field types are checked before the run starts', async () => {
      // The check that lived here typed every source field as 'string' and only
      // logged, so it could neither see a real mismatch nor stop one. The sync
      // handler now compares both orgs' describes before anything is written.
      const h = createHarness();
      h.sobject.upsert.mockResolvedValue(okResults(1));

      const outcomes = await h.writer.upsert('Account', 'External_Id__c', makeRecords(1), 200);

      expect(h.describe).not.toHaveBeenCalled();
      expect(h.sobject.upsert).toHaveBeenCalledWith(
        [{ Name: 'Acme 0' }],
        'External_Id__c',
        expect.anything(),
      );
      expect(outcomes[0].success).toBe(true);
    });

    it('tells Salesforce the rows are meant to look like the ones already there', async () => {
      // A sync copies rows from an org into one that resembles it, which is
      // what a duplicate rule exists to stop. Forge learnt this on a live pair
      // of sandboxes; without it fourteen of sixteen accounts were refused on
      // the first real run of Sync.
      const h = createHarness();
      h.sobject.upsert.mockResolvedValue(okResults(1));
      h.sobject.create.mockResolvedValue(okResults(1));

      await h.writer.upsert('Account', 'External_Id__c', makeRecords(1), 200);
      await h.writer.insert('Account', makeRecords(1), 200);

      const upsertOptions = h.sobject.upsert.mock.calls[0][2] as {
        headers: Record<string, string>;
      };
      const insertOptions = h.sobject.create.mock.calls[0][1] as {
        headers: Record<string, string>;
      };
      expect(upsertOptions.headers['Sforce-Duplicate-Rule-Header']).toBe('allowSave=true');
      expect(insertOptions.headers['Sforce-Duplicate-Rule-Header']).toBe('allowSave=true');
    });

    it('keeps the target from applying its assignment rules to what it creates, upserts or updates', async () => {
      // REST applies the target's active assignment rules to a write that does
      // not say otherwise: the cases and leads a sync, a seed clone, a CSV
      // import or a Frozen load wrote went to whoever the rules routed them
      // to, over the owner the row carried, and the new owner could be mailed.
      const h = createHarness();
      h.sobject.upsert.mockResolvedValue(okResults(1));
      h.sobject.create.mockResolvedValue(okResults(1));
      h.sobject.update.mockResolvedValue(okResults(1));

      await h.writer.upsert('Case', 'External_Id__c', makeRecords(1), 200);
      await h.writer.insert('Case', makeRecords(1), 200);
      await h.writer.update('Case', [{ Id: '500000', Subject: 'Renamed' }], 200);

      const sent = [
        h.sobject.upsert.mock.calls[0][2],
        h.sobject.create.mock.calls[0][1],
        h.sobject.update.mock.calls[0][1],
      ] as Array<{ headers: Record<string, string> }>;
      expect(sent.map((options) => options.headers['Sforce-Auto-Assign'])).toEqual([
        'FALSE',
        'FALSE',
        'FALSE',
      ]);
    });

    it('keeps what the org did with each record, created or updated', async () => {
      // The answer says it for every record, and was dropped: the audit trail
      // could only count the records of an upsert as "upserted".
      const h = createHarness();
      h.sobject.upsert.mockResolvedValue([
        { success: true, id: '001000000000001', created: true },
        { success: true, id: '001000000000002', created: false },
      ]);

      const outcomes = await h.writer.upsert('Account', 'External_Id__c', makeRecords(2), 200);

      expect(outcomes.map((o) => o.created)).toEqual([true, false]);
    });

    it('keeps it from the Bulk API answer too', async () => {
      const h = createHarness({ useBulkApi: true });
      h.executeBulk.mockResolvedValue({
        successCount: 2,
        failureCount: 0,
        successIds: ['001000000000001', '001000000000002'],
        failures: [],
        outcomes: [
          { recordIndex: 0, id: '001000000000001', success: true, created: false },
          { recordIndex: 1, id: '001000000000002', success: true, created: true },
        ],
      });

      const outcomes = await h.writer.upsert('Account', 'External_Id__c', makeRecords(2), 200);

      expect(outcomes.map((o) => o.created)).toEqual([false, true]);
    });

    it('sends a record whose key is the number 0 with the others of its call', async () => {
      // Through the client the orgs are written with, which takes a key that
      // is falsy for none and refuses the whole call: every record of it was
      // lost to one.
      const { Connection: JsforceConnection } = await import('jsforce');
      const org = new JsforceConnection({
        instanceUrl: 'https://example.my.salesforce.com',
        accessToken: 'none',
        version: '62.0',
      });
      const bodies: Array<{ records: Record<string, unknown>[] }> = [];
      org.request = (async (request: { body: string }) => {
        const body = JSON.parse(request.body) as { records: Record<string, unknown>[] };
        bodies.push(body);
        return okResults(body.records.length);
      }) as unknown as typeof org.request;
      const h = createHarness();
      const writer = new BulkDataWriter({ ...h.deps, connection: org as unknown as Connection });
      const rows = [
        { Number__c: 0, Name: 'Zero' },
        { Number__c: 7, Name: 'Seven' },
      ];

      const outcomes = await writer.upsert('Account', 'Number__c', rows, 200);

      expect(outcomes.map((o) => o.success)).toEqual([true, true]);
      // As the number it is, the record it was read in untouched.
      expect(bodies[0].records.map((record) => record.Number__c)).toEqual([0, 7]);
      expect(rows[0].Number__c).toBe(0);
    });
  });

  describe('each call, as it goes and as it answers', () => {
    it('tells the run of every REST batch before it goes, and of what it wrote once it answers', async () => {
      const h = createHarness();
      const told: string[] = [];
      const writer = new BulkDataWriter({
        ...h.deps,
        calls: {
          sending: (object, operation, rows) => {
            told.push(`sending ${operation} ${object} ${rows}`);
          },
          answered: (object, operation, outcomes) =>
            told.push(`answered ${operation} ${object} ${outcomes.map((o) => o.id).join(',')}`),
        },
      });
      h.sobject.create.mockImplementation(async (batch: unknown[]) => {
        told.push(`call ${batch.length}`);
        return batch.length === 2 ? okResults(2, 0) : okResults(1, 2);
      });

      await writer.insert('Account', makeRecords(3), 2);

      expect(told).toEqual([
        'sending insert Account 2',
        'call 2',
        'answered insert Account 001000,001001',
        'sending insert Account 1',
        'call 1',
        'answered insert Account 001002',
      ]);
    });

    it('hands the run the rows of a REST call as it sends them, and none of a job or a delete', async () => {
      const handed: Array<[string, number | undefined]> = [];
      const calls: WriterCalls = {
        sending: (_object, operation, _rows, _ids, _again, sent) => {
          handed.push([operation, sent?.length]);
        },
        answered: () => undefined,
      };
      const rest = createHarness();
      rest.sobject.create.mockResolvedValue(okResults(2, 0));
      await new BulkDataWriter({ ...rest.deps, calls }).insert('Account', makeRecords(2), 200);
      const bulk = createHarness({ useBulkApi: true });
      bulk.executeBulk.mockResolvedValue({
        outcomes: [{ recordIndex: 0, id: '001BULK', success: true }],
      });
      await new BulkDataWriter({ ...bulk.deps, calls }).insert('Account', makeRecords(1), 200);

      expect(handed).toEqual([
        ['insert', 2],
        ['insert', undefined],
      ]);
    });

    it('hands them again with the line of a call that goes again, whose records are known by it alone', async () => {
      const handed: Array<[SentAgainOfItself | undefined, number | undefined]> = [];
      const calls: WriterCalls = {
        sending: (_object, _operation, _rows, _ids, again, sent) => {
          handed.push([again, sent?.length]);
        },
        answered: () => undefined,
      };
      const { sobject, deps } = createHarness();
      sobject.create.mockImplementation(async () => {
        await tellOneMoreSend();
        return okResults(2, 0);
      });

      await new BulkDataWriter({ ...deps, calls }).insert('Account', makeRecords(2), 200);

      expect(handed).toEqual([
        [undefined, 2],
        [{ answerLost: false }, 2],
      ]);
    });

    it('has a run keep those rows as prints with the line of their call', () => {
      const handed: unknown[] = [];
      const calls = syncWriterCalls({
        note: () => undefined,
        sending: (_object: string, _rows: number, call: unknown) => void handed.push(call),
      } as never);

      void calls.sending('Account', 'insert', 1, undefined, undefined, [{ Name: 'One' }]);
      void calls.sending('Account', 'upsert', 1, undefined, undefined, [{ Name: 'One' }]);
      void calls.sending('Account', 'insert', 300);

      expect(handed).toEqual([
        { sent: [{ Name: 'One' }] },
        { upsert: true, sent: [{ Name: 'One' }] },
        {},
      ]);
    });

    it('tells the run of a Bulk API job before it opens, and of its rows once it ends', async () => {
      const h = createHarness({ useBulkApi: true });
      const told: string[] = [];
      const writer = new BulkDataWriter({
        ...h.deps,
        calls: {
          sending: (object, operation, rows) => {
            told.push(`sending ${operation} ${object} ${rows}`);
          },
          answered: (_object, _operation, outcomes) =>
            told.push(`answered ${outcomes.filter((o) => o.success).length}`),
        },
      });
      h.executeBulk.mockImplementation(async () => {
        told.push('job');
        return {
          outcomes: [
            { recordIndex: 0, id: '001BULK', success: true },
            { recordIndex: 1, success: false, error: 'STORAGE_LIMIT_EXCEEDED' },
          ],
        };
      });

      await writer.upsert('Account', 'External_Id__c', makeRecords(2), 200);

      expect(told).toEqual(['sending upsert Account 2', 'job', 'answered 1']);
    });

    it('tells the run the id of the job the org opened, with its rows, before the job answers', async () => {
      const h = createHarness({ useBulkApi: true });
      const told: string[] = [];
      const writer = new BulkDataWriter({
        ...h.deps,
        calls: {
          sending: (object, operation, rows) => {
            told.push(`sending ${operation} ${object} ${rows}`);
          },
          opened: (object, operation, rows, jobId) => {
            told.push(`opened ${operation} ${object} ${rows} ${jobId}`);
          },
          answered: () => told.push('answered'),
        },
      });
      h.executeBulk.mockImplementation(async (deps: { onOpened?: (jobId: string) => void }) => {
        deps.onOpened?.('750000000000003AAA');
        told.push('job');
        return { outcomes: [{ recordIndex: 0, id: '001BULK', success: true }] };
      });

      await writer.insert('Account', makeRecords(1), 200);

      expect(told).toEqual([
        'sending insert Account 1',
        'opened insert Account 1 750000000000003AAA',
        'job',
        'answered',
      ]);
    });

    it('asks before each REST batch that writes records, with its rows and key, and sends none it is told not to', async () => {
      const h = createHarness();
      const told: string[] = [];
      let asked = 0;
      const writer = new BulkDataWriter({
        ...h.deps,
        calls: {
          before: async (object, operation, rows, key) => {
            told.push(`before ${operation} ${object} ${rows.length} ${key ?? '-'}`);
            return asked++ === 0 ? 'could not be kept' : undefined;
          },
          sending: (object, operation, rows) => {
            told.push(`sending ${operation} ${object} ${rows}`);
          },
          answered: (_object, _operation, outcomes) => told.push(`answered ${outcomes.length}`),
        },
      });
      h.sobject.upsert.mockImplementation(async (batch: unknown[]) => {
        told.push(`call ${batch.length}`);
        return okResults(batch.length);
      });

      const outcomes = await writer.upsert('Account', 'Ext__c', makeRecords(3), 2);

      // The first batch is not sent, its rows refused in the hook's words;
      // the second goes as it comes.
      expect(told).toEqual([
        'before upsert Account 2 Ext__c',
        'before upsert Account 1 Ext__c',
        'sending upsert Account 1',
        'call 1',
        'answered 1',
      ]);
      expect(outcomes.slice(0, 2)).toEqual([
        { success: false, errors: ['could not be kept'] },
        { success: false, errors: ['could not be kept'] },
      ]);
      expect(outcomes[2]).toMatchObject({ success: true });
    });

    it('asks before a Bulk API job opens, and opens none it is told not to', async () => {
      const h = createHarness({ useBulkApi: true });
      const writer = new BulkDataWriter({
        ...h.deps,
        calls: {
          before: async () => 'could not be kept',
          sending: vi.fn(),
          answered: vi.fn(),
        },
      });

      const outcomes = await writer.update('Account', makeRecords(2), 200);

      expect(h.executeBulk).not.toHaveBeenCalled();
      expect(outcomes).toEqual([
        { success: false, errors: ['could not be kept'] },
        { success: false, errors: ['could not be kept'] },
      ]);
    });

    it('asks nothing before a delete, which writes no value', async () => {
      const h = createHarness();
      const before = vi.fn(async () => 'never asked');
      const writer = new BulkDataWriter({
        ...h.deps,
        calls: { before, sending: vi.fn(), answered: vi.fn() },
      });
      h.sobject.destroy.mockResolvedValue(okResults(1));

      await writer.delete('Account', ['001000000000001AAA'], 200);

      expect(before).not.toHaveBeenCalled();
      expect(h.sobject.destroy).toHaveBeenCalledTimes(1);
    });
  });

  describe('Bulk API path', () => {
    it('uses executeBulk and skips REST entirely above the bulk threshold', async () => {
      const h = createHarness({ useBulkApi: true });
      h.executeBulk.mockResolvedValue({
        outcomes: [
          { recordIndex: 0, id: '001BULK', success: true },
          { recordIndex: 1, success: false, error: 'STORAGE_LIMIT_EXCEEDED' },
        ],
      });

      const outcomes = await h.writer.insert('Account', makeRecords(2), 200);

      expect(h.executeBulk).toHaveBeenCalledTimes(1);
      expect(h.sobject.create).not.toHaveBeenCalled();
      expect(outcomes).toEqual([
        { id: '001BULK', success: true, errors: [] },
        { id: undefined, success: false, errors: ['STORAGE_LIMIT_EXCEEDED'] },
      ]);
    });

    it('forwards the external ID field and labels bulk progress with the operation', async () => {
      const h = createHarness({ useBulkApi: true });
      h.executeBulk.mockImplementation(
        async (
          bulkDeps: { onProgress: (processed: number, total: number) => void },
          ..._rest: unknown[]
        ) => {
          bulkDeps.onProgress(1, 2);
          return { outcomes: [] };
        },
      );

      await h.writer.upsert('Account', 'External_Id__c', makeRecords(2), 200);

      expect(h.executeBulk.mock.calls[0][4]).toBe('External_Id__c');
      expect(h.deps.onProgress).toHaveBeenCalledWith(1, 2, 'Bulk upsert Account');
    });

    it('sends what a run writes over out of the feeds in calls rather than as a job, up to what a job costs', async () => {
      const h = createHarness({ useBulkApi: true });
      const takes = vi.fn(async (name: string) => name === 'Contact');
      const answer = async (_name: string, ...rest: unknown[]) =>
        (rest.at(-1) as unknown[]).map(() => ({ id: '003A', success: true, errors: [] }));
      const outOfFeed = { takes, update: vi.fn(answer), upsert: vi.fn(answer) };
      const writer = new BulkDataWriter({ ...h.deps, outOfFeed });
      h.executeBulk.mockResolvedValue({ outcomes: [] });

      const rows = (count: number) => makeRecords(count).map((row) => ({ ...row, Id: '003A' }));
      expect(await writer.update('Contact', rows(2_000), 200)).toHaveLength(2_000);
      expect(outOfFeed.update).toHaveBeenCalledTimes(10);
      expect(await writer.upsert('Contact', 'Key__c', rows(201), 200)).toHaveLength(201);
      expect(outOfFeed.upsert).toHaveBeenCalledTimes(2);
      expect(h.executeBulk).not.toHaveBeenCalled();

      // More rows, an object the org does not follow, and a create go as a job.
      await writer.update('Contact', rows(2_001), 200);
      await writer.update('Lead', rows(201), 200);
      await writer.insert('Contact', makeRecords(201), 200);
      expect(h.executeBulk).toHaveBeenCalledTimes(3);
      expect(outOfFeed.update).toHaveBeenCalledTimes(10);
    });

    it('opens no Bulk API job while the run is paused, and opens it once resumed', async () => {
      const h = createHarness({ useBulkApi: true });
      const gate = new PauseGate();
      gate.pause();
      const writer = new BulkDataWriter({ ...h.deps, pauseGate: gate });
      h.executeBulk.mockResolvedValue({
        outcomes: [{ recordIndex: 0, id: '001B', success: true }],
      });

      const writing = writer.insert('Account', makeRecords(1), 200);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(h.executeBulk).not.toHaveBeenCalled();

      gate.resume();
      await writing;
      expect(h.executeBulk).toHaveBeenCalledTimes(1);
    });

    it('names the record the target already holds from the sf__Error of a bulk refusal', async () => {
      const h = createHarness({ useBulkApi: true });
      h.deps.keyPrefixOf = () => '001';
      h.executeBulk.mockResolvedValue({
        outcomes: [
          {
            recordIndex: 0,
            success: false,
            error:
              'DUPLICATE_VALUE:duplicate value found: Code__c duplicates value on record with id: 001Fk00000AbCdE:--',
          },
          {
            recordIndex: 1,
            success: false,
            error:
              'DUPLICATE_VALUE:duplicate value found: <unknown> duplicates value on record with id: <unknown>:--',
          },
        ],
      });

      const outcomes = await h.writer.insert('Account', makeRecords(2), 200);

      expect(outcomes[0].existingId).toBe('001Fk00000AbCdEIAV');
      expect(outcomes[1].existingId).toBeUndefined();
    });

    it('has a job’s row refused for a value the target holds taken before the job’s answer is told', async () => {
      const h = createHarness({ useBulkApi: true });
      h.deps.keyPrefixOf = () => '001';
      h.executeBulk.mockResolvedValue({
        outcomes: [
          { recordIndex: 0, success: true, id: '001Fk00000Zz1' },
          {
            recordIndex: 1,
            success: false,
            error:
              'DUPLICATE_VALUE:duplicate value found: Code__c duplicates value on record with id: 001Fk00000AbCdE:--',
          },
        ],
      });
      const told: Array<string | undefined> = [];
      const linksTaken = vi.fn(
        async (_at: readonly number[], answers: readonly OperationOutcome[]) =>
          answers.map((answer) => ({ ...answer, existingId: undefined })),
      );

      const outcomes = await h.writer.insert('Account', makeRecords(2), 200, {
        sending: () => undefined,
        answered: (_object, _operation, answers) => told.push(...answers.map((a) => a.existingId)),
        linksTaken,
      });

      expect(linksTaken.mock.calls[0][0]).toEqual([0, 1]);
      expect(linksTaken.mock.calls[0][1][1].existingId).toBe('001Fk00000AbCdEIAV');
      expect(told).toEqual([undefined, undefined]);
      expect(outcomes[1].existingId).toBeUndefined();
    });

    it.each([
      ['a REST call', false],
      ['a Bulk API job', true],
    ])(
      'links a price %s was refused for to the one the target holds, which the refusal does not name',
      async (_what, useBulkApi) => {
        const h = createHarness({ useBulkApi });
        const [BOOK, WIDGET, GADGET] = ['01s000000000001AAA', '01t000000000001', '01t000000000002'];
        const refusal = 'This price definition already exists in this price book';
        const query = vi.fn(async () => ({
          records: [{ Id: '01u000000000009AAA', Product2Id: `${GADGET}AAA` }],
        }));
        (h.deps.connection as unknown as { query: typeof query }).query = query;
        if (useBulkApi) {
          h.executeBulk.mockResolvedValue({
            outcomes: [
              { recordIndex: 0, success: true, id: '01u000000000001AAA' },
              { recordIndex: 1, success: false, error: `DUPLICATE_VALUE:${refusal}:--` },
            ],
          });
        } else {
          h.sobject.create.mockResolvedValue([
            { success: true, id: '01u000000000001AAA' },
            {
              success: false,
              errors: [{ statusCode: 'DUPLICATE_VALUE', message: refusal, fields: [] }],
            },
          ]);
        }
        const told: Array<string | undefined> = [];

        const outcomes = await h.writer.insert(
          'PricebookEntry',
          [WIDGET, GADGET].map((product) => ({ Pricebook2Id: BOOK, Product2Id: `${product}AAA` })),
          200,
          {
            sending: () => undefined,
            answered: (_object, _operation, answers) =>
              told.push(...answers.map((a) => a.existingId)),
            linksTaken: async (_at, answers) => [...answers],
          },
        );

        expect(outcomes.map((o) => [o.success, o.existingId])).toEqual([
          [true, undefined],
          [false, '01u000000000009AAA'],
        ]);
        expect(told).toEqual([undefined, '01u000000000009AAA']);
        expect(query).toHaveBeenCalledTimes(1);
      },
    );

    it('reads the fields a bulk refusal named out of its sf__Error', async () => {
      // As a real target wrote it: the fields after the message's last colon,
      // separated by spaces, before the closing dashes.
      const h = createHarness({ useBulkApi: true });
      h.executeBulk.mockResolvedValue({
        outcomes: [
          {
            recordIndex: 0,
            success: false,
            error:
              'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST:Tier: bad value for restricted picklist field: Gold:Tier__c --',
          },
          {
            recordIndex: 1,
            success: false,
            error:
              'DUPLICATE_VALUE:duplicate value found: Code__c duplicates value on record with id: <unknown>:--',
          },
        ],
      });

      const outcomes = await h.writer.insert('Account', makeRecords(2), 200);

      expect(outcomes[0].errorDetails).toEqual([
        {
          statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
          message: 'Tier: bad value for restricted picklist field: Gold',
          fields: ['Tier__c'],
        },
      ]);
      // One that names no field leaves the outcome as it was.
      expect(outcomes[1]).not.toHaveProperty('errorDetails');
    });

    it('keeps the words of a validation rule shown at the top of the page, which say which rule it was', async () => {
      const refusal = {
        statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
        message: 'This address cannot be used',
        fields: [],
      };
      const bulk = createHarness({ useBulkApi: true });
      bulk.executeBulk.mockResolvedValue({
        outcomes: [
          {
            recordIndex: 0,
            success: false,
            error: `${refusal.statusCode}:${refusal.message}:--`,
          },
        ],
      });

      const [byBulk] = await bulk.writer.insert('Account', makeRecords(1), 200);

      expect(byBulk.errorDetails).toEqual([refusal]);
    });

    it('substitutes a generic message when a bulk failure carries no error text', async () => {
      const h = createHarness({ useBulkApi: true });
      h.executeBulk.mockResolvedValue({
        outcomes: [{ recordIndex: 0, success: false }],
      });

      const outcomes = await h.writer.insert('Account', makeRecords(1), 200);

      expect(outcomes[0].errors).toEqual(['Bulk error']);
    });

    it("hands the job the run's cancel", async () => {
      const h = createHarness({ useBulkApi: true });
      h.executeBulk.mockResolvedValue({ outcomes: [] });

      await h.writer.update('Account', makeRecords(2), 200);

      expect(h.executeBulk.mock.calls[0][0]).toMatchObject({ signal: h.abort.signal });
    });

    it('throws, rather than answering nothing, when the cancel aborted the job before it was closed', async () => {
      // An empty answer read as an object that had nothing to write: a run
      // cancelled on its last object ended as a success.
      const h = createHarness({ useBulkApi: true });
      h.executeBulk.mockResolvedValue({
        totalRecords: 2,
        successCount: 0,
        failureCount: 0,
        failures: [],
        successIds: [],
        outcomes: [],
        aborted: true,
      });

      const writing = h.writer.upsert('Contact', 'External_Id__c', makeRecords(2), 200);

      await expect(writing).rejects.toBeInstanceOf(WriteCancelledError);
      await expect(writing).rejects.toMatchObject({ objectApiName: 'Contact', written: [] });
    });

    it('logs every id of a record the job wrote that no row could be matched to', async () => {
      // The rows left without a result name ten of them; the log is where the
      // rest of them can be read, as no row maps them.
      const h = createHarness({ useBulkApi: true });
      const unmatchedIds = Array.from(
        { length: 12 },
        (_, i) => `001${String(i).padStart(15, '0')}`,
      );
      h.executeBulk.mockResolvedValue({
        outcomes: [{ recordIndex: 0, success: false, error: 'No result returned by Bulk API job' }],
        unmatchedIds,
      });

      await h.writer.insert('Account', makeRecords(1), 200);

      expect(h.deps.log).toHaveBeenCalledWith(
        `[WARN] Bulk insert Account: the job wrote 12 record(s) no row was matched to: ${unmatchedIds.join(', ')}`,
      );
    });

    it('opens no job for a write the cancel came before', async () => {
      // The job was opened, then aborted before its upload: nothing written,
      // and a job created and aborted in the target for a write that never
      // started.
      const h = createHarness({ useBulkApi: true });
      h.abort.abort();

      const writing = h.writer.insert('Account', makeRecords(2), 200);

      await expect(writing).rejects.toBeInstanceOf(WriteCancelledError);
      await expect(writing).rejects.toMatchObject({ objectApiName: 'Account', written: [] });
      expect(h.executeBulk).not.toHaveBeenCalled();
      expect(h.sobject.create).not.toHaveBeenCalled();
    });
  });

  describe.each([
    {
      statusCode: 'INVALID_EMAIL_ADDRESS',
      message: 'Lee does not have an accessible email address.',
      fields: ['ToAddress'],
    },
    { statusCode: 'INVALID_OPERATION', message: 'operation is not allowed', fields: [] },
    {
      statusCode: 'INSUFFICIENT_ACCESS_OR_READONLY',
      message: 'Can only be updated in the draft state',
      fields: ['ToAddress'],
    },
  ])('the relations of emails a call refused for the address of one: $statusCode', (REFUSAL) => {
    /** A target that refuses every row of a call with `faulty` in it, as the platform does. */
    const refusing = (h: Harness, faulty: string) =>
      h.sobject.create.mockImplementation(async (batch: Array<Record<string, unknown>>) =>
        batch.some((row) => row['Name'] === faulty)
          ? batch.map(() => ({ success: false, errors: [REFUSAL] }))
          : batch.map((row) => ({ success: true, id: `0CZ ${String(row['Name'])}` })),
      );
    const relationsWriter = (h: Harness) => new BulkDataWriter({ ...h.deps, splitOnLimits: true });
    const refused = (outcomes: readonly OperationOutcome[]) =>
      outcomes.flatMap(({ success }, i) => (success ? [] : [i]));

    it('go again apart from it, which alone stays refused', async () => {
      const h = createHarness();
      refusing(h, 'Acme 5');

      const outcomes = await relationsWriter(h).insert(
        'EmailMessageRelation',
        makeRecords(200),
        200,
      );

      expect(refused(outcomes)).toEqual([5]);
      expect(outcomes[5].errors[0]).toContain(REFUSAL.statusCode);
      expect(outcomes[6].id).toBe('0CZ Acme 6');
      expect(h.sobject.create.mock.calls.length).toBeLessThanOrEqual(1 + 2 * 8);
    });

    it('go again through REST when a Bulk API job refused them', async () => {
      const h = createHarness({ useBulkApi: true });
      h.executeBulk.mockResolvedValue({
        outcomes: [
          { recordIndex: 0, id: '0CZ Acme 0', success: true },
          ...[1, 2, 3].map((recordIndex) => ({
            recordIndex,
            success: false,
            error: `${REFUSAL.statusCode}:${REFUSAL.message}:${REFUSAL.fields.join(' ')} --`,
          })),
        ],
      });
      refusing(h, 'Acme 2');

      const outcomes = await relationsWriter(h).insert('EmailMessageRelation', makeRecords(4), 200);

      expect(refused(outcomes)).toEqual([2]);
      expect(h.sobject.create.mock.calls.map(([batch]) => (batch as unknown[]).length)).toEqual([
        3, 2, 1, 1, 1,
      ]);
      expect(h.deps.log).toHaveBeenCalledWith(
        expect.stringContaining(
          '3 row(s) the Bulk API job refused for the address of one of them went again ' +
            'through REST: 2 saved',
        ),
      );
    });

    it('is nothing another object is sent again for', async () => {
      const h = createHarness();
      refusing(h, 'Acme 1');

      const outcomes = await relationsWriter(h).insert('Contact', makeRecords(3), 200);

      expect(h.sobject.create).toHaveBeenCalledTimes(1);
      expect(refused(outcomes)).toEqual([0, 1, 2]);
    });
  });

  describe('rows a duplicate rule refused in a Bulk API job', () => {
    /** As a Developer Edition's Alert rule refused a twin of an account in a job of one row. */
    const ALERT_REFUSAL = 'DUPLICATES_DETECTED:Another account already has this name.:--';

    it('sends them again through REST with the header, those alone, and keeps what the second try saved', async () => {
      const h = createHarness({ useBulkApi: true });
      h.executeBulk.mockResolvedValue({
        outcomes: [
          { recordIndex: 0, id: '001A', success: true },
          { recordIndex: 1, success: false, error: ALERT_REFUSAL },
          { recordIndex: 2, success: false, error: 'REQUIRED_FIELD_MISSING:Name:--' },
          { recordIndex: 3, success: false, error: ALERT_REFUSAL },
        ],
      });
      h.sobject.create.mockResolvedValueOnce([
        { success: true, id: '001B' },
        { success: true, id: '001D' },
      ]);
      const answered: Array<[readonly unknown[], readonly number[] | undefined]> = [];
      const calls = {
        sending: vi.fn(),
        answered: (_o: string, _op: string, outcomes: readonly unknown[], at?: readonly number[]) =>
          answered.push([outcomes, at]),
      };

      const outcomes = await h.writer.insert('Account', makeRecords(4), 50, calls);

      expect(h.sobject.create).toHaveBeenCalledTimes(1);
      expect(h.sobject.create.mock.calls[0][0]).toEqual([{ Name: 'Acme 1' }, { Name: 'Acme 3' }]);
      expect(h.sobject.create.mock.calls[0][1]).toEqual({
        headers: expect.objectContaining({ 'Sforce-Duplicate-Rule-Header': 'allowSave=true' }),
      });
      expect(outcomes.map((o) => [o.success, o.id])).toEqual([
        [true, '001A'],
        [true, '001B'],
        [false, undefined],
        [true, '001D'],
      ]);
      expect(outcomes[2].errors).toEqual(['REQUIRED_FIELD_MISSING:Name:--']);
      // The job's answer, then the second try's, each row at its place.
      expect(answered).toHaveLength(2);
      expect(answered[1][1]).toEqual([1, 3]);
      expect(h.deps.log).toHaveBeenCalledWith(
        expect.stringContaining(
          '2 row(s) a duplicate rule refused in the Bulk API job, which cannot carry the header',
        ),
      );
      expect(h.deps.log).toHaveBeenCalledWith(expect.stringContaining('2 saved'));
    });

    it('leaves a row a Block rule refuses again refused, in the words of the REST answer', async () => {
      const h = createHarness({ useBulkApi: true });
      h.executeBulk.mockResolvedValue({
        outcomes: [
          {
            recordIndex: 0,
            success: false,
            error: 'DUPLICATES_DETECTED:Another lead already has this email.:--',
          },
        ],
      });
      h.sobject.create.mockResolvedValueOnce([
        {
          success: false,
          errors: [
            {
              statusCode: 'DUPLICATES_DETECTED',
              message: 'Another lead already has this email.',
              fields: [],
            },
          ],
        },
      ]);

      const outcomes = await h.writer.insert('Lead', makeRecords(1), 200);

      expect(h.sobject.create).toHaveBeenCalledTimes(1);
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0].success).toBe(false);
      expect(outcomes[0].errors[0]).toContain('DUPLICATES_DETECTED');
      expect(h.deps.log).toHaveBeenCalledWith(expect.stringContaining('0 saved'));
    });

    it('sends them again in calls of two hundred at most, for an upsert by its key and an update too', async () => {
      const h = createHarness({ useBulkApi: true });
      const refused = (count: number) => ({
        outcomes: Array.from({ length: count }, (_, i) => ({
          recordIndex: i,
          success: false,
          error: ALERT_REFUSAL,
        })),
      });
      h.executeBulk.mockResolvedValueOnce(refused(450)).mockResolvedValueOnce(refused(3));
      h.sobject.upsert.mockImplementation(async (batch: unknown[]) =>
        batch.map(() => ({ success: true, id: '001U', created: true })),
      );
      h.sobject.update.mockImplementation(async (batch: unknown[]) =>
        batch.map(() => ({ success: true, id: '001V' })),
      );

      const upserted = await h.writer.upsert('Account', 'Code__c', makeRecords(450), 500);
      const updated = await h.writer.update('Account', makeRecords(3), 200);

      expect(h.sobject.upsert.mock.calls.map((call) => (call[0] as unknown[]).length)).toEqual([
        200, 200, 50,
      ]);
      expect(h.sobject.upsert.mock.calls[0][1]).toBe('Code__c');
      expect(upserted.every((o) => o.success && o.created === true)).toBe(true);
      expect(h.sobject.update).toHaveBeenCalledTimes(1);
      expect(updated.every((o) => o.success)).toBe(true);
    });

    it('sends nothing again of a job no duplicate rule refused, nor of a delete', async () => {
      const h = createHarness({ useBulkApi: true });
      h.executeBulk.mockResolvedValue({
        outcomes: [{ recordIndex: 0, success: false, error: ALERT_REFUSAL }],
      });

      await h.writer.delete('Account', ['001X'], 200);
      h.executeBulk.mockResolvedValue({
        outcomes: [{ recordIndex: 0, success: false, error: 'STORAGE_LIMIT_EXCEEDED:full:--' }],
      });
      await h.writer.insert('Account', makeRecords(1), 200);

      expect(h.sobject.destroy).not.toHaveBeenCalled();
      expect(h.sobject.create).not.toHaveBeenCalled();
    });

    it('sends nothing again once the run is cancelled, the rows keeping the job answer', async () => {
      const h = createHarness({ useBulkApi: true });
      h.executeBulk.mockImplementation(async () => {
        h.abort.abort();
        return { outcomes: [{ recordIndex: 0, success: false, error: ALERT_REFUSAL }] };
      });

      const outcomes = await h.writer.insert('Account', makeRecords(1), 200);

      expect(h.sobject.create).not.toHaveBeenCalled();
      expect(outcomes[0]).toMatchObject({ success: false, errors: [ALERT_REFUSAL] });
    });

    it('sends again the rows a streamed job refused for a duplicate rule', async () => {
      const h = createHarness();
      const count = STREAMING_THRESHOLD + 1;
      streaming.executeChunked.mockResolvedValue({
        outcomes: Array.from({ length: count }, (_, i) =>
          i === 5
            ? { recordIndex: i, success: false, error: ALERT_REFUSAL }
            : { recordIndex: i, success: true, id: `001S${i}` },
        ),
      });
      h.sobject.create.mockResolvedValueOnce([{ success: true, id: '001AGAIN' }]);

      const outcomes = await h.writer.insert('Account', makeRecords(count), 200);

      expect(h.sobject.create.mock.calls[0][0]).toEqual([{ Name: 'Acme 5' }]);
      expect(outcomes[5]).toMatchObject({ success: true, id: '001AGAIN' });
      expect(outcomes).toHaveLength(count);
    });
  });

  describe('streaming path', () => {
    it('streams above the threshold and hands over the abort signal', async () => {
      const h = createHarness({ useBulkApi: true });
      const records = makeRecords(STREAMING_THRESHOLD + 1);
      const generator = Symbol('chunks');
      streaming.createChunkGenerator.mockReturnValue(generator);
      streaming.executeChunked.mockResolvedValue({
        outcomes: [{ recordIndex: 0, id: '001STREAM', success: true }],
      });

      const outcomes = await h.writer.insert('Account', records, 200);

      expect(vi.mocked(ChunkedBulkExecutor).mock.calls[0][0]).toEqual({ signal: h.abort.signal });
      const call = streaming.executeChunked.mock.calls[0];
      expect(call[1]).toBe('Account');
      expect(call[2]).toBe('insert');
      expect(call[3]).toBe(generator);
      expect(call[4]).toBe(records.length);
      // Streaming wins: the bulk executor is never consulted.
      expect(h.executeBulk).not.toHaveBeenCalled();
      expect(outcomes).toEqual([{ id: '001STREAM', success: true, errors: [] }]);
    });

    it('labels streaming progress with the operation and object', async () => {
      const h = createHarness();
      streaming.executeChunked.mockImplementation(
        async (
          bulkDeps: { onProgress: (processed: number, total: number) => void },
          ..._rest: unknown[]
        ) => {
          bulkDeps.onProgress(2000, 10_001);
          return { outcomes: [] };
        },
      );

      await h.writer.upsert('Contact', 'External_Id__c', makeRecords(STREAMING_THRESHOLD + 1), 200);

      expect(h.deps.onProgress).toHaveBeenCalledWith(2000, 10_001, 'Streaming upsert Contact');
      expect(streaming.executeChunked.mock.calls[0][5]).toBe('External_Id__c');
    });

    it('returns an empty outcome list when the chunked run reports none', async () => {
      const h = createHarness();
      streaming.executeChunked.mockResolvedValue({ totalRecords: 0, successCount: 0 });

      const outcomes = await h.writer.insert('Account', makeRecords(STREAMING_THRESHOLD + 1), 200);

      expect(streaming.executeChunked).toHaveBeenCalledTimes(1);
      expect(h.sobject.create).not.toHaveBeenCalled();
      expect(outcomes).toEqual([]);
    });

    it('throws, rather than answering nothing, when the cancel aborted the upload', async () => {
      // An empty answer read as an object that had nothing to write: a run
      // cancelled on its last object ended as a success.
      const h = createHarness();
      streaming.executeChunked.mockResolvedValue({
        totalRecords: 2000,
        successCount: 0,
        failureCount: 0,
        successIds: [],
        errors: [],
        aborted: true,
      });

      const writing = h.writer.insert('Contact', makeRecords(STREAMING_THRESHOLD + 1), 200);

      await expect(writing).rejects.toBeInstanceOf(WriteCancelledError);
      await expect(writing).rejects.toMatchObject({ objectApiName: 'Contact' });
    });

    it('opens no job to stream a write the cancel came before', async () => {
      const h = createHarness();
      h.abort.abort();

      const writing = h.writer.upsert(
        'Contact',
        'External_Id__c',
        makeRecords(STREAMING_THRESHOLD + 1),
        200,
      );

      await expect(writing).rejects.toMatchObject({ objectApiName: 'Contact', written: [] });
      expect(streaming.executeChunked).not.toHaveBeenCalled();
    });

    it('logs every id of a record the streamed job wrote that no row could be matched to', async () => {
      const h = createHarness();
      streaming.executeChunked.mockResolvedValue({
        outcomes: [{ recordIndex: 0, success: false, error: 'No result returned by Bulk API job' }],
        unmatchedIds: ['001000000000000009'],
      });

      await h.writer.update('Contact', makeRecords(STREAMING_THRESHOLD + 1), 200);

      expect(h.deps.log).toHaveBeenCalledWith(
        '[WARN] Streaming update Contact: the job wrote 1 record(s) no row was matched to: 001000000000000009',
      );
    });

    it('maps a streaming failure without a message to "Streaming error"', async () => {
      const h = createHarness();
      streaming.executeChunked.mockResolvedValue({
        outcomes: [{ recordIndex: 0, success: false }],
      });

      const outcomes = await h.writer.insert('Account', makeRecords(STREAMING_THRESHOLD + 1), 200);

      expect(outcomes[0]).toEqual({ id: undefined, success: false, errors: ['Streaming error'] });
    });

    it('names the record the target already holds from a streamed refusal', async () => {
      const h = createHarness();
      streaming.executeChunked.mockResolvedValue({
        outcomes: [
          {
            recordIndex: 0,
            success: false,
            error:
              'DUPLICATE_VALUE:duplicate value found: Code__c duplicates value on record with id: 001Fk00000AbCdE:--',
          },
        ],
      });

      const outcomes = await h.writer.insert('Account', makeRecords(STREAMING_THRESHOLD + 1), 200);

      expect(outcomes[0].existingId).toBe('001Fk00000AbCdEIAV');
    });

    it('reads the fields a streamed refusal named out of its sf__Error', async () => {
      const h = createHarness();
      streaming.executeChunked.mockResolvedValue({
        outcomes: [
          {
            recordIndex: 0,
            success: false,
            error:
              'REQUIRED_FIELD_MISSING:Required fields are missing: [Name, StageName]:Name StageName --',
          },
        ],
      });

      const outcomes = await h.writer.insert('Account', makeRecords(STREAMING_THRESHOLD + 1), 200);

      expect(outcomes[0].errorDetails).toEqual([
        {
          statusCode: 'REQUIRED_FIELD_MISSING',
          message: 'Required fields are missing: [Name, StageName]',
          fields: ['Name', 'StageName'],
        },
      ]);
    });

    it('does not stream deletes: IDs are cheap to hold, so the threshold does not apply', async () => {
      const h = createHarness();
      h.sobject.destroy.mockImplementation(async (batch: string[]) =>
        batch.map((id) => ({ success: true, id })),
      );
      const ids = Array.from({ length: STREAMING_THRESHOLD + 1 }, (_, i) => `001${i}`);

      const outcomes = await h.writer.delete('Account', ids, 5000);

      expect(streaming.executeChunked).not.toHaveBeenCalled();
      expect(h.sobject.destroy).toHaveBeenCalledTimes(3);
      expect(outcomes).toHaveLength(ids.length);
    });

    it("sends a REST call of 200 records at most, whatever the batch size asks, once built to split on limits as Sync's writer is", async () => {
      const h = createHarness();
      h.sobject.destroy.mockImplementation(async (batch: string[]) =>
        batch.map((id) => ({ success: true, id })),
      );
      const writer = new BulkDataWriter({ ...h.deps, splitOnLimits: true });
      const ids = Array.from({ length: STREAMING_THRESHOLD + 1 }, (_, i) => `001${i}`);

      const outcomes = await writer.delete('Account', ids, 5000);

      // The org's collection calls take no more, and jsforce sends a longer
      // list whole.
      expect(h.sobject.destroy).toHaveBeenCalledTimes(51);
      expect(
        h.sobject.destroy.mock.calls.every((call) => (call[0] as string[]).length <= 200),
      ).toBe(true);
      expect(outcomes).toHaveLength(ids.length);
    });
  });
});

describe('syncWriterCalls', () => {
  /** What a run's recorder is told, in order. */
  function told() {
    const said: string[] = [];
    return {
      said,
      recorder: {
        sending: (object: string, rows: number, call?: { job?: string; upsert?: boolean }) => {
          said.push(
            `sending ${object} ${rows}${call?.job ? ` job ${call.job}` : ''}${call?.upsert ? ' upsert' : ''}`,
          );
        },
        answered: (object: string, ids: readonly string[]) =>
          said.push(`answered ${object} ${ids.join(',')}`),
        writing: (object: string, rows: number) => {
          said.push(`writing ${object} ${rows}`);
        },
      },
    };
  }

  it('keeps each call that can create as it goes, a job again with its id, and what it created as it answers', () => {
    const { said, recorder } = told();
    const calls = syncWriterCalls(recorder);

    calls.sending('Contact', 'upsert', 3);
    calls.opened?.('Contact', 'upsert', 3, '750000000000001AAA');
    calls.answered('Contact', 'upsert', [
      { id: '003000000000001AAA', success: true, errors: [], created: true },
      { id: '003000000000002AAA', success: true, errors: [], created: false },
      { id: '', success: false, errors: ['REQUIRED_FIELD_MISSING'] },
    ]);

    expect(said).toEqual([
      'sending Contact 3 upsert',
      'sending Contact 3 job 750000000000001AAA upsert',
      'answered Contact 003000000000001AAA',
    ]);
  });

  it('dates an update or a delete as it goes and as it answers, keeping nothing of it as created', () => {
    // The sweep of the run's removal looks to its last write: dated as it
    // went alone, a Bulk API update of minutes ended the window before the
    // target's flows had answered it.
    const { said, recorder } = told();
    const calls = syncWriterCalls(recorder);

    calls.sending('Account', 'update', 2);
    calls.opened?.('Account', 'update', 2, '750000000000002AAA');
    calls.answered('Account', 'update', [
      { id: '001000000000001AAA', success: true, errors: [] },
      { id: '001000000000002AAA', success: true, errors: [] },
    ]);
    calls.sending('Account', 'delete', 1);
    calls.answered('Account', 'delete', []);

    expect(said).toEqual(['writing Account 2', 'writing Account 2', 'writing Account 1']);
  });

  /** A recorder that names the records of a delete before it goes. */
  function naming() {
    const { said, recorder } = told();
    return {
      said,
      calls: syncWriterCalls({
        ...recorder,
        deleting: (object, ids) => {
          said.push(`deleting ${object} ${ids.join(',')}`);
          return Promise.resolve();
        },
        deleteAnswered: (object, notDeleted) => {
          said.push(`deleteAnswered ${object} ${notDeleted.join(',')}`);
        },
        deleteBroke: (object, rows) => {
          said.push(`deleteBroke ${object} ${rows}`);
        },
        deleteOpened: (object, job) => {
          said.push(`deleteOpened ${object} ${job}`);
          return Promise.resolve();
        },
      }),
    };
  }

  it('names the job a delete is once the org has opened it, and the job of no other delete', () => {
    const { said, calls } = naming();

    calls.sending('Account', 'delete', 1, ['001000000000001AAA']);
    expect(calls.opened?.('Account', 'delete', 1, '750000000000002AAA')).toBeInstanceOf(Promise);
    calls.answered('Account', 'delete', [{ success: true, errors: [] }]);
    expect(calls.opened?.('Account', 'delete', 1, '750000000000003AAA')).toBeUndefined();

    expect(said).toEqual([
      'deleting Account 001000000000001AAA',
      'deleteOpened Account 750000000000002AAA',
      'deleteAnswered Account ',
    ]);
  });

  it('takes back no record of a delete sent again that the org answers is deleted already, or locked: the try before did it', () => {
    const { said, calls } = naming();
    const ids = ['001000000000001AAA', '001000000000002AAA', '001000000000003AAA'];
    const answers = [
      { success: false, errors: ['ENTITY_IS_DELETED: entity is deleted'] },
      { success: false, errors: ['UNABLE_TO_LOCK_ROW: unable to obtain exclusive access'] },
      { success: false, errors: ['DELETE_FAILED: a case hangs from it'] },
    ];

    // Its first try got no answer: said again before the second.
    calls.sending('Account', 'delete', 3, ids);
    calls.sending('Account', 'delete', 3, ids);
    calls.answered('Account', 'delete', answers);
    // Sent once, the same answers are someone else's doing.
    calls.sending('Account', 'delete', 3, ids);
    calls.answered('Account', 'delete', answers);

    expect(said.filter((line) => line.startsWith('deleteAnswered'))).toEqual([
      `deleteAnswered Account ${ids[2]}`,
      `deleteAnswered Account ${ids.join(',')}`,
    ]);
  });

  it('takes back no record the org answers is locked of a delete the connection sent again, its answer lost: the send before holds it', () => {
    const { said, calls } = naming();
    const ids = ['001000000000001AAA', '001000000000002AAA'];
    const answers = [
      // The connection looked: someone else had deleted this one before.
      { success: false, errors: ['ENTITY_IS_DELETED: entity is deleted'] },
      { success: false, errors: ['UNABLE_TO_LOCK_ROW: unable to obtain exclusive access'] },
    ];

    for (const answerLost of [true, false]) {
      calls.sending('Account', 'delete', 2, ids);
      calls.sending('Account', 'delete', 2, ids, { answerLost });
      calls.answered('Account', 'delete', answers);
    }

    expect(said.filter((line) => line.startsWith('deleting'))).toHaveLength(4);
    expect(said.filter((line) => line.startsWith('deleteAnswered'))).toEqual([
      `deleteAnswered Account ${ids[0]}`,
      // The first never reached the org: another call held the lock.
      `deleteAnswered Account ${ids.join(',')}`,
    ]);
  });

  it('names the records of a delete before it goes, and those the org did not delete once it answered', () => {
    const { said, calls } = naming();

    calls.sending('Account', 'delete', 2, ['001000000000001AAA', '001000000000002AAA']);
    calls.answered('Account', 'delete', [
      { id: '001000000000001AAA', success: true, errors: [] },
      { success: false, errors: ['DELETE_FAILED'] },
    ]);
    // Cancelled before it was tried again: none of it was deleted.
    calls.sending('Account', 'delete', 1, ['001000000000003AAA']);
    calls.answered('Account', 'delete', []);

    expect(said).toEqual([
      'deleting Account 001000000000001AAA,001000000000002AAA',
      'deleteAnswered Account 001000000000002AAA',
      'deleting Account 001000000000003AAA',
      'deleteAnswered Account 001000000000003AAA',
    ]);
  });

  it('takes back no record of a delete that broke once out: each may be deleted', () => {
    const { said, calls } = naming();

    calls.sending('Account', 'delete', 1, ['001000000000001AAA']);
    calls.broken?.('Account', 'delete', 1);
    calls.answered('Account', 'delete', [{ success: false, errors: ['ECONNRESET'] }]);

    expect(said).toEqual([
      'deleting Account 001000000000001AAA',
      'deleteBroke Account 1',
      'writing Account 1',
    ]);
  });

  it('hands the ids of a delete to the line of each of its calls, by REST and as a job', async () => {
    const ids = ['001000000000001AAA', '001000000000002AAA', '001000000000003AAA'];
    const named: Array<readonly string[] | undefined> = [];
    const over = (job: boolean) =>
      new BulkDataWriter({
        connection: {
          sobject: () => ({
            destroy: async (rows: string[]) => rows.map((id) => ({ id, success: true })),
          }),
        } as unknown as Connection,
        bulkExecutor: {
          shouldUseBulkApi: () => job,
          executeBulk: async () => ({
            outcomes: ids.map((id) => ({ id, success: true })),
            unmatchedIds: [],
          }),
        } as unknown as BulkApiExecutor,
        bulkManager: {} as unknown as BulkApiManager,
        retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
        onProgress: () => {},
        log: () => {},
        calls: {
          sending: (_object, _operation, _rows, sent) => void named.push(sent),
          answered: () => {},
        },
      });

    await over(false).delete('Account', ids, 2);
    await over(true).delete('Account', ids, 2);

    expect(named).toEqual([ids.slice(0, 2), ids.slice(2), ids]);
  });

  it('asks the keeper of what the run writes over before each call, and tells it every answer', async () => {
    const { recorder } = told();
    const keeper = {
      before: vi.fn(async () => 'refused'),
      answered: vi.fn(),
    };
    const calls = syncWriterCalls(recorder, keeper);
    const rows = [{ Id: '001000000000001AAA', Name: 'After' }];
    const answer = [{ id: '001000000000001AAA', success: true, errors: [] }];

    const leaves = (): string[] => [];

    expect(await calls.before?.('Account', 'update', rows, undefined, leaves)).toBe('refused');
    calls.answered('Account', 'update', answer);

    expect(keeper.before).toHaveBeenCalledWith('Account', 'update', rows, undefined, leaves);
    expect(keeper.answered).toHaveBeenCalledWith('Account', 'update', answer);
    expect(syncWriterCalls(recorder).before).toBeUndefined();
  });

  it('tells the keeper the job of an update or an upsert, before the line of its rows, and a call that broke before its answer', async () => {
    const said: string[] = [];
    const keeper = {
      before: vi.fn(async () => undefined),
      opened: vi.fn(async (object: string, job: string) => {
        said.push(`over ${object} ${job}`);
      }),
      broke: vi.fn((object: string) => {
        said.push(`broke ${object}`);
      }),
      answered: vi.fn((object: string) => {
        said.push(`answered ${object}`);
      }),
    };
    const calls = syncWriterCalls(
      {
        sending: async (object, _rows, call) => {
          said.push(`sending ${object} ${call?.job ?? ''}`);
        },
        answered: () => undefined,
        writing: () => undefined,
      },
      keeper,
    );

    await calls.opened?.('Account', 'update', 1, 'J1');
    await calls.opened?.('Account', 'upsert', 1, 'J2');
    await calls.opened?.('Account', 'insert', 1, 'J3');
    calls.broken?.('Account', 'update', 1);
    calls.answered('Account', 'update', [{ success: false, errors: ['socket hang up'] }]);

    expect(said).toEqual([
      'over Account J1',
      'over Account J2',
      'sending Account J2',
      'sending Account J3',
      'broke Account',
      'answered Account',
    ]);
  });
});

describe("a Sync run's write of rows a duplicate rule refused in a Bulk API job", () => {
  /** The writer a Sync run builds, over `org`, keeping the ids each call created. */
  function runWriter(org: DuplicateRuleOrg, created: string[]): BulkDataWriter {
    return new BulkDataWriter({
      connection: org.connection as unknown as Connection,
      bulkExecutor: new RealBulkApiExecutor(200),
      bulkManager: new RealBulkApiManager(5),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => {},
      log: () => {},
      calls: syncWriterCalls({
        sending: () => {},
        answered: (_object, ids) => created.push(...ids),
        writing: () => {},
      }),
    });
  }

  it('counts the rows the second try saved as written, and keeps their ids for the removal', async () => {
    const org = duplicateRuleOrg();
    const created: string[] = [];
    const writer = runWriter(org, created);
    const dataSync = new DataSync({
      insert: (objectName, records, batchSize) => writer.insert(objectName, records, batchSize),
      upsert: (objectName, key, records, batchSize) =>
        writer.upsert(objectName, key, records, batchSize),
      update: (objectName, records, batchSize) => writer.update(objectName, records, batchSize),
      delete: (objectName, ids, batchSize) => writer.delete(objectName, ids, batchSize),
    });
    const rows = Array.from({ length: 250 }, (_, i) => ({
      Name: i % 50 === 0 ? `Twin ${i}` : `Acme ${i}`,
    }));

    const result = await dataSync.sync(
      {
        objectApiName: 'Account',
        operation: 'insert',
        fieldMappings: [],
        transformRules: [],
        excludedFields: [],
        addOnFields: [],
        batchSize: 200,
        insertOrder: 1,
      },
      rows,
    );

    expect(result.success).toBe(250);
    expect(result.failed).toBe(0);
    expect(created).toHaveLength(250);
    expect(new Set(created).size).toBe(250);
    // The five twins alone went again, with the header, after the one job.
    expect(org.jobs.map((job) => job.rows.length)).toEqual([250]);
    expect(org.rest).toHaveLength(1);
    expect(org.rest[0].rows.map((row) => row.Name)).toEqual([
      'Twin 0',
      'Twin 50',
      'Twin 100',
      'Twin 150',
      'Twin 200',
    ]);
    expect(org.rest[0].headers).toMatchObject({ 'Sforce-Duplicate-Rule-Header': 'allowSave=true' });
  });

  it('leaves the rows a Block rule refuses again refused, and keeps no id of them', async () => {
    const org = duplicateRuleOrg({ blocks: true });
    const created: string[] = [];
    const writer = runWriter(org, created);
    const rows = Array.from({ length: 201 }, (_, i) => ({
      Name: i === 7 ? 'Twin 7' : `Acme ${i}`,
    }));

    const outcomes = await writer.insert('Account', rows, 200);

    expect(outcomes.filter((o) => !o.success)).toHaveLength(1);
    expect(outcomes[7].errors[0]).toContain('DUPLICATES_DETECTED');
    expect(created).toHaveLength(200);
  });
});

describe("a Sync run's write of rows the target refused for a record it could not lock", () => {
  /** The account the rows hang from, which another transaction holds. */
  const HUB = `001${'0'.repeat(11)}9AAA`;

  /** `count` contacts: the first `onHub` under the held account, the others under none. */
  function contacts(count: number, onHub = count): Record<string, unknown>[] {
    return Array.from({ length: count }, (_, i) => ({
      LastName: `Contact ${i}`,
      ...(i < onHub ? { AccountId: HUB } : {}),
    }));
  }

  /** The writer a Sync run builds, over `org`, its waits kept rather than waited out. */
  function runWriter(org: LockedParentOrg, onWait?: () => void, signal?: AbortSignal) {
    const waits: number[] = [];
    const logged: string[] = [];
    const created: string[] = [];
    const writer = new BulkDataWriter({
      connection: org.connection as unknown as Connection,
      bulkExecutor: new RealBulkApiExecutor(200),
      bulkManager: new RealBulkApiManager(5),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      ...(signal ? { signal } : {}),
      onProgress: () => {},
      log: (line) => logged.push(line),
      wait: async (ms) => {
        waits.push(ms);
        onWait?.();
      },
      calls: syncWriterCalls({
        sending: () => {},
        answered: (_object, ids) => created.push(...ids),
        writing: () => {},
      }),
    });
    return { writer, waits, logged, created };
  }

  it('sends again through REST only the rows a Bulk API job refused for the lock, and writes each row once', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: 1 });
    const { writer, logged, created } = runWriter(org);
    const dataSync = new DataSync({
      insert: (objectName, records, batchSize) => writer.insert(objectName, records, batchSize),
      upsert: (objectName, key, records, batchSize) =>
        writer.upsert(objectName, key, records, batchSize),
      update: (objectName, records, batchSize) => writer.update(objectName, records, batchSize),
      delete: (objectName, ids, batchSize) => writer.delete(objectName, ids, batchSize),
    });

    const result = await dataSync.sync(
      {
        objectApiName: 'Contact',
        operation: 'insert',
        fieldMappings: [],
        transformRules: [],
        excludedFields: [],
        addOnFields: [],
        batchSize: 200,
        insertOrder: 1,
      },
      contacts(250, 150),
    );

    expect(result.success).toBe(250);
    expect(result.failed).toBe(0);
    // Said in the object's result, which the page shows: the log alone said it.
    expect(result.sentAgainForALock).toEqual({ rows: 150, written: 150, stillLocked: 0 });
    // The job, then the 150 rows on the account alone, once it was let go.
    expect(org.jobs.map((job) => job.rows.length)).toEqual([250]);
    expect(org.rest.map((call) => call.rows.length)).toEqual([150]);
    expect(org.rest[0].rows.every((row) => row['AccountId'] === HUB)).toBe(true);
    // Each contact in the target once, and the run's ids for its removal.
    expect(org.written).toHaveLength(250);
    expect(new Set(org.written.map((record) => record.row['LastName'])).size).toBe(250);
    expect(new Set(created).size).toBe(250);
    expect(logged.join('\n')).toContain(
      '150 row(s) refused because the target could not lock a record their write needed ' +
        '(UNABLE_TO_LOCK_ROW), sent again up to 3 times, waiting longer each time: 150 written',
    );
  });

  it('sends again the rows a REST call refused for the lock, after a wait that doubles each time', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: 3 });
    const { writer, waits } = runWriter(org);

    const outcomes = await writer.insert('Contact', contacts(150, 40), 200);

    expect(outcomes.every((outcome) => outcome.success)).toBe(true);
    expect(org.rest.map((call) => call.rows.length)).toEqual([150, 40, 40, 40]);
    expect(org.written).toHaveLength(150);
    expect(waits).toHaveLength(3);
    expect(waits[0]).toBeGreaterThanOrEqual(1_000);
    expect(waits[0]).toBeLessThanOrEqual(2_000);
    expect(waits[1]).toBeGreaterThanOrEqual(2_000);
    expect(waits[1]).toBeLessThanOrEqual(4_000);
    expect(waits[2]).toBeGreaterThanOrEqual(4_000);
    expect(waits[2]).toBeLessThanOrEqual(8_000);
  });

  it('leaves refused, saying how many times they went, the rows the lock still held after their third send', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: Infinity });
    const { writer, logged } = runWriter(org);

    const outcomes = await writer.insert('Contact', contacts(10, 4), 200);

    expect(org.rest.map((call) => call.rows.length)).toEqual([10, 4, 4, 4]);
    expect(outcomes.filter((outcome) => outcome.success)).toHaveLength(6);
    const refused = outcomes.filter((outcome) => !outcome.success);
    expect(refused).toHaveLength(4);
    for (const outcome of refused) {
      expect(outcome.errors[0]).toMatch(/^UNABLE_TO_LOCK_ROW: unable to obtain exclusive access/);
      expect(outcome.errors[0]).toContain(
        'sent again 3 times, waiting longer each time: the target still could not lock a record ' +
          'the write needed',
      );
    }
    expect(logged.join('\n')).toContain('0 written, 4 still refused for the lock');
  });

  it("says in the object's result the rows the lock still held after their last send, among its refusals", async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: Infinity });
    const { writer } = runWriter(org);
    const dataSync = new DataSync({
      insert: (objectName, records, batchSize) => writer.insert(objectName, records, batchSize),
      upsert: (objectName, key, records, batchSize) =>
        writer.upsert(objectName, key, records, batchSize),
      update: (objectName, records, batchSize) => writer.update(objectName, records, batchSize),
      delete: (objectName, ids, batchSize) => writer.delete(objectName, ids, batchSize),
    });

    const result = await dataSync.sync(
      {
        objectApiName: 'Contact',
        operation: 'insert',
        fieldMappings: [],
        transformRules: [],
        excludedFields: [],
        addOnFields: [],
        batchSize: 200,
        insertOrder: 1,
      },
      contacts(10, 4),
    );

    expect(result).toMatchObject({ success: 6, failed: 4 });
    expect(result.sentAgainForALock).toEqual({ rows: 4, written: 0, stillLocked: 4 });
    expect(result.errors).toHaveLength(4);
  });

  it('says nothing sent again in the result of a write the lock never met', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: 0 });
    const { writer } = runWriter(org);

    const outcomes = await writer.insert('Contact', contacts(5), 200);

    expect(outcomes.every((outcome) => outcome.success)).toBe(true);
    expect(outcomes.some((outcome) => outcome.lockResends !== undefined)).toBe(false);
  });

  it("sends again the rows a trigger's update refused for the lock it met", async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: 1, trigger: true });
    const { writer } = runWriter(org);

    const outcomes = await writer.insert('Contact', contacts(5), 200);

    expect(outcomes.every((outcome) => outcome.success)).toBe(true);
    expect(org.rest.map((call) => call.rows.length)).toEqual([5, 5]);
    expect(org.written).toHaveLength(5);
  });

  it('sends the rows of an update and of a delete refused for the lock again, as those of an insert', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: 1 });
    const { writer } = runWriter(org);

    const updated = await writer.update(
      'Account',
      [
        { Id: HUB, Name: 'Hub' },
        { Id: `001${'0'.repeat(11)}8AAA`, Name: 'Other' },
      ],
      200,
    );
    const later = lockedParentOrg({ parent: HUB, heldFor: 1 });
    const deleted = await runWriter(later).writer.delete('Account', [HUB], 200);

    expect(updated.every((outcome) => outcome.success)).toBe(true);
    expect(org.rest.map((call) => call.rows.length)).toEqual([2, 1]);
    expect(deleted.every((outcome) => outcome.success)).toBe(true);
    expect(later.rest.map((call) => call.rows.length)).toEqual([1, 1]);
  });

  it('logs the rows of a delete it sent again for the lock as deleted, not as written', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: 1 });
    const { writer, logged } = runWriter(org);

    await writer.delete('Account', [HUB], 200);

    const line = logged.find((entry) => entry.startsWith('[INFO] delete Account:'));
    expect(line).toBeDefined();
    expect(line).toContain('1 row(s) refused because the target could not lock a record');
    expect(line).toMatch(/: 1 deleted$/);
    expect(line).not.toContain('written');
  });

  it('logs the rows of an update it sent again for the lock as written', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: 1 });
    const { writer, logged } = runWriter(org);

    await writer.update('Account', [{ Id: HUB, Name: 'Hub' }], 200);

    expect(logged.find((entry) => entry.startsWith('[INFO] update Account:'))).toMatch(
      /: 1 written$/,
    );
  });

  it('sends nothing again once the run is cancelled, and says so', async () => {
    const org = lockedParentOrg({ parent: HUB, heldFor: Infinity });
    const abort = new AbortController();
    const { writer, logged } = runWriter(org, () => abort.abort(), abort.signal);

    const outcomes = await writer.insert('Contact', contacts(3), 200);

    expect(org.rest).toHaveLength(1);
    expect(outcomes.every((outcome) => !outcome.success)).toBe(true);
    expect(outcomes[0].errors[0]).not.toContain('sent again');
    expect(logged.join('\n')).toContain('3 not sent again: the run was stopped');
  });

  it('sends nothing again of a row refused for another reason', async () => {
    const h = createHarness();
    h.sobject.create.mockResolvedValueOnce([
      {
        success: false,
        errors: [
          {
            statusCode: 'REQUIRED_FIELD_MISSING',
            message: 'Required fields are missing: [LastName]',
            fields: ['LastName'],
          },
        ],
      },
    ]);

    const outcomes = await h.writer.insert('Contact', [{ FirstName: 'Ann' }], 200);

    expect(h.sobject.create).toHaveBeenCalledTimes(1);
    expect(outcomes[0].success).toBe(false);
  });
});

describe("a Sync run's write into a target whose trigger passes a Salesforce limit on a large call", () => {
  /** What the org answers each row of a REST call its trigger refused for the limit. */
  const LIMIT_REFUSAL = {
    statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
    message: 'Ledger_Trigger: System.LimitException: Too many SOQL queries: 101',
    fields: [] as string[],
  };

  /** The same refusal, as a Bulk API job writes it in `sf__Error`. */
  const JOB_LIMIT_REFUSAL = `${LIMIT_REFUSAL.statusCode}:${LIMIT_REFUSAL.message}:--`;

  /** The note of an object a call of 200 was refused for, then sent at 100. */
  const SENT_AT_100 =
    'Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 100 at a time';

  /**
   * An org whose trigger runs a query per record, once for the whole call: a
   * REST call of more than `above` rows is refused row by row for the limit,
   * nothing of it written, as a trap org refused 200 and took 100; a Bulk API
   * job hands it its rows 200 at a time, and a chunk of more than `above` is
   * refused so in the job's failed results. `hooks.answering` sees each REST
   * call before it answers; `hooks.throws` makes one throw, as a connection
   * cut does. Every record written is kept with the row it came from, so a
   * row written twice shows.
   */
  function limitOrg({ above = 100 } = {}) {
    const rest: number[] = [];
    const jobs: number[] = [];
    const written: Array<{ id: string; row: Record<string, unknown> }> = [];
    const hooks: {
      answering?: (rows: number, call: number) => void;
      throws?: (rows: number, call: number) => Error | undefined;
    } = {};
    let made = 0;
    const save = (row: Record<string, unknown>): string => {
      const id =
        typeof row['Id'] === 'string' ? row['Id'] : `001${String(++made).padStart(12, '0')}AAA`;
      written.push({ id, row });
      return id;
    };
    const restCall = async (rows: Array<Record<string, unknown>>) => {
      rest.push(rows.length);
      hooks.answering?.(rows.length, rest.length);
      const thrown = hooks.throws?.(rows.length, rest.length);
      if (thrown) throw thrown;
      if (rows.length > above) {
        return rows.map(() => ({ success: false, errors: [LIMIT_REFUSAL] }));
      }
      return rows.map((row) => ({ success: true, id: save(row), created: true, errors: [] }));
    };
    const connection = {
      sobject: () => ({
        create: (rows: Array<Record<string, unknown>>) => restCall(rows),
        upsert: (rows: Array<Record<string, unknown>>) => restCall(rows),
        update: (rows: Array<Record<string, unknown>>) => restCall(rows),
        destroy: (ids: string[]) => restCall(ids.map((Id) => ({ Id }))),
      }),
      bulk2: {
        createJob: () => {
          const id = `750${String(jobs.length + 1).padStart(12, '0')}AAA`;
          let uploaded: Array<Record<string, string>> = [];
          let results: unknown;
          return {
            id,
            open: async () => {},
            uploadData: async (csv: string) => {
              const [header = '', ...lines] = csv.trim().split('\n');
              const columns = header.split(',').map((cell) => cell.replace(/^"|"$/g, ''));
              uploaded = lines.map((line) => {
                const cells = line.split(',').map((cell) => cell.replace(/^"|"$/g, ''));
                return Object.fromEntries(columns.map((column, i) => [column, cells[i] ?? '']));
              });
              jobs.push(uploaded.length);
            },
            close: async () => {
              const answer = {
                successfulResults: [] as Array<Record<string, string>>,
                failedResults: [] as Array<Record<string, string>>,
                unprocessedRecords: [] as Array<Record<string, string>>,
              };
              // The trigger is handed the job's rows 200 at a time.
              for (let at = 0; at < uploaded.length; at += 200) {
                const chunk = uploaded.slice(at, at + 200);
                for (const cells of chunk) {
                  if (chunk.length > above) {
                    answer.failedResults.push({
                      sf__Id: '',
                      sf__Error: JOB_LIMIT_REFUSAL,
                      ...cells,
                    });
                  } else {
                    answer.successfulResults.push({
                      sf__Id: save(cells),
                      sf__Created: 'true',
                      ...cells,
                    });
                  }
                }
              }
              results = answer;
            },
            abort: async () => {},
            check: async () => ({
              id,
              state: 'JobComplete',
              numberRecordsProcessed: uploaded.length,
            }),
            getAllResults: async () => results,
          };
        },
      },
    };
    return { connection, rest, jobs, written, hooks };
  }

  /**
   * The writer Realtime builds over `org`, with what `extra` sets: without
   * `splitOnLimits`.
   */
  function writerOver(org: ReturnType<typeof limitOrg>, extra: Partial<BulkDataWriterDeps> = {}) {
    const logged: string[] = [];
    const writer = new BulkDataWriter({
      connection: org.connection as unknown as Connection,
      bulkExecutor: new RealBulkApiExecutor(200),
      bulkManager: new RealBulkApiManager(5),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => {},
      log: (line) => logged.push(line),
      ...extra,
    });
    return { writer, logged };
  }

  /** The writer a Sync run builds over `org`, the panel's and the command line's: it splits on limits. */
  function limitWriter(org: ReturnType<typeof limitOrg>, extra: Partial<BulkDataWriterDeps> = {}) {
    return writerOver(org, { splitOnLimits: true, ...extra });
  }

  /** `count` accounts, each named by its place after `prefix`. */
  function accounts(count: number, prefix = 'Acme'): Array<Record<string, unknown>> {
    return Array.from({ length: count }, (_, i) => ({ Name: `${prefix} ${i}` }));
  }

  /** Whether each outcome names the record written from the row at its place, each row written once. */
  function eachRowWrittenOnceAtItsPlace(
    org: ReturnType<typeof limitOrg>,
    rows: ReadonlyArray<Record<string, unknown>>,
    outcomes: readonly OperationOutcome[],
  ): boolean {
    const idOf = new Map(org.written.map(({ id, row }) => [row['Name'], id]));
    return (
      org.written.length === rows.length &&
      idOf.size === rows.length &&
      outcomes.length === rows.length &&
      rows.every((row, i) => outcomes[i].success && outcomes[i].id === idOf.get(row['Name']))
    );
  }

  /** A journal by place, as Frozen's loader keeps one: each record created, at its row. */
  function journalByPlace(): {
    journal: Map<number, string>;
    onAnswered: (offset: number, outcomes: readonly OperationOutcome[]) => void;
  } {
    const journal = new Map<number, string>();
    return {
      journal,
      onAnswered: (offset, outcomes) =>
        outcomes.forEach((outcome, k) => {
          if (outcome.success && outcome.id) journal.set(offset + k, outcome.id);
        }),
    };
  }

  it('sends a REST call a limit refused no more once built without splitOnLimits, as Realtime builds it: the refusal stays as the org gave it', async () => {
    const org = limitOrg();
    const { writer, logged } = writerOver(org);

    const outcomes = await writer.insert('Account', accounts(200), 200);

    // No record on its own, no halves: the call of 200, answered as it was.
    expect(org.rest).toEqual([200]);
    expect(org.written).toEqual([]);
    expect(outcomes).toHaveLength(200);
    expect(
      outcomes.every(
        (outcome) =>
          !outcome.success &&
          outcome.errors[0] === `${LIMIT_REFUSAL.statusCode}: ${LIMIT_REFUSAL.message}`,
      ),
    ).toBe(true);
    expect(writer.limitNotes('Account', ['insert'])).toEqual([]);
    expect(logged).toEqual([]);
  });

  it('sends no row of a Bulk API job refused for a limit again once built without splitOnLimits: the job answers them', async () => {
    const org = limitOrg();
    const { writer, logged } = writerOver(org);

    const outcomes = await writer.insert('Account', accounts(250), 200);

    expect(org.jobs).toEqual([250]);
    expect(org.rest).toEqual([]);
    expect(outcomes.slice(0, 200).every((outcome) => outcome.errors[0] === JOB_LIMIT_REFUSAL)).toBe(
      true,
    );
    expect(outcomes.slice(200).every((outcome) => outcome.success)).toBe(true);
    expect(writer.limitNotes('Account', ['insert'])).toEqual([]);
    expect(logged).toEqual([]);
  });

  it('writes every row of a REST call of 200 the trigger refused for the limit: one on its own, then in calls of 100', async () => {
    const org = limitOrg();
    const { writer, logged } = limitWriter(org);
    const rows = accounts(200);

    const outcomes = await writer.insert('Account', rows, 200);

    expect(org.rest).toEqual([200, 1, 100, 99]);
    expect(eachRowWrittenOnceAtItsPlace(org, rows, outcomes)).toBe(true);
    expect(writer.limitNotes('Account', ['insert'])).toEqual([`${SENT_AT_100}, 3 calls more.`]);
    // The refusal as it came, then what it cost once the write ended.
    expect(logged).toEqual([
      '[WARN] insert Account: Ledger_Trigger hit Too many SOQL queries on a call of 200',
      `[WARN] insert Account: ${SENT_AT_100}, 3 calls more.`,
    ]);
  });

  it('sends the next rows of the object at the size the limit called for, and its other operations at 200', async () => {
    const org = limitOrg();
    const { writer, logged } = limitWriter(org);

    await writer.insert('Account', accounts(200), 200);
    const again = await writer.insert('Account', accounts(200, 'Next'), 200);
    await writer.update('Account', [{ Id: '001000000000001AAA', Name: 'Renamed' }], 200);

    expect(org.rest).toEqual([200, 1, 100, 99, 100, 100, 1]);
    expect(again.every((outcome) => outcome.success)).toBe(true);
    // The calls of the whole run, the second insert's among them.
    expect(writer.limitNotes('Account', ['insert'])).toEqual([`${SENT_AT_100}, 4 calls more.`]);
    expect(writer.limitNotes('Account', ['update'])).toEqual([]);
    expect(writer.limitNotes('Contact', ['insert', 'update'])).toEqual([]);
    // Each insert says what the limit has cost so far once it ends, the
    // second at the size the first called for; the update met none.
    expect(logged).toEqual([
      '[WARN] insert Account: Ledger_Trigger hit Too many SOQL queries on a call of 200',
      `[WARN] insert Account: ${SENT_AT_100}, 3 calls more.`,
      `[WARN] insert Account: ${SENT_AT_100}, 4 calls more.`,
    ]);
  });

  it('splits an upsert, an update and a delete refused for the limit as it splits an insert', async () => {
    const org = limitOrg();
    const { writer } = limitWriter(org);
    const ids = Array.from({ length: 150 }, (_, i) => `003${String(i).padStart(12, '0')}AAA`);

    const upserted = await writer.upsert('Account', 'Code__c', accounts(150), 200);
    const updated = await writer.update(
      'Contact',
      ids.map((Id) => ({ Id, LastName: 'X' })),
      200,
    );
    const deleted = await writer.delete('Lead', ids, 200);

    expect(org.rest).toEqual([150, 1, 75, 74, 150, 1, 75, 74, 150, 1, 75, 74]);
    expect([...upserted, ...updated, ...deleted].every((outcome) => outcome.success)).toBe(true);
    expect(writer.limitNotes('Lead', ['delete'])).toEqual([
      'Ledger_Trigger hit Too many SOQL queries on a call of 150: sent 75 at a time, 3 calls more.',
    ]);
  });

  it('sends again by REST the rows a Bulk API job was refused for the limit: one on its own, then in calls of 100, never at 200', async () => {
    const org = limitOrg();
    const { writer, logged } = limitWriter(org);
    const rows = accounts(250);
    const places: Array<readonly number[] | undefined> = [];

    const outcomes = await writer.insert('Account', rows, 200, {
      sending: () => {},
      answered: (_object, _operation, _outcomes, at) => places.push(at && [at[0], at.length]),
    });

    // The job's chunk of 200 refused, its chunk of 50 taken.
    expect(org.jobs).toEqual([250]);
    expect(org.rest).toEqual([1, 100, 99]);
    expect(eachRowWrittenOnceAtItsPlace(org, rows, outcomes)).toBe(true);
    // The job's answer, then each call by the place of its first row, and how many.
    expect(places).toEqual([undefined, [0, 1], [1, 100], [101, 99]]);
    expect(writer.limitNotes('Account', ['insert'])).toEqual([`${SENT_AT_100}, 3 calls more.`]);
    expect(logged).toEqual([
      '[WARN] insert Account: Ledger_Trigger hit Too many SOQL queries on a call of 200',
      `[WARN] insert Account: ${SENT_AT_100}, 3 calls more.`,
    ]);
  });

  it('opens no second job for an object and operation a limit cut: its rows go by REST at the size learnt, each call paid', async () => {
    const org = limitOrg();
    const { writer } = limitWriter(org);
    await writer.insert('Account', accounts(250), 200);
    const rows = accounts(250, 'Next');
    const places: Array<readonly number[] | undefined> = [];

    const outcomes = await writer.insert('Account', rows, 200, {
      sending: () => {},
      answered: (_object, _operation, _outcomes, at) => places.push(at),
    });

    expect(org.jobs).toEqual([250]);
    expect(org.rest).toEqual([1, 100, 99, 100, 100, 50]);
    expect(outcomes).toHaveLength(250);
    expect(outcomes.every((outcome) => outcome.success)).toBe(true);
    // Told in the order of the rows, as any insert by REST.
    expect(places).toEqual([undefined, undefined, undefined]);
    expect(writer.limitNotes('Account', ['insert'])).toEqual([`${SENT_AT_100}, 6 calls more.`]);

    // Its updates met no limit: a job, as before.
    await writer.update(
      'Account',
      outcomes.map(({ id }) => ({ Id: id, Name: 'Renamed' })),
      200,
    );
    expect(org.jobs).toEqual([250, 250]);
  });

  it('counts, cancelled in place of a job, the calls it cut and no more', async () => {
    const org = limitOrg();
    const stop = new AbortController();
    const { writer } = limitWriter(org, { signal: stop.signal });
    await writer.insert('Account', accounts(250), 200);
    org.hooks.answering = (_rows, call) => {
      if (call === 4) stop.abort();
    };

    const cancelled = await writer.insert('Account', accounts(250, 'Next'), 200).then(
      () => undefined,
      (err: unknown) => err,
    );

    expect(cancelled).toBeInstanceOf(WriteCancelledError);
    expect((cancelled as WriteCancelledError).written).toHaveLength(100);
    expect(org.rest).toEqual([1, 100, 99, 100]);
    // Three before it, the one sent, and the one cut as the cancel came.
    expect(writer.limitNotes('Account', ['insert'])).toEqual([`${SENT_AT_100}, 5 calls more.`]);
  });

  it('sends no row of a job again for a limit that its second try, for a duplicate rule, met already', async () => {
    const h = createHarness({ useBulkApi: true });
    h.executeBulk.mockResolvedValue({
      outcomes: [0, 1, 2].map((recordIndex) => ({
        recordIndex,
        success: false,
        error: 'DUPLICATES_DETECTED:Another account already has this name.:--',
      })),
    });
    // The trigger refuses every call of more than one row, and the second
    // row whatever the call: sent on its own, it stays refused.
    h.sobject.create.mockImplementation(async (batch: Array<Record<string, unknown>>) =>
      batch.map((row) =>
        batch.length > 1 || row['Name'] === 'Acme 1'
          ? { success: false, errors: [LIMIT_REFUSAL] }
          : { success: true, id: `001${String(row['Name']).slice(-1)}` },
      ),
    );

    const writer = new BulkDataWriter({ ...h.deps, splitOnLimits: true });

    const outcomes = await writer.insert('Account', makeRecords(3), 200);

    // The three again for the rule, refused for the limit: the first on its
    // own, the other two together, then each on its own. The second, refused
    // so, is not sent a fifth time as a row the job refused for a limit.
    expect(h.sobject.create.mock.calls.map((call) => (call[0] as unknown[]).length)).toEqual([
      3, 1, 2, 1, 1,
    ]);
    expect(outcomes.map((outcome) => outcome.success)).toEqual([true, false, true]);
    expect(outcomes[1].errors[0]).toContain('Too many SOQL queries');
  });

  it('tells the calls that send again the rows a job refused for the limit by their places, so a journal by place keeps each record at its row', async () => {
    const org = limitOrg();
    const { writer } = limitWriter(org);
    const rows = accounts(250);
    const { journal, onAnswered } = journalByPlace();

    const outcomes = await createBulkDmlWriter(writer).insert('org', 'Account', rows, onAnswered);

    expect(org.rest).toEqual([1, 100, 99]);
    expect(journal.size).toBe(250);
    expect(rows.every((_, i) => journal.get(i) === outcomes[i].id)).toBe(true);
  });

  it('tells the smaller calls of a REST write by the places of their rows, so a journal by place keeps each record at its row', async () => {
    const org = limitOrg();
    const { writer } = limitWriter(org);
    const rows = accounts(200);
    const { journal, onAnswered } = journalByPlace();

    const outcomes = await createBulkDmlWriter(writer).insert('org', 'Account', rows, onAnswered);

    expect(org.rest).toEqual([200, 1, 100, 99]);
    expect(journal.size).toBe(200);
    expect(rows.every((_, i) => journal.get(i) === outcomes[i].id)).toBe(true);
  });

  it('never sends again a call that threw once its tries were spent, the limit in its words or not; the others go on', async () => {
    const org = limitOrg();
    // The first of the halves is cut: whatever the org did with it, it goes no more.
    org.hooks.throws = (_rows, call) => (call === 3 ? new Error('socket hang up') : undefined);
    const { writer } = limitWriter(org);

    const outcomes = await writer.insert('Account', accounts(200), 200);

    expect(org.rest).toEqual([200, 1, 100, 99]);
    expect(outcomes.filter((outcome) => outcome.success)).toHaveLength(100);
    // Each of its rows says the org may hold it, after what the call threw.
    expect(
      outcomes
        .slice(1, 101)
        .every((outcome) => outcome.errors[0] === mayHaveBeenWrittenWords('socket hang up')),
    ).toBe(true);

    const words = limitOrg();
    words.hooks.throws = () => new Error(LIMIT_REFUSAL.message);
    const second = limitWriter(words);
    const refused = await second.writer.insert('Account', accounts(150), 200);
    expect(words.rest).toEqual([150]);
    expect(refused.every((outcome) => !outcome.success)).toBe(true);
    expect(second.writer.limitNotes('Account', ['insert'])).toEqual([]);
  });

  it('leaves refused for the limit, and says why, what the requests the org has left allow no smaller call for', async () => {
    const org = limitOrg();
    const { writer, logged } = limitWriter(org, { splitAllowance: 0 });

    const outcomes = await writer.insert('Account', accounts(200), 200);

    expect(org.rest).toEqual([200]);
    expect(outcomes.every((outcome) => outcome.errors[0]?.includes('Too many SOQL queries'))).toBe(
      true,
    );
    expect(writer.limitNotes('Account', ['insert'])).toEqual([
      'Ledger_Trigger hit Too many SOQL queries on a call of 200.',
      '200 not sent in smaller calls: what the org has left today allowed the run none.',
    ]);
    // The log says the refusal, promising no smaller call the allowance does
    // not pay for, then, once the write ended, the rows it left refused and why.
    expect(logged).toEqual([
      '[WARN] insert Account: Ledger_Trigger hit Too many SOQL queries on a call of 200',
      '[WARN] insert Account: Ledger_Trigger hit Too many SOQL queries on a call of 200.',
      '[WARN] insert Account: 200 not sent in smaller calls: what the org has left today ' +
        'allowed the run none.',
    ]);
  });

  it('gives in figures what a limit cost an object, for a page that words it, and nothing where none refused a call', async () => {
    const sent = limitWriter(limitOrg()).writer;
    await sent.insert('Account', accounts(200), 200);
    expect(sent.limitCost('Account', 'insert')).toEqual({
      automation: 'Ledger_Trigger',
      limit: 'Too many SOQL queries',
      from: 200,
      size: 100,
      extraCalls: 3,
      refusedAlone: 0,
      notTried: 0,
      allowed: expect.any(Number),
    });
    expect(sent.limitCost('Account', 'update')).toBeUndefined();
    expect(sent.limitCost('Contact', 'insert')).toBeUndefined();

    const none = limitWriter(limitOrg(), { splitAllowance: 0 }).writer;
    await none.insert('Account', accounts(200), 200);
    expect(none.limitCost('Account', 'insert')).toMatchObject({
      from: 200,
      extraCalls: 0,
      notTried: 200,
      allowed: 0,
    });
    expect(none.limitCost('Account', 'insert')).not.toHaveProperty('size');

    const whole = limitWriter(limitOrg({ above: 0 })).writer;
    await whole.insert('Account', accounts(200), 200);
    expect(whole.limitCost('Account', 'insert')).toMatchObject({
      extraCalls: 2,
      refusedAlone: 200,
      notTried: 0,
    });
    expect(whole.limitCost('Account', 'insert')).not.toHaveProperty('size');
  });

  it('grants no more smaller calls than the gate allows once it has read what the org has left', async () => {
    const org = limitOrg();
    const { writer } = limitWriter(org);

    // A gate that could not read the requests left changes nothing; one that
    // read 102 left for a run priced at 100 allows half of the 2 left over.
    writer.limitSmallerCallsBy({ estimate: 100 });
    writer.limitSmallerCallsBy({ estimate: 100, remaining: 102 });
    await writer.insert('Account', accounts(200), 200);

    // The record on its own paid for, the halves not: what they held stays refused.
    expect(org.rest).toEqual([200, 1]);
    expect(writer.limitNotes('Account', ['insert'])[1]).toBe(
      '199 not sent in smaller calls: the run had spent the 1 smaller calls it allows itself.',
    );
  });

  it('shares its sizes and its smaller calls with a writer of the same run built on the same splitting', async () => {
    const org = limitOrg();
    const splitting = limitSplitting();
    const { writer: first } = limitWriter(org, { splitting });
    const { writer: second } = limitWriter(org, { splitting });

    // The first pays the record on its own and the halves, out of the 3 the
    // gate allows the run; the second, with nothing left, sends none.
    first.limitSmallerCallsBy({ estimate: 100, remaining: 106 });
    await first.insert('Account', accounts(200), 200);
    await second.update(
      'Account',
      accounts(150).map((row, i) => ({ ...row, Id: `001${i}` })),
      200,
    );

    expect(org.rest).toEqual([200, 1, 100, 99, 150]);
    expect(second.limitNotes('Account', ['insert'])).toEqual(
      first.limitNotes('Account', ['insert']),
    );
    expect(second.limitNotes('Account', ['update'])).toContain(
      '150 not sent in smaller calls: the run had spent the 3 smaller calls it allows itself.',
    );
  });

  it('lists what a limit cost each object and operation it refused a call of, in the order it was refused', async () => {
    const org = limitOrg();
    const { writer } = limitWriter(org);

    await writer.insert('Contact', accounts(150, 'Doe'), 200);
    await writer.insert('Account', accounts(50), 200);
    await writer.delete(
      'Account',
      Array.from({ length: 200 }, (_, i) => `001${i}`),
      200,
    );

    expect(writer.limitReports()).toEqual([
      { objectApiName: 'Contact', op: 'insert', notes: writer.limitNotes('Contact', ['insert']) },
      { objectApiName: 'Account', op: 'delete', notes: writer.limitNotes('Account', ['delete']) },
    ]);
    expect(writer.limitReports()[0]?.notes[0]).toMatch(/^Ledger_Trigger hit .* on a call of 150/);
    // As a session of an editor in French is told them.
    expect(writer.limitReports(sayIn('fr'))[0]?.notes[0]).toMatch(
      /^Ledger_Trigger a atteint .* sur un appel de 150 : envoyés par /,
    );
  });

  it('says what to fix for a record refused on its own in the language asked for', async () => {
    const { writer } = limitWriter(limitOrg({ above: 0 }));

    await writer.insert('Account', accounts(200), 200);

    const notes = writer.limitNotes('Account', ['insert'], sayIn('fr'));
    expect(notes[0]).toContain('2 enregistrements envoyés seuls ont été refusés aussi');
    expect(notes.slice(1).join(' ')).toMatch(/^Non renvoyés en appels plus petits/);
  });

  it('leaves the object whole when the rows sent on their own are refused for the limit too', async () => {
    const org = limitOrg({ above: 0 });
    const { writer } = limitWriter(org);

    const outcomes = await writer.insert('Account', accounts(200), 200);

    expect(org.rest).toEqual([200, 1, 1]);
    expect(outcomes.every((outcome) => !outcome.success)).toBe(true);
    expect(writer.limitNotes('Account', ['insert'])[0]).toBe(
      'Ledger_Trigger hit Too many SOQL queries on a call of 200, and 2 records sent on their ' +
        'own were refused too: not sent in smaller calls, 2 calls more.',
    );
  });

  it('stops before its next smaller call once the run is cancelled, the rows refused for the limit answered as refused', async () => {
    const org = limitOrg();
    const stop = new AbortController();
    org.hooks.answering = (rows) => {
      if (rows === 100) stop.abort();
    };
    const { writer, logged } = limitWriter(org, { signal: stop.signal });

    const thrown = await writer.insert('Account', accounts(200), 200).catch((err: unknown) => err);

    expect(thrown).toBeInstanceOf(WriteCancelledError);
    const written = (thrown as WriteCancelledError).written;
    expect(org.rest).toEqual([200, 1, 100]);
    expect(written).toHaveLength(200);
    expect(written.slice(0, 101).every((outcome) => outcome.success)).toBe(true);
    // The 99 the half not sent held: refused by the call of 200, sent no more.
    expect(
      written.slice(101).every((outcome) => outcome.errors[0]?.includes('Too many SOQL queries')),
    ).toBe(true);
    // A write the cancel ended says what the limit cost it all the same.
    expect(logged.at(-1)).toMatch(
      /^\[WARN\] insert Account: Ledger_Trigger hit .* sent 100 at a time/,
    );
  });

  it('stops sending again the rows a job refused for the limit once the run is cancelled: those not sent keep the job’s refusal, none is written twice', async () => {
    const org = limitOrg();
    const stop = new AbortController();
    org.hooks.answering = (rows) => {
      if (rows === 100) stop.abort();
    };
    const { writer } = limitWriter(org, { signal: stop.signal });
    const rows = accounts(250);

    const outcomes = await writer.insert('Account', rows, 200);

    // The job, its row on its own, the first half; the second half not sent.
    expect(org.jobs).toEqual([250]);
    expect(org.rest).toEqual([1, 100]);
    expect(outcomes).toHaveLength(250);
    const idOf = new Map(org.written.map(({ id, row }) => [row['Name'], id]));
    expect(org.written).toHaveLength(151);
    expect(idOf.size).toBe(151);
    // The row on its own, the half and the job's chunk of 50, each at its row.
    const written = [...rows.keys()].filter((i) => i < 101 || i >= 200);
    expect(
      written.every((i) => outcomes[i].success && outcomes[i].id === idOf.get(rows[i]['Name'])),
    ).toBe(true);
    // The 99 the half not sent held: the job's refusal, sent no more.
    expect(
      outcomes.slice(101, 200).every((outcome) => outcome.errors[0] === JOB_LIMIT_REFUSAL),
    ).toBe(true);
  });

  it('keeps each smaller call in the run as it goes and as it answers, one after the other', async () => {
    const org = limitOrg();
    const told: string[] = [];
    const { writer } = limitWriter(org, {
      calls: syncWriterCalls({
        sending: (object, rows) => {
          told.push(`sending ${object} ${rows}`);
        },
        answered: (object, ids) => told.push(`answered ${object} ${ids.length}`),
        writing: () => {},
      }),
    });

    await writer.insert('Account', accounts(200), 200);

    expect(told).toEqual([
      'sending Account 200',
      'answered Account 0',
      'sending Account 1',
      'answered Account 1',
      'sending Account 100',
      'answered Account 100',
      'sending Account 99',
      'answered Account 99',
    ]);
  });
});

describe('the calls of an upsert, and of a call tried again', () => {
  it("tells an upsert's calls to the hook it is given, beside the writer's own, as an insert tells them", async () => {
    const h = createHarness();
    const own: string[] = [];
    const given: string[] = [];
    const writer = new BulkDataWriter({
      ...h.deps,
      calls: {
        sending: (_object, op, rows) => {
          own.push(`sending ${op} ${rows}`);
        },
        answered: (_object, op, outcomes) => own.push(`answered ${op} ${outcomes.length}`),
      },
    });
    h.sobject.upsert.mockResolvedValue([
      { id: '001000000000001AAA', success: true, created: true, errors: [] },
      { id: '001000000000002AAA', success: true, created: false, errors: [] },
    ]);

    await writer.upsert('Account', 'Ext__c', makeRecords(2), 200, {
      sending: (_object, op, rows) => {
        given.push(`sending ${op} ${rows}`);
      },
      answered: (_object, op, outcomes, at) =>
        given.push(
          `answered ${op} ${outcomes.map((o) => o.created).join(',')} ${at ?? 'in order'}`,
        ),
    });

    expect(own).toEqual(['sending upsert 2', 'answered upsert 2']);
    expect(given).toEqual(['sending upsert 2', 'answered upsert true,false in order']);
  });

  it('says a call again before each try after the first, and keeps what it writes over once', async () => {
    // A call tried again after a wait writes long after the date its first
    // line gave it: a run stopped during its second try was dated by the
    // first, and the sweep of its removal looked a minute past that alone.
    const h = createHarness();
    const said: number[] = [];
    const before = vi.fn(async () => undefined);
    const writer = new BulkDataWriter({
      ...h.deps,
      retryConfig: { maxRetries: 1, initialDelay: 40, jitter: false },
      calls: syncWriterCalls(
        {
          sending: () => {
            said.push(Date.now());
          },
          answered: () => undefined,
          writing: () => undefined,
        },
        { before, answered: () => undefined },
      ),
    });
    let tries = 0;
    h.sobject.create.mockImplementation(async () => {
      if (tries++ === 0) {
        throw Object.assign(new Error('UNABLE_TO_LOCK_ROW'), { errorCode: 'UNABLE_TO_LOCK_ROW' });
      }
      return okResults(2);
    });

    await writer.insert('Contact', makeRecords(2), 2);

    expect(tries).toBe(2);
    expect(said).toHaveLength(2);
    expect(said[1] - said[0]).toBeGreaterThanOrEqual(30);
    expect(before).toHaveBeenCalledTimes(1);
  });
});
