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

  it('tells a call whose records the note of a masking no longer names', () => {
    const said = restoreHeldWords(
      'A masking of this org stopped as it was writing over records this backup holds, and the ' +
        'org may still be writing them, which would mask them again over the restored values. ' +
        'Nothing was restored. Records not known, the note of the call that names them not read ' +
        `(/home/me/.sandforge/calls/a.json: Unexpected end of JSON input): their update got no answer: ${AGAIN}`,
    );
    expect(said?.map(({ key }) => key)).toEqual([
      'common.callsRunning.restoreMasking',
      'common.callsRunning.noteUnread',
    ]);
    expect(said?.[1].params.why).toBe(
      '/home/me/.sandforge/calls/a.json: Unexpected end of JSON input',
    );
  });

  it('tells nothing of a refusal a part of which is not known', () => {
    expect(restoreHeldWords(`${SYNC} 3 Contact record(s): something else`)).toBeUndefined();
    expect(restoreHeldWords('The backup could not be read.')).toBeUndefined();
  });

  it('names each key once', () => {
    const keys = callsRunningKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(8);
  });
});
