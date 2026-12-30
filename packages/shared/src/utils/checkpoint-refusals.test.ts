import { describe, expect, it } from 'vitest';
import {
  CHECKPOINT_NOTHING_KEYS,
  checkpointRefusalKeys,
  checkpointRefusalWords,
} from './checkpoint-refusals.js';

const KEY = 'checkpoint.refused';

describe('checkpointRefusalWords', () => {
  it('says a refusal sentence by sentence, its names and its counts beside each', () => {
    expect(
      checkpointRefusalWords(
        'DEV: 3 flow(s), trigger(s) or rule(s) of Case, Contact run as the rewind brings records ' +
          'back, gives them their values back or deletes them. Rewind refused; accept that it ' +
          'runs to rewind all the same. No record was written.',
      ),
    ).toEqual([
      {
        key: `${KEY}.automation.rewind`,
        params: { org: 'DEV', count: 3, apiNames: 'Case, Contact' },
      },
      { key: `${KEY}.accept.automationRewind`, params: {} },
      { key: `${KEY}.nothing.written`, params: {} },
    ]);
  });

  it('says a limit with its numbers as numbers, and a size as one', () => {
    expect(
      checkpointRefusalWords(
        'Bringing back 1 file takes 0.5 MB of file storage; DEV has 0 MB left. Free file ' +
          'storage, then rewind again. Nothing was written.',
      ),
    ).toEqual([
      { key: `${KEY}.files.rewind`, params: { count: 1, size: 0.5, org: 'DEV', number: 0 } },
      { key: `${KEY}.nothing.written`, params: {} },
    ]);
  });

  it('says what holds an org for the page to name it, where the sentence names none', () => {
    expect(
      checkpointRefusalWords(
        'The checkpoint was not deleted: a rewind is writing (process 42 on desk). Delete it ' +
          'once that has ended.',
      )?.map(({ key }) => key),
    ).toEqual([`${KEY}.notDeleted`, `${KEY}.writing.rewind`, `${KEY}.then.delete`]);
  });

  it('keeps what the org or the machine said as it came', () => {
    expect(
      checkpointRefusalWords(
        'The checkpoints cannot be kept in /srv/kept: it could not be made (EACCES: no; way).',
      ),
    ).toEqual([
      {
        key: `${KEY}.store.notMade`,
        params: { path: '/srv/kept', why: ' (EACCES: no; way)' },
      },
    ]);
  });

  it('says nothing of a text a part of which it does not know', () => {
    expect(checkpointRefusalWords('')).toBeUndefined();
    expect(checkpointRefusalWords('No record was written. And something else.')).toBeUndefined();
    // Never the end of a sentence taken for the name of an org.
    expect(
      checkpointRefusalWords('It broke. DEV did not answer (x): try again once it answers.'),
    ).toBeUndefined();
  });
});

describe('checkpointRefusalKeys', () => {
  it('holds each key once, those of what was not done among them', () => {
    const keys = checkpointRefusalKeys();
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of CHECKPOINT_NOTHING_KEYS) expect(keys).toContain(key);
    // What stops it before a masking left stopped is told is said by every page.
    // So is a job a person says has ended, which could not be noted.
    // An org not reached for its certificate is said by the error catalogue.
    const own = keys.filter((key) => !/^(?:common|errors)\./.test(key));
    expect(keys.filter((key) => !own.includes(key))).toEqual(
      expect.arrayContaining([
        'common.callsRunning.jobNotNoted',
        expect.stringMatching(/^common\.stoppedMasking\.refused\./),
        'errors.certificateNotTrusted.named',
        'errors.certificateNotTrusted.action',
      ]),
    );
    expect(own.every((key) => key.startsWith(`${KEY}.`))).toBe(true);
  });
});
