import { describe, it, expect } from 'vitest';
import { runOperationKeys, runOperationWords } from './run-operations.js';

const LIVE = 'monitor.liveOps';

describe('runOperationWords', () => {
  it('tells a run by its own words, with its counts as numbers and the names it holds', () => {
    expect(runOperationWords('CSV import 1200 record(s) into Acme__Site__c')).toEqual({
      key: `${LIVE}.csv.run`,
      params: { count: 1200, apiName: 'Acme__Site__c' },
    });
    expect(runOperationWords("Rewinding UAT Europe to 'Before: the demo'")).toEqual({
      key: `${LIVE}.checkpoint.rewind`,
      params: { label: 'UAT Europe', name: 'Before: the demo' },
    });
    // A name of digits alone is a name: it is written as it is.
    expect(runOperationWords('Pipeline: 2026')?.params).toEqual({ label: '2026' });
  });

  it('tells a count whose thousands are apart', () => {
    expect(runOperationWords('Order: 1,200 of about 10,212 settled')).toEqual({
      key: `${LIVE}.dataops.step.settled`,
      params: { apiName: 'Order', done: 1200, of: 10212 },
    });
  });

  it('tells a cleanup and a masking apart from the runs that open the same way', () => {
    expect(runOperationWords('Backup 2 object(s) in slices')?.key).toBe(
      `${LIVE}.dataops.backupInSlices`,
    );
    expect(runOperationWords('Anonymized Lead slice 2 of about 4 (12/90)')?.key).toBe(
      `${LIVE}.dataops.step.maskedSlice`,
    );
    expect(runOperationWords('Checking required fields')?.key).toBe(
      `${LIVE}.frozen.phase.placeholders`,
    );
    expect(runOperationWords('Checking UAT')?.key).toBe(`${LIVE}.checkpoint.step.checking`);
  });

  it('says when the words leave part of the line out', () => {
    expect(runOperationWords('Skipped Case (parent failed): 3 failed')).toMatchObject({
      key: `${LIVE}.forge.step.skipped`,
      partly: true,
    });
    expect(runOperationWords('Reading the mapping of earlier loads')).toMatchObject({
      key: `${LIVE}.frozen.phase.mapping`,
      partly: true,
    });
    expect(runOperationWords('Cloning Case')).not.toHaveProperty('partly');
  });

  it('reads the mark a line opens on, and only there', () => {
    expect(runOperationWords('[dry-run] Case: 4 record(s) would be inserted')?.key).toBe(
      `${LIVE}.forge.step.simulated`,
    );
    expect(runOperationWords('Case [dry-run]: 4 record(s)')).toBeUndefined();
  });

  it('leaves alone what no run of these says', () => {
    for (const text of ['Clone 3 object(s) Cloning Case', 'Account', 'Sync 2 object(s)', '']) {
      expect(runOperationWords(text), text).toBeUndefined();
    }
  });
});

describe('runOperationKeys', () => {
  it('names each key once', () => {
    const keys = runOperationKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain(`${LIVE}.frozen.phase.guards`);
  });
});
