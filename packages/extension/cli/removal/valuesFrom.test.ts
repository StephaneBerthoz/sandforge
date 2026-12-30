import { describe, expect, it } from 'vitest';
import { lookedForIn, valuesFromJson, valuesFromLines } from './valuesFrom.js';

const KEPT = [{ objectApiName: 'Account', backup: 'sync-before-run-1', ids: ['1'] }];

describe('what a removal says of where the values from before are', () => {
  it('names the folder they are read in', () => {
    expect(valuesFromLines({ kept: KEPT, notKept: 0 }, 'the-folder')).toEqual([
      '  values from before read in the-folder',
    ]);
    expect(valuesFromJson({ folder: 'the-folder' })).toEqual({ valuesFrom: 'the-folder' });
  });

  it('names the folder those no longer kept were looked for in', () => {
    expect(valuesFromLines({ kept: [], notKept: 2 }, 'the-folder')).toEqual([
      '  values from before no longer kept (past sandforge.backup.maxAgeDays, or deleted): ' +
        '2 record(s) the run wrote over keep its values; looked for in the-folder',
    ]);
  });

  it('says nothing of a run that wrote over nothing, and why when nothing was read', () => {
    expect(valuesFromLines({ kept: [], notKept: 0 }, undefined)).toEqual([]);
    expect(lookedForIn(undefined)).toBe('');
    expect(valuesFromJson({ refused: 'not there' })).toEqual({ valuesUnread: 'not there' });
  });
});
