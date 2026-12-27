/**
 * A field the target holds unique, whose value the run makes: a pseudonym, a
 * constant. The target refuses the row for the record that holds the value,
 * and names it: another person's, or the copy of another row. The row is
 * refused, never linked to it, and what hangs from it is held back with it.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { SyncOrchestrator } from './SyncOrchestrator.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { ConflictResolver } from './ConflictResolver.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { DeterministicPseudonymizer } from '../frozendataset/DeterministicPseudonymizer.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const SALT = 'a-team-salt-of-sixteen-characters';
const EMAIL = 'jane.roe@acme.example';
const PSEUDONYM = String(new DeterministicPseudonymizer(SALT).pseudonymize('email', EMAIL));

type Row = Record<string, unknown>;

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const [JANE, HER_CASE, THEIRS] = [fakeId('003', 1), fakeId('500', 1), fakeId('003', 800)];

const text = (name: string, more: Row = {}) => ({
  name,
  type: 'string',
  length: 80,
  createable: true,
  updateable: true,
  nillable: true,
  ...more,
});
const DESCRIBES = {
  Contact: targetWriteFieldsOf({
    name: 'Contact',
    fields: [
      text('LastName'),
      text('Email', { type: 'email', unique: true }),
      text('Code__c', { unique: true }),
    ],
  }),
  Case: targetWriteFieldsOf({
    name: 'Case',
    fields: [
      text('Origin'),
      { name: 'ContactId', type: 'reference', referenceTo: ['Contact'], createable: true },
    ],
  }),
};

const object = (
  objectApiName: 'Contact' | 'Case',
  overrides: Partial<SyncObjectConfig> = {},
): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: objectApiName === 'Contact' ? 0 : 1,
  ...overrides,
});

/**
 * A run of one contact and its case into a target that holds a contact of its
 * own, `holds`, and refuses a second record with a unique value of it.
 */
