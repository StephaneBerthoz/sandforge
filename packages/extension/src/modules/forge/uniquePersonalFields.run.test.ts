import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { FieldInfo, ForgeExecutorDeps } from './ForgeExecutor.js';
import { runAnonymization } from './ForgeAnonymizer.js';
import { canonicalRecordId, toSaveOutcomes } from '../../core/common/existingRecordMatch.js';
import { writeAsTheOrg } from '../../test/realDescribes.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The dry run of a clone that anonymizes a field the target holds unique, of
 * one character, into a target whose records hold every value such a field
 * takes: a first clone wrote them. The run refuses each of its rows, never
 * linked to the record of another person; its dry run counted them refused,
 * and gave their gap as a warning the run goes on through by default.
 */

type Row = Record<string, unknown>;

const SSN = 'Customer_SSN__c';
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** An 18-character id of a contact, numbered `n` in an org. */
function contactId(org: 'SR' | 'TG', n: number): string {
  const id = canonicalRecordId(`003${org}${String(n).padStart(10, '0')}`);
  if (!id) throw new Error('no id');
  return id;
}

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: false,
  type: 'string',
  ...more,
});

const FIELDS: FieldInfo[] = [
  field('Id', { type: 'id' }),
  field('LastName'),
  field(SSN, { length: 1, unique: true }),
];

const SOURCE: Row[] = ['a', 'b', 'c'].map((value, i) => ({
  Id: contactId('SR', i + 1),
  LastName: `Person ${i + 1}`,
  [SSN]: value,
}));

function node(): ForgeGraphNode {
  return {
    objectApiName: 'Contact',
    recordCount: SOURCE.length,
    fieldCount: FIELDS.length,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: ['LastName', SSN],
    anonymizeFields: ['LastName', SSN],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 2,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'rest',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [node()],
  edges: [],
  totalRecords: SOURCE.length,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/**
 * The source's contacts, and a target holding a contact of another person
 * under every value of the field, that answers a simulation's question on a
 * unique value as the org does and refuses a write as the catalogue of real
 * describes says the org refuses it.
 */
function orgs(): ForgeExecutorDeps {
  const held: Row[] = [...ALPHABET].map((value, i) => ({
    Id: contactId('TG', i + 1),
    LastName: `Other ${i}`,
    [SSN]: value,
  }));
  return {
    describeFields: vi.fn(async () => FIELDS),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      if (org === 'src') return SOURCE.map((row) => ({ ...row }));
      const asked = /^SELECT (\w+) FROM Contact WHERE \1 IN \((.*)\)$/.exec(soql);
      if (!asked) return [];
      const values = new Set(asked[2].split(', ').map((v) => v.slice(1, -1).toLowerCase()));
      return held.filter((row) => values.has(String(row[asked[1]] ?? '').toLowerCase()));
    }),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Row[]) =>
      toSaveOutcomes(
        rows.map((row) => {
          const refused = writeAsTheOrg(
            object,
            'create',
            row,
            { mode: 'refuse' },
            { fake: 'orgs' },
          );
          return refused ? { success: false, errors: [refused] } : { success: true, errors: [] };
        }),
        object,
      ),
    ),
  };
}

describe('the dry run of rows whose anonymized unique value the target holds', () => {
  it('gives their gap as one that will refuse rows, with no decision taken for the user', async () => {
    const deps = orgs();

    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      dryRun: true,
      anonymization: runAnonymization(true, GRAPH),
    });

    expect(deps.insertRecords).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ wouldInsertCount: 0, linkedCount: 0, failedCount: 3 });
    const gap = summary.gaps?.find((g) => g.kind === 'unique_value_collision');
    expect(gap).toMatchObject({
      severity: 'blocking',
      objectApiName: 'Contact',
      field: SSN,
      rows: 3,
      detail: { colliding: 3, notLinked: true },
      decisions: ['exclude_object', 'ignore'],
    });
    expect(gap).not.toHaveProperty('defaultDecision');
  });
});
