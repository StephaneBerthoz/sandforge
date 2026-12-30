import { describe, expect, it } from 'vitest';
import { runsBesideNamed, runsBesideWords } from './runsBesideWords.js';

const from = '2026-09-20T10:04:30.000Z';
const to = '2026-09-20T10:05:30.000Z';

describe('runsBesideNamed', () => {
  it('says what each run is and when it may have written', () => {
    expect(
      runsBesideNamed([
        { action: 'seed_csv_import', from, to },
        { action: 'sync_execute', from, to, unanswered: true },
        { action: 'autopilot_execute', to },
        {},
        { to, notRead: '/runs/unread.ndjson' },
      ]),
    ).toBe(
      'a CSV import, from 2026-09-20 10:04 UTC to 2026-09-20 10:05 UTC; a Sync run, one of whose ' +
        'own calls, sent 2026-09-20 10:04 UTC, got no answer; an Autopilot copy, until ' +
        '2026-09-20 10:05 UTC; a run; a run kept in /runs/unread.ndjson, which cannot be read',
    );
  });
});

describe('runsBesideWords', () => {
  it('says per object what is left, for which run, and what to do', () => {
    expect(runsBesideWords({})).toEqual([]);
    expect(
      runsBesideWords({
        callsBeside: [{ objectApiName: 'Lead', count: 2, runs: [{ action: 'frozen_load', to }] }],
      }),
    ).toEqual([
      '  Lead: 2 record(s) hold the values of rows the call sent, and another run of this machine ' +
        'may have written them: a Frozen load, until 2026-09-20 10:05 UTC. None is deleted, as ' +
        'nothing in the org tells whose they are: look at them by the Ids listed here, delete in ' +
        'the org those this run wrote, then ask for the list again',
    ]);
  });
});
