import { describe, expect, it, vi } from 'vitest';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg';
import { updateRowsOf } from '../forge/updatesSent';
import { landedLate } from './landedLate';
import type { CallEnded } from './unansweredCalls';

const COLLEAGUE = '005000000000077AAA';
const OTHER_USER = '005000000000078AAA';
const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const START = Date.parse('2026-03-02T09:00:00.000Z');
const minute = (n: number): string => new Date(START + n * 60_000).toISOString();

/** A session that wrote for its first minute, then in its thirtieth, the target's clock its own. */
const RUN = {
  startedAt: minute(0),
  clock: [{ at: minute(0), ahead: 0 }],
  realtime: true as const,
  pauses: [{ from: minute(1), to: minute(30) }],
};
const TIMES = { lastWriteAt: minute(30), runUserId: MEMORY_ORG_USER };

/** An update of `ids` sent at `sent`, which the org may have run for ten minutes. */
const ended = (sent: number, ids: string[]): CallEnded => ({
  call: { objectApiName: 'Contact', ids, at: minute(sent) },
  from: Date.parse(minute(sent)),
  until: Date.parse(minute(sent + 10)),
});

/** A target whose contacts were last changed at these minutes, by `by`. */
function holding(changes: ReadonlyArray<{ at: number; by?: string }>) {
  const org = new MemoryRestoreOrg({}, { now: () => Date.parse(minute(60)) });
  changes.forEach(({ at, by = MEMORY_ORG_USER }, n) =>
    org.add('Contact', { Id: idOf(n + 1), LastModifiedById: by }, minute(at)),
  );
  return org;
}

/** What it finds of a run that nothing landed late of. */
const NONE = { stamps: {}, counts: [], kept: [], notes: [] };

