import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { insertKept, seedInsertCalls, seedWriterCalls, updateKept } from './seedRunCalls';
import {
  nodeSeedRunCreations,
  type SeedRunCreations,
  type SeedRunRecorder,
} from './SeedRunCreations';
import { runCallsNow } from '../sync/unansweredCalls';
import { previewSyncRun, removeSyncRun } from '../sync/SyncRunRemoval';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg';

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** A recorder writing down what it is told, in order. */
function recorder(): Pick<SeedRunRecorder, 'sending' | 'answered'> & { told: string[] } {
  const told: string[] = [];
  return {
    told,
    sending: (object, rows, call) => {
      told.push(
        `sending ${object} ${rows}${call?.job ? ` job ${call.job}` : ''}${call?.upsert ? ' upsert' : ''}`,
      );
    },
    answered: (object, ids) => told.push(`answered ${object} ${ids.join(',')}`),
  };
}

describe('seedWriterCalls', () => {
  it('keeps each insert call before it goes, its job once opened, and every row it wrote once it answers', () => {
    const kept = recorder();
    const counted: number[] = [];
    const calls = seedWriterCalls(kept, (count) => counted.push(count));

    calls.sending('Contact', 'insert', 2);
    calls.opened?.('Contact', 'insert', 2, fakeId('750', 1));
    calls.answered('Contact', 'insert', [
      { success: true, id: fakeId('003', 1), errors: [] },
      { success: false, errors: ['REQUIRED_FIELD_MISSING'] },
    ]);

    expect(kept.told).toEqual([
      'sending Contact 2',
      `sending Contact 2 job ${fakeId('750', 1)}`,
      `answered Contact ${fakeId('003', 1)}`,
    ]);
    expect(counted).toEqual([1]);
  });

  it('keeps of an upsert the rows the org created, never one it wrote over', () => {
    const kept = recorder();
    const calls = seedWriterCalls(kept);

    calls.sending('Account', 'upsert', 2);
    calls.answered('Account', 'upsert', [
      { success: true, id: fakeId('001', 1), created: false, errors: [] },
      { success: true, id: fakeId('001', 2), created: true, errors: [] },
    ]);

    expect(kept.told).toEqual(['sending Account 2 upsert', `answered Account ${fakeId('001', 2)}`]);
  });

  it('keeps nothing of an update of records the run did not create, nor of a delete', () => {
    const kept = recorder();
    const asked: string[] = [];
    const updating: SeedRunRecorder['updating'] = (object, records) => {
      asked.push(`${object} ${records.length}`);
      return undefined;
    };
    const calls = seedWriterCalls({ ...kept, updating });

    void calls.before?.('EventRelation', 'update', [{ Id: fakeId('0RE', 1), Status: 'New' }]);
    expect(calls.sending('EventRelation', 'update', 3)).toBeUndefined();
    calls.opened?.('EventRelation', 'update', 3, fakeId('750', 2));
    calls.answered('EventRelation', 'update', [
      { success: true, id: fakeId('0RE', 1), errors: [] },
    ]);
    calls.sending('Account', 'delete', 1);

    expect(kept.told).toEqual([]);
    expect(asked).toEqual(['EventRelation 1']);
  });

  it('keeps an update of records the run created while it is out, each try and its job, and leaves out the one that broke', () => {
    const kept = recorder();
    const line = Promise.resolve();
    const updating: SeedRunRecorder['updating'] = (object, records) => {
      kept.told.push(`updating ${object} ${records.map(({ Id }) => String(Id)).join(',')}`);
      return {
        line,
        again: () => kept.told.push('again'),
        opened: async (job) => void kept.told.push(`opened ${job}`),
        answered: () => kept.told.push('answered'),
      };
    };
    const calls = seedWriterCalls({ ...kept, updating });
    const [first, second] = [fakeId('500', 1), fakeId('500', 2)];
    const go = (id: string): unknown => {
      void calls.before?.('Case', 'update', [{ Id: id, Status: 'Closed' }]);
      return calls.sending('Case', 'update', 1);
    };

    // The writer waits for the line of what it is about to send.
    expect(go(first)).toBe(line);
    calls.sending('Case', 'update', 1);
    void calls.opened?.('Case', 'update', 1, fakeId('750', 3));
    calls.answered('Case', 'update', [{ success: true, id: first, errors: [] }]);
    go(second);
    calls.broken?.('Case', 'update', 1);
    // Said of a call after it, no answer is of the one that broke.
    calls.answered('Case', 'update', []);
    go(first);
    calls.unsent?.('Case', 'update');

    expect(kept.told).toEqual([
      `updating Case ${first}`,
      'again',
      `opened ${fakeId('750', 3)}`,
      'answered',
      `updating Case ${second}`,
      `updating Case ${first}`,
      'answered',
    ]);
  });
});

