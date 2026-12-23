import { describe, expect, it } from 'vitest';
import { deletionsKeptWords, type NotCarriedBecause } from './deletionsKept.js';

const words = (...hanging: Array<[NotCarriedBecause, string[]]>): string | undefined =>
  deletionsKeptWords(2, 'Account', new Map(hanging));

describe('deletionsKeptWords', () => {
  it('names the records refused, and the refusal to fix', () => {
    expect(words(['refused', ['Contact', 'Case']])).toBe(
      '2 record(s) of Account the source deleted were kept in the target: records of Contact, ' +
        'Case were not all written, and one that still hangs from them there would be deleted ' +
        'with them. Fix what refused those records. Then run again: the deletions are looked ' +
        'for again.',
    );
  });

  it('names a read that stopped at its bound, and the bound to raise, with no refusal to fix', () => {
    const said = words(['cut', ['Contact']]);

    expect(said).toContain('the read of Contact stopped at the most records a run reads');
    expect(said).toContain('sandforge.sync.maxRecordsPerObject');
    expect(said).toContain('--max-records-per-object');
    expect(said).not.toContain('refused');
  });

  it('gives each reason its own way out when there are several', () => {
    const said = words(['withoutLookup', ['Case']], ['leftOut', ['Contact']]);

    expect(said).toMatch(/Contact was left out of the run; records of Case went without a lookup/);
    expect(said).toMatch(
      /Settle what left Contact out, which its own line says; settle what the lines of Case say/,
    );
  });

  it('says nothing when nothing may hang from them', () => {
    expect(words()).toBeUndefined();
    expect(words(['cut', []])).toBeUndefined();
  });
});
