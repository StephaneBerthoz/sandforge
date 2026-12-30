import { describe, expect, it } from 'vitest';
import { refusalWords } from './refusal-words';
import { NOT_PLANNED, NOT_READ } from './unread-refusals';

describe('what stopped a request before it wrote', () => {
  it('says a selection nothing was planned of sentence by sentence, each object with its reason', () => {
    expect(
      refusalWords(
        'Nothing was planned: part of the selection cannot be copied as asked. The source org ' +
          'shows its user no object Contcat, Acount: check the name, or give that user Read on ' +
          'it. The source org did not describe Case (read ECONNRESET. Try again): start again, ' +
          'once the source is reconnected if its session expired. Or leave the object out of the ' +
          'selection, then start again.',
      ),
    ).toEqual([
      { key: 'refusals.notPlanned.title', params: {} },
      { key: 'refusals.notPlanned.unknown', params: { names: 'Contcat, Acount' } },
      {
        key: 'refusals.notPlanned.notDescribed',
        params: { links: 'Case (read ECONNRESET. Try again)' },
      },
      { key: 'refusals.notPlanned.orLeaveOut', params: {} },
    ]);
  });

  it('says a file held by another command with the process that holds it, where it is known', () => {
    const held = (process: string): string =>
      `/home/me/config.json was not changed: other commands kept writing it for 10 s${process}. ` +
      'Run the command again once they end; if none runs, delete /home/me/config.json.lock first.';
    expect(refusalWords(held(', process 4242 of desk the last'))).toEqual([
      {
        key: 'refusals.notRead.fileHeldBy',
        params: {
          file: '/home/me/config.json',
          number: '10',
          job: '4242',
          host: 'desk',
          lock: '/home/me/config.json.lock',
        },
      },
    ]);
    expect(refusalWords(held(''))?.map(({ key }) => key)).toEqual(['refusals.notRead.fileHeld']);
  });

  it('says several files not read by the first of them, and why, which has words of its own', () => {
    expect(
      refusalWords('2 files, r.ndjson the first: it does not read as the file of a run'),
    ).toEqual([
      {
        key: 'refusals.notRead.severalFiles',
        params: {
          number: '2',
          name: 'r.ndjson',
          why: 'it does not read as the file of a run',
        },
      },
    ]);
    expect(refusalWords('it does not read as the file of a run')).toEqual([
      { key: 'refusals.notRead.notARunFile', params: {} },
    ]);
  });

  it('says a checkpoint’s file by what is wrong with it, and any other by the last of them', () => {
    const keysOf = (text: string): string[] | undefined =>
      refusalWords(text)?.map(({ key }) => key);
    expect(keysOf('The checkpoint’s snapshot of Account is not on this machine.')).toEqual([
      'refusals.notRead.snapshotGone',
    ]);
    expect(
      keysOf('The checkpoint’s snapshot of Account changed since it was taken: 3 rows of 4.'),
    ).toEqual(['refusals.notRead.snapshotChanged']);
    expect(keysOf('The checkpoint’s index is not on this machine.')).toEqual([
      'refusals.notRead.checkpointFiles',
    ]);
  });

  it('reads no sentence of the org’s as one of these', () => {
    for (const text of [
      'INVALID_FIELD: No such column Foo__c on entity Account',
      'The org refused the request.',
      'The read of the file failed.',
    ]) {
      expect(refusalWords(text) ?? []).not.toContainEqual(
        expect.objectContaining({ key: expect.stringMatching(/^refusals\.not(?:Read|Planned)\./) }),
      );
    }
    expect(NOT_PLANNED.length + NOT_READ.length).toBeGreaterThan(50);
  });
});
