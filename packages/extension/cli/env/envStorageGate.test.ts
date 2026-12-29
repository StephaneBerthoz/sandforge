import { BYTES_PER_MB } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';
import { storageGateOf, storageLeftWords } from './envStorageGate.js';

const MB = BYTES_PER_MB;

describe('the data storage a plan is held to', () => {
  it('counts as left what the org says less the half MB of its rounding, said when that decides', () => {
    const fits = storageGateOf(MB, { remainingMB: 5, maxMB: 5 });
    const past = storageGateOf(4.75 * MB, { remainingMB: 5, maxMB: 5 });

    expect(fits).toEqual({
      bytes: MB,
      left: 4.5 * MB,
      said: { remainingMB: 5, maxMB: 5 },
    });
    expect(storageLeftWords(fits, 'TGT')).toBe('5 MB left');
    expect(past.left).toBe(4.5 * MB);
    expect(past.said).toEqual({ remainingMB: 5, maxMB: 5, roundingMB: 0.5 });
    expect(storageLeftWords(past, 'TGT')).toBe(
      '5 MB left (up to 0.5 MB of it may be taken already: Salesforce says it to the MB)',
    );
  });

  it('takes off what a run from this machine wrote that the org has not counted yet, and says it', () => {
    const uncountedWrites = { mb: 3, runs: 1, minutes: 2 };
    const gate = storageGateOf(MB, { remainingMB: 5, maxMB: 5, uncountedWrites });

    expect(gate.left).toBe(1.5 * MB);
    expect(gate.said).toEqual({ remainingMB: 5, maxMB: 5, uncountedWrites });
    expect(storageLeftWords(gate, 'TGT')).toBe(
      '5 MB left (about 3 MB of it taken by what a run from this machine wrote to TGT in the ' +
        'last 2 minute(s), which Salesforce has not counted yet)',
    );
    // Less than the rounding hides, it is taken off and said only when it decides.
    const few = { mb: 0.02, runs: 2, minutes: 3 };
    const again = storageGateOf(MB, { remainingMB: 5, maxMB: 5, uncountedWrites: few });
    expect(again.left).toBe(Math.floor(4.48 * MB));
    expect(again.said?.uncountedWrites).toEqual(few);
    expect(storageLeftWords(again, 'TGT')).toBe('5 MB left');
    const over = storageGateOf(4.49 * MB, { remainingMB: 5, maxMB: 5, uncountedWrites: few });
    expect(storageLeftWords(over, 'TGT')).toContain(
      '5 MB left (about 0.02 MB of it taken by what 2 runs',
    );
    // Never below nothing.
    expect(storageGateOf(1, { remainingMB: 2, maxMB: 5, uncountedWrites }).left).toBe(0);
  });

  it('says why it is not known, and what a plan kept before it said so held the sum to', () => {
    expect(storageGateOf(10, { unread: 'the org does not tell' })).toEqual({
      bytes: 10,
      unread: 'the org does not tell',
    });
    expect(storageGateOf(0, undefined)).toEqual({ bytes: 0, unread: 'not read: --quick' });
    expect(storageLeftWords({ bytes: 0, unread: 'not read: --quick' }, 'TGT')).toBeUndefined();
    expect(storageLeftWords({ bytes: 0, left: 4 * MB }, 'TGT')).toBe('4 MB left');
  });
});
