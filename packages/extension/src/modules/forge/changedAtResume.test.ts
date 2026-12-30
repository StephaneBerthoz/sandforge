import { describe, expect, it, vi } from 'vitest';
import {
  foundAtResumeOf,
  foundBeforeLine,
  foundByRecord,
  leftAfterLine,
  ownLaterWrites,
  StampsRead,
  stampsKeptLine,
  WroteToRead,
  type LaterPart,
} from './changedAtResume';

const RUN_USER = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';
const ORDER = '801000000000001AAA';

const SENT_AT = new Date('2026-12-22T10:02:00.000Z');

const at = (time: string): string => `2026-12-22T${time}.000+0000`;
const ms = (time: string): number => Date.parse(at(time));

/** What a part kept of the order, by the lines `lines`. */
function stampsOf(...lines: string[]): StampsRead {
  const read = new StampsRead();
  for (const line of [stampsKeptLine(RUN_USER), ...lines]) expect(read.take(line)).toBe(true);
  return read;
}
/** The write `n` finds the order dated `time` by `by`. */
const finds = (n: number, time: string, by = RUN_USER): string =>
  foundBeforeLine(n, [{ id: ORDER, at: at(time), by }], SENT_AT);
/** The write `n` leaves the order dated `time`, or as it was. */
const leaves = (n: number, time?: string): string =>
  leftAfterLine(n, time === undefined ? [] : [{ id: ORDER, at: at(time) }]);

describe('what a journal says of how a part found and left the records of the ones before it', () => {
  it('goes from what the first write found to what the last one left', () => {
    const read = stampsOf(
      finds(1, '10:00:02'),
      leaves(1, '10:02:01'),
      finds(2, '10:02:01'),
      leaves(2),
      finds(3, '10:02:01'),
      leaves(3, '10:02:09'),
    );
    expect(read.stamps).toEqual([
      { id: ORDER, from: at('10:00:02'), by: RUN_USER, to: at('10:02:09') },
    ]);
    expect(read.lastSentAt).toBe(SENT_AT.toISOString());
  });

  it('says of none what the last write left once someone changed it between two of them', () => {
    const changed = [{ id: ORDER, from: at('10:00:02'), by: RUN_USER }];
    const first = [finds(1, '10:00:02'), leaves(1, '10:02:01')];

    expect(stampsOf(...first, finds(2, '10:02:05'), leaves(2, '10:02:09')).stamps).toEqual(changed);
    // The org dates to the second: in the same one, the user alone tells.
    expect(
      stampsOf(...first, finds(2, '10:02:01', COLLEAGUE), leaves(2, '10:02:09')).stamps,
    ).toEqual(changed);
  });

  it('says a write was never answered: the run stopped before, or lost its answer', () => {
    const sent = { id: ORDER, from: at('10:00:02'), by: RUN_USER, to: at('10:00:02') };

    expect(stampsOf(finds(1, '10:00:02')).stamps).toEqual([{ ...sent, unanswered: true }]);
    const lostAt = new Date('2026-12-22T10:02:31.000Z');
    expect(stampsOf(finds(1, '10:00:02'), leftAfterLine(1, [], lostAt)).stamps).toEqual([
      { ...sent, unanswered: '2026-12-22T10:02:31.000Z' },
    ]);
    // Lost, but the read after it saw it land.
    expect(
      stampsOf(finds(1, '10:00:02'), leftAfterLine(1, [{ id: ORDER, at: at('10:02:02') }], lostAt))
        .stamps,
    ).toEqual([{ ...sent, to: at('10:02:02') }]);
  });

  it('tells a part that kept nothing from one that had nothing to say, and passes other lines over', () => {
    expect(new StampsRead().stamps).toBeUndefined();
    expect(stampsOf().stamps).toEqual([]);

    const read = stampsOf(finds(1, '10:00:02').slice(0, -9), leaves(7, '10:02:01'));
    expect(read.stamps).toEqual([]);
    expect(read.take(`["g","Order","${ORDER}"]`)).toBe(false);
  });

  it('reads what a part of 1.93.0 found changed as it began, whole or not at all', () => {
    const line = JSON.stringify([
      'h',
      'Order',
      '2026-12-22T09:50:00Z',
      [[ORDER, at('10:01:00'), COLLEAGUE]],
    ]);
    expect(foundAtResumeOf(line)).toEqual({
      objectApiName: 'Order',
      from: '2026-12-22T09:50:00Z',
      changed: [{ id: ORDER, at: at('10:01:00'), by: COLLEAGUE }],
    });
    expect(foundAtResumeOf(line.slice(0, -4))).toBeUndefined();
    expect(foundAtResumeOf(`["g","Order","${ORDER}"]`)).toBeUndefined();
    expect(foundAtResumeOf('["h","Order"]')).toBeUndefined();
  });
});

