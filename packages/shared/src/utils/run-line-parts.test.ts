import { describe, it, expect } from 'vitest';
import { runLinePartKeys, runLineParts } from './run-line-parts.js';

const names = (text: string): string[] =>
  runLineParts(text).parts.map(({ key }) => key.replace('monitor.liveOps.part.', ''));

describe('runLineParts', () => {
  it('tells what a write came to, count by count', () => {
    expect(runLineParts('200 succeeded, 0 failed, 631 not sent')).toEqual({
      parts: [
        { key: 'monitor.liveOps.part.succeeded', params: { number: '200' } },
        { key: 'monitor.liveOps.part.failed', params: { number: '0' } },
        { key: 'monitor.liveOps.part.notSent', params: { number: '631' } },
      ],
    });
  });

  it('tells the rows held back apart, with what they were held back for', () => {
    expect(
      names(
        '9 failed, 4 of them held back for want of their parent, 2 of them held back for want of ' +
          'Invoice__c, which the target org takes no insert of, 3 of them held back for want of ' +
          'Account, excluded from this run',
      ),
    ).toEqual(['failed', 'heldParent', 'heldFor', 'noInsertTaken', 'heldFor', 'leftOutOfRun']);
  });

  it('tells a note that holds what an org said', () => {
    expect(
      runLineParts(
        'the validation rules of Case could not be read (a query (12) timed out): whether one ' +
          'refuses the update that fills in its lookups is not known',
      ).parts,
    ).toEqual([
      {
        key: 'monitor.liveOps.part.rulesUnread',
        params: { apiName: 'Case', refusal: 'a query (12) timed out' },
      },
    ]);
  });

  it('gives what no wording knows as the run wrote it, with what follows it', () => {
    expect(runLineParts('4 succeeded, a note, 2 failed')).toMatchObject({
      parts: [{ params: { number: '4' } }],
      asWritten: 'a note, 2 failed',
    });
  });
});

describe('runLinePartKeys', () => {
  it('names each key once', () => {
    const keys = runLinePartKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('monitor.liveOps.part.parentFailed');
  });
});
