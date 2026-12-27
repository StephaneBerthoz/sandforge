/**
 * What a Sync does of a row the target refuses for a phone number it holds
 * unique, of the range kept for fiction and held by the source: linked to the
 * record that holds it when that record carries the row's name, refused
 * otherwise. Through the real writer, over an org that refuses such a row as
 * Salesforce does (`DUPLICATE_VALUE`).
 */
import { describe, expect, it } from 'vitest';
import type { Connection } from 'jsforce';
import type { SyncObjectConfig } from '@sandforge/shared';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import { BulkDataWriter } from './BulkDataWriter.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { SyncRunLinks, type SyncWriteRun } from './syncRowPreparation.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { linkedByTheirNumber } from './uniqueNumberLinks.js';

const fakeId = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const HELD = fakeId(7);
const FICTIONAL = '+33 6 39 98 12 34';

/** An org whose contacts hold `Phone__c` unique, one named `heldBy` holding {@link FICTIONAL}. */
function orgHolding(heldBy: string) {
  const asked: string[] = [];
  const written: Record<string, unknown>[] = [];
  const answer = (row: Record<string, unknown>) => {
    if (row['Phone__c'] === FICTIONAL) {
      return {
        success: false,
        errors: [
          {
            statusCode: 'DUPLICATE_VALUE',
            message:
              'duplicate value found: Phone__c duplicates value on record with id: ' +
              HELD.slice(0, 15),
            fields: [],
          },
        ],
      };
    }
    written.push(row);
    return { success: true, id: fakeId(500 + written.length), errors: [] };
  };
  const connection = {
    sobject: () => ({
      create: async (rows: Record<string, unknown>[]) => rows.map(answer),
      upsert: async (rows: Record<string, unknown>[]) => rows.map(answer),
    }),
    query: async (soql: string) => {
      asked.push(soql);
      return { records: [{ Id: HELD, FirstName: null, LastName: heldBy }] };
    },
  };
  return { asked, written, connection };
}

/** Writes `sources` into `org`, and what the run was told as its calls answered. */
async function syncInto(
  org: ReturnType<typeof orgHolding>,
  sources: Record<string, unknown>[],
  config: Partial<SyncObjectConfig> = {},
  run: Partial<SyncWriteRun> = {},
) {
  const told: OperationOutcome[] = [];
  const writer = new BulkDataWriter({
    connection: org.connection as unknown as Connection,
    bulkExecutor: new BulkApiExecutor(200),
    bulkManager: new BulkApiManager(5),
    retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
    onProgress: () => {},
    log: () => {},
    keyPrefixOf: () => '003',
    splitOnLimits: true,
  });
  const dataSync = new DataSync({
    insert: (name, records, size, calls) => writer.insert(name, records, size, calls),
    upsert: (name, key, records, size, calls) => writer.upsert(name, key, records, size, calls),
    update: (name, records, size) => writer.update(name, records, size),
    delete: (name, ids, size) => writer.delete(name, ids, size),
    describeTargetFields: async (name) =>
      targetWriteFieldsOf({
        name,
        createable: true,
        updateable: true,
        fields: [
          { name: 'Id', type: 'id', createable: false, updateable: false, filterable: true },
          { name: 'LastName', type: 'string', createable: true, updateable: true },
          { name: 'Phone__c', type: 'phone', createable: true, updateable: true },
          { name: 'Key__c', type: 'string', createable: true, updateable: true, externalId: true },
        ],
      }),
  });
  const links = new SyncRunLinks();
  const { outcomes } = await dataSync.write(
    {
      objectApiName: 'Contact',
      operation: 'insert',
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 0,
      ...config,
    },
    sources,
    {
      links,
      sources,
      contactPoints: new ContactPointNeutralizer(),
      answered: (_places, outcomes) => told.push(...outcomes),
      ...run,
    },
  );
  return { outcomes, told, links };
}

const doe = { Id: fakeId(900), LastName: 'Doe', Phone__c: FICTIONAL };
const roe = { Id: fakeId(901), LastName: 'Roe', Phone__c: '+33 6 39 98 55 55' };