describe('the rows of a call, handed on for its records to be known by', () => {
  const sent = [{ LastName: 'One' }, { LastName: 'Two' }];

  it('hands the recorder those of a REST call that creates, a seed’s own insert included', () => {
    const handed: unknown[] = [];
    const kept: Pick<SeedRunRecorder, 'sending' | 'answered'> = {
      sending: (_object, _rows, call) => void handed.push(call),
      answered: () => undefined,
    };

    seedWriterCalls(kept).sending('Contact', 'insert', 2, undefined, undefined, sent);
    seedWriterCalls(kept).sending('Contact', 'upsert', 2, undefined, undefined, sent);
    seedInsertCalls(kept).sending('Contact', 2, { sent });

    expect(handed).toEqual([{ sent }, { upsert: true, sent }, { sent }]);
  });
});

describe('the line each call waits for', () => {
  /** A recorder whose every `sending` hands back the promise of its line, kept in order. */
  function lineKeeping() {
    const lines: Array<Promise<void>> = [];
    const kept: Pick<SeedRunRecorder, 'sending' | 'answered' | 'broken'> = {
      sending: () => {
        const line = Promise.resolve();
        lines.push(line);
        return line;
      },
      answered: () => undefined,
    };
    return { kept, lines };
  }

  it("hands the writer back the recorder's line of each call that creates, and of its job once opened", () => {
    const { kept, lines } = lineKeeping();
    const calls = seedWriterCalls(kept);

    const sent = calls.sending('Contact', 'insert', 2);
    const opened = calls.opened?.('Contact', 'upsert', 2, fakeId('750', 1));

    expect(lines).toHaveLength(2);
    expect(sent).toBe(lines[0]);
    expect(opened).toBe(lines[1]);
    // An update creates nothing of the run's: no line, nothing to wait for.
    expect(calls.sending('Contact', 'update', 2)).toBeUndefined();
  });

  it("hands a seed's own insert back the recorder's line of each call", () => {
    const { kept, lines } = lineKeeping();
    const calls = seedInsertCalls(kept);

    const sent = calls.sending('Contact', 2);
    const opened = calls.sending('Contact', 2, { job: fakeId('750', 1) });

    expect([sent, opened]).toEqual(lines);
    expect(sent).toBe(lines[0]);
  });
});

