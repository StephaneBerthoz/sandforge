import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  earlierRunOpenOf,
  earlierRunOpenRefusal,
  earlierRunsOpen,
  panelWayOut,
  type EarlierRuns,
  type EarlierRunsInput,
} from './earlierRunOpen.js';
import {
  nodeSyncRunCreations,
  type SyncRunCreations,
  type SyncRunKept,
} from './SyncRunCreations.js';

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** A run of the configuration into the target, stopped part way, written by a process gone since. */
function run(over: Partial<SyncRunKept> = {}): SyncRunKept {
  return {
    runId: 'run-1',
    configId: 'cfg',
    configName: 'Contacts',
    sourceOrgId: 'src',
    targetOrgId: 'tgt',
    startedAt: '2026-12-05T13:41:00.000Z',
    created: [],
    ...over,
  };
}

function input(over: Partial<EarlierRunsInput> = {}): EarlierRunsInput {
  return {
    runs: [],
    configId: 'cfg',
    target: { targetOrgId: 'tgt' },
    inserts: ['Account', 'Contact'],
    pairs: new Map(),
    pathOf: (runId) => `/runs/${runId}.ndjson`,
    ...over,
  };
}

const call = { objectApiName: 'Contact', rows: 20, at: '2026-12-05T13:42:11.598Z' };

describe('earlierRunsOpen', () => {
  it('names the REST call a run of the configuration stopped during, of an object the run inserts', () => {
    expect(earlierRunsOpen(input({ runs: [run({ inFlight: call })] }))).toEqual([
      {
        runId: 'run-1',
        file: '/runs/run-1.ndjson',
        objectApiName: 'Contact',
        rows: 20,
        why: 'call',
      },
    ]);
  });

  it('names each Bulk API job no line of its file answers, and not as a call', () => {
    const job = { ...call, rows: 250, job: '750000000000001AAA' };

    expect(
      earlierRunsOpen(input({ runs: [run({ inFlight: job, jobs: [job] })] })).map((o) => [
        o.why,
        o.rows,
      ]),
    ).toEqual([['job', 250]]);
  });

  it('names the records it created that no pair of the configuration names, and none a pair names', () => {
    const ids = [1, 2, 3].map((n) => fakeId('003', n));
    const pairs = new Map([[fakeId('003', 901).slice(0, 15), ids[0]]]);

    expect(
      earlierRunsOpen(
        input({ runs: [run({ created: [{ objectApiName: 'Contact', ids }] })], pairs }),
      ).map((o) => [o.why, o.objectApiName, o.rows]),
    ).toEqual([['unpaired', 'Contact', 2]]);
  });

  it('leaves out the files it created, which no pair ever names, and the records its removal took', () => {
    const contacts = [fakeId('003', 1)];

    expect(
      earlierRunsOpen(
        input({
          inserts: ['Contact', 'ContentDocument'],
          runs: [
            run({
              created: [
                { objectApiName: 'ContentDocument', ids: [fakeId('069', 1)] },
                { objectApiName: 'Contact', ids: contacts },
              ],
              removal: { removalLeft: [] },
            }),
          ],
        }),
      ),
    ).toEqual([]);
  });

  it('reads nothing of a run of another configuration, of another org, one that ended, or of an object the run does not insert', () => {
    const open = {
      inFlight: call,
      created: [{ objectApiName: 'Contact', ids: [fakeId('003', 1)] }],
    };

    expect(
      earlierRunsOpen(
        input({
          runs: [
            run({ ...open, runId: 'other-config', configId: 'other' }),
            run({ ...open, runId: 'other-org', targetOrgId: 'elsewhere' }),
            run({
              ...open,
              runId: 'ended',
              end: { at: '2026-12-05T13:50:00.000Z', status: 'partial' },
            }),
          ],
        }),
      ),
    ).toEqual([]);
    expect(earlierRunsOpen(input({ runs: [run(open)], inserts: ['Account'] }))).toEqual([]);
  });

  it('matches the org by its Organization id when both name it, whatever alias each was given', () => {
    const earlier = run({
      inFlight: call,
      targetOrgId: 'ALIAS-A',
      targetOrganizationId: '00D000000000001AAA',
    });

    expect(
      earlierRunsOpen(
        input({
          runs: [earlier],
          target: { targetOrgId: 'ALIAS-B', targetOrganizationId: '00D000000000001' },
        }),
      ),
    ).toHaveLength(1);
  });

  it('reads as being written, not stopped, a run under way here or in another process alive', () => {
    const writer = { pid: 4242, hostStartedAt: new Date(Date.now() - 60_000).toISOString() };
    const alive = run({
      runId: 'alive',
      inFlight: call,
      writer,
      lastWriteAt: new Date().toISOString(),
    });
    const here = run({ runId: 'here', inFlight: call });

    expect(
      earlierRunsOpen(
        input({
          runs: [alive, here],
          running: (runId) => runId === 'here',
          self: { pid: 1, startedAt: new Date(0).toISOString() },
          checks: { isAlive: () => true, bootedAt: () => 0 },
        }),
      ),
    ).toEqual([]);
  });
});

