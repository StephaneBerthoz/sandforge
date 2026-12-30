import { describe, it, expect } from 'vitest';
import {
  runLineKeys,
  runLineWordings,
  runOperationKeys,
  runOperationWords,
} from './run-operations.js';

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
    expect(runOperationWords('Restored Contact (10/12, 1 unchanged)')?.key).toBe(
      `${LIVE}.dataops.step.restored`,
    );
    expect(runOperationWords('Checking required fields')?.key).toBe(
      `${LIVE}.frozen.phase.placeholders`,
    );
    expect(runOperationWords('Checking UAT')?.key).toBe(`${LIVE}.checkpoint.step.checking`);
  });

  it('says when the words leave part of the line out, and what that part says', () => {
    expect(runOperationWords('Skipped Case (parent failed): 1,200 failed')).toEqual({
      key: `${LIVE}.forge.step.skipped`,
      params: { apiName: 'Case' },
      partly: true,
      parts: [
        { key: `${LIVE}.part.parentFailed`, params: {} },
        { key: `${LIVE}.part.failed`, params: { number: 1200 } },
      ],
    });
    expect(runOperationWords('Error on Case: INVALID_FIELD (400)')).toEqual({
      key: `${LIVE}.forge.step.failed`,
      params: { apiName: 'Case' },
      partly: true,
      asWritten: 'INVALID_FIELD (400)',
    });
    expect(runOperationWords('Reading the mapping of earlier loads')).toEqual({
      key: `${LIVE}.frozen.phase.mapping`,
      params: {},
      partly: true,
    });
    expect(runOperationWords('Cloning Case')).not.toHaveProperty('partly');
  });

  it('tells how a load ended', () => {
    const ends = ['completed', 'completed-with-errors', 'partial', 'failed'].map(
      (status) => runOperationWords(`Load ${status}`)?.key,
    );
    expect(ends).toEqual(
      ['loaded', 'loadedWithErrors', 'loadedInPart', 'notLoaded'].map(
        (end) => `${LIVE}.frozen.step.${end}`,
      ),
    );
  });

  it('reads the mark a line opens on, and only there', () => {
    expect(runOperationWords('[dry-run] Case: 4 record(s) would be inserted')?.key).toBe(
      `${LIVE}.forge.step.simulated`,
    );
    expect(runOperationWords('Case [dry-run]: 4 record(s)')).toBeUndefined();
  });

  it('reads a line under the name of its object, and the notes that stand alone there', () => {
    expect(runOperationWords('ContentVersion: Copied 2 files of 3, 1 failed')).toEqual({
      key: `${LIVE}.part.ofAnObject`,
      params: { apiName: 'ContentVersion' },
      partly: true,
      parts: [
        { key: `${LIVE}.forge.step.files`, params: { done: 2, of: 3 } },
        { key: `${LIVE}.part.failed`, params: { number: 1 } },
      ],
    });
    expect(
      runOperationWords(
        'PricebookEntry: 2 price(s) that use the standard price (UseStandardPrice) go in at the ' +
          'amount the target org holds it at, not the one read, as Salesforce requires',
      ),
    ).toEqual({
      key: `${LIVE}.part.ofAnObject`,
      params: { apiName: 'PricebookEntry' },
      partly: true,
      parts: [{ key: `${LIVE}.part.pricesAtStandard`, params: { count: 2 } }],
    });
    expect(runOperationWords('Account: a word no line holds')).toBeUndefined();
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

describe('runLineKeys', () => {
  it('names the keys of the lines and those of their parts, each once', () => {
    const keys = runLineKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining(runOperationKeys()));
    expect(keys).toContain(`${LIVE}.part.notSent`);
  });
});

describe('runLineWordings', () => {
  it('gives the words of a line, of a step and of the notes after them, in English', () => {
    expect(runLineWordings()).toEqual(
      expect.arrayContaining([
        'Copying files: {{done}} of {{of}} copied so far',
        '{{number}} succeeded',
        '{{number}} left aside',
      ]),
    );
  });
});