describe('insertKept', () => {
  const LINKS = [1, 2].map((n) => ({
    CaseId: fakeId('500', n),
    KnowledgeArticleId: fakeId('kA0', 1),
  }));
  const link = (kept: ReturnType<typeof recorder>, send: () => Promise<unknown>) => {
    const broken = (object: string, rows: number): void =>
      void kept.told.push(`broken ${object} ${rows}`);
    return insertKept({ ...kept, broken }, 'CaseArticle', LINKS, async () => {
      kept.told.push('sent');
      return send();
    });
  };

  it('names the call before it goes and none of what it made, which goes with its record', async () => {
    const kept = recorder();
    expect(await link(kept, async () => 'made')).toBe('made');
    expect(kept.told).toEqual(['sending CaseArticle 2', 'sent', 'answered CaseArticle ']);
  });

  it('hands on the rows it sends, whose prints tell what the org made of them', async () => {
    const sending = vi.fn(() => undefined);
    await insertKept({ ...recorder(), sending }, 'CaseArticle', LINKS, async () => 'made');
    expect(sending).toHaveBeenCalledExactlyOnceWith('CaseArticle', 2, { sent: LINKS });
  });

  it('leaves it named when its answer was lost, and not when the org refused it', async () => {
    const lost = recorder();
    const reset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    await expect(link(lost, () => Promise.reject(reset))).rejects.toBe(reset);
    expect(lost.told.at(-1)).toBe('broken CaseArticle 2');

    const refused = recorder();
    const no = Object.assign(new Error('no such object'), { errorCode: 'INVALID_TYPE' });
    await expect(link(refused, () => Promise.reject(no))).rejects.toBe(no);
    expect(refused.told.at(-1)).toBe('answered CaseArticle ');
  });

  it('sends nothing the file takes no line of', async () => {
    const send = vi.fn(async () => 'made');
    const full = new Error('disk full');
    const sending = (): Promise<void> => Promise.reject(full);
    const kept = { ...recorder(), sending };
    await expect(insertKept(kept, 'CaseArticle', LINKS, send)).rejects.toBe(full);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('a seed killed during an update of the records it created, then removed', () => {
  const COLLEAGUE = '005000000000077AAA';
  const ACCOUNT = fakeId('001', 1);
  const CONTACTS = [1, 2, 3, 4, 5].map((n) => fakeId('003', n));
  const [BOSS] = CONTACTS;
  let dir: string;
  let runs: SeedRunCreations;
  let org: MemoryRestoreOrg;

  const wait = (seconds: number): void => void vi.setSystemTime(Date.now() + seconds * 1_000);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-03-02T09:00:00.000Z') });
    dir = mkdtempSync(join(tmpdir(), 'sandforge-seed-updates-'));
    runs = nodeSeedRunCreations(dir);
    org = new MemoryRestoreOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  /** What the second pass sends the four contacts who report to the first. */
  const reports = CONTACTS.slice(1).map((Id) => ({ Id, ReportsToId: BOSS }));
  const inOrg = (id: string): Record<string, unknown> =>
    org.all('Contact').find((row) => row.Id === id) ?? {};
  /** The org writes `rows`, as the run's user unless told. */
  const saves = (rows: ReadonlyArray<Record<string, unknown>>, by = MEMORY_ORG_USER): void => {
    for (const row of rows) {
      const at = new Date().toISOString();
      Object.assign(inOrg(String(row.Id)), row, {
        LastModifiedDate: at,
        LastModifiedById: by,
        SystemModstamp: at,
      });
    }
  };

  /**
   * An account and five contacts, then `calls` of updates as the second pass
   * sends them, a minute apart: the seed is killed during the last, which the
   * org ends `landsIn` seconds after.
   */
  async function killedDuring(
    calls: ReadonlyArray<ReadonlyArray<{ Id: string }>>,
    landsIn: number,
  ): Promise<void> {
    const recorder = runs.recorder({ runId: 'op-1', targetOrgId: 'org-target' });
    recorder.runUser?.(MEMORY_ORG_USER);
    for (const [object, ids] of [
      ['Account', [ACCOUNT]],
      ['Contact', CONTACTS],
    ] as const) {
      await recorder.sending(object, ids.length);
      for (const Id of ids) {
        org.add(object, {
          Id,
          CreatedById: MEMORY_ORG_USER,
          LastModifiedById: MEMORY_ORG_USER,
          ...(object === 'Contact' ? { AccountId: ACCOUNT, ReportsToId: null } : {}),
        });
      }
      recorder.answered(object, ids);
    }
    for (const [at, rows] of calls.entries()) {
      wait(60);
      let sent = (): void => undefined;
      const gone = new Promise<void>((resolve) => (sent = resolve));
      const last = at === calls.length - 1;
      const answer = updateKept(recorder, 'Contact', rows, async () => {
        sent();
        if (last) return new Promise(() => undefined);
        wait(30);
        saves(rows);
        return rows.map(({ Id }) => ({ id: Id, success: true, errors: [] }));
      });
      await (last ? gone : answer);
    }
    wait(landsIn);
    const landing = calls.at(-1) ?? [];
    saves(landing);
  }

  /** The preview's count of what changed since, then what the removal leaves in the org. */
  async function removed(): Promise<{ changedSince: number; left: string[]; status: string }> {
    wait(30 * 60);
    const kept = await runs.get('op-1');
    if (!kept) throw new Error('no run kept');
    const { run, landing } = await runCallsNow(kept, org, { leaveOpen: true });
    const { outcome } = await previewSyncRun({ run, org, includeChanged: false, landing });
    const { result } = await removeSyncRun({ run: kept, org, includeChanged: false, store: runs });
    return {
      changedSince: (outcome.preview?.objects ?? []).reduce((sum, o) => sum + o.changedSince, 0),
      left: [...org.all('Account'), ...org.all('Contact')].map((row) => row.Id),
      status: result.status,
    };
  }

  it.each([2, 15])(
    'deletes all it wrote, the call landed %i seconds after its line',
    async (landsIn) => {
      await killedDuring([reports], landsIn);
      expect(await removed()).toEqual({ changedSince: 0, left: [], status: 'success' });
    },
  );

  it('deletes those it had updated before that call too', async () => {
    await killedDuring([reports.slice(0, 1), reports.slice(1, 2), reports.slice(2)], 15);
    expect(await removed()).toEqual({ changedSince: 0, left: [], status: 'success' });
  });

  it.each([
    ['alone in the call', reports.slice(0, 1)],
    ['each of the call', reports],
  ])(
    'keeps, with their account, those its own user came back to minutes after, %s',
    async (_which, sent) => {
      await killedDuring([sent], 2);
      wait(330);
      const theirs = sent.map(({ Id }) => Id);
      saves(theirs.map((Id) => ({ Id, Phone: '1' })));

      expect(await removed()).toEqual({
        changedSince: theirs.length,
        left: [ACCOUNT, ...theirs],
        status: 'partial',
      });
    },
  );

  it('keeps, with their account, those someone changed in the same minutes, and says as many before', async () => {
    await killedDuring([reports], 15);
    const [another, someone, again] = CONTACTS.slice(1);
    // Given another value by the user the seed ran as, and changed by someone else.
    wait(2);
    saves([{ Id: another, ReportsToId: null }]);
    saves([{ Id: someone, Phone: '1' }], COLLEAGUE);
    // Another field of it changed two minutes after, by the seed's own user.
    wait(120);
    saves([{ Id: again, Phone: '1' }]);

    const { changedSince, left, status } = await removed();

    expect(changedSince).toBe(3);
    expect(left).toEqual([ACCOUNT, another, someone, again]);
    expect(status).toBe('partial');
  });

  it('keeps no value it sent in the file, and nothing open once the org answered', async () => {
    const recorder = runs.recorder({ runId: 'op-1', targetOrgId: 'org-target' });
    recorder.answered('Contact', CONTACTS);
    let open: unknown;
    const foreign = { Id: fakeId('003', 9), ReportsToId: BOSS };
    await updateKept(recorder, 'Contact', [...reports, foreign], async () => {
      open = (await runs.get('op-1'))?.updatesOpen;
      return [];
    });
    expect(open).toEqual([
      {
        objectApiName: 'Contact',
        ids: reports.map(({ Id }) => Id),
        at: expect.any(String),
        sent: [
          {
            fields: ['ReportsToId'],
            records: reports.map(({ Id }) => [Id, expect.stringMatching(/^[0-9a-f]{16}$/)]),
          },
        ],
      },
    ]);
    await vi.waitFor(async () => expect((await runs.get('op-1'))?.updatesOpen).toBeUndefined());
  });

  it('sends the update all the same when the file takes no line of it', async () => {
    const recorder = runs.recorder({ runId: 'op-1', targetOrgId: 'org-target' });
    recorder.answered('Contact', CONTACTS);
    await vi.waitFor(async () => expect(await runs.get('op-1')).toBeDefined());
    rmSync(dir, { recursive: true, force: true });
    const send = vi.fn(async () => 'answered');
    expect(await updateKept(recorder, 'Contact', reports, send)).toBe('answered');
    expect(send).toHaveBeenCalledTimes(1);
  });
});
