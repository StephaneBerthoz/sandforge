import { describe, expect, it } from 'vitest';

import { callsRunningKeys, restoreHeldWords } from './calls-running.js';

const AGAIN =
  'the org may still be running it, which Salesforce lets last ten minutes at most, and what it ' +
  'writes would come after this read: ask again from 2026-01-05T14:10:00Z, in about 9 minute(s)';
const SYNC =
  'The Sync run run-1 stopped as it was writing over records this backup holds, and the org may ' +
  'still be writing them, which would put its values back over the restored ones. Nothing was ' +
  'restored.';

describe('restoreHeldWords', () => {
  it('tells whose calls a restore waits for, then each of them with when to ask again', () => {
    const said = restoreHeldWords(
      `${SYNC} 1,200 Contact record(s): their update got no answer: ${AGAIN}. 3 Account ` +
        'record(s): Bulk API job 750000000000001AAA is still writing them in the org: ask again ' +
        'once it has ended',
    );
    expect(said).toEqual([
      { key: 'common.callsRunning.restoreSync', params: {} },
      { key: 'common.callsRunning.nothingRestored', params: {} },
      {
        key: 'common.callsRunning.noAnswer',
        params: { count: 1200, apiName: 'Contact', until: '2026-01-05T14:10:00Z', minutes: '9' },
      },
      {
        key: 'common.callsRunning.jobWorking',
        params: { count: 3, apiName: 'Account', job: '750000000000001AAA' },
      },
    ]);
  });

  it('tells every Bulk API job of a run on its own, whatever the org answered of one', () => {
    const until = '2026-01-06T14:00:00Z';
    const unread = (job: string, why: string): string =>
      `200 Contact record(s): Bulk API job ${job}, which writes them, could not be read back ` +
      `(${why}), and may still be running: ask again once the org answers for it`;
    const said = restoreHeldWords(
      `${SYNC} 200 Contact record(s): Bulk API job 750A is still writing them in the org: ask ` +
        'again once it has ended. 200 Contact record(s): Bulk API job 750B, which writes them, is ' +
        'open and never closed: it writes nothing unless it is closed, and is ended when read ' +
        `again from ${until}. ${unread('750C', 'Sorry. Try later.')}, or from ${until}, when no ` +
        `job of that day is left. ${unread('750D', 'socket hang up')}. ` +
        unread('750E', 'socket hang up'),
    );
    expect(
      said?.slice(2).map(({ key, params: { job, why, until: from } }) => [key, job, why, from]),
    ).toEqual([
      ['common.callsRunning.jobWorking', '750A', undefined, undefined],
      ['common.callsRunning.jobOpen', '750B', undefined, until],
      ['common.callsRunning.jobUnreadUntil', '750C', 'Sorry. Try later.', until],
      ['common.callsRunning.jobUnread', '750D', 'socket hang up', undefined],
      ['common.callsRunning.jobUnread', '750E', 'socket hang up', undefined],
    ]);
  });

  it('tells a call whose records the note of a masking no longer names', () => {
    const said = restoreHeldWords(
      'A masking of this org stopped as it was writing over records this backup holds, and the ' +
        'org may still be writing them, which would mask them again over the restored values. ' +
        'Nothing was restored. Records not known, the note of the call that names them not read ' +
        `(/home/me/.sandforge/calls/a.json: Unexpected end of JSON input): their update got no answer: ${AGAIN}`,
    );
    expect(said?.map(({ key }) => key)).toEqual([
      'common.callsRunning.restoreMasking',
      'common.callsRunning.nothingRestored',
      'common.callsRunning.noteUnread',
    ]);
    expect(said?.[2].params.why).toBe(
      '/home/me/.sandforge/calls/a.json: Unexpected end of JSON input',
    );
  });

  it('tells each run whose calls it waits for, with which run left each call', () => {
    const said = restoreHeldWords(
      'A run of SandForge got no answer for a call over records of an object this backup holds, ' +
        'and the org may still be running it, which would come after the restored values. A ' +
        'restore of this org stopped as it was putting back records this backup holds, and the ' +
        'org may still be writing them, which would put the values of that restore over this ' +
        `one’s. Nothing was restored. the undo of an emptying, 1,200 Contact record(s): their undelete got no answer: ${AGAIN}. ` +
        `2 Contact record(s): their update got no answer: ${AGAIN}`,
    );
    const noAnswer = (count: number) => ({
      key: 'common.callsRunning.noAnswer',
      params: { count, apiName: 'Contact', until: '2026-01-05T14:10:00Z', minutes: '9' },
    });
    expect(said).toEqual([
      { key: 'common.callsRunning.restoreOther', params: {} },
      { key: 'common.callsRunning.restoreRestore', params: {} },
      { key: 'common.callsRunning.nothingRestored', params: {} },
      {
        key: 'common.callsRunning.ofRun',
        params: {
          run: [{ key: 'common.callsRunning.by.emptyUndo', params: {} }],
          call: [noAnswer(1200)],
        },
      },
      noAnswer(2),
    ]);
  });

  it('tells apart two calls held for the same reason, whatever the org answered of each', () => {
    const unread = (rows: number, why: string): string =>
      `${rows} Contact record(s): Bulk API job 750000000000001AAA, which writes them, could not ` +
      `be read back (${why}), and may still be running: ask again once the org answers for it`;
    const said = restoreHeldWords(
      `${SYNC} ${unread(2, 'ETIMEDOUT')}. ${unread(3, 'ECONNRESET')}. 4 Contact record(s): ` +
        `their update got no answer: ${AGAIN}. 5 Contact record(s): their update got no answer: ${AGAIN}`,
    );
    expect(said?.slice(2).map(({ params }) => [params.count, params.why ?? params.until])).toEqual([
      [2, 'ETIMEDOUT'],
      [3, 'ECONNRESET'],
      [4, '2026-01-05T14:10:00Z'],
      [5, '2026-01-05T14:10:00Z'],
    ]);
  });

  it('tells nothing of a refusal a part of which is not known', () => {
    expect(restoreHeldWords(`${SYNC} 3 Contact record(s): something else`)).toBeUndefined();
    expect(restoreHeldWords('The backup could not be read.')).toBeUndefined();
  });

  it('names each key once', () => {
    const keys = callsRunningKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(29);
  });
});
