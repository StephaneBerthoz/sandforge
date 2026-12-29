import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RunPart } from '../cloneRunParts.js';
import {
  ofThisPartAlone,
  otherPartsLeftLines,
  otherPartsLeftOf,
  statusBeside,
} from './otherPartsLeft.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const JOURNAL = '/runs/clone.ndjson';

const part = (n: number, created: RunPart['created']): RunPart => ({
  part: n,
  linked: [],
  wrote: [],
  created,
});
const CASES = [id('500', 1), id('500', 2)];
const CUT = part(0, [
  { objectApiName: 'Case', ids: CASES },
  { objectApiName: 'Account', ids: [id('001', 1)] },
]);

afterEach(() => vi.unstubAllEnvs());

describe('otherPartsLeftOf', () => {
  it('counts what the cut part created for the removal of a resume that created nothing', () => {
    expect(otherPartsLeftOf({ parts: [CUT, part(1, [])], part: 1 }, JOURNAL)).toEqual({
      journal: JOURNAL,
      records: 3,
      parts: [
        {
          part: 0,
          objects: [
            { objectApiName: 'Case', records: 2 },
            { objectApiName: 'Account', records: 1 },
          ],
        },
      ],
    });
  });

  it('leaves out what a removal of the run took, and tells nothing once all of it went', () => {
    const run = { parts: [CUT, part(1, [])], part: 1 };

    expect(
      otherPartsLeftOf({ ...run, earlier: { removalLeft: [CASES[1].slice(0, 15)] } }, JOURNAL),
    ).toMatchObject({ records: 1 });
    expect(otherPartsLeftOf({ ...run, earlier: { removalLeft: [] } }, JOURNAL)).toBeUndefined();
  });

  it('tells nothing of the part removed, of a run of one part, nor of a removal of the journal', () => {
    const resume = part(1, []);
    expect(otherPartsLeftOf({ parts: [CUT, resume], part: 0 }, JOURNAL)).toBeUndefined();
    expect(otherPartsLeftOf(undefined, JOURNAL)).toBeUndefined();
    expect(otherPartsLeftOf({ parts: [CUT, resume] }, JOURNAL)).toBeUndefined();
  });
});

describe('what a removal says of the other parts', () => {
  const left = otherPartsLeftOf({ parts: [CUT, part(1, [])], part: 1 }, JOURNAL);

  it('ends no success while they hold records, and leaves any other ending as it was', () => {
    expect(statusBeside('success', left)).toBe('partial');
    expect(statusBeside('success', undefined)).toBe('success');
    expect(statusBeside('cancelled', left)).toBe('cancelled');
    expect(statusBeside('failure', left)).toBe('failure');
  });

  it('gives the line typed, its file the journal', () => {
    vi.stubEnv('SANDFORGE_RELAYED_BY', '');
    const words = ['--remove', 'r2b.json', '--target', 'DEV', '--accept-automation', '--preview'];

    const [line] = otherPartsLeftLines(left, words);

    expect(line).toContain(
      'its other part still holds 3 record(s) that no removal has deleted (part 0: Case 2, Account 1)',
    );
    expect(line).toMatch(
      /sandforge-clone\.ts --remove \/runs\/clone\.ndjson --target DEV --accept-automation$/,
    );
    expect(otherPartsLeftLines(undefined, words)).toEqual([]);
  });

  it('names the journal alone to a reader who types no line of this script', () => {
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge mcp');

    const [line] = otherPartsLeftLines(left, ['--remove', 'r2b.json', '--target', 'DEV']);

    expect(line).toContain(
      `the removal of the run's journal, ${JOURNAL}, deletes what the whole run created`,
    );
    expect(line).not.toContain('--remove');
  });

  it('says of the part alone what was said of the run', () => {
    const nothing = 'The run created no record: there is nothing of it to delete.';

    expect(ofThisPartAlone(nothing, left)).toBe(
      'This part of the run created no record: there is nothing of it to delete.',
    );
    expect(ofThisPartAlone('nothing left of the run to delete', left)).toBe(
      'nothing left of this part of the run to delete',
    );
    expect(ofThisPartAlone(nothing, undefined)).toBe(nothing);
  });
});
