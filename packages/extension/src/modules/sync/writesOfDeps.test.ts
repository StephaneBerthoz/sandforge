import { describe, expect, it, vi } from 'vitest';

import { CallsOut, callsOutIn, type CallOut } from './callsOut.js';
import { writesNotedIn } from './writesOfDeps.js';

const ORG = '00D000000000001AAA';
const JOB = '750000000000001AAA';

/** The calls out as `send` runs, beside what it answers or throws. */
function deps(answers: Partial<Record<string, () => unknown>> = {}) {
  const seen: Array<Partial<CallOut>> = [];
  const write = (name: string) =>
    vi.fn(async (...args: unknown[]) => {
      const options = args[4] as { onOpened?: (job: string) => void } | undefined;
      options?.onOpened?.(JOB);
      seen.push(
        ...callsOutIn(ORG).map(({ doing, objectApiName, rows, job }) => ({
          doing,
          objectApiName,
          rows,
          ...(job !== undefined ? { job } : {}),
        })),
      );
      return answers[name]?.() ?? 'answered';
    });
  return {
    seen,
    calls: {
      insertRecords: write('insertRecords'),
      insertAlone: write('insertAlone'),
      updateRecords: write('updateRecords'),
      deleteRecords: write('deleteRecords'),
      insertFile: write('insertFile'),
      publishArticle: write('publishArticle'),
      bulkWriteRecords: write('bulkWriteRecords'),
      queryRecords: write('queryRecords'),
      held: 7,
    },
  };
}

const out = () => new CallsOut({ orgId: ORG, runId: 'run', by: 'clone' });
/** The network breaks the call, or the org refuses it. */
const broken = (code: string) => (): never => {
  throw Object.assign(new Error(code), code.startsWith('E') ? { code } : { errorCode: code });
};

describe('writesNotedIn', () => {
  it.each([
    [
      'updateRecords',
      [ORG, 'Contact', [{}, {}]],
      { doing: 'update', objectApiName: 'Contact', rows: 2 },
    ],
    [
      'deleteRecords',
      [ORG, 'FeedItem', ['a', 'b', 'c']],
      { doing: 'delete', objectApiName: 'FeedItem', rows: 3 },
    ],
    ['insertRecords', [ORG, 'Task', [{}]], { doing: 'insert', objectApiName: 'Task', rows: 1 }],
    [
      'insertFile',
      [ORG, 'ContentVersion', {}],
      { doing: 'insert', objectApiName: 'ContentVersion', rows: 1 },
    ],
    [
      'publishArticle',
      [ORG, 'Knowledge__kav', { Id: 'an id' }],
      { doing: 'update', objectApiName: 'Knowledge__kav', rows: 1 },
    ],
    [
      'bulkWriteRecords',
      [ORG, 'Contact', 'update', [{}, {}], {}],
      { doing: 'update', objectApiName: 'Contact', rows: 2, job: JOB },
    ],
  ] as const)('notes a call of %s while it is out, and no more once answered', async (...given) => {
    const [write, args, noted] = given;
    const { seen, calls } = deps();
    const run = out();

    const send = writesNotedIn(calls, () => run)[write] as (...args: unknown[]) => Promise<unknown>;
    await expect(send(...args)).resolves.toBe('answered');

    expect(seen).toEqual([noted]);
    expect(callsOutIn(ORG)).toEqual([]);
  });

  it('keeps the note of a call no answer came of, and none of one the org refused or never had', async () => {
    const run = out();
    const update = (code: string) =>
      writesNotedIn(deps({ updateRecords: broken(code) }).calls, () => run).updateRecords(
        ORG,
        'Contact',
        [{}],
      );

    await expect(update('ECONNREFUSED')).rejects.toThrow('ECONNREFUSED');
    await expect(update('INVALID_FIELD')).rejects.toThrow('INVALID_FIELD');
    expect(callsOutIn(ORG)).toEqual([]);

    await expect(update('ECONNRESET')).rejects.toThrow('ECONNRESET');
    expect(callsOutIn(ORG)).toEqual([
      expect.objectContaining({ by: 'clone', doing: 'update', objectApiName: 'Contact' }),
    ]);
  });

  it('keeps the note of a job once opened, whatever it threw, and none of one never opened', async () => {
    const run = out();
    const { calls } = deps({ bulkWriteRecords: broken('LOST') });
    const told = vi.fn();
    const noted = writesNotedIn(calls, () => run);
    await expect(
      noted.bulkWriteRecords(ORG, 'Contact', 'update', [{}], { onOpened: told }),
    ).rejects.toThrow('LOST');
    expect(told).toHaveBeenCalledWith(JOB);
    expect(callsOutIn(ORG)).toEqual([expect.objectContaining({ job: JOB })]);

    const unopened = writesNotedIn(
      { bulkWriteRecords: vi.fn(broken('ECONNRESET')) },
      () => run,
    ) as {
      bulkWriteRecords: (...args: unknown[]) => Promise<unknown>;
    };
    await expect(unopened.bulkWriteRecords(ORG, 'Lead', 'update', [{}], {})).rejects.toThrow(
      'ECONNRESET',
    );
    expect(callsOutIn(ORG)).toHaveLength(1);
  });

  it('leaves the rest as it is: reads, jobs of the run’s own rows, what is noted elsewhere, a run that notes none', async () => {
    const run = out();
    const { seen, calls } = deps();
    const noted = writesNotedIn(
      calls,
      () => run,
      (write, object) => write === 'insertRecords' && object === 'Account',
    );

    expect(noted.held).toBe(7);
    await noted.queryRecords(ORG, 'SELECT Id FROM Account');
    await noted.insertAlone(ORG, 'Account', {});
    await noted.insertRecords(ORG, 'Account', [{}]);
    await noted.bulkWriteRecords(ORG, 'Account', 'insert', [{}], {});
    await writesNotedIn(calls, () => undefined).updateRecords(ORG, 'Account', [{}]);
    expect(seen).toEqual([]);
  });
});
