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

    expect(said).toContain('the read of Contact stopped at the bound of the run');
    expect(said).toContain(
      'Raise that bound (sandforge.sync.maxRecordsPerObject, --max-records-per-object on the ' +
        'command line; 50000 at most) so that the run reads Contact whole. Then run again',
    );
    expect(said).not.toContain('refused');
  });

  it('offers no bound to raise at the most a run reads: the deletions stay, or are made by hand', () => {
    const said = words(['cutAtMost', ['Contact']]);

    expect(said).toContain('the read of Contact stopped at the most a run reads of an object');
    expect(said).toContain('They stay there until a run can read Contact whole.');
    expect(said).toContain(
      'Delete them there by hand once nothing the source still holds hangs from them.',
    );
    expect(said).not.toContain('maxRecordsPerObject');
    expect(said).not.toContain('Then run again');
  });

  it.each(['cut', 'cutAtMost'] as const)(
    'says of a read cut short (%s) that a filter is no way around it',
    (why) => {
      expect(words([why, ['Contact']])).toContain(
        'Do not filter Contact to get there: a record the filter leaves out would be deleted ' +
          'with them.',
      );
      expect(words(['refused', ['Contact']])).not.toContain('filter');
    },
  );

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