function runInto(holds: Row, contact: Partial<SyncObjectConfig> = {}, anonymize = true) {
  const source: Record<string, Row[]> = {
    Contact: [{ Id: JANE, LastName: 'Roe', Email: EMAIL, Code__c: 'C-9' }],
    Case: [{ Id: HER_CASE, Origin: 'Web', ContactId: JANE }],
  };
  const written: Record<string, Row[]> = {};
  const insert = async (name: string, rows: Row[]): Promise<OperationOutcome[]> =>
    rows.map((row, at) => {
      const field = ['Email', 'Code__c'].find((f) => row[f] && row[f] === holds[f]);
      if (name === 'Contact' && field) {
        return {
          success: false,
          errors: [
            `DUPLICATE_VALUE: duplicate value found: ${field} duplicates value on record with id: ` +
              THEIRS.slice(0, 15),
          ],
          existingId: THEIRS,
        };
      }
      (written[name] ??= []).push(row);
      return {
        id: fakeId(name === 'Contact' ? '003' : '500', 900 + at),
        success: true,
        errors: [],
      };
    });
  const describeTargetFields = async (name: string) => DESCRIBES[name as 'Contact' | 'Case'];
  const config: SyncConfig = {
    id: 'config-unique',
    name: 'Contacts',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects: [object('Contact', contact), object('Case')],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    keepContactPoints: true,
    anonymize,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const orchestrator = new SyncOrchestrator({
    dataSync: new DataSync({
      insert,
      update: async () => [],
      upsert: async (name, _key, rows) => insert(name, rows),
      delete: async () => [],
      describeTargetFields,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, { objectApiName }) =>
      source[objectApiName].map((row) => ({ ...row })),
    queryTarget: async () => [],
    findInTarget: async (_org, _object, field, keys) =>
      new Map(
        keys.flatMap((key) =>
          key === holds[field] ? [[String(key).toLowerCase(), 1] as const] : [],
        ),
      ),
    describeTargetFields,
    anonymization: {
      mode: 'standard',
      salt: async () => ({ salt: SALT, source: 'secretStorage' }),
    },
  });
  return { orchestrator, config, written };
}

/** What a run and its simulation come to for the contact and its case. */
async function outcomeOf({ orchestrator, config, written }: ReturnType<typeof runInto>) {
  const simulated = await orchestrator.simulate(config);
  const result = await orchestrator.execute(config);
  const counts = (o: { success?: number; insert?: number; failed?: number; refused?: number }) => [
    o.success ?? o.insert,
    o.failed ?? o.refused,
  ];
  expect(simulated.objects.map(counts)).toEqual(result.objectResults.map(counts));
  return { simulated, result, written };
}

describe('a unique value the run makes, which a record of the target holds', () => {
  it('leaves a contact refused on its pseudonym unlinked, and its case off another person’s record', async () => {
    const { simulated, result, written } = await outcomeOf(runInto({ Email: PSEUDONYM }));

    const [contact, cases] = result.objectResults;
    expect(contact).toMatchObject({ success: 0, failed: 1, skipped: 0 });
    expect(contact).not.toHaveProperty('linkedToExisting');
    expect(contact.errors.join(' ')).toContain(
      'Not linked to the record the target names, which may be another one: Email was not ' +
        'written as the source holds it. To have it written, exclude the field from the object.',
    );
    expect(written.Case).toBeUndefined();
    expect(cases.errors.join(' ')).toContain('PARENT_REFUSED: 1 Case record held back');

    expect(simulated.objects[0].notes.join(' ')).toContain(
      '1 record(s) hold a Email the target keeps unique, not written as the source holds it',
    );

    // The way out it names: without the field, the contact and its case go in.
    const without = runInto({ Email: PSEUDONYM }, { excludedFields: ['Email'] });
    await outcomeOf(without);
    expect(without.written.Case[0].ContactId).toBe(fakeId('003', 900));
  });

  it('links a contact refused on a value read from the source, the others anonymized, as ever', async () => {
    const { result, written } = await outcomeOf(runInto({ Code__c: 'C-9' }));

    expect(result.objectResults[0]).toMatchObject({
      failed: 0,
      skipped: 1,
      linkedToExisting: { records: 1 },
    });
    expect(written.Case[0].ContactId).toBe(THEIRS);
  });

  it('links one refused on the source’s value under another name, or in another case', async () => {
    const renamed = runInto(
      { Code__c: 'ROE' },
      {
        fieldMappings: [
          {
            sourceField: 'LastName',
            targetField: 'Code__c',
            type: 'rename',
            transformRules: [{ type: 'uppercase', config: {} }],
          },
        ],
      },
      false,
    );
    const { written } = await outcomeOf(renamed);
    expect(written.Case[0].ContactId).toBe(THEIRS);
  });

  it('links none on a value the configuration gives every row: a constant, an add-on', async () => {
    for (const contact of [
      {
        fieldMappings: [
          { sourceField: 'SAME', targetField: 'Code__c', type: 'constant' as const },
          { sourceField: 'LastName', targetField: 'LastName', type: 'direct' as const },
        ],
      },
      { addOnFields: [{ fieldApiName: 'Code__c', value: 'SAME', overwriteExisting: true }] },
    ]) {
      const { result, written } = await outcomeOf(runInto({ Code__c: 'SAME' }, contact, false));

      expect(result.objectResults[0]).toMatchObject({ failed: 1, skipped: 0 });
      expect(written.Case).toBeUndefined();
    }
  });

  it('links none of an upsert either, whose key found no record', async () => {
    const run = runInto({ Email: PSEUDONYM }, { operation: 'upsert', externalIdField: 'Code__c' });

    const result = await run.orchestrator.execute(run.config);

    expect(result.objectResults[0]).toMatchObject({ failed: 1, skipped: 0 });
    expect(run.written.Case).toBeUndefined();
  });
});
