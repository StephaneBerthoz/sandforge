import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { ExecuteOptions, FieldInfo, ForgeExecutorDeps } from './ForgeExecutor.js';
import { runAnonymization } from './ForgeAnonymizer.js';
import { notLinkedNote, personalFieldsWithKeys } from './uniquePersonalFields.js';
import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';
import { canonicalRecordId, toSaveOutcomes } from '../../core/common/existingRecordMatch.js';
import { writeAsTheOrg } from '../../test/realDescribes.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * An asset whose account the clone never reached, copied from the source by
 * the run, which anonymizes the account's social security number: a text the
 * target holds unique. The method left the number as read — as a draw does,
 * one time in 36, on a field of one character — and the target holds that
 * number under the copy of another person, which a first clone wrote. Told
 * by its value alone, the number went for one written as read, and the asset
 * went under that person's account.
 */

type Row = Record<string, unknown>;

/** An 18-character id of the object `prefix` stands for, numbered `n` in an org. */
function idOf(prefix: string, org: 'SR' | 'TG', n: number): string {
  const id = canonicalRecordId(`${prefix}${org}${String(n).padStart(10, '0')}`);
  if (!id) throw new Error('no id');
  return id;
}

const ASSET = idOf('02i', 'SR', 1);
const ACCOUNT = idOf('001', 'SR', 1);
const ANOTHERS = idOf('001', 'TG', 1);
const SSN = 'Customer_SSN__c';

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: false,
  type: 'string',
  ...more,
});

const FIELDS: Record<string, FieldInfo[]> = {
  Asset: [
    field('Id', { type: 'id' }),
    field('Name'),
    field('AccountId', {
      type: 'reference',
      isReference: true,
      referenceTo: ['Account'],
      nillable: false,
    }),
  ],
  Account: [field('Id', { type: 'id' }), field('Name'), field(SSN, { length: 1, unique: true })],
};

const PREFIX: Record<string, string> = { Account: '001', Asset: '02i' };

function asset(): ForgeGraphNode {
  return {
    objectApiName: 'Asset',
    recordCount: 1,
    fieldCount: FIELDS.Asset.length,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: FIELDS.Asset.length - 1,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'rest',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [asset()],
  edges: [],
  totalRecords: 1,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** The run's anonymization as the command line builds it: the account's number is personal. */
function options(): ExecuteOptions {
  const detect = (fields: Parameters<typeof personalFieldsByApiName>[1]): string[] =>
    personalFieldsByApiName(new PIIDetector(), fields);
  return {
    expandOrphanParents: true,
    anonymization: runAnonymization(true, GRAPH, {}, (fields) =>
      personalFieldsWithKeys(detect, fields),
    ),
  };
}

/** A method that leaves every value as read, as a draw that fell on it does. */
const asRead = (request: { records: Row[] }): Row[] => request.records.map((row) => ({ ...row }));

/**
 * The source, and a target holding another person's account under the
 * number `a`, that refuses as the org does: a field the catalogue of real
 * describes says no user sets; a row without a field it requires,
 * `REQUIRED_FIELD_MISSING` — an asset without its account; and a number one
 * of its accounts holds, `DUPLICATE_VALUE` naming that account in the words
 * a real target refused a copy with.
 */
function orgs() {
  const records = new Map<string, Row>([[ANOTHERS, { Name: 'Other', [SSN]: 'a' }]]);
  const inserted: Array<{ object: string; rows: Row[] }> = [];
  let next = 100;
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? []),
    describeObject: vi.fn(async (_org: string, object: string) => ({
      keyPrefix: PREFIX[object] ?? '',
      recordTypes: [],
    })),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      if (org !== 'src') return [];
      if (/FROM Asset\b/.test(soql)) return [{ Id: ASSET, Name: 'Van', AccountId: ACCOUNT }];
      if (/FROM Account\b/.test(soql)) return [{ Id: ACCOUNT, Name: 'Acme', [SSN]: 'a' }];
      return [];
    }),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Row[]) => {
      inserted.push({ object, rows: rows.map((row) => ({ ...row })) });
      return toSaveOutcomes(
        rows.map((row) => {
          const refused = writeAsTheOrg(
            object,
            'create',
            row,
            { mode: 'refuse' },
            { fake: 'orgs' },
          );
          if (refused) return { success: false, errors: [refused] };
          const missing = (FIELDS[object] ?? [])
            .filter((f) => f.createable && f.nillable === false && row[f.name] == null)
            .map((f) => f.name);
          if (missing.length > 0) {
            return {
              success: false,
              errors: [
                {
                  statusCode: 'REQUIRED_FIELD_MISSING',
                  message: `Required fields are missing: [${missing.join(', ')}]`,
                  fields: missing,
                },
              ],
            };
          }
          const value = row[SSN];
          const holder =
            object === 'Account' && typeof value === 'string'
              ? [...records].find(([, held]) => String(held[SSN]).toLowerCase() === value)
              : undefined;
          if (holder) {
            return {
              success: false,
              errors: [
                {
                  statusCode: 'DUPLICATE_VALUE',
                  message: `duplicate value found: ${SSN} duplicates value on record with id: ${holder[0]}`,
                  fields: [],
                },
              ],
            };
          }
          const id = idOf(PREFIX[object] ?? '02i', 'TG', ++next);
          records.set(id, { ...row });
          return { id, success: true, errors: [] };
        }),
        object,
      );
    }),
    anonymize: asRead,
  } satisfies ForgeExecutorDeps;
  return { deps, inserted };
}

describe('ForgeExecutor, a parent whose anonymized number fell on the value read', () => {
  it('is refused, never linked, and the asset goes under no other person’s account', async () => {
    const { deps, inserted } = orgs();

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      options(),
    );

    expect(inserted.find(({ object }) => object === 'Account')?.rows).toEqual([
      { Name: 'Acme', [SSN]: 'a' },
    ]);
    expect(summary.remapTable[ACCOUNT]).toBeUndefined();
    const assets = inserted.filter(({ object }) => object === 'Asset').flatMap((c) => c.rows);
    expect(assets.filter((row) => row['AccountId'] === ANOTHERS)).toEqual([]);
    expect(
      summary.errors.find((e) => e.objectApiName === '__expandOrphanParents__')?.samples[0]
        .messages,
    ).toEqual([
      `DUPLICATE_VALUE: duplicate value found: ${SSN} duplicates value on record with id: ${ANOTHERS}`,
      notLinkedNote(SSN),
    ]);
    // Without its account, as under any parent refused: counted failed.
    expect(assets).toEqual([{ Name: 'Van' }]);
    expect(summary.failedCount).toBe(1);
  });
});
