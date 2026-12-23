import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  ExecutionSummary,
  FieldInfo,
  ForgeExecutorDeps,
} from './ForgeExecutor.js';
import { runAnonymization } from './ForgeAnonymizer.js';
import { canonicalRecordId } from '../../core/common/existingRecordMatch.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A clone in the mode everything reads the short texts no rule names for the
 * personal data they hold: a contact's IBAN and name typed in a reference
 * field went to the target as read. Its keys go as read: an External ID, a
 * field the org holds unique.
 */

type Row = Record<string, unknown>;

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: false,
  type: 'string',
  ...more,
});

const FIELDS: FieldInfo[] = [
  field('Id', { createable: false, updateable: false, type: 'id' }),
  field('LastName', { length: 80 }),
  field('Reference__c', { length: 255 }),
  field('Order_Number__c', { length: 20 }),
  field('Legacy_Key__c', { length: 80, externalId: true }),
  field('Badge__c', { length: 40, unique: true }),
];

const SOURCE_ID = canonicalRecordId('003S00000000001')!;

/** A contact of the source: his IBAN and his name in a reference field, his keys beside. */
const SOURCE: Row[] = [
  {
    Id: SOURCE_ID,
    LastName: 'Quenneville',
    Reference__c: 'FR76 3000 6000 0112 3456 7890 189 Quenneville',
    Order_Number__c: '0123456789',
    Legacy_Key__c: 'jo@corp-sample.test',
    Badge__c: 'FR7630006000011234567890189',
  },
];

const NODE: ForgeGraphNode = {
  objectApiName: 'Contact',
  recordCount: 1,
  fieldCount: FIELDS.length,
  status: 'idle',
  progress: 0,
  included: true,
  piiFields: ['LastName'],
  anonymizeFields: ['LastName'],
  level: 0,
  successCount: 0,
  failureCount: 0,
  errors: [],
  createableFieldCount: FIELDS.length - 1,
  estimatedSizeMB: 0,
  estimatedApiCalls: 0,
  batchStrategy: 'rest',
};

