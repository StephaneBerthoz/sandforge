/**
 * What a run of Autopilot says of the emails and phone numbers it made
 * unreachable: those of the records the target took, in fields it lets a run
 * write. Counted as they were read, a run that wrote seven records said 2,158
 * values neutralized, and the phone a case shows of its contact, which nobody
 * may set, was counted among those written.
 */
import { describe, expect, it } from 'vitest';
import type { ApiName, ExecutionPlan } from '@sandforge/shared';
import { AutopilotExecutor, type AutopilotExecutorDeps } from './AutopilotExecutor.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import type { SmartAnonymizer } from './SmartAnonymizer.js';

/** Of each object, the fields of the target, and those a run may set. */
const FIELDS: Record<string, Array<{ name: string; type: string; createable?: false }>> = {
  Contact: [
    { name: 'LastName', type: 'string' },
    { name: 'Email', type: 'email' },
    { name: 'Phone', type: 'phone' },
  ],
  Case: [
    { name: 'Subject', type: 'string' },
    { name: 'SuppliedEmail', type: 'email' },
    // The phone of its contact, which Salesforce shows on the case.
    { name: 'ContactPhone', type: 'phone', createable: false },
  ],
};

/** The records of the source, by object. */
const SOURCE: Record<string, Array<Record<string, unknown>>> = {
  Contact: [1, 2, 3].map((n) => ({
    Id: `003S${n}`,
    LastName: `Doe ${n}`,
    Email: `jane${n}@acme.com`,
    Phone: `+1 415 555 010${n}`,
  })),
  Case: [1, 2].map((n) => ({
    Id: `500S${n}`,
    Subject: `Case ${n}`,
    SuppliedEmail: `jane${n}@acme.com`,
    ContactPhone: `+1 415 555 010${n}`,
  })),
};

/** Run contacts and cases into a target that answers `answer` of each record. */
async function run(answer: (record: Record<string, unknown>) => string | undefined) {
  const sent: Array<Record<string, unknown>> = [];
  const deps: AutopilotExecutorDeps = {
    query: async (object, after, size) =>
      (SOURCE[object] ?? [])
        .filter(({ Id }) => after === undefined || String(Id) > after)
        .slice(0, size)
        .map((record) => ({ ...record })),
    insert: async (_object, records) => {
      sent.push(...records.map((record) => ({ ...record })));
      return records.map((record, n) => {
        const refusal = answer(record);
        return refusal === undefined
          ? { id: `T${sent.length}${n}`, success: true, errors: [] }
          : { id: '', success: false, errors: [refusal] };
      });
    },
    anonymizer: { anonymize: (records: unknown) => records } as unknown as SmartAnonymizer,
    remapper: new RecordIdRemapper(),
    batchSize: 200,
    describeKeyPrefix: async (object) => (object === 'Contact' ? '003' : '500'),
    describeCreateableFields: async (object) =>
      new Set(FIELDS[object].filter((f) => f.createable !== false).map((f) => f.name)),
    describeFields: async (object) =>
      FIELDS[object].map(({ name, type, createable }) => ({
        name,
        type,
        queryable: true,
        createable: createable !== false,
        isReference: false,
      })),
  };
  const plan = {
    waves: [
      { order: 0, objects: ['Contact' as ApiName], dependsOn: [] },
      { order: 1, objects: ['Case' as ApiName], dependsOn: [0] },
    ],
    totalRecords: 5,
    batchSize: 200,
  } as unknown as ExecutionPlan;
  const result = await new AutopilotExecutor(deps).execute(
    plan,
    [],
    [],
    new Map([
      ['Contact', 3],
      ['Case', 2],
    ]),
  );
  const { fields = [], values } = result.contactPoints ?? {};
  return {
    sent,
    values,
    byField: Object.fromEntries(fields.map((f) => [`${f.objectApiName}.${f.field}`, f.values])),
  };
}

describe('AutopilotExecutor — what it counts of the emails and phone numbers', () => {
  it('counts no phone the target lets nobody write', async () => {
    const { sent, values, byField } = await run(() => undefined);

    expect(sent).toHaveLength(5);
    expect(sent.some((record) => 'ContactPhone' in record)).toBe(false);
    expect(byField).toEqual({ 'Contact.Email': 3, 'Contact.Phone': 3, 'Case.SuppliedEmail': 2 });
    expect(values).toBe(8);
  });

  it('counts those of the records written alone: none of a record refused, or linked to one the target holds', async () => {
    const { sent, values, byField } = await run(({ LastName }) =>
      LastName === 'Doe 1'
        ? 'REQUIRED_FIELD_MISSING: Required fields are missing: [Region__c]'
        : LastName === 'Doe 2'
          ? 'DUPLICATE_VALUE: duplicate value found: Ext__c duplicates value on record with id: ' +
            '003Fk00000MnOpQIAV'
          : undefined,
    );

    expect(sent).toHaveLength(5);
    expect(byField).toEqual({ 'Contact.Email': 1, 'Contact.Phone': 1, 'Case.SuppliedEmail': 2 });
    expect(values).toBe(4);
  });
});
