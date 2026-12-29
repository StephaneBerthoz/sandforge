import { describe, expect, it, vi } from 'vitest';
import type { ApiName, AutopilotAnonymizationRule, ExecutionPlan } from '@sandforge/shared';
import type { SaveOutcome } from '../../core/common/existingRecordMatch.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import { AutopilotExecutor, type InsertFn, type QueryFn } from './AutopilotExecutor.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import { SmartAnonymizer } from './SmartAnonymizer.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const COUNT = 200;
const CONTACT = 'Contact' as ApiName;

/** The contacts of the source, each with a passport number of its own. */
const CONTACTS = Array.from({ length: COUNT }, (_, n) => ({
  Id: `003${String(n).padStart(12, '0')}AAA`,
  LastName: 'Doe',
  Passport__c: `FR-${String(n).padStart(6, '0')}-X`,
}));

/** What the source's describe drew: it does not hold the field unique, and the rule does not say so. */
const RULE: AutopilotAnonymizationRule = {
  objectApiName: CONTACT,
  fieldApiName: 'Passport__c',
  method: 'redact',
  piiCategory: 'PII',
  aiConfidence: 1,
  userOverridden: false,
  fieldType: 'string',
  fieldLength: 40,
};

const PLAN: ExecutionPlan = {
  waves: [{ order: 0, objects: [CONTACT], dependsOn: [] }],
  totalRecords: COUNT,
  estimatedDurationSec: 1,
  estimatedApiCalls: 1,
  complianceFramework: 'gdpr',
  anonymizationSummary: {
    totalPiiFields: 1,
    totalFieldsToAnonymize: 1,
    methodBreakdown: {
      fake: 0,
      mask: 0,
      hash: 0,
      nullify: 0,
      redact: 1,
      shuffle: 0,
      truncate: 0,
      preserve_format: 0,
      age_band: 0,
      generalize: 0,
      constant: 0,
    },
    objectsWithPii: [CONTACT],
  },
  cycleResolutions: [],
};

/** A target that holds the passport number unique, and refuses a second record of one, as an org does. */
function target(): { insert: InsertFn; fields: FieldInfo[]; sent: string[] } {
  const held = new Set<string>();
  const sent: string[] = [];
  const insert: InsertFn = async (_object, records) =>
    records.map((record): SaveOutcome => {
      const passport = String(record['Passport__c']);
      sent.push(passport);
      if (held.has(passport.toLowerCase())) {
        const message = 'duplicate value found: Passport__c duplicates value on another record';
        return {
          id: '',
          success: false,
          errors: [`DUPLICATE_VALUE: ${message}`],
          errorDetails: [{ statusCode: 'DUPLICATE_VALUE', message, fields: ['Passport__c'] }],
        };
      }
      held.add(passport.toLowerCase());
      return { id: `003T${String(held.size).padStart(11, '0')}AAA`, success: true, errors: [] };
    });
  const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
    name,
    type: 'string',
    queryable: true,
    createable: true,
    isReference: false,
    length: 40,
    ...more,
  });
  return {
    insert,
    sent,
    fields: [field('LastName'), field('Passport__c', { unique: true })],
  };
}

describe('AutopilotExecutor — a personal field the target alone holds unique', () => {
  it('sends each of 200 records a value of its own there, and the target takes them all', async () => {
    const { insert, fields, sent } = target();
    const query: QueryFn = async (_object, afterId, limit) =>
      CONTACTS.filter(({ Id }) => !afterId || Id > afterId)
        .slice(0, limit)
        .map((row) => ({ ...row }));

    const result = await new AutopilotExecutor({
      query,
      insert,
      anonymizer: new SmartAnonymizer(undefined, 'salt'),
      remapper: new RecordIdRemapper(),
      describeFields: async () => fields,
    }).execute(PLAN, [], [RULE], new Map([['Contact', COUNT]]));

    expect(sent).toHaveLength(COUNT);
    expect(new Set(sent.map((value) => value.toLowerCase())).size).toBe(COUNT);
    expect(sent.some((value) => CONTACTS.some(({ Passport__c }) => Passport__c === value))).toBe(
      false,
    );
    expect(result).toMatchObject({ totalSuccess: COUNT, totalFailure: 0 });
  });
});