describe('what a journal says a part wrote to beyond the records it created', () => {
  const id = (n: number): string => `801${String(n).padStart(12, '0')}AAA`;

  it('is an article published, or whose publication was never answered, and none the org refused to publish', () => {
    const read = new WroteToRead();
    const sent = '2026-12-22T10:02:00.000Z';
    for (const line of [
      ['v', 'Knowledge__kav', id(1), sent],
      ['g', 'Knowledge__kav', id(1)],
      ['v', 'Knowledge__kav', id(2), sent],
      ['v', 'Knowledge__kav', id(2)],
      ['v', 'Knowledge__kav', id(3), sent],
    ]) {
      expect(read.take(JSON.stringify(line))).toBe(true);
    }

    expect(read.ids).toEqual([id(1), id(3)]);
  });

  it('is a lookup filled in, a status given back, and one whose call was never answered', () => {
    const read = new WroteToRead();
    for (const line of [
      ['p', id(1), 'ContractId'],
      ['p', id(1), 'OpportunityId'],
      // Set by someone since, it was left as it was.
      ['p', id(12), 'ContractId', 'theirs'],
      ['g', 'Order', id(2)],
      ['k', 'Order', id(3), 'unknown'],
      ['k', 'Order', id(4), 'unknown'],
      ['k', 'Order', id(4), 'draft'],
      // Past Draft when it was looked at, or left so: nothing was written to it.
      ['k', 'Order', id(5), 'past'],
      ['k', 'Order', id(6), 'unknown'],
      ['k', 'Order', id(6), 'past'],
      ['k', 'Order', 'not an id', 'unknown'],
      // Asked to be drafts, and refused: one of them a lookup was filled in of.
      ['k', 'Order', id(10), 'unknown'],
      ['g', 'Order', id(10), 'kept'],
      ['p', id(11), 'ContractId'],
      ['k', 'Order', id(11), 'unknown'],
      ['g', 'Order', id(11), 'kept'],
    ]) {
      expect(read.take(JSON.stringify(line))).toBe(true);
    }
    expect(read.take(`["g","Order","${id(7)}`)).toBe(true);
    expect(read.take(`["c","${id(8)}","${id(9)}","Order"]`)).toBe(false);

    expect(read.ids).toEqual([id(1), id(2), id(11), id(3), id(4)]);
  });
});

