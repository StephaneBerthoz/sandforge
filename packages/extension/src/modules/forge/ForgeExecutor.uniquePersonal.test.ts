import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
} from './ForgeExecutor.js';
import { runAnonymization } from './ForgeAnonymizer.js';
import { canonicalRecordId } from '../../core/common/existingRecordMatch.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A personal field the target holds unique, or one an upsert matches its
 * records on, against a target that refuses a value one of its records holds
 * as Salesforce does: `DUPLICATE_VALUE`, naming that record, which the writer
 * links the row to. Anonymized with one value for every row, three people of
 * the source became one record of the target.
 */

type Row = Record<string, unknown>;

const SSNS = ['123-45-6789', '987-65-4321', '555-44-3333'];

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: false,
  type: 'string',
  ...more,
});

/** Contact's fields as both orgs describe them: `Customer_SSN__c` held unique, an External ID when `keyed`. */
function contactFields(keyed: boolean): FieldInfo[] {
  return [
    field('Id', { createable: false, updateable: false, type: 'id' }),
    field('LastName'),
    field('Customer_SSN__c', { length: 11, unique: true, ...(keyed ? { externalId: true } : {}) }),
  ];
}

/** An 18-character id of a contact, numbered `n` in `org`. */
function contactId(org: 'S' | 'T', n: number): string {
  const id = canonicalRecordId(`003${org}${String(n).padStart(11, '0')}`);
  if (!id) throw new Error('no id');
  return id;
}

/** Three contacts of the source, each with a social security number of their own. */
const SOURCE: Row[] = SSNS.map((ssn, i) => ({
  Id: contactId('S', i + 1),
  LastName: `Person ${i + 1}`,
  Customer_SSN__c: ssn,
}));

function node(): ForgeGraphNode {
  return {
    objectApiName: 'Contact',
    recordCount: SOURCE.length,
    fieldCount: 3,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: ['LastName', 'Customer_SSN__c'],
    anonymizeFields: ['LastName', 'Customer_SSN__c'],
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

/** The anonymization a run of `GRAPH` is given, as the panel and the command line build it. */
function anonymization(): ExecuteOptions['anonymization'] {
  return runAnonymization(true, GRAPH);
}

/**
 * A target that holds each unique field's values once, case aside, as
 * Salesforce does: an insert of a value one of its records holds is refused
 * `DUPLICATE_VALUE`, naming that record; an upsert writes over the record its
 * key matches, and creates one otherwise.
 */
function uniqueTarget(keyed: boolean) {
  const records = new Map<string, Row>();
  let created = 0;
  const unique = contactFields(keyed)
    .filter((f) => f.unique === true)
    .map((f) => f.name);
  const holderOf = (row: Row): { field: string; id: string } | undefined => {
    for (const name of unique) {
      const value = row[name];
      if (typeof value !== 'string' || value === '') continue;
      for (const [id, held] of records) {
        if (String(held[name] ?? '').toLowerCase() === value.toLowerCase())
          return { field: name, id };
      }
    }
    return undefined;
  };
  const create = (row: Row): string => {
    created++;
    const id = contactId('T', created);
    records.set(id, { ...row });
    return id;
  };
  return {
    records,
    insertRecords: vi.fn(async (_org: string, _object: string, rows: Row[]) =>
      rows.map((row) => {
        const holder = holderOf(row);
        if (holder) {
          return {
            id: '',
            success: false,
            errors: [
              `DUPLICATE_VALUE: duplicate value found: ${holder.field} duplicates value on ` +
                `record with id: ${holder.id}`,
            ],
          };
        }
        return { id: create(row), success: true, errors: [] };
      }),
    ),
    upsertRecords: vi.fn(async (_org: string, _object: string, key: string, rows: Row[]) =>
      rows.map((row) => {
        const held = [...records].find(([, record]) => record[key] === row[key]);
        if (held) {
          Object.assign(held[1], row);
          return { id: held[0], success: true, created: false, errors: [] };
        }
        return { id: create(row), success: true, created: true, errors: [] };
      }),
    ),
  };
}

/** A run of `GRAPH` from the source above into `target`, with its own executor: its own key. */
async function run(
  target: ReturnType<typeof uniqueTarget>,
  keyed: boolean,
  options: ExecuteOptions = {},
  more: Partial<ForgeExecutorDeps> = {},
) {
  const deps: ForgeExecutorDeps = {
    describeFields: vi.fn(async () => contactFields(keyed)),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      if (org === 'src') return SOURCE.map((row) => ({ ...row }));
      // A simulation asks the target whether it holds a row's unique value.
      const asked = /^SELECT (\w+) FROM Contact WHERE \1 IN \((.*)\)$/.exec(soql);
      if (!asked) return [];
      const values = new Set(asked[2].split(', ').map((v) => v.slice(1, -1).toLowerCase()));
      return [...target.records.values()].filter((r) =>
        values.has(String(r[asked[1]] ?? '').toLowerCase()),
      );
    }),
    insertRecords: target.insertRecords,
    ...(options.upsertMode === 'auto' ? { upsertRecords: target.upsertRecords } : {}),
    ...more,
  };
  const events: ForgeProgressEvent[] = [];
  const summary = await new ForgeExecutor(deps).execute(
    GRAPH,
    'src',
    'tgt',
    (event) => events.push(event),
    { anonymization: anonymization(), ...options },
  );
  return { summary, events };
}

