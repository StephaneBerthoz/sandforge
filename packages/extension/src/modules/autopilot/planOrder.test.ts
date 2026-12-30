import { describe, expect, it, vi } from 'vitest';
import type { AutopilotEdge, ExecutionPlan } from '@sandforge/shared';
import type { DescribedLookup } from '../../core/metadata/describedLookups.js';
import { lookupsOfCycles, planInWriteOrder, twoPassesOf } from './planOrder.js';

/** The lookup of `to` at `from`, optional in the source. */
const edge = (from: string, to: string, fieldApiName: string): AutopilotEdge => ({
  from,
  to,
  fieldApiName,
  relationshipType: 'lookup',
  required: false,
});

const EDGES = [
  edge('Contact', 'Account', 'Primary_Contact__c'),
  edge('Account', 'Contact', 'AccountId'),
  edge('Account', 'Case', 'AccountId'),
];

const graphOf = (objects: string[], edges = EDGES) =>
  ({ nodes: objects.map((objectApiName) => ({ objectApiName })), edges }) as never;

/** What a target that takes no account without its contact says of its lookups. */
const REQUIRING: Record<string, DescribedLookup[]> = {
  Account: [
    {
      name: 'Primary_Contact__c',
      referenceTo: ['Contact'],
      createable: true,
      updateable: true,
      required: true,
    },
  ],
  Contact: [{ name: 'AccountId', referenceTo: ['Account'], createable: true, updateable: true }],
};

const PLAN = {
  waves: [
    { order: 0, objects: ['Account', 'Contact'], dependsOn: [] },
    { order: 1, objects: ['Case'], dependsOn: [0] },
  ],
  totalRecords: 12,
  cycleResolutions: [
    {
      objects: ['Account'],
      strategy: 'two_pass',
      description: 'Insert Account without self-lookup, update in 2nd pass',
    },
    {
      objects: ['Account', 'Contact'],
      strategy: 'nullable_lookup',
      description: twoPassesOf('Account', 'Contact'),
    },
  ],
} as unknown as ExecutionPlan;

describe('lookupsOfCycles', () => {
  it('asks the target about the objects that point at each other, and no other', async () => {
    const describeLookups = vi.fn(async (name: string) => REQUIRING[name] ?? []);

    const lookupsOf = await lookupsOfCycles(
      graphOf(['Account', 'Contact', 'Case']),
      describeLookups,
    );

    expect(describeLookups.mock.calls.flat().sort()).toEqual(['Account', 'Contact']);
    expect(lookupsOf('Account')).toBe(REQUIRING['Account']);
    expect(lookupsOf('Case')).toBeUndefined();
  });

  it('goes by the source for an object the target will not describe, and for all with no target', async () => {
    const refusing = await lookupsOfCycles(graphOf(['Account', 'Contact']), async (name) => {
      if (name === 'Account') throw new Error('INSUFFICIENT_ACCESS');
      return REQUIRING[name];
    });
    const alone = await lookupsOfCycles(graphOf(['Account', 'Contact']), undefined);

    expect(refusing('Account')).toBeNull();
    expect(refusing('Contact')).toBe(REQUIRING['Contact']);
    expect(alone('Account')).toBeUndefined();
  });
});

describe('planInWriteOrder', () => {
  it('lists the contacts before the accounts the target takes with one only, and says the cycle so', () => {
    const ordered = planInWriteOrder(PLAN, EDGES, (name) => REQUIRING[name]);

    expect(ordered.waves).toEqual([
      { order: 0, objects: ['Contact', 'Account'], dependsOn: [] },
      { order: 1, objects: ['Case'], dependsOn: [0] },
    ]);
    expect(ordered.totalRecords).toBe(12);
    expect(ordered.cycleResolutions).toEqual([
      PLAN.cycleResolutions[0],
      {
        objects: ['Contact', 'Account'],
        strategy: 'nullable_lookup',
        description:
          'Insert Contact without Account lookup, insert Account with Contact lookup, update Contact',
      },
    ]);
  });

  it('leaves the plan as it is when the target requires no more than the source', () => {
    expect(planInWriteOrder(PLAN, EDGES, () => null)).toEqual(PLAN);
  });

  it('keeps the words of a cycle of three, its objects in the order they are written', () => {
    const edges = [
      edge('Beta__c', 'Alpha__c', 'Beta__c'),
      edge('Gamma__c', 'Beta__c', 'Gamma__c'),
      edge('Alpha__c', 'Gamma__c', 'Alpha__c'),
    ];
    const cycle = {
      objects: ['Alpha__c', 'Beta__c', 'Gamma__c'],
      strategy: 'upsert_external_id',
      description: 'Decompose cycle into waves with upsert + external ID',
    };
    const plan = {
      ...PLAN,
      waves: [{ order: 0, objects: ['Alpha__c', 'Beta__c', 'Gamma__c'], dependsOn: [] }],
      cycleResolutions: [cycle],
    } as unknown as ExecutionPlan;

    const ordered = planInWriteOrder(plan, edges, (name) =>
      name === 'Alpha__c'
        ? [{ name: 'Beta__c', createable: true, updateable: true, required: true }]
        : null,
    );

    expect(ordered.waves[0].objects).toEqual(['Beta__c', 'Gamma__c', 'Alpha__c']);
    expect(ordered.cycleResolutions).toEqual([
      { ...cycle, objects: ['Beta__c', 'Gamma__c', 'Alpha__c'] },
    ]);
  });
});
