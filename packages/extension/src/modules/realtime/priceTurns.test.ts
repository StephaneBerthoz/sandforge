import { describe, expect, it, vi } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { pricesInTurn } from './priceTurns.js';
import type { TargetWrite } from './RealtimeApplier.js';

const config = (
  objectApiName: string,
  operation: SyncObjectConfig['operation'] = 'update',
): SyncObjectConfig => ({
  objectApiName,
  operation,
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
});

const writer = () =>
  vi.fn<TargetWrite>(async (_config, records) => ({
    outcomes: records.map((record) => ({ success: true, errors: [], id: String(record['Id']) })),
    notes: [`${records.length} sent`],
    pricesAtStandard: records.filter((record) => record['UseStandardPrice'] === true).length,
  }));

const [follower, standard, custom] = [
  { Id: 'follower', UnitPrice: 12, UseStandardPrice: true },
  { Id: 'standard', UnitPrice: 12, UseStandardPrice: false },
  { Id: 'custom', UnitPrice: 9 },
];

describe('pricesInTurn', () => {
  it('sends the prices that use the standard one after the others, and answers in the order given', async () => {
    const write = writer();

    const answer = await pricesInTurn(write)(config('PricebookEntry'), [
      follower,
      standard,
      custom,
    ]);

    expect(write.mock.calls.map(([, records]) => records.map((r) => r['Id']))).toEqual([
      ['standard', 'custom'],
      ['follower'],
    ]);
    expect(answer.outcomes.map(({ id }) => id)).toEqual(['follower', 'standard', 'custom']);
    expect(answer).toMatchObject({ notes: ['2 sent', '1 sent'], pricesAtStandard: 1 });
  });

  it('leaves in one call what has no turn: prices of one kind, a deletion, another object', async () => {
    const write = writer();
    const inTurn = pricesInTurn(write);

    await inTurn(config('PricebookEntry'), [standard, custom]);
    await inTurn(config('PricebookEntry'), [follower]);
    await inTurn(config('PricebookEntry', 'delete'), [follower, standard]);
    await inTurn(config('Product2'), [follower, standard]);

    expect(write).toHaveBeenCalledTimes(4);
  });
});