const GRAPH: ForgeGraph = {
  nodes: [NODE],
  edges: [],
  totalRecords: 1,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** A run of `graph` in `mode`: the rows the target was sent, and what the run said. */
async function runOf(
  graph: ForgeGraph,
  mode: 'standard' | 'everything',
  inTarget: FieldInfo[] = FIELDS,
  { fields = FIELDS, rows = SOURCE }: { fields?: FieldInfo[]; rows?: Row[] } = {},
): Promise<{ sent: Row[]; summary: ExecutionSummary }> {
  const sent: Row[] = [];
  const deps: ForgeExecutorDeps = {
    describeFields: vi.fn(async (org: string) => (org === 'tgt' ? inTarget : fields)),
    queryRecords: vi.fn(async (org: string) =>
      org === 'src' ? rows.map((row) => ({ ...row })) : [],
    ),
    insertRecords: vi.fn(async (_org: string, _object: string, rows: Row[]) =>
      rows.map((row, at) => {
        sent.push(row);
        return {
          id: canonicalRecordId(`003T0000000000${at + 1}`)!,
          success: true,
          errors: [],
        };
      }),
    ),
  };
  const options: ExecuteOptions = {
    anonymization: runAnonymization(true, graph, {}, () => [], mode),
  };
  const summary = await new ForgeExecutor(deps).execute(
    graph,
    'src',
    'tgt',
    () => undefined,
    options,
  );
  return { sent, summary };
}

/** A run of `GRAPH` in `mode`, and the rows the target was sent. */
async function run(mode: 'standard' | 'everything'): Promise<Row[]> {
  return (await runOf(GRAPH, mode)).sent;
}

describe('a clone in the mode everything', () => {
  it('takes the IBAN and the name out of a reference field, and sends its codes and keys as read', async () => {
    const [row] = await run('everything');

    expect(row.LastName).not.toBe('Quenneville');
    expect(row.Reference__c).toBe(`[IBAN] ${String(row.LastName)}`);
    expect(row.Order_Number__c).toBe('0123456789');
    expect(row.Legacy_Key__c).toBe('jo@corp-sample.test');
    expect(row.Badge__c).toBe('FR7630006000011234567890189');
  });

  it('names apart in its result the short texts it read, by object, under their source names', async () => {
    const { summary } = await runOf(GRAPH, 'everything');

    expect(summary.shortTexts).toEqual([
      { objectApiName: 'Contact', fields: ['Order_Number__c', 'Reference__c'] },
    ]);
    expect(summary.anonymizedAsWritten).toEqual([
      { objectApiName: 'Contact', fields: ['LastName'] },
    ]);
    expect((await runOf(GRAPH, 'standard')).summary).not.toHaveProperty('shortTexts');
  });

  it('keeps no empty entry of an object it anonymized no field of, whose short texts it read', async () => {
    const graph: ForgeGraph = {
      ...GRAPH,
      nodes: [{ ...NODE, piiFields: [], anonymizeFields: [] }],
    };
    const { sent, summary } = await runOf(graph, 'everything');

    expect(sent[0]?.Reference__c).toBe('[IBAN] Quenneville');
    expect(summary.anonymizedAsWritten).toEqual([]);
    expect(summary.shortTexts).toEqual([
      { objectApiName: 'Contact', fields: ['Order_Number__c', 'Reference__c'] },
    ]);
  });

  it('names apart what the target has no field for, which no row carried: neither anonymized nor read', async () => {
    const graph: ForgeGraph = {
      ...GRAPH,
      nodes: [{ ...NODE, anonymizeFields: ['LastName', 'Badge__c'] }],
    };
    const inTarget = FIELDS.filter(({ name }) => name !== 'Badge__c' && name !== 'Reference__c');

    const { sent, summary } = await runOf(graph, 'everything', inTarget);

    expect(Object.keys(sent[0]!).sort()).toEqual(['LastName', 'Legacy_Key__c', 'Order_Number__c']);
    expect(summary.anonymizedAsWritten).toEqual([
      { objectApiName: 'Contact', fields: ['LastName'], notInTarget: ['Badge__c'] },
    ]);
    expect(summary.shortTexts).toEqual([{ objectApiName: 'Contact', fields: ['Order_Number__c'] }]);
  });

  it('takes the phone of the record out of its texts as the source holds it, though the clone makes it fictional first', async () => {
    // Live, the clone wrote a fictional number over the phone, looked for that
    // one in the description, and left the contact's own in it: a clone without
    // `--keep-contact-points` writes its contact points before it anonymizes.
    const fields = [
      ...FIELDS,
      field('Phone', { type: 'phone', length: 40 }),
      field('MobilePhone', { type: 'phone', length: 40 }),
      field('Fax', { type: 'phone', length: 40 }),
      field('Description', { type: 'textarea', length: 32000 }),
    ];
    const personal = ['LastName', 'Phone', 'MobilePhone', 'Fax', 'Description'];
    const graph: ForgeGraph = {
      ...GRAPH,
      nodes: [{ ...NODE, piiFields: personal, anonymizeFields: personal }],
    };
    const rows = [
      {
        ...SOURCE[0],
        Reference__c: 'tel01713920012',
        Phone: '0171/3920012',
        MobilePhone: '(555) 010-4477 x12',
        // Left out of the copy, it is still the number of the person.
        Fax: '0171/3920099',
        Description:
          'Rufen Sie 0171/3920012 an, tel01713920012, (555) 010-4477 x12, Fax 0171/3920099.',
      },
    ];
    const inTarget = fields.filter(({ name }) => name !== 'Fax');

    const { sent } = await runOf(graph, 'everything', inTarget, { fields, rows });

    const [row] = sent;
    expect(row?.Phone).toMatch(/3998/);
    const written = `${String(row?.Description)} ${String(row?.Reference__c)}`;
    for (const left of ['0171/3920012', '01713920012', '010-4477', 'x12', '3920099']) {
      expect(written).not.toContain(left);
    }
    expect(row?.Description).toMatch(/^Rufen Sie \S.* an, tel/);
  });

  it('leaves a short text as read in the mode standard', async () => {
    const [row] = await run('standard');

    expect(row.LastName).not.toBe('Quenneville');
    expect(row.Reference__c).toBe('FR76 3000 6000 0112 3456 7890 189 Quenneville');
  });
});