describe('landedLate', () => {
  it('takes what the call wrote in a pause of the run for its own, and says how many', async () => {
    const org = holding([{ at: 4 }, { at: 9 }]);
    const { stamps, notes } = await landedLate(org, RUN, [ended(1, [idOf(1), idOf(2)])], TIMES);
    expect(Object.keys(stamps)).toEqual([idOf(1), idOf(2)]);
    expect(Date.parse(stamps[idOf(2)])).toBe(Date.parse(minute(9)));
    expect(notes).toEqual([
      expect.stringMatching(/^2 Contact record\(s\) .* not for a change made since\.$/),
    ]);
  });

  it('takes so what it wrote in a pause of a run that is no session', async () => {
    const org = holding([{ at: 4 }]);
    const run = { startedAt: RUN.startedAt, clock: RUN.clock, pauses: RUN.pauses };
    const { stamps } = await landedLate(org, run, [ended(1, [idOf(1)])], TIMES);
    expect(Object.keys(stamps)).toEqual([idOf(1)]);
  });

  it('leaves, of a call that says what it sent, a record given another value since, one saved well after the others, and one it does not read', async () => {
    const org = holding([{ at: 4 }, { at: 4 }, { at: 6 }, { at: 4, by: COLLEAGUE }]);
    const boss = idOf(9);
    for (const row of org.all('Contact')) Object.assign(row, { ReportsToId: boss });
    Object.assign(org.all('Contact')[1], { ReportsToId: null });
    const ids = [1, 2, 3, 4].map(idOf);
    const sent = updateRowsOf(ids.map((Id) => ({ Id, ReportsToId: boss })));
    const call = ended(3.8, ids);
    const landing = { ...call, call: { ...call.call, sent } };

    const { stamps } = await landedLate(org, RUN, [landing], TIMES);
    expect(Object.keys(stamps)).toEqual([idOf(1)]);
    // Sent minutes before: what the user typed since then is not told from it.
    const before = { ...landing, ...ended(1, ids), call: landing.call };
    expect(await landedLate(org, RUN, [before], TIMES)).toEqual(NONE);

    // A Bulk API job saves its records batch after batch, minutes apart.
    const job = { ...landing, call: { ...landing.call, job: '750000000000001AAA' } };
    const ofJob = await landedLate(org, RUN, [job], TIMES);
    expect(Object.keys(ofJob.stamps)).toEqual([idOf(1), idOf(3)]);

    const query = org.query.bind(org);
    vi.spyOn(org, 'query').mockImplementation(async (soql: string) => {
      if (soql.includes('ReportsToId')) throw new Error('No such column');
      return query(soql);
    });
    expect((await landedLate(org, RUN, [landing], TIMES)).stamps).toEqual({});
  });

  it('leaves, of records the run created, those saved well after the call, which a removal would delete', async () => {
    const ofCreated = (sent: number, ids: string[]) => ({ ...ended(sent, ids), created: true });
    const lone = holding([{ at: 4 }]);
    const soon = await landedLate(lone, RUN, [ofCreated(3.8, [idOf(1)])], TIMES);
    expect(Object.keys(soon.stamps)).toEqual([idOf(1)]);
    expect(await landedLate(lone, RUN, [ofCreated(1, [idOf(1)])], TIMES)).toEqual(NONE);

    const ids = [idOf(1), idOf(2)];
    const { stamps } = await landedLate(
      holding([{ at: 4 }, { at: 9 }]),
      RUN,
      [ofCreated(3.8, ids)],
      TIMES,
    );
    expect(Object.keys(stamps)).toEqual([idOf(1)]);

    // One that read as the run's already says when the org saved the call.
    const before = holding([{ at: 1.1 }, { at: 1.25 }]);
    const both = await landedLate(before, RUN, [ofCreated(0.9, ids)], TIMES);
    expect(Object.keys(both.stamps)).toEqual([idOf(2)]);

    const job = ofCreated(1, ids);
    const ofJob = { ...job, call: { ...job.call, job: '750000000000001AAA' } };
    const batches = await landedLate(holding([{ at: 4 }, { at: 9 }]), RUN, [ofJob], TIMES);
    expect(Object.keys(batches.stamps)).toEqual(ids);
  });

  it('takes what it wrote after the last write of the run', async () => {
    const org = holding([{ at: 33 }]);
    const { stamps } = await landedLate(org, RUN, [ended(29.5, [idOf(1)])], TIMES);
    expect(Object.keys(stamps)).toEqual([idOf(1)]);
  });

  it('leaves out what someone else changed, what the user did once the call was over, and what reads as the run already', async () => {
    const org = holding([{ at: 4, by: COLLEAGUE }, { at: 14 }, { at: 0.5 }, { at: 30 }]);
    const ids = [1, 2, 3, 4].map(idOf);
    expect(await landedLate(org, RUN, [ended(1, ids)], TIMES)).toEqual(NONE);
  });

  it('counts a record two of its calls name once', async () => {
    const org = holding([{ at: 9 }]);
    const calls = [ended(1, [idOf(1)]), ended(3, [idOf(1)])];
    const { counts, notes } = await landedLate(org, RUN, calls, TIMES);
    expect(counts).toEqual([{ objectApiName: 'Contact', count: 1 }]);
    expect(notes).toEqual([expect.stringMatching(/^1 Contact/)]);
  });

  it('reads a run that kept no user as written by the one connected', async () => {
    const org = holding([{ at: 4 }, { at: 4, by: OTHER_USER }]);
    const calls = [ended(1, [idOf(1), idOf(2)])];
    const { stamps } = await landedLate(org, RUN, calls, { lastWriteAt: minute(30) });
    expect(Object.keys(stamps)).toEqual([idOf(1)]);
  });

  it.each([
    ['still to be read', Number.POSITIVE_INFINITY, true],
    ['the org no longer holds', Date.parse(minute(12)), false],
  ])(
    'keeps what a job %s may have written, and asks again only of one that can be read',
    async (_which, until, again) => {
      const org = holding([{ at: 9 }]);
      const call = { ...ended(1, [idOf(1)]), until, unread: 'no read' };
      const { stamps, kept, notes } = await landedLate(org, RUN, [call], TIMES);
      expect(stamps).toEqual({});
      expect(kept).toEqual([{ objectApiName: 'Contact', count: 1 }]);
      expect(notes).toEqual([
        expect.stringMatching(/^1 Contact .* kept as changed since: .* could not be read back/),
      ]);
      expect(notes[0].includes('Ask again once the org answers for it.')).toBe(again);
    },
  );

  it('counts once a record two jobs not read back may have written', async () => {
    const org = holding([{ at: 9 }, { at: 9 }]);
    const unread = { until: Number.POSITIVE_INFINITY, unread: 'no read' };
    const calls = [[1], [1, 2]].map((ids) => ({ ...ended(1, ids.map(idOf)), ...unread }));
    const { kept } = await landedLate(org, RUN, calls, TIMES);
    expect(kept).toEqual([{ objectApiName: 'Contact', count: 2 }]);
  });

  it('asks the org nothing of a run whose every update was answered, and takes nothing it cannot read', async () => {
    const org = holding([{ at: 4 }]);
    const query = vi.spyOn(org, 'query');
    expect(await landedLate(org, RUN, [], TIMES)).toEqual(NONE);
    expect(query).not.toHaveBeenCalled();
    query.mockRejectedValue(new Error('socket hang up'));
    const unread = await landedLate(org, RUN, [ended(1, [idOf(1)])], TIMES);
    expect(unread).toEqual(NONE);
  });
});
