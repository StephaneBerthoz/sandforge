import { describe, expect, it } from 'vitest';
import { emptyCounts } from '../audit/auditTrail.js';
import { RestoreSoFar } from './restoreSoFar.js';

describe('RestoreSoFar', () => {
  it('says the records each object holds as the backup does, and that the same restore writes the rest', () => {
    const soFar = new RestoreSoFar();
    soFar.batch('Account', 1200, 3, 2);
    soFar.ended();
    soFar.batch('Contact', 0, 0, 1);
    soFar.batch('Contact', 40, 0, 0);

    expect(soFar.said()).toEqual({
      sentence:
        'It had written back 1,237 record(s) before it stopped: Account (1197), Contact (40). ' +
        'The same restore, run again, writes back the rest.',
      notice: {
        code: 'RESTORE_BROKE_AFTER',
        params: { count: 1237, formatted: 1237, objects: 'Account (1197), Contact (40)' },
      },
    });
  });

  it('says nothing when the org had taken no record', () => {
    const soFar = new RestoreSoFar();
    soFar.batch('Account', 0, 0, 4);
    expect(soFar.said()).toEqual({ sentence: '', notice: {} });
  });

  it('counts for the trail the object it broke in, beside those it had ended', () => {
    const soFar = new RestoreSoFar();
    soFar.batch('Account', 5, 1, 2);
    soFar.ended();
    const ended = [{ ...emptyCounts('Account'), updated: 5, failed: 2 }];
    expect(soFar.withUnderWay(ended)).toEqual(ended);

    soFar.batch('Contact', 3, 0, 1);
    expect(soFar.withUnderWay(ended)).toEqual([
      ...ended,
      { ...emptyCounts('Contact'), updated: 3, failed: 1 },
    ]);
  });

  it('adds the slice it broke in to the slices of the same object', () => {
    const soFar = new RestoreSoFar();
    soFar.batch('Contact', 3, 0, 1);
    expect(soFar.withUnderWay([{ ...emptyCounts('Contact'), updated: 200 }])).toEqual([
      { ...emptyCounts('Contact'), updated: 203, failed: 1 },
    ]);
  });
});
