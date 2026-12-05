import { describe, it, expect, vi } from 'vitest';
import type { SeedTemplate } from '@sandforge/shared';
import { SeedOrchestrator } from './SeedOrchestrator';
import type { SeedOrchestratorDependencies } from './SeedOrchestrator';
import { SeedGrappeAdapter } from './SeedGrappeAdapter';
import { FieldMapper } from './FieldMapper';
import type { FieldMapperDependencies } from './FieldMapper';
import { FakerFallback } from './FakerFallback';
import { seedInsert, type SeedInsertConnection } from './seedInsert';
import { BulkApiManager } from '../../core/engine/BulkApiManager';
import { RetryableOperation } from '../../core/engine/RetryableOperation';

/*
 * What an object's result says of the calls the target's automation refused
 * for a Salesforce limit, read through the orchestrator as a run reads it: the
 * cost of the whole object once, its slices and the rows it sent again without
 * a field included.
 */

/** What the org answers each record of a call its trigger refused for the limit. */
const LIMIT_REFUSAL = {
  statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
  message: 'Ledger_Trigger: System.LimitException: Too many SOQL queries: 101',
  fields: [],
};

/** What a validation rule of the org answers a contact whose title it refuses. */
const TITLE_REFUSAL = {
  statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
  message: 'Title is not one we use.',
  fields: ['Title'],
};

/** The number of a contact the seed named `C-<n>`. */
function numberOf(record: Record<string, unknown>): number {
  return Number(String(record['LastName']).slice(2));
}

/**
 * An org whose contacts go through a validation rule, then a trigger that runs
 * a query per record, once for the whole call: the rule refuses a title on a
 * contact past the `titledUpTo`-th, and the trigger, past `above` records the
 * rule let through in one call, refuses all of them for the limit, nothing of
 * them written. An active duplicate rule watches contacts, so that however
 * many they are they go through REST.
 */
function ruleAndTriggerOrg({ above = 100, titledUpTo = Infinity } = {}) {
  const calls: number[] = [];
  let written = 0;
  const conn: SeedInsertConnection = {
    sobject: () => ({
      create: async (sent) => {
        calls.push(sent.length);
        const refusedByRule = (record: Record<string, unknown>): boolean =>
          'Title' in record && numberOf(record) > titledUpTo;
        const through = sent.filter((record) => !refusedByRule(record)).length;
        return sent.map((record) => {
          if (refusedByRule(record)) return { success: false, errors: [TITLE_REFUSAL] };
          if (through > above) return { success: false, errors: [LIMIT_REFUSAL] };
          written++;
          return { success: true, id: `003${String(written).padStart(12, '0')}AAA` };
        });
      },
    }),
    query: async () => ({ records: [{ SobjectType: 'Contact' }] }),
    bulk2: {
      createJob: () => {
        throw new Error('contacts a duplicate rule watches open no job');
      },
    },
  };
  return { conn, calls, written: () => written };
}

/** The deps of a run that writes through the seed's own write path into `conn`. */
function depsOver(
  conn: SeedInsertConnection,
  extra: Partial<SeedOrchestratorDependencies> = {},
): SeedOrchestratorDependencies {
  const signal = new AbortController().signal;
  return {
    validator: {
      validate: vi.fn().mockReturnValue({ valid: true, errors: [], warnings: [] }),
    } as unknown as SeedOrchestratorDependencies['validator'],
    planBuilder: { build: vi.fn() } as unknown as SeedOrchestratorDependencies['planBuilder'],
    fieldMapper: new FieldMapper({
      aiGenerator: { generate: vi.fn() } as unknown as FieldMapperDependencies['aiGenerator'],
      fakerFallback: new FakerFallback(),
    }),
    referenceLinker: {
      resolveInsertOrder: vi.fn((objects: SeedTemplate['objects']) => objects),
    } as unknown as SeedOrchestratorDependencies['referenceLinker'],
    insert: seedInsert({
      conn,
      bulkThreshold: 200,
      bulkManager: new BulkApiManager(5),
      retry: new RetryableOperation({ retryConfig: { maxRetries: 0 }, signal }),
      signal,
      label: 'seed:execute op-1',
      log: () => {},
      onProgress: () => {},
    }),
    generateId: vi.fn().mockReturnValue('op-1'),
    now: vi.fn().mockReturnValue('2026-12-05T10:00:00Z'),
    ...extra,
  };
}

/** A template of `count` contacts named `C-1`…, with a title when `titled`. */
function contacts(count: number, titled = false): SeedTemplate {
  return {
    id: 'tpl',
    name: 'Contacts',
    description: '',
    version: 1,
    strategy: 'faker',
    objects: [
      {
        objectApiName: 'Contact',
        recordCount: count,
        fieldRules: [
          {
            fieldApiName: 'LastName',
            ruleType: 'sequence',
            config: { sequencePrefix: 'C-', sequenceStart: 1 },
          },
          ...(titled
            ? [{ fieldApiName: 'Title', ruleType: 'static' as const, config: { staticValue: 'X' } }]
            : []),
        ],
        excludedFields: [],
        insertOrder: 0,
        batchSize: 200,
      },
    ],
    tags: [],
    createdAt: '2026-12-05T00:00:00Z',
    updatedAt: '2026-12-05T00:00:00Z',
  };
}

/** The lines of an object's result that say what a limit cost. */
function limitLines(errors: readonly string[]): string[] {
  return errors.filter((line) => line.includes('hit Too many SOQL queries'));
}

describe('an object whose calls a limit of the target refused, as its result says it', () => {
  it('says the cost of the rows sent again without a field, which only then met the limit', async () => {
    // 150 of 200 refused on their title; sent again without it, the 150 are
    // more than the trigger takes in one call.
    const org = ruleAndTriggerOrg({ titledUpTo: 50 });

    const result = await new SeedOrchestrator(depsOver(org.conn)).execute(
      contacts(200, true),
      'org',
    );

    expect(org.calls).toEqual([200, 150, 1, 75, 74]);
    const [contact] = result.objectResults;
    expect(contact.recordsCreated).toBe(200);
    expect(contact.recordsFailed).toBe(0);
    expect(limitLines(contact.errors)).toEqual([
      'Contact: Ledger_Trigger hit Too many SOQL queries on a call of 150: sent 75 at a time, ' +
        '3 calls more.',
    ]);
  });

  it('says the cost of an object written in three partitions once, for all of them', async () => {
    const org = ruleAndTriggerOrg();
    const deps = depsOver(org.conn, {
      grappeAdapter: new SeedGrappeAdapter(() => 'gid', 400),
      grappeConfig: {
        enabled: true,
        autoActivateThreshold: 1,
        grappeSize: 400,
      } as SeedOrchestratorDependencies['grappeConfig'],
    });

    const result = await new SeedOrchestrator(deps).execute(contacts(1_200), 'org');

    expect(org.written()).toBe(1_200);
    const [contact] = result.objectResults;
    expect(contact.recordsCreated).toBe(1_200);
    expect(limitLines(contact.errors)).toEqual([
      'Contact: Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 100 at a time, ' +
        '8 calls more.',
    ]);
  });
});
