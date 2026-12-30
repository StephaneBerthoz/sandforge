import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { CallsSentAgain } from '../../core/common/callsSentAgain.js';
import type { ForgeProgressEvent } from './ForgeExecutor.js';
import { connectionTo, DroppingOrg, shortWaits } from '../../test/droppingOrg.js';
import { publishArticleVersion } from '../../core/common/articlePublication.js';
import { CallsOut, callsOutIn } from '../sync/callsOut.js';
import { UnreachedCalls, UPDATES_ALONE, waitingForTheTarget } from './unreachedCalls.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const unreachable = (): Error =>
  Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
const lost = (): Error => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });

/** The writes of a run whose calls answer what `answers` holds, in turn, and are taken after. */
function aRun(answers: Array<() => Error>, state: { gone?: boolean; stopped?: boolean } = {}) {
  const waited: number[] = [];
  const said: ForgeProgressEvent[] = [];
  const answer = vi.fn(async (..._args: unknown[]): Promise<string> => {
    const next = answers.shift();
    if (next) throw next();
    return 'taken';
  });
  const calls = new UnreachedCalls(
    () => state.gone === true,
    () => state.stopped === true,
    async (ms) => void waited.push(ms),
  );
  const again = new CallsSentAgain();
  calls.begin((event) => void said.push(event), again);
  const deps = {
    updateRecords: answer,
    insertRecords: answer,
    insertAlone: answer,
    insertFile: answer,
    publishArticle: answer,
    bulkWriteRecords: answer,
    queryRecords: answer,
  };
  return { calls, deps, answer, waited, said, state, again };
}

describe('the calls of a run noted while they are out', () => {
  const ORG = '00D000000000001AAA';

  it('are those its journal keeps no call of, dated as they last went', async () => {
    const { calls, deps, answer } = aRun([lost]);
    let clock = 0;
    const seen: string[] = [];
    answer.mockImplementationOnce(async () => {
      seen.push(...callsOutIn(ORG).map(({ at }) => at));
      throw lost();
    });
    calls.begin(
      () => undefined,
      undefined,
      new CallsOut(
        { orgId: ORG, runId: 'run', by: 'clone' },
        { now: () => new Date(Date.UTC(2026, 0, 1) + clock++) },
      ),
    );
    const noted = () =>
      callsOutIn(ORG).map(({ doing, objectApiName }) => `${doing} ${objectApiName}`);

    const writes = calls.waitingOut(deps);
    answer.mockImplementation(async (...args) => {
      seen.push(`${String(args[1])}: ${noted().join(', ')}`);
      return 'taken';
    });
    await writes.updateRecords(ORG, 'Contact', [{}]);
    await writes.insertRecords(ORG, 'ContentDocumentLink', [{}]);
    await writes.insertRecords(ORG, 'Account', [{}]);
    await writes.insertFile(ORG, 'ContentVersion', {});

    expect(seen).toEqual([
      '2026-01-01T00:00:00.000Z',
      'Contact: update Contact',
      'ContentDocumentLink: insert ContentDocumentLink',
      'Account: ',
      'ContentVersion: ',
    ]);
    expect(noted()).toEqual([]);
  });
});

