import { describe, it, expect } from 'vitest';
import { SessionTally } from './sessionTally.js';

describe('SessionTally', () => {
  it('counts the records of a change, each by what became of it', () => {
    const tally = new SessionTally();

    tally.event('Lead', [
      { outcome: 'applied', recordIds: ['A', 'B', 'C'] },
      { outcome: 'kept-target', recordIds: ['D'] },
      { outcome: 'held', recordIds: ['E', 'F'] },
      { outcome: 'failed', recordIds: ['G'], error: 'locked' },
      { outcome: 'nothing-to-write', recordIds: ['H'] },
    ]);
    tally.event('Lead', [{ outcome: 'watched', recordIds: ['I'] }]);

    expect(tally).toMatchObject({ applied: 3, kept: 1, held: 2, failed: 1 });
  });

  it('counts as one the change that names no record and could not be written', () => {
    const tally = new SessionTally();

    tally.event('Lead', [{ outcome: 'failed', recordIds: [], error: 'too many changes' }]);

    expect(tally.failed).toBe(1);
  });

  it('moves a held record to what its decision did of it', () => {
    const tally = new SessionTally();
    tally.event('Lead', [{ outcome: 'held', recordIds: ['A', 'B'] }]);

    tally.decided('applied');
    tally.decided('kept-target');

    expect(tally).toMatchObject({ applied: 1, kept: 1, held: 0, failed: 0 });
  });

  it('counts per object what its writes did, and nothing for one that sent none', () => {
    const tally = new SessionTally();

    tally.wrote('Lead', 'created');
    tally.wrote('Lead', 'updated');
    tally.wrote('Lead', 'updated');
    tally.wrote('Contact', 'deleted');
    tally.wrote('Case', undefined);
    tally.event('Contact', [{ outcome: 'failed', recordIds: ['A'], error: 'locked' }]);

    expect(tally.objects()).toEqual([
      { objectApiName: 'Lead', created: 1, updated: 2, deleted: 0, failed: 0 },
      { objectApiName: 'Contact', created: 0, updated: 0, deleted: 1, failed: 1 },
    ]);
  });
});
