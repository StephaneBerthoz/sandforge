import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ANOTHER_PID } from '../../test/otherProcesses.js';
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
import { removeSyncRun } from './SyncRunRemoval.js';
import { MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';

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
    sourceOrgId: 'src',
    target: { targetOrgId: 'tgt' },
    inserts: ['Account', 'Contact'],
    pairs: new Map(),
    pathOf: (runId) => `/runs/${runId}.ndjson`,
    ...over,
  };
}

const call = { objectApiName: 'Contact', rows: 20, at: '2026-12-05T13:42:11.598Z' };

/** The configuration the run is of, read from the source the earlier runs read. */
const CONFIG = { id: 'cfg', sourceOrgId: 'src' };

describe('earlierRunsOpen', () => {
  it('names the REST call a run of the configuration stopped during, of an object the run inserts', () => {
    expect(earlierRunsOpen(input({ runs: [run({ inFlight: call })] }))).toEqual([
      {
        runId: 'run-1',
        file: '/runs/run-1.ndjson',
        objectApiName: 'Contact',
        rows: 20,
        why: 'call',
        at: call.at,
      },
    ]);
  });

  it('names a REST call that broke once out, past the call the run went on to', () => {
    // Its line taken over by the next call's, the call that broke was named
    // nowhere, and the next run copied its rows again.
    const next = { ...call, rows: 2, at: '2026-12-05T13:42:30.000Z' };

    expect(
      earlierRunsOpen(input({ runs: [run({ inFlight: next, brokenCalls: [call] })] })).map((o) => [
        o.why,
        o.objectApiName,
        o.rows,
      ]),
    ).toEqual([
      ['call', 'Contact', 2],
      ['broken', 'Contact', 20],
    ]);
  });

  it('names the call that broke once out of a run that ended, and not the one it had sent last', () => {
    // A run that ended was skipped whole: the next run copied the rows of its
    // broken call a second time, while the page said it would be refused.
    const ended = run({
      end: { at: '2026-12-05T13:45:00.000Z', status: 'partial' },
      inFlight: call,
      brokenCalls: [call],
    });

    const open = earlierRunsOpen(input({ runs: [ended] }));

    expect(open.map((o) => [o.why, o.objectApiName, o.rows])).toEqual([['broken', 'Contact', 20]]);
    const refusal = earlierRunOpenRefusal(open, panelWayOut);
    // Said as it is: it ended, it did not stop part way.
    expect(refusal).toContain(
      'An earlier run of this configuration into this org ended after a call that broke once ' +
        'it was out, and Contact is inserted',
    );
    expect(refusal).not.toContain('stopped part way');
    expect(refusal).toContain(
      'a call of 20 Contact row(s) that broke once it was out, whose records the target may hold',
    );
    // It created nothing: no entry of History offers its removal, the runs that never ended do.
    expect(refusal).toContain(
      'in History on the Sync page, under "Runs the history does not list", delete what it ' +
        'created with "Sweep first" ticked: a call that broke once it was out is settled',
    );
    const created = earlierRunsOpen(
      input({
        runs: [{ ...ended, created: [{ objectApiName: 'Account', ids: [fakeId('001', 1)] }] }],
      }),
    );
    expect(earlierRunOpenRefusal(created, panelWayOut)).toContain(
      'in History on the Sync page, delete what it created with "Sweep first" ticked: a call that broke',
    );
    expect(earlierRunsOpen(input({ runs: [{ ...ended, brokenCalls: undefined }] }))).toEqual([]);
  });

  it('names the Bulk API job a run that ended never read back, and lets the next run go once it is answered', () => {
    // Its state unreadable, the job wrote its contacts after the run had
    // ended: the next run of the configuration copied every one again.
    const job = { ...call, rows: 250, job: '750000000000001AAA' };
    const ended = run({
      end: { at: '2026-12-05T13:45:00.000Z', status: 'partial' },
      jobs: [job],
    });

    const open = earlierRunsOpen(input({ runs: [ended] }));

    expect(open).toEqual([
      {
        runId: 'run-1',
        file: '/runs/run-1.ndjson',
        objectApiName: 'Contact',
        rows: 250,
        why: 'job',
        ended: { inHistory: false },
      },
    ]);
    const refusal = earlierRunOpenRefusal(open, panelWayOut);
    expect(refusal).toContain(
      'An earlier run of this configuration into this org ended before all it wrote could be ' +
        'read back, and Contact is inserted: what it left there would be copied a second time.',
    );
    expect(refusal).toContain(
      'a Bulk API job of 250 Contact row(s) no line of its file answers: in History on the ' +
        'Sync page, under "Runs the history does not list", delete what it created',
    );
    expect(refusal).not.toContain('stopped part way');
    expect(earlierRunsOpen(input({ runs: [ended], inserts: ['Account'] }))).toEqual([]);
    expect(earlierRunsOpen(input({ runs: [{ ...ended, jobs: undefined }] }))).toEqual([]);
  });

  it('names what the job of a run that ended created, read back since, that no pair names, and no other record of it', () => {
    // Listing the run reads its job back: the job was open no more, and its
    // contacts, which no pair names, were copied again.
    const [paired, ofTheJob] = [fakeId('003', 901), fakeId('003', 902)];
    const ended = run({
      end: { at: '2026-12-05T13:45:00.000Z', status: 'partial' },
      created: [{ objectApiName: 'Contact', ids: [paired, ofTheJob] }],
      createdReadBack: [ofTheJob],
    });

    const open = earlierRunsOpen(input({ runs: [ended] }));

    expect(open.map((o) => [o.why, o.rows, o.ended])).toEqual([
      ['unpaired', 1, { inHistory: true }],
    ]);
    // Listed by its own entry when the run itself had created something, and not otherwise.
    const alone = { ...ended, created: [{ objectApiName: 'Contact', ids: [ofTheJob] }] };
    expect(earlierRunsOpen(input({ runs: [alone] }))[0]?.ended).toEqual({ inHistory: false });
    // Taken back by its removal, or named by a pair since: nothing is copied twice.
    const taken = { ...ended, removal: { removalLeft: [] } };
    expect(earlierRunsOpen(input({ runs: [taken] }))).toEqual([]);
    const pairs = new Map([[fakeId('003', 2).slice(0, 15), ofTheJob]]);
    expect(earlierRunsOpen(input({ runs: [ended], pairs }))).toEqual([]);
  });

  it('says of runs of which one stopped and one ended with its job unread that they did', () => {
    const job = { ...call, job: '750000000000001AAA' };
    const message = earlierRunOpenRefusal(
      earlierRunsOpen(
        input({
          runs: [
            run({ inFlight: call }),
            run({
              runId: 'run-2',
              end: { at: '2026-12-05T13:45:00.000Z', status: 'partial' },
              jobs: [job],
            }),
          ],
        }),
      ),
      panelWayOut,
    );

    expect(message).toContain(
      'Earlier runs of this configuration into this org stopped part way, or ended before all ' +
        'they wrote could be read back, and Contact is inserted',
    );
  });

  it('sends a Real-Time session to the sessions its tab lists, which History does not', () => {
    expect(
      panelWayOut('session.ndjson', new Set(['unpaired']), { inHistory: false, session: true }),
    ).toBe(
      'under Earlier sessions, at the bottom of the Real-Time tab, delete what that session ' +
        'created once it has stopped',
    );
  });

  it('sends to its own entry of History a run that ended having only written over records, which History lists', () => {
    // Placed by its creations alone, a run that upserted accounts over the
    // target's and broke on its contacts was sent among the runs that never
    // ended, which History does not list it under.
    const wroteOver = run({
      end: { at: '2026-12-05T13:45:00.000Z', status: 'partial' },
      brokenCalls: [call],
      overwritten: [{ objectApiName: 'Account', backup: 'bk-1', ids: [fakeId('001', 1)] }],
    });

    const open = earlierRunsOpen(input({ runs: [wroteOver] }));

    expect(open[0]?.ended).toEqual({ inHistory: true });
    expect(earlierRunOpenRefusal(open, panelWayOut)).toContain(
      'in History on the Sync page, delete what it created with "Sweep first" ticked',
    );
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

  it('names the records it created whose source record no pair names, or that no copies line names', () => {
    // Three copies: the first's source paired, the second's not, the third
    // never named by a copies line, killed before its pairs were written.
    const ids = [901, 902, 903].map((n) => fakeId('003', n));
    const copies = { [fakeId('003', 1)]: ids[0], [fakeId('003', 2)]: ids[1] };
    const pairs = new Map([[fakeId('003', 1).slice(0, 15), ids[0]]]);

    expect(
      earlierRunsOpen(
        input({ runs: [run({ created: [{ objectApiName: 'Contact', ids }], copies })], pairs }),
      ).map((o) => [o.why, o.objectApiName, o.rows]),
    ).toEqual([['unpaired', 'Contact', 2]]);
  });

  it('reads a file written before copies lines by its records: the ones a pair names are not counted', () => {
    // Kept by 1.86.0: no copies line, every record of it named by a pair but
    // the last. Counted all, the next run was refused for sound copies.
    const ids = [901, 902, 903].map((n) => fakeId('001', n));
    const pairs = new Map([
      [fakeId('001', 1).slice(0, 15), ids[0]],
      [fakeId('001', 2).slice(0, 15), ids[1]],
    ]);

    expect(
      earlierRunsOpen(
        input({ runs: [run({ created: [{ objectApiName: 'Account', ids }] })], pairs }),
      ).map((o) => [o.why, o.objectApiName, o.rows]),
    ).toEqual([['unpaired', 'Account', 1]]);
  });

  it('counts again a copy a run deleted that a removal of that run brought back', () => {
    const back = fakeId('003', 901);
    const killed = run({
      created: [{ objectApiName: 'Contact', ids: [back] }],
      copies: { [fakeId('003', 1)]: back },
    });
    const delta = run({
      runId: 'delta',
      end: { at: '2026-12-06T10:00:00.000Z', status: 'success' },
      deleted: [{ objectApiName: 'Contact', ids: [back] }],
      removal: { undeleteLeft: [], undeletedAt: '2026-12-07T10:00:00.000Z' },
    });

    expect(earlierRunsOpen(input({ runs: [killed, delta] })).map((o) => o.rows)).toEqual([1]);
  });

  it('counts no copy a run deleted that its removal found gone from the recycle bin, and still counts the one it brought back', () => {
    const back = fakeId('003', 901);
    const purged = fakeId('003', 902);
    const killed = run({
      created: [{ objectApiName: 'Contact', ids: [back, purged] }],
      copies: { [fakeId('003', 1)]: back, [fakeId('003', 2)]: purged },
    });
    const delta = run({
      runId: 'delta',
      end: { at: '2026-12-06T10:00:00.000Z', status: 'success' },
      deleted: [{ objectApiName: 'Contact', ids: [back, purged] }],
      removal: {
        undeleteLeft: [],
        undeleteGone: [purged],
        undeletedAt: '2026-12-07T10:00:00.000Z',
      },
    });

    expect(earlierRunsOpen(input({ runs: [killed, delta] })).map((o) => o.rows)).toEqual([1]);
  });

  it('counts no copy whose source record a later run copied again, its pair naming the new copy', () => {
    // A copy of a run killed then taken up again, deleted in the target and
    // copied again: the source record is paired with the new copy, and no run
    // would copy it a third time.
    const deletedThenCopiedAgain = fakeId('003', 901);
    const run1 = run({
      created: [{ objectApiName: 'Contact', ids: [deletedThenCopiedAgain] }],
      copies: { [fakeId('003', 1)]: deletedThenCopiedAgain },
    });
    const pairs = new Map([[fakeId('003', 1).slice(0, 15), fakeId('003', 950)]]);

    expect(earlierRunsOpen(input({ runs: [run1], pairs }))).toEqual([]);
  });

  it('counts no copy a run deleted since, as the source had deleted its record', () => {
    const gone = fakeId('003', 901);
    const killed = run({
      created: [{ objectApiName: 'Contact', ids: [gone] }],
      copies: { [fakeId('003', 1)]: gone },
    });
    const delta = run({
      runId: 'delta',
      end: { at: '2026-12-06T10:00:00.000Z', status: 'success' },
      deleted: [{ objectApiName: 'Contact', ids: [gone] }],
    });

    expect(earlierRunsOpen(input({ runs: [killed, delta] }))).toEqual([]);
  });

  it('reads nothing of a run of the configuration from another source, whose records are other ones', () => {
    expect(
      earlierRunsOpen(
        input({
          runs: [
            run({
              sourceOrgId: 'other-source',
              inFlight: call,
              created: [{ objectApiName: 'Contact', ids: [fakeId('003', 901)] }],
            }),
          ],
        }),
      ),
    ).toEqual([]);
  });

  it('matches the source by its Organization id when both name it, whatever alias each was given', () => {
    const [source, other] = [fakeId('00D', 1), fakeId('00D', 2)];
    const earlier = run({ inFlight: call, sourceOrgId: 'prod', sourceOrganizationId: source });
    const from = (sourceOrgId: string, sourceOrganizationId?: string) =>
      earlierRunsOpen(input({ runs: [earlier], sourceOrgId, sourceOrganizationId }));

    expect(from('ci-prod', source)).toHaveLength(1);
    // The panel, which names its orgs by that id.
    expect(from(source)).toHaveLength(1);
    expect(from('prod')).toHaveLength(1);
    // The source refreshed since, whose records keep the ids of those the run copied.
    expect(from('prod', other)).toHaveLength(1);
    expect(from('ci-prod')).toEqual([]);
    // Then named by another alias: known by what the first one named.
    expect(from('ci-prod', other)).toEqual([]);
    const known = { sourcesBefore: [{ sourceOrgId: 'prod', sourceOrganizationId: other }] };
    expect(
      earlierRunsOpen(
        input({ runs: [earlier], sourceOrgId: 'ci-prod', sourceOrganizationId: other, ...known }),
      ),
    ).toHaveLength(1);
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
    const writer = { pid: ANOTHER_PID, hostStartedAt: new Date(Date.now() - 60_000).toISOString() };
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
        'and 60 Contact record(s) it created whose source record no pair of the configuration ' +
        'names: out of ' +
        '/runs/r.ndjson: call+unpaired. Nothing was written.',
    );
  });
});

describe('panelWayOut', () => {
  it('sends a run left part way to its removal on the Sync page, its sweep settling a call, and prints no command', () => {
    expect(panelWayOut('/runs/r.ndjson', new Set(['unpaired']))).toBe(
      'in History on the Sync page, under "Runs the history does not list", delete what it ' +
        'created with "Sweep first" ticked',
    );
    const call = panelWayOut('/my runs/r.ndjson', new Set(['call']));
    expect(call).toContain("settled once that sweep finds nothing of it left in the call's window");
    expect(call).not.toContain('sandforge sync');
    expect(call).not.toContain('/my runs/');
  });

  it('sends a run cut short that holds a call under way and one that broke to the runs that never ended, the sweep or its list settling both', () => {
    // Worded by the reasons alone, a run that never ended and held a broken
    // call was sent to an entry of History it has none of.
    expect(panelWayOut('/runs/r.ndjson', new Set(['call', 'broken']))).toBe(
      'in History on the Sync page, under "Runs the history does not list", delete what it ' +
        'created with "Sweep first" ticked: a call it stopped during, or that broke once it was ' +
        "out, is settled once that sweep finds nothing of it left in the call's window, or its " +
        'list does, deleting nothing; when nothing the run created is left in the org to date ' +
        "it, or it holds what the call or someone made, the run's card names the command that " +
        "settles the call at your word: the run's removal, which undoes the rest of the run",
    );
    expect(panelWayOut('/runs/r.ndjson', new Set(['broken']))).toContain(
      'under "Runs the history does not list"',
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

  /**
   * A run whose calls answered, killed between a call's answer and its pairs:
   * its file names its creations, no copies line — or, `copied`, the copies
   * lines its pairs were written with.
   */
  async function killedBeforeItsPairs(copied = false): Promise<void> {
    const recorder = runs.recorder({
      runId: 'killed',
      configId: 'cfg',
      configName: 'Contacts',
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
    });
    recorder.sending?.('Contact', 2);
    recorder.answered?.('Contact', [fakeId('003', 901), fakeId('003', 902)]);
    if (copied) {
      recorder.copies?.('Contact', [
        [fakeId('003', 1), fakeId('003', 901)],
        [fakeId('003', 2), fakeId('003', 902)],
      ]);
    }
    await recorder.flush();
  }

  it('refuses a run that inserts what a killed run created without a pair, naming the file', async () => {
    await killedBeforeItsPairs();

    const open = await earlierRunOpenOf(
      earlierRuns(),
      CONFIG,
      [{ objectApiName: 'Contact' }],
      new Map(),
    );

    expect(open.refusal).toContain(`${runs.pathOf('killed')} holds 2 Contact record(s)`);
    expect(open.refusal).toContain(`take back ${runs.pathOf('killed')}`);
  });

  it("reads a killed run of the run's source under another alias of it", async () => {
    const source = fakeId('00D', 1);
    const recorder = runs.recorder({
      runId: 'killed',
      configId: 'cfg',
      configName: 'Contacts',
      sourceOrgId: 'prod',
      sourceOrganizationId: source,
      targetOrgId: 'tgt',
    });
    recorder.sending?.('Contact', 2);
    recorder.answered?.('Contact', [fakeId('003', 901), fakeId('003', 902)]);
    await recorder.flush();
    const open = (over: Partial<EarlierRuns>) =>
      earlierRunOpenOf(earlierRuns(over), CONFIG, [{ objectApiName: 'Contact' }], new Map());

    expect((await open({ sourceOrganizationId: source })).refusal).toContain('holds 2 Contact');
    const known = { sourcesBefore: [{ sourceOrgId: 'prod' }] };
    expect((await open(known)).refusal).toContain('holds 2 Contact');
    expect(await open({ sourceOrganizationId: fakeId('00D', 2) })).toEqual({});
    expect(await open({})).toEqual({});
  });

  it('lets the run go once the removal of the run that deleted those records found the recycle bin emptied', async () => {
    await killedBeforeItsPairs();
    const purged = [fakeId('003', 901), fakeId('003', 902)];
    const org = new MemoryRemovalOrg();
    for (const id of purged) {
      org.add('Contact', { Id: id });
      org.trash('Contact', id);
      org.purge(id);
    }
    const recorder = runs.recorder({
      runId: 'delta',
      configId: 'cfg',
      configName: 'Contacts',
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
    });
    recorder.deleted?.('Contact', purged);
    await recorder.end({ status: 'success' });
    const delta = await runs.get('delta');
    if (!delta) throw new Error('kept no run');

    const { result } = await removeSyncRun({
      run: delta,
      org,
      includeChanged: false,
      store: runs,
      undelete: (ids) => org.undelete(ids),
    });

    expect(result.undeleted).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', undeleted: 0, goneForGood: 2 }),
    ]);
    const open = await earlierRunOpenOf(
      earlierRuns(),
      CONFIG,
      [{ objectApiName: 'Contact' }],
      new Map(),
    );
    expect(open.refusal).toBeUndefined();
  });

  it('lets the run go once the pairs of those records are kept', async () => {
    await killedBeforeItsPairs(true);
    const pairs = new Map([
      [fakeId('003', 1).slice(0, 15), fakeId('003', 901)],
      [fakeId('003', 2).slice(0, 15), fakeId('003', 902)],
    ]);

    expect(
      await earlierRunOpenOf(earlierRuns(), CONFIG, [{ objectApiName: 'Contact' }], pairs),
    ).toEqual({});
  });

  it('reads nothing for a configuration whose pairs are not kept, or a run that inserts nothing', async () => {
    await killedBeforeItsPairs();

    expect(
      await earlierRunOpenOf(earlierRuns(), CONFIG, [{ objectApiName: 'Contact' }], undefined),
    ).toEqual({});
    expect(await earlierRunOpenOf(earlierRuns(), CONFIG, [], new Map())).toEqual({});
    expect(
      await earlierRunOpenOf(undefined, CONFIG, [{ objectApiName: 'Contact' }], new Map()),
    ).toEqual({});
  });

  it('says why when the runs could not be read', async () => {
    const unreadable = earlierRuns({
      list: async () => {
        throw new Error('EACCES: permission denied');
      },
    });

    expect(
      await earlierRunOpenOf(unreadable, CONFIG, [{ objectApiName: 'Contact' }], new Map()),
    ).toEqual({
      unread: 'EACCES: permission denied',
    });
  });
});
