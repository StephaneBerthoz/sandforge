import { describe, expect, it } from 'vitest';
import { isUndatedLoadCall, undatedLoadCallWords } from './undatedLoadCall.js';

const CALL = { objectApiName: 'Contact', rows: 150, at: '2026-12-01T10:02:00.000Z' };

describe('the call of a Frozen load that nothing of the load dates', () => {
  it('is told by a Frozen row that leaves no record and holds a call, never by a load that names some', () => {
    expect(isUndatedLoadCall({ module: 'frozen', objects: [], inFlightCall: CALL })).toBe(true);
    expect(
      isUndatedLoadCall({
        module: 'frozen',
        objects: [{ objectApiName: 'Account', left: 1 }],
        inFlightCall: CALL,
      }),
    ).toBe(false);
    expect(isUndatedLoadCall({ module: 'frozen', objects: [] })).toBe(false);
    expect(isUndatedLoadCall({ module: 'seed', objects: [], inFlightCall: CALL })).toBe(false);
  });

  it('says no sweep can check it, where to look, and the word that settles it, never --sweep-list', () => {
    const first = undatedLoadCallWords(CALL, false);
    const gone = undatedLoadCallWords(CALL, true);

    expect(first).toBe(
      'stopped during a call of 150 Contact row(s), 2026-12-01 10:02 UTC, before it named a record ' +
        'it created: what the org took of it is named nowhere, and nothing of the load dates ' +
        "the call's window, which no sweep can check; look for it among the Contact records the " +
        "load's user created from then and in the ten minutes after, the longest a call runs, and " +
        'once that is done, its removal with ' +
        '--accept-unread-call Contact@2026-12-01T10:02:00.000Z settles it at your word, deleting ' +
        'nothing',
    );
    expect(gone).toContain(
      '2026-12-01 10:02 UTC, and no record the load named is left in the org since: what the org took',
    );
    for (const words of [first, gone]) expect(words).not.toContain('--sweep-list');
  });

  it('says a call that broke once it was out as one the load sent, not one it stopped during', () => {
    const words = undatedLoadCallWords({ ...CALL, broke: true }, true);
    expect(words).toContain(
      'sent a call of 150 Contact row(s) that broke once it was out, 2026-12-01 10:02 UTC, and no ' +
        'record the load named is left',
    );
    expect(words).not.toContain('stopped during');
  });

  it('says of a replay’s call where to look and the line that settles it, never a file to delete', () => {
    expect(isUndatedLoadCall({ module: 'checkpoint', objects: [], inFlightCall: CALL })).toBe(true);
    const settle =
      'sandforge checkpoint replay --checkpoint ck-20261110-091400-a1b2 --target TGT --remove ' +
      '--accept-unread-call Contact@2026-12-01T10:02:00.000Z';

    // Killed during its first call, or taken back whole since.
    for (const words of [
      undatedLoadCallWords(CALL, false, settle),
      undatedLoadCallWords(CALL, true, settle),
    ]) {
      expect(words).toBe(
        'stopped during a call of 150 Contact row(s), 2026-12-01 10:02 UTC, and no record it named ' +
          'is left in the org: what the org took of that call is named nowhere; look for it ' +
          "among the Contact records the replay's user created from then and in the ten minutes " +
          `after, the longest a call runs, and once that is done, ${settle} settles it at your ` +
          'word, deleting nothing',
      );
      // Deleted by hand, the file no longer refused the next replay, which wrote them again.
      expect(words).not.toContain('referenceid-mapping');
      expect(words).not.toContain('--sweep-list');
    }
  });
});