describe('the waits of a run for a target no call reaches', () => {
  it.each([
    ['updateRecords', ['tgt', 'Contact', []], 'Contact'],
    ['insertRecords', ['tgt', 'Contact', []], 'Contact'],
    ['insertAlone', ['tgt', 'Contact', {}], 'Contact'],
    ['insertFile', ['tgt', { title: 'a' }], 'Files'],
    ['publishArticle', ['tgt', 'an id'], 'Articles'],
  ] as const)(
    'sends a call of %s again after a wait doubled each time',
    async (write, args, what) => {
      const { calls, deps, answer, waited, said, again } = aRun([
        unreachable,
        unreachable,
        unreachable,
      ]);

      await expect(calls.waitingOut(deps)[write](...args)).resolves.toBe('taken');

      expect(answer).toHaveBeenCalledTimes(4);
      // Three more requests than its gate priced, which the run's end says.
      expect(again.list()).toEqual([{ why: 'unreached', calls: 3 }]);
      expect(answer.mock.calls.every((sent) => sent[0] === 'tgt')).toBe(true);
      expect(waited).toHaveLength(3);
      // As the resends of a row: up to half of each wait is left to chance.
      [2_000, 4_000, 8_000].forEach((most, at) => {
        expect(waited[at]).toBeGreaterThanOrEqual(most / 2);
        expect(waited[at]).toBeLessThanOrEqual(most);
      });
      expect(said.map(({ message }) => message.replace(/in \d+ s/, 'in N s'))).toEqual(
        [1, 2, 3].map(
          (n) =>
            `[waiting] ${what}: a call never reached the target (connect ECONNREFUSED). ` +
            `Sent again in N s (${n} of 3).`,
        ),
      );
    },
  );

  it('throws what the fourth call threw', async () => {
    const { calls, deps, answer } = aRun(Array.from({ length: 5 }, () => unreachable));
    await expect(calls.waitingOut(deps).updateRecords('tgt', 'Case', [])).rejects.toThrow(
      'ECONNREFUSED',
    );
    expect(answer).toHaveBeenCalledTimes(4);
  });

  // One connection cut for a second left the lookup an update carried empty
  // for good: sent twice, an update sets the same values.
  it('sends an update again whose answer was lost, and says which', async () => {
    const { calls, deps, answer, waited, said, again } = aRun([lost, unreachable]);

    await expect(calls.waitingOut(deps).updateRecords('tgt', 'Account', [])).resolves.toBe('taken');

    expect(answer).toHaveBeenCalledTimes(3);
    expect(waited).toHaveLength(2);
    expect(said.map(({ message }) => message.replace(/in \d+ s/, 'in N s'))).toEqual([
      '[waiting] Account: the answer to an update was lost (socket hang up). Sent again in N s (1 of 3).',
      '[waiting] Account: a call never reached the target (connect ECONNREFUSED). Sent again in N s (2 of 3).',
    ]);
    expect(again.list()).toEqual([
      { why: 'answerLost', calls: 1 },
      { why: 'unreached', calls: 1 },
    ]);
  });

  it.each([
    ['a file link', 'insertRecords', ['tgt', 'ContentDocumentLink', []], 'ContentDocumentLink'],
    ['an article published', 'publishArticle', ['tgt', 'Knowledge__kav', {}], 'Articles'],
  ] as const)(
    'sends %s again whose answer was lost, which the org holds once',
    async (_, write, args, what) => {
      const { calls, deps, answer, said } = aRun([lost]);
      await expect(calls.waitingOut(deps)[write](...args)).resolves.toBe('taken');
      expect(answer).toHaveBeenCalledTimes(2);
      expect(said.map(({ message }) => message.replace(/in \d+ s/, 'in N s'))).toEqual([
        `[waiting] ${what}: the answer to a call was lost (socket hang up). Sent again in N s (1 of 3).`,
      ]);
    },
  );

  it('waits for one update that no send of brings an answer, and not for those after it', async () => {
    const { calls, deps, answer, waited } = aRun(Array.from({ length: 6 }, () => lost));
    const { updateRecords } = calls.waitingOut(deps);

    for (const sent of [4, 5, 6]) {
      await expect(updateRecords('tgt', 'Case', [])).rejects.toThrow('socket hang up');
      expect(answer).toHaveBeenCalledTimes(sent);
    }
    expect(waited).toHaveLength(3);
  });

  it('waits for an update again once the target answered one', async () => {
    const answers = Array.from({ length: 4 }, () => lost);
    const { calls, deps, answer, waited } = aRun(answers);
    const { updateRecords } = calls.waitingOut(deps);
    await expect(updateRecords('tgt', 'Case', [])).rejects.toThrow('socket hang up');
    await updateRecords('tgt', 'Case', []);
    answers.push(lost);

    await expect(updateRecords('tgt', 'Case', [])).resolves.toBe('taken');

    expect(answer).toHaveBeenCalledTimes(7);
    expect(waited).toHaveLength(4);
  });

  it.each([
    ['a read', 'queryRecords', 'tgt', 4],
    ['an insert of the rows, whose writer waits itself', 'insertRecords', 'tgt', 4],
    ['a read of the source, which says nothing of the target', 'queryRecords', 'src', 3],
  ] as const)(
    'waits, or not, for an update after the answer of %s',
    async (_what, call, org, waits) => {
      const answers = Array.from({ length: 4 }, () => lost);
      const { calls, deps, waited } = aRun(answers);
      const ofTheRows = calls.waitingOut(deps, UPDATES_ALONE);
      const { updateRecords } = calls.waitingOut(deps);
      await expect(updateRecords('tgt', 'Case', [])).rejects.toThrow('socket hang up');
      await ofTheRows[call](org, 'Case', []);
      answers.push(lost);

      const sent = updateRecords('tgt', 'Case', []);
      await (waits === 4 ? expect(sent).resolves.toBe('taken') : expect(sent).rejects.toThrow());
      expect(waited).toHaveLength(waits);
    },
  );

  it('waits for an update that breaks after an insert whose answer was lost', async () => {
    const { calls, deps, waited } = aRun([lost, lost]);
    const writes = calls.waitingOut(deps);
    await expect(writes.insertRecords('tgt', 'Case', [])).rejects.toThrow('socket hang up');
    await expect(writes.updateRecords('tgt', 'Case', [])).resolves.toBe('taken');
    expect(waited).toHaveLength(1);
  });

  it('says of a record refused by the second send that the first may have written it', async () => {
    const { calls } = aRun([]);
    const refused = { id: 'a', success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no'] };
    const taken = { id: 'b', success: true, errors: [] };
    let sent = 0;
    const deps = {
      updateRecords: async (..._args: unknown[]) => {
        sent++;
        if (sent === 1) throw lost();
        return [refused, taken];
      },
    };
    const { updateRecords } = calls.waitingOut(deps);
    await expect(updateRecords('tgt', 'Order', [])).resolves.toEqual([
      { ...refused, afterALostAnswer: true },
      taken,
    ]);
    await expect(updateRecords('tgt', 'Order', [])).resolves.toEqual([refused, taken]);
  });

  it.each([
    ['an insert that may have written', 'insertRecords', lost, {}],
    ['a file that may have been written', 'insertFile', lost, {}],
    ['a job', 'bulkWriteRecords', unreachable, {}],
    ['a read', 'queryRecords', unreachable, {}],
    ['any once the target was given up on', 'updateRecords', unreachable, { gone: true }],
    ['any once the run was cancelled', 'updateRecords', unreachable, { stopped: true }],
  ] as const)('never sends again %s', async (_what, write, threw, state) => {
    const { calls, deps, answer, waited, said } = aRun([threw], state);
    await expect(calls.waitingOut(deps)[write]('tgt', 'Case', [])).rejects.toThrow();
    expect(answer).toHaveBeenCalledTimes(1);
    expect([waited, said]).toEqual([[], []]);
  });

  it('sends nothing more once cancelled while it waited', async () => {
    const state: { stopped?: boolean } = {};
    const { calls, deps, answer } = aRun([unreachable], state);
    calls.begin(() => {
      state.stopped = true;
    });
    await expect(calls.waitingOut(deps).updateRecords('tgt', 'Case', [])).rejects.toThrow();
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it('leaves the inserts of rows to their writer, which waits for them itself', async () => {
    const { calls, deps, answer, waited } = aRun([unreachable, unreachable, unreachable]);
    const ofTheRows = calls.waitingOut(deps, UPDATES_ALONE);
    await expect(ofTheRows.insertRecords('tgt', 'Case', [])).rejects.toThrow();
    await expect(ofTheRows.insertAlone('tgt', 'Case', {})).rejects.toThrow();
    expect(waited).toEqual([]);
    await expect(ofTheRows.updateRecords('tgt', 'Case', [])).resolves.toBe('taken');
    expect(answer).toHaveBeenCalledTimes(4);
  });

  it('is said of no object of the graph, whose status it is not', () => {
    expect(waitingForTheTarget('Case', unreachable(), 2_400, 0)).toEqual({
      objectName: '__target__',
      status: 'running',
      progress: 0,
      message:
        '[waiting] Case: a call never reached the target (connect ECONNREFUSED). ' +
        'Sent again in 3 s (1 of 3).',
    });
  });
});

describe('the waits of a run, over a connection that drops', () => {
  const ARTICLE = 'ka0000000000001AAA';
  let close: (() => void) | undefined;
  beforeEach(() => vi.stubGlobal('setTimeout', shortWaits()));
  afterEach(() => {
    vi.unstubAllGlobals();
    close?.();
  });

  /** The writes of a run into `org`, waited for. */
  async function writesInto(org: DroppingOrg) {
    const to = await connectionTo(org);
    ({ close } = to);
    const calls = new UnreachedCalls(
      () => false,
      () => false,
    );
    calls.begin(() => undefined);
    return calls.waitingOut({
      insertRecords: (_org: string, object: string, rows: Record<string, unknown>[]) =>
        to.conn.sobject(object).create(rows),
      publishArticle: (_org: string, _object: string, { Id }: { Id: string }) =>
        publishArticleVersion(to.conn, Id),
    });
  }

  it.each(['before', 'after'] as const)(
    'links a file and publishes an article once, each call dropped %s the org had it',
    async (drop) => {
      const org = new DroppingOrg({ Id: ARTICLE, PublishStatus: 'Draft' });
      const writes = await writesInto(org);
      const link = {
        ContentDocumentId: '069000000000001AAA',
        LinkedEntityId: '001000000000001AAA',
        ShareType: 'V',
      };

      org.drops = [drop];
      const [linked] = await writes.insertRecords('tgt', 'ContentDocumentLink', [link]);
      expect(linked.success).toBe(true);
      expect(org.records.get(String(linked.id))).toMatchObject(link);
      expect(org.records.size).toBe(2);

      org.drops = [drop];
      await writes.publishArticle('tgt', 'Knowledge__kav', { Id: ARTICLE });
      expect(org.records.get(ARTICLE)?.['PublishStatus']).toBe('Online');
    },
  );

  it('sends no other insert again whose answer was lost', async () => {
    const org = new DroppingOrg();
    const writes = await writesInto(org);
    org.drops = ['after'];
    await expect(writes.insertRecords('tgt', 'Account', [{ Name: 'New' }])).rejects.toThrow(
      'socket hang up',
    );
    expect(org.records.size).toBe(1);
  });
});