describe('the records of an earlier part a later one wrote to last', () => {
  /** A part that ended at `end`, and what its journal says. */
  function part(
    end: string,
    said: {
      stamps?: StampsRead;
      wrote?: boolean;
      changed?: readonly [time: string, by: string];
      aheadMs?: number;
      lastSent?: number;
    } = {},
  ): LaterPart {
    const [time, by] = said.changed ?? [];
    return {
      end: ms(end),
      aheadMs: said.aheadMs ?? 0,
      ...(said.lastSent !== undefined ? { lastSent: said.lastSent } : {}),
      wrote: new Set(said.wrote ? [ORDER.slice(0, 15)] : []),
      found: foundByRecord([
        {
          objectApiName: 'Order',
          from: at('09:50:00'),
          changed: time && by ? [{ id: ORDER, at: at(time), by }] : [],
        },
      ]),
      ...(said.stamps
        ? {
            stamps: new Map(
              (said.stamps.stamps ?? []).map((stamp) => [stamp.id.slice(0, 15), stamp]),
            ),
          }
        : {}),
    };
  }

  interface Who {
    by?: string;
    user?: string | null;
    /** Until when the call that created it can have dated it. */
    landed?: string;
  }

  /** What is made of the order, last modified at `modified` by `by`. */
  async function readAs(
    later: LaterPart[],
    modified: string,
    { by = RUN_USER, user = RUN_USER, landed }: Who = {},
  ): Promise<'own' | 'redated' | 'changed'> {
    const query = vi.fn(async () => ({
      totalSize: 1,
      records: [{ Id: ORDER, LastModifiedById: by }],
    }));
    const { own, redated } = await ownLaterWrites(
      { query },
      'Order',
      [
        {
          id: ORDER,
          modified: ms(modified),
          ownEnd: ms('10:00:05'),
          ...(landed ? { landed: ms(landed) } : {}),
          later,
        },
      ],
      user ?? undefined,
    );
    const key = ORDER.slice(0, 15);
    expect(own.has(key) && redated.has(key)).toBe(false);
    return own.has(key) ? 'own' : redated.has(key) ? 'redated' : 'changed';
  }

  /** Whether the order, last modified at `modified` by `by`, is the run's own. */
  const own = async (later: LaterPart[], modified: string, who?: Who): Promise<boolean> =>
    (await readAs(later, modified, who)) === 'own';

  it('is one dated as that part left it, by the user it writes as', async () => {
    const stamps = stampsOf(finds(1, '10:00:02'), leaves(1, '10:02:30'));
    const later = [part('10:03:00', { stamps })];

    expect(await own(later, '10:02:30')).toBe(true);
    // Changed after, by a colleague or by the run's own user, even before the part ended.
    expect(await own(later, '10:02:31', { by: COLLEAGUE })).toBe(false);
    expect(await own(later, '10:02:31')).toBe(false);
    // Within the same second, the user tells.
    expect(await own(later, '10:02:30', { by: COLLEAGUE })).toBe(false);
    expect(await own(later, '10:02:30', { user: null })).toBe(false);
  });

  it.each([
    ['a colleague', COLLEAGUE],
    ['the user the run writes as', RUN_USER],
  ])(
    'is none %s had changed before that part wrote under it, its journal saying it wrote to it or not',
    async (_who, by) => {
      const stamps = stampsOf(finds(1, '10:01:00', by), leaves(1, '10:02:30'));

      expect(await own([part('10:03:00', { stamps })], '10:02:30')).toBe(false);
      expect(await own([part('10:03:00', { stamps, wrote: true })], '10:02:30')).toBe(false);
    },
  );

  it('is none someone changed between two writes of that part', async () => {
    const stamps = stampsOf(
      finds(1, '10:00:02'),
      leaves(1, '10:02:10'),
      finds(2, '10:02:20'),
      leaves(2, '10:02:30'),
    );
    expect(await own([part('10:03:00', { stamps })], '10:02:30')).toBe(false);
  });

  it('is none the part says nothing of, though it keeps how it found the others', async () => {
    const later = [part('10:03:00', { stamps: stampsOf(), wrote: true })];
    expect(await own(later, '10:02:30')).toBe(false);
  });

  it('is one two parts dated in turn, unless it changed between them', async () => {
    const second = part('10:03:00', {
      stamps: stampsOf(finds(1, '10:00:02'), leaves(1, '10:02:30')),
    });
    const third = (found: string) =>
      part('10:11:00', { stamps: stampsOf(finds(1, found), leaves(1, '10:10:30')) });

    expect(await own([second, third('10:02:30')], '10:10:30')).toBe(true);
    expect(await own([second, third('10:05:00')], '10:10:30')).toBe(false);
  });

  it('is one a write landed on once the part was killed, until its end, by its user alone', async () => {
    const later = [part('10:03:00', { stamps: stampsOf(finds(1, '10:00:02')) })];

    expect(await own(later, '10:02:30')).toBe(true);
    expect(await own(later, '10:02:30', { by: COLLEAGUE })).toBe(false);
    expect(await own(later, '10:03:01')).toBe(false);
  });

  it('is one a write landed on whose answer was lost, within the minute after, on the clock of the org', async () => {
    const lost = leftAfterLine(1, [], new Date('2026-12-22T10:02:00.000Z'));
    const stamps = stampsOf(finds(1, '10:00:02'), lost);

    expect(await own([part('10:30:00', { stamps })], '10:02:40')).toBe(true);
    expect(await own([part('10:30:00', { stamps })], '10:02:40', { by: COLLEAGUE })).toBe(false);
    expect(await own([part('10:30:00', { stamps })], '10:03:20')).toBe(false);
    expect(await own([part('10:30:00', { stamps, aheadMs: 60_000 })], '10:03:20')).toBe(true);
  });

  it('is one a write landed on whose part was killed in its updates, until the last of these', async () => {
    const later = [
      part('10:03:00', { stamps: stampsOf(finds(1, '10:00:02')), lastSent: ms('10:08:10') }),
    ];

    expect(await own(later, '10:08:00')).toBe(true);
    expect(await own(later, '10:08:00', { by: COLLEAGUE })).toBe(false);
    expect(await own(later, '10:08:11')).toBe(false);
  });

  it('is one the call that created it left as it landed, before any part after read it', async () => {
    const landed = '10:00:45';
    const read = part('10:03:00', {
      stamps: stampsOf(finds(1, '10:00:43'), leaves(1, '10:02:30')),
    });

    expect(await own([], '10:00:43', { landed })).toBe(true);
    expect(await own([], '10:00:43', { landed, by: COLLEAGUE })).toBe(false);
    expect(await own([], '10:00:46', { landed })).toBe(false);
    expect(await own([read], '10:02:30', { landed })).toBe(true);
    // One that call only wrote under: someone may have changed it before.
    expect(await own([], '10:00:43')).toBe(false);
    expect(await own([read], '10:02:30')).toBe(false);
  });

  it('says of the others which the run’s user was the last to modify, the org alone maybe, and which someone else was', async () => {
    const stamps = stampsOf(finds(1, '10:00:02'), leaves(1, '10:02:30'));
    const later = [part('10:03:00', { stamps })];

    expect(await readAs(later, '10:02:31')).toBe('redated');
    expect(await readAs(later, '10:02:31', { by: COLLEAGUE })).toBe('changed');
    expect(await readAs(later, '10:02:31', { user: null })).toBe('changed');
    expect(await readAs([], '10:00:43')).toBe('redated');
  });

  describe('by the journal of a version that did not read them as it wrote', () => {
    it('is one its journal says it wrote to, until it ended, by the user it writes as', async () => {
      const later = [part('10:03:00', { wrote: true })];

      expect(await own(later, '10:02:30')).toBe(true);
      expect(await own(later, '10:02:30', { by: COLLEAGUE })).toBe(false);
      expect(await own(later, '10:03:01')).toBe(false);
      expect(await own(later, '10:02:30', { user: null })).toBe(false);
    });

    it('is none it only wrote under: nothing says who had changed it before', async () => {
      expect(await own([part('10:03:00')], '10:02:30')).toBe(false);
    });

    it('is none the part of 1.93.0 found changed as it began', async () => {
      const found = (time: string, by: string) => [
        part('10:03:00', { wrote: true, changed: [time, by] }),
      ];
      expect(await own(found('10:01:00', COLLEAGUE), '10:02:30')).toBe(false);
      expect(await own(found('10:01:00', RUN_USER), '10:02:30')).toBe(false);
      // The cut part itself had modified it last.
      expect(await own(found('10:00:04', RUN_USER), '10:02:30')).toBe(true);
    });
  });

  it('is none when the org will not say who modified them', async () => {
    const stamps = stampsOf(finds(1, '10:00:02'), leaves(1, '10:02:30'));
    const { own, redated } = await ownLaterWrites(
      { query: async () => Promise.reject(new Error('No such column')) },
      'Order',
      [
        {
          id: ORDER,
          modified: ms('10:02:30'),
          ownEnd: ms('10:00:05'),
          later: [part('10:03:00', { stamps })],
        },
      ],
      RUN_USER,
    );
    expect([...own, ...redated]).toEqual([]);
  });
});