describe('a personal field the target holds unique', () => {
  it('goes to three records of the target for three people, none linked to another', async () => {
    const target = uniqueTarget(false);

    const { summary } = await run(target, false);

    expect(summary.successCount).toBe(3);
    expect(summary.linkedCount).toBe(0);
    expect(summary.failedCount).toBe(0);
    expect(target.records.size).toBe(3);
    const written = [...target.records.values()].map((r) => r['Customer_SSN__c']);
    expect(new Set(written).size).toBe(3);
    for (const value of written) {
      expect(SSNS).not.toContain(value);
      expect(value).not.toBe('[REDACTED]');
    }
    // Each source person is mapped to a record of their own.
    expect(new Set(Object.values(summary.remapTable ?? {})).size).toBe(3);
  });

  it('is counted by a dry run as three records to insert, none linked', async () => {
    const target = uniqueTarget(false);

    const { summary } = await run(target, false, { dryRun: true });

    expect(summary.wouldInsertCount).toBe(3);
    expect(summary.linkedCount).toBe(0);
    expect(target.insertRecords).not.toHaveBeenCalled();
  });

  it('is counted refused by a dry run, never linked, when an anonymizer writes one value in it', async () => {
    const target = uniqueTarget(false);
    const constant = (request: { records: Row[] }): Row[] =>
      request.records.map((row) => ({ ...row, Customer_SSN__c: '[REDACTED]' }));

    const { summary, events } = await run(target, false, { dryRun: true }, { anonymize: constant });

    expect(summary.linkedCount).toBe(0);
    expect(summary.wouldInsertCount).toBe(1);
    expect(summary.failedCount).toBe(2);
    expect(events.map((e) => e.message)).toContainEqual(
      expect.stringMatching(
        /^\[dry-run\] Contact: 2 would be refused, the value the anonymization wrote in Customer_SSN__c/,
      ),
    );
  });
});

describe('a personal External ID a run upserts by', () => {
  it('is written as read, the key chosen on it, and the rest of the row anonymized', async () => {
    const target = uniqueTarget(true);

    const { summary } = await run(target, true, { upsertMode: 'auto' });

    expect(target.upsertRecords).toHaveBeenCalledTimes(1);
    expect(target.upsertRecords.mock.calls[0]?.[2]).toBe('Customer_SSN__c');
    const written = [...target.records.values()];
    expect(written.map((r) => r['Customer_SSN__c']).sort()).toEqual([...SSNS].sort());
    expect(written.some((r) => /^Person \d$/.test(String(r['LastName'])))).toBe(false);
    // What the run says it anonymized leaves the key out: it went as read.
    expect(summary.anonymizedAsWritten).toEqual([
      { objectApiName: 'Contact', fields: ['LastName'] },
    ]);
  });

  it('is matched by a second run, which writes over the three records instead of adding three', async () => {
    const target = uniqueTarget(true);

    const first = await run(target, true, { upsertMode: 'auto' });
    const second = await run(target, true, { upsertMode: 'auto' });

    expect(first.summary.successCount).toBe(3);
    expect(second.summary.successCount).toBe(0);
    expect(second.summary.updatedCount).toBe(3);
    expect(target.records.size).toBe(3);
  });
});
