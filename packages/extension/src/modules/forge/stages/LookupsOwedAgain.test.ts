import type { ForgeGraph } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';
import type { ExecutionObjectError, FieldInfo } from '../ForgeExecutor.js';
import type { PendingFkUpdate } from './BatchWriter.js';
import { WrittenBefore } from './ForgeStageConfig.js';
import {
  lookupsLookedAtAgain,
  oweLookupsOfRowsWrittenBefore,
  type LookupsOwedAgain,
} from './LookupsOwedAgain.js';

const OPPORTUNITY = '006SRC000000001AAA';
const lookup = (name: string, to: string, updateable = true): FieldInfo =>
  ({ name, type: 'reference', isReference: true, referenceTo: [to], updateable }) as FieldInfo;

const graphOf = (...objects: string[]): ForgeGraph =>
  ({
    nodes: objects.map((objectApiName) => ({ objectApiName, included: true })),
    edges: [],
  }) as unknown as ForgeGraph;

/** One opportunity the run retried wrote, which named a price book and a contact it never did. */
async function owedOf(more: Partial<LookupsOwedAgain> = {}): Promise<PendingFkUpdate[]> {
  const owed: PendingFkUpdate[] = [];
  await oweLookupsOfRowsWrittenBefore({
    org: { queryRecords: vi.fn(async () => []), targetOrgId: 'tgt' },
    config: {
      fieldExclusions: {},
      fieldMappings: {},
      writtenBefore: new WrittenBefore(new Map([[OPPORTUNITY, '006TGT000000001AAA']])),
      dryRun: false,
    },
    graph: graphOf('Opportunity', 'Pricebook2', 'Contact'),
    objectApiName: 'Opportunity',
    rows: [
      {
        Id: OPPORTUNITY,
        Pricebook2Id: '01sSRC000000001AAA',
        ContactId: '003SRC000000001AAA',
        SyncedQuoteId: '0Q0SRC000000001AAA',
      },
    ],
    fieldInfos: [
      lookup('Pricebook2Id', 'Pricebook2'),
      lookup('ContactId', 'Contact', false),
      lookup('SyncedQuoteId', 'Quote'),
    ],
    updatable: new Set(['Pricebook2Id', 'SyncedQuoteId']),
    creatable: new Set(['Pricebook2Id', 'ContactId', 'SyncedQuoteId']),
    owesUntold: () => false,
    filledInByNone: () => false,
    owe: (update) => owed.push(update),
    errors: [] as ExecutionObjectError[],
    ...more,
  });
  return owed;
}

describe('oweLookupsOfRowsWrittenBefore', () => {
  it('owes the lookups at objects the run writes, those only an insert sets said as such', async () => {
    expect(await owedOf()).toEqual([
      {
        objectApiName: 'Opportunity',
        newId: '006TGT000000001AAA',
        sourceId: OPPORTUNITY,
        fieldName: 'Pricebook2Id',
        sourceRefId: '01sSRC000000001AAA',
      },
      {
        objectApiName: 'Opportunity',
        newId: '006TGT000000001AAA',
        sourceId: OPPORTUNITY,
        fieldName: 'ContactId',
        sourceRefId: '003SRC000000001AAA',
        insertOnly: true,
      },
    ]);
  });

  it('owes none the clone leaves empty on purpose, nor one the target takes neither way', async () => {
    const graph = graphOf('Opportunity', 'Pricebook2', 'Contact', 'Quote');
    const owed = await owedOf({
      graph,
      creatable: new Set(['Pricebook2Id', 'SyncedQuoteId']),
      filledInByNone: ({ fieldName }) => fieldName === 'SyncedQuoteId',
    });
    expect(owed.map(({ fieldName }) => fieldName)).toEqual(['Pricebook2Id']);
  });

  it('owes nothing to a row the run retried did not write', async () => {
    expect(
      await owedOf({
        config: {
          fieldExclusions: {},
          fieldMappings: {},
          writtenBefore: new WrittenBefore(new Map()),
          dryRun: false,
        },
      }),
    ).toEqual([]);
  });
});

describe('lookupsLookedAtAgain', () => {
  it('names the lookups at objects of the run, by the objects each may name, none left out of the write', () => {
    const fieldInfos = [
      lookup('Pricebook2Id', 'Pricebook2'),
      lookup('ContactId', 'Contact', false),
      lookup('OwnerId', 'User'),
      lookup('Left__c', 'Contact'),
      lookup('Gone__c', 'Contact'),
    ];
    const kept = lookupsLookedAtAgain({
      config: {
        fieldExclusions: { Opportunity: ['Left__c'] },
        fieldMappings: { Opportunity: { Pricebook2Id: 'Book__c' } },
      },
      graph: graphOf('Opportunity', 'Pricebook2', 'Contact'),
      objectApiName: 'Opportunity',
      fieldInfos,
      // The target takes `Gone__c` neither way.
      updatable: new Set(['Book__c', 'Left__c']),
      creatable: new Set(['Book__c', 'ContactId', 'Left__c']),
    });
    expect(kept.map(({ field, names, insertOnly }) => [field.name, names, insertOnly])).toEqual([
      ['Pricebook2Id', ['Pricebook2'], false],
      ['ContactId', ['Contact'], true],
    ]);
  });
});
