import { describe, it, expect } from 'vitest';
import { syncOperationKeys, syncOperationWordings, syncOperationWords } from './sync-operations.js';

const LIVE = 'monitor.liveOps.sync';

describe('syncOperationWords', () => {
  it('tells a run, a simulation and a removal by their own words, with their counts', () => {
    expect(syncOperationWords('Sync 2 object(s)')).toEqual({
      key: `${LIVE}.run`,
      params: { count: 2 },
    });
    expect(syncOperationWords('Pipeline sync of 1 object(s)')?.key).toBe(`${LIVE}.pipeline`);
    expect(syncOperationWords('Simulation of a sync of 3 object(s), writing nothing')).toEqual({
      key: `${LIVE}.simulation`,
      params: { count: 3 },
    });
    // The audit trail keeps the word a removal opened by before it said it deletes.
    for (const opens of ['Deleting', 'Removing']) {
      expect(
        syncOperationWords(
          `${opens} 12 record(s) and file(s) a Sync run created, and giving 4 record(s) it wrote ` +
            'over or deleted their values back',
        ),
      ).toEqual({ key: `${LIVE}.removalBack`, params: { count: 12, back: '4' } });
    }
  });

  it('tells a job by what it does, streamed or not, and by its object', () => {
    for (const how of ['Bulk', 'Streaming']) {
      expect(syncOperationWords(`${how} upsert Sales__Invoice__c`)).toEqual({
        key: `${LIVE}.upserting`,
        params: { apiName: 'Sales__Invoice__c' },
      });
    }
  });

  it('leaves alone the words of another run that open the same way', () => {
    for (const text of [
      'Simulating forge operation',
      'Simulating the write of 2 Contact records: nothing is sent...',
      'Sync 2 object(s) Simulating Account',
      'Account',
      '',
    ]) {
      expect(syncOperationWords(text), text).toBeUndefined();
    }
  });
});

describe('syncOperationKeys', () => {
  it('names each wording once', () => {
    const keys = syncOperationKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain(`${LIVE}.checkpoint`);
  });
});

describe('syncOperationWordings', () => {
  it('gives the words a sync says itself by, in English', () => {
    expect(syncOperationWordings()).toContain('Sync {{count}} object(s)');
  });
});
