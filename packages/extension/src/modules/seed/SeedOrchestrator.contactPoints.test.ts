import { describe, it, expect, vi } from 'vitest';
import type { SeedTemplate } from '@sandforge/shared';
import { SeedOrchestrator } from './SeedOrchestrator';
import type { InsertFn, SeedOrchestratorDependencies } from './SeedOrchestrator';
import { SeedValidator } from './SeedValidator';
import { DataPlanBuilder } from './DataPlanBuilder';
import { FieldMapper } from './FieldMapper';
import { FakerFallback } from './FakerFallback';
import { AIDataGenerator } from './AIDataGenerator';
import { ReferenceLinker } from './ReferenceLinker';
import { SeedGrappeAdapter } from './SeedGrappeAdapter';
import { isReservedPhone } from './LocaleData';
import { describedFieldsOf } from './describedFields';

/** A hundred contacts who all have the address and the number of one person. */
const TEMPLATE: SeedTemplate = {
  id: 'tpl-contacts',
  name: 'contacts',
  description: '',
  version: 1,
  strategy: 'faker',
  objects: [
    {
      objectApiName: 'Contact',
      recordCount: 100,
      fieldRules: [
        { fieldApiName: 'LastName', ruleType: 'faker', config: { fakerMethod: 'lastName' } },
        { fieldApiName: 'Email', ruleType: 'static', config: { staticValue: 'jane@acme.com' } },
        { fieldApiName: 'Line__c', ruleType: 'static', config: { staticValue: '+33612345678' } },
      ],
      excludedFields: [],
      insertOrder: 0,
      batchSize: 200,
    },
  ],
  tags: [],
  createdAt: '2026-12-27T00:00:00Z',
  updatedAt: '2026-12-27T00:00:00Z',
};

function org() {
  const sent: Record<string, unknown>[] = [];
  const insert = vi.fn<InsertFn>(async (_orgId, _objectApiName, records) => {
    const from = sent.length;
    sent.push(...records.map((record) => ({ ...record })));
    const ids = records.map((_, i) => `003${String(from + i).padStart(15, '0')}`);
    return { successIds: ids, errors: [], rows: ids.map((id) => ({ id })) };
  });
  const described = describedFieldsOf(async () => ({
    fields: [
      { name: 'LastName', type: 'string', createable: true, length: 80 },
      { name: 'Email', type: 'email', createable: true, length: 80 },
      { name: 'Line__c', type: 'phone', createable: true, length: 40 },
    ],
  }));
  const deps: SeedOrchestratorDependencies = {
    validator: new SeedValidator(),
    planBuilder: new DataPlanBuilder(),
    fieldMapper: new FieldMapper({
      aiGenerator: new AIDataGenerator(() => {
        throw new Error('no AI here');
      }),
      fakerFallback: new FakerFallback('en_US'),
    }),
    referenceLinker: new ReferenceLinker(),
    insert,
    generateId: () => 'op-1',
    now: () => '2026-12-27T00:00:00.000Z',
    describeFieldTypes: described.types,
  };
  return { sent, deps };
}

describe('a seed whose template sets an address and a number itself', () => {
  const partitioned = {
    grappeAdapter: new SeedGrappeAdapter(() => 'gid', 2000),
    grappeConfig: { enabled: true, autoActivateThreshold: 1, grappeSize: 2000 },
  } as Pick<SeedOrchestratorDependencies, 'grappeAdapter' | 'grappeConfig'>;

  it.each([
    ['one object after another', {}],
    ['in partitions', partitioned],
  ])('writes ones that reach nobody and says so of the object, %s', async (_, path) => {
    const { sent, deps } = org();

    const result = await new SeedOrchestrator({ ...deps, ...path }).execute(TEMPLATE, 'org-1');

    expect(sent).toHaveLength(100);
    expect(new Set(sent.map((contact) => contact['Email']))).toEqual(
      new Set(['jane@acme.example']),
    );
    expect(sent.every((contact) => isReservedPhone(String(contact['Line__c']), 'fr_FR'))).toBe(
      true,
    );
    const [contacts] = result.objectResults;
    expect(contacts?.contactPointsReplaced).toEqual([
      { field: 'Email', kind: 'email' },
      { field: 'Line__c', kind: 'phone' },
    ]);
    expect(contacts?.notes).toEqual([
      expect.stringMatching(/^Email, Line__c: the template sets email addresses and phone numbers/),
    ]);
  });

  it('writes them as they stand when the template keeps them, and says nothing', async () => {
    const { sent, deps } = org();

    const result = await new SeedOrchestrator(deps).execute(
      { ...TEMPLATE, keepContactPoints: true },
      'org-1',
    );

    expect(sent[0]).toMatchObject({ Email: 'jane@acme.com', Line__c: '+33612345678' });
    expect(result.objectResults[0]).not.toHaveProperty('contactPointsReplaced');
    expect(result.objectResults[0]).not.toHaveProperty('notes');
  });

  it('still replaces what the rule names as an email when the describe cannot be read', async () => {
    const { sent, deps } = org();
    const describeFieldTypes = async () => {
      throw new Error('INSUFFICIENT_ACCESS');
    };

    await new SeedOrchestrator({ ...deps, describeFieldTypes }).execute(TEMPLATE, 'org-1');

    expect(sent[0]?.['Email']).toBe('jane@acme.example');
  });
});