describe('a row refused for a fictional number the target holds unique', () => {
  it('is linked to the record that carries its name, asked in one request for the call', async () => {
    const org = orgHolding('Doe');

    const { outcomes, told, links } = await syncInto(org, [doe, roe]);

    expect(outcomes[0].existingId?.slice(0, 15)).toBe(HELD.slice(0, 15));
    expect(outcomes[1].success).toBe(true);
    expect(told).toHaveLength(2);
    expect(links.targetOf(doe.Id)?.slice(0, 15)).toBe(HELD.slice(0, 15));
    expect(org.asked).toHaveLength(1);
    expect(org.asked[0]).toMatch(/^SELECT Id, FirstName, LastName FROM Contact WHERE Id IN \('/);
  });

  it('is not put under another person who holds the number, and says what has it written', async () => {
    const org = orgHolding('Martin');

    const { outcomes, told, links } = await syncInto(org, [doe, roe]);

    expect(outcomes[0]).toMatchObject({ success: false });
    expect(outcomes[0].existingId).toBeUndefined();
    expect(outcomes[0].errors[0]).toContain("that record does not carry this one's name");
    expect(outcomes[0].errors[0]).toContain('exclude the field from the object');
    // Nor told to the run as linked as the call answered: what it keeps from one run to the next.
    expect(told.some(({ existingId }) => existingId !== undefined)).toBe(false);
    expect(links.targetOf(doe.Id)).toBeUndefined();

    // What it says to do has the row written.
    const without = { Id: doe.Id, LastName: doe.LastName };
    const again = await syncInto(orgHolding('Martin'), [without, roe]);
    expect(again.outcomes.map(({ success }) => success)).toEqual([true, true]);
  });

  it('is not either when an upsert creates it', async () => {
    const org = orgHolding('Martin');

    const { outcomes } = await syncInto(org, [{ ...doe, Key__c: 'K1' }], {
      operation: 'upsert',
      externalIdField: 'Key__c',
    });

    expect(outcomes[0].existingId).toBeUndefined();
    expect(outcomes[0].errors[0]).toContain("does not carry this one's name");
  });
});

describe('linkedByTheirNumber', () => {
  const refused = (field: string, code = 'DUPLICATE_VALUE: '): OperationOutcome => ({
    success: false,
    errors: [`${code}duplicate value found: ${field} duplicates value on record with id: ${HELD}`],
    existingId: HELD,
  });
  const reading = (outcomes: OperationOutcome[]) => {
    const asked: string[] = [];
    return linkedByTheirNumber(outcomes, {
      objectApiName: 'Contact',
      rowOf: () => ({
        sent: { LastName: 'Doe', Phone__c: FICTIONAL, Key__c: 'K1' },
        made: { LastName: 'Doe', Phone__c: FICTIONAL, Key__c: 'K1' },
        source: { LastName: 'Doe', Phone__c: FICTIONAL, Key__c: 'K1' },
        mappings: [],
        contactPoint: () => false,
      }),
      query: async (soql) => {
        asked.push(soql);
        throw new Error('INVALID_TYPE: no such object');
      },
    }).then((taken) => ({ taken, asked }));
  };

  it('reads nothing for a row refused on another value, linked as before', async () => {
    const { taken, asked } = await reading([refused('Key__c'), { success: true, errors: [] }]);

    expect(taken[0].existingId).toBe(HELD);
    expect(asked).toEqual([]);
  });

  it('links none when the target does not give the name', async () => {
    // As a REST call answers it, and as a Bulk API job writes it.
    const { taken, asked } = await reading([
      refused('Phone__c'),
      refused('Phone__c', 'DUPLICATE_VALUE:'),
    ]);

    expect(taken.map(({ existingId }) => existingId)).toEqual([undefined, undefined]);
    expect(taken[0].errors[0]).toContain('INVALID_TYPE');
    expect(taken[1].errors[0]).toContain('INVALID_TYPE');
    expect(asked).toHaveLength(1);
  });
});
