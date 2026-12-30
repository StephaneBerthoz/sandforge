import { describe, expect, it } from 'vitest';
import { refusalWords } from './refusal-words';
import { NO_APEX_CLASS, NOT_PLANNED, NOT_READ } from './unread-refusals';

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

  it('says of a record why no Apex test class was made of it, one sentence after another', () => {
    expect(
      refusalWords(
        'Case.AccountId, Case.ContactId must name a record, and the one they name is not created ' +
          "by the class: the org already holds it, and a test does not see the org's records. " +
          'Start from that record instead, or choose the depth Deep. Event.CalendarId must name ' +
          'a record of Calendar, which no clone creates, whatever its depth, and a test does not ' +
          "see the org's own. Start from another record, such as the one it belongs to, or choose " +
          'the depth Direct when the one set is deeper. No class was written.',
      ),
    ).toEqual([
      { key: 'refusals.asApex.required', params: { names: 'Case.AccountId, Case.ContactId' } },
      {
        key: 'refusals.asApex.requiredNever',
        params: { names: 'Event.CalendarId', objects: 'Calendar' },
      },
      { key: 'refusals.asApex.notWritten', params: {} },
    ]);
  });

  it('never repeats the name the extension gives a request that ran out of time', () => {
    expect(refusalWords('Operation "forge:undo-beside" timed out after 60000ms')).toEqual([
      { key: 'refusals.notRead.timedOut', params: { number: '60000' } },
    ]);
  });

  it('reads no sentence of the org’s as one of these', () => {
    for (const text of [
      'INVALID_FIELD: No such column Foo__c on entity Account',
      'The org refused the request.',
      'The read of the file failed.',
    ]) {
      expect(refusalWords(text) ?? []).not.toContainEqual(
        expect.objectContaining({
          key: expect.stringMatching(/^refusals\.(?:notRead|notPlanned|asApex)\./),
        }),
      );
    }
    expect(NOT_PLANNED.length + NOT_READ.length + NO_APEX_CLASS.length).toBeGreaterThan(50);
  });
});