describe('earlierRunOpenRefusal', () => {
  it('names each run by its file, what it holds by object and rows, and its way out', () => {
    const message = earlierRunOpenRefusal(
      [
        { runId: 'r', file: '/runs/r.ndjson', objectApiName: 'Contact', rows: 20, why: 'call' },
        { runId: 'r', file: '/runs/r.ndjson', objectApiName: 'Contact', rows: 60, why: 'unpaired' },
      ],
      (file, whys) => `out of ${file}: ${[...whys].sort().join('+')}`,
    );

    expect(message).toBe(
      'An earlier run of this configuration into this org stopped part way, and Contact is ' +
        'inserted: what it left there would be copied a second time. /runs/r.ndjson holds a ' +
        'call of 20 Contact row(s) it stopped during, whose records the target gave no id of, ' +
        'and 60 Contact record(s) it created that no pair of the configuration names: out of ' +
        '/runs/r.ndjson: call+unpaired. Nothing was written.',
    );
  });
});

describe('panelWayOut', () => {
  it('sends a run left part way to its removal on the Sync page, and a call to the sweep that settles it', () => {
    expect(panelWayOut('/runs/r.ndjson', new Set(['unpaired']))).toBe(
      'remove it from History on the Sync page, under "Runs that never ended", with "Sweep first"',
    );
    expect(panelWayOut('/runs/r.ndjson', new Set(['call']))).toContain(
      'sandforge sync --remove /runs/r.ndjson',
    );
  });
});

describe('earlierRunOpenOf, over the runs kept on disk', () => {
  let dir: string;
  let runs: SyncRunCreations;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-earlier-open-'));
    runs = nodeSyncRunCreations(dir);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function earlierRuns(over: Partial<EarlierRuns> = {}): EarlierRuns {
    return {
      list: () => runs.list(),
      pathOf: (runId) => runs.pathOf(runId),
      target: { targetOrgId: 'tgt' },
      wayOut: (file) => `take back ${file}`,
      ...over,
    };
  }

  /** A run whose calls answered, killed between a call's answer and its pairs: its file names its creations, no pair. */
  async function killedBeforeItsPairs(): Promise<void> {
    const recorder = runs.recorder({
      runId: 'killed',
      configId: 'cfg',
      configName: 'Contacts',
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
    });
    recorder.sending?.('Contact', 2);
    recorder.answered?.('Contact', [fakeId('003', 901), fakeId('003', 902)]);
    await recorder.flush();
  }

  it('refuses a run that inserts what a killed run created without a pair, naming the file', async () => {
    await killedBeforeItsPairs();

    const open = await earlierRunOpenOf(
      earlierRuns(),
      'cfg',
      [{ objectApiName: 'Contact' }],
      new Map(),
    );

    expect(open.refusal).toContain(`${runs.pathOf('killed')} holds 2 Contact record(s)`);
    expect(open.refusal).toContain(`take back ${runs.pathOf('killed')}`);
  });

  it('lets the run go once the pairs of those records are kept', async () => {
    await killedBeforeItsPairs();
    const pairs = new Map([
      [fakeId('003', 1).slice(0, 15), fakeId('003', 901)],
      [fakeId('003', 2).slice(0, 15), fakeId('003', 902)],
    ]);

    expect(
      await earlierRunOpenOf(earlierRuns(), 'cfg', [{ objectApiName: 'Contact' }], pairs),
    ).toEqual({});
  });

  it('reads nothing for a configuration whose pairs are not kept, or a run that inserts nothing', async () => {
    await killedBeforeItsPairs();

    expect(
      await earlierRunOpenOf(earlierRuns(), 'cfg', [{ objectApiName: 'Contact' }], undefined),
    ).toEqual({});
    expect(await earlierRunOpenOf(earlierRuns(), 'cfg', [], new Map())).toEqual({});
    expect(
      await earlierRunOpenOf(undefined, 'cfg', [{ objectApiName: 'Contact' }], new Map()),
    ).toEqual({});
  });

  it('says why when the runs could not be read', async () => {
    const unreadable = earlierRuns({
      list: async () => {
        throw new Error('EACCES: permission denied');
      },
    });

    expect(
      await earlierRunOpenOf(unreadable, 'cfg', [{ objectApiName: 'Contact' }], new Map()),
    ).toEqual({
      unread: 'EACCES: permission denied',
    });
  });
});
