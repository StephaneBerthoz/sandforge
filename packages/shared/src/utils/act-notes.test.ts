import { describe, expect, it } from 'vitest';
import { actNote, actNoteKeys, callNote, UNWORDED } from './act-notes.js';

describe('actNote', () => {
  it('gives the key of a note an act wrote, and what it holds', () => {
    const said =
      'The checkpoint could not be told when the rewind ended (EACCES: permission denied): its ' +
      'list may not offer to undo it.';
    expect(actNote(said)).toEqual({
      code: 'actNotes.endUntold',
      params: { why: 'EACCES: permission denied' },
      message: said,
    });
  });

  it('gives a count as a number, a list as it came, and a reason of two lines whole', () => {
    expect(
      actNote(
        '1200 record(s) the run 6c0f-12 wrote were last changed as it wrote by Ada, Grace, who ' +
          'changed nearly all it wrote, or nearly all of one object as it wrote it: read as the ' +
          "target's automation, so the removal of that run will not keep them for it. To keep " +
          'one, change any field of it before that removal.',
      ),
    ).toMatchObject({
      code: 'actNotes.readAsAutomation',
      params: { count: 1200, run: '6c0f-12', users: 'Ada, Grace' },
    });
    expect(
      actNote('A link between a file and a record: INSUFFICIENT_ACCESS: no\nrights here').params,
    ).toEqual({ why: 'INSUFFICIENT_ACCESS: no\nrights here' });
  });

  it('tells a job to ask about again from one that is not', () => {
    const job =
      "2 Contact record(s) the run's user changed after the run's last write are kept as " +
      'changed since: Bulk API job 750000000000001, an update of the run that got no answer, ' +
      'may have written them, and could not be read back (NOT_FOUND).';
    expect(actNote(job).code).toBe('actNotes.jobMayHaveWritten');
    expect(actNote(`${job} Ask again once the org answers for it.`)).toMatchObject({
      code: 'actNotes.jobMayHaveWrittenAskAgain',
      params: { count: 2, object: 'Contact', job: '750000000000001', why: 'NOT_FOUND' },
    });
  });

  it('gives a sentence no entry knows as it came, with nothing read in it', () => {
    expect(actNote('The org is asleep.')).toEqual({
      code: UNWORDED,
      message: 'The org is asleep.',
    });
  });
});

describe('callNote', () => {
  it('gives what is said of the calls a run left out, and the English it is logged as', () => {
    expect(callNote('foundRemoval', { org: 'Maple UAT', each: '12 Contact, 3 Account' })).toEqual({
      code: 'actNotes.calls.foundRemoval',
      params: { org: 'Maple UAT', each: '12 Contact, 3 Account' },
      message:
        'Found in Maple UAT, kept as written by the run and deleted with its records: ' +
        '12 Contact, 3 Account.',
    });
  });
});

describe('actNoteKeys', () => {
  it('names each key once, all of the one namespace a page loads', () => {
    const keys = actNoteKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.filter((key) => !key.startsWith('actNotes.'))).toEqual([]);
    expect(keys).toContain('actNotes.calls.lookedFor');
  });
});
