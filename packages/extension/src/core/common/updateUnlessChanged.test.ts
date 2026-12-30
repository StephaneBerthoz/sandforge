import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { monotonicNow } from './monotonic.js';
import { OrgClock } from './orgClock.js';
import {
  CHANGED_SINCE_REFUSAL,
  conditionHeaders,
  readFrom,
  refusedAsChanged,
  updateUnlessChanged,
  type RecordRead,
  type UpdateUnlessChanged,
  type WriteCondition,
} from './updateUnlessChanged.js';

/*
 * An org of a few records, each dated to the second as the org dates them, on
 * a clock that goes on with the time that passes, waits included. Its update
 * is held to the date it carries as `PATCH /composite/sobjects` was live: a
 * record dated later is refused alone, one dated that very second is written.
 */

interface Answer {
  success: boolean;
  errors: Array<{ statusCode: string; message: string; fields: string[] }>;
}

/** Who last changed a record: a colleague, or what the writer's own calls set off. */
type Who = 'a colleague' | 'the writer';

const T0 = Date.parse('2026-10-22T14:00:00.300Z');
const LONG_AGO = Date.parse('2026-10-01T09:00:00.000Z');
const second = (at: number): number => Math.floor(at / 1_000) * 1_000;

class DatedOrg {
  readonly dates = new Map<string, { at: number; by: Who }>();
  readonly written: string[] = [];
  readonly conditions: Array<WriteCondition | undefined> = [];
  reads = 0;
  clockAsked = 0;
  /** Run once the records were read, before the org has the write that follows: the nth of each. */
  readonly afterRead = new Map<number, () => void>();
  private readonly began = monotonicNow();
  /** Whether it tells its clock. */
  tells = true;

  constructor(
    ids: readonly string[],
    private readonly from = T0,
  ) {
    for (const id of ids) this.dates.set(id, { at: LONG_AGO, by: 'a colleague' });
  }

  now(): number {
    return this.from + (monotonicNow() - this.began);
  }

  change(id: string, by: Who): void {
    this.dates.set(id, { at: second(this.now()), by });
  }

  readonly clock = new OrgClock({
    serverTime: async () => {
      this.clockAsked++;
      if (!this.tells) throw new Error('SOAP disabled');
      return new Date(this.now()).toISOString();
    },
  });

  /** The dates now, a colleague's change since `LONG_AGO` told. */
  read(ids: readonly string[]): Map<string, RecordRead<Who>> {
    this.reads++;
    const read = new Map(
      ids.flatMap((id) => {
        const dated = this.dates.get(id);
        if (!dated) return [];
        const theirs = dated.by === 'a colleague' && dated.at > LONG_AGO;
        return [[id, { at: dated.at, ...(theirs ? { theirs: dated.by } : {}) }] as const];
      }),
    );
    this.afterRead.get(this.reads)?.();
    return read;
  }

  update(ids: readonly string[], condition: WriteCondition | undefined): Answer[] {
    this.conditions.push(condition);
    return ids.map((id) => {
      const dated = this.dates.get(id);
      if (condition && dated && dated.at > condition.unmodifiedSince) {
        return { success: false, errors: [{ ...CHANGED_SINCE_REFUSAL, fields: [] }] };
      }
      this.written.push(id);
      this.change(id, 'the writer');
      return { success: true, errors: [] };
    });
  }

  /** The records updated through the function, with what a test says otherwise. */
  run(
    more: Partial<UpdateUnlessChanged<string, Answer, Who>> = {},
  ): ReturnType<typeof updateUnlessChanged<string, Answer, Who>> {
    return updateUnlessChanged<string, Answer, Who>({
      rows: [...this.dates.keys()],
      readAgain: (rows) => readFrom(async () => this.read(rows)),
      send: async (rows, condition) => this.update(rows, condition),
      clock: this.clock,
      ...more,
    });
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
});

afterEach(() => {
  vi.useRealTimers();
});

const WRITTEN = { answer: { success: true, errors: [] } };

describe('updateUnlessChanged', () => {
  it('writes records no one changed in one read and one update, held to the latest of their dates', async () => {
    const org = new DatedOrg(['a', 'b']);
    org.dates.set('b', { at: LONG_AGO + 5_000, by: 'the writer' });

    expect(await org.run()).toEqual(
      new Map([
        ['a', WRITTEN],
        ['b', WRITTEN],
      ]),
    );
    expect(org.reads).toBe(1);
    expect(org.conditions).toEqual([{ unmodifiedSince: LONG_AGO + 5_000 }]);
    expect(org.clockAsked).toBe(1);
  });

  it('leaves what a colleague changed between the read and the write, and writes the others, in one read more', async () => {
    const org = new DatedOrg(['a', 'b', 'c']);
    org.afterRead.set(1, () => org.change('b', 'a colleague'));

    expect(await org.run()).toEqual(
      new Map<string, unknown>([
        ['a', WRITTEN],
        ['c', WRITTEN],
        ['b', { theirs: 'a colleague' }],
      ]),
    );
    expect(org.written).toEqual(['a', 'c']);
    expect(org.reads).toBe(2);
    expect(org.conditions).toHaveLength(1);
  });

  it('leaves it changed in the very second the records were last changed in too', async () => {
    const org = new DatedOrg(['a']);
    // Changed by the writer's own calls a moment ago, read in that second; a
    // colleague's change after that read, in that second, bears its date.
    org.change('a', 'the writer');
    const date = org.dates.get('a')?.at;
    org.afterRead.set(1, () => org.change('a', 'a colleague'));

    const outcomes = await org.run();

    expect(org.dates.get('a')).toEqual({ at: date, by: 'a colleague' });
    expect(outcomes).toEqual(new Map([['a', { theirs: 'a colleague' }]]));
    expect(org.written).toEqual([]);
  });

  it('writes what the writer’s own calls changed again, with a later date', async () => {
    const org = new DatedOrg(['a', 'b']);
    org.afterRead.set(1, () => org.change('b', 'the writer'));

    expect(await org.run()).toEqual(
      new Map([
        ['a', WRITTEN],
        ['b', WRITTEN],
      ]),
    );
    expect(org.reads).toBe(2);
    expect(org.conditions).toEqual([
      { unmodifiedSince: LONG_AGO },
      { unmodifiedSince: second(T0) },
    ]);
  });

  it('leaves a record the writer’s own calls change again each time, after a few tries', async () => {
    const org = new DatedOrg(['a']);
    for (const read of [1, 2, 3, 4]) org.afterRead.set(read, () => org.change('a', 'the writer'));

    expect(await org.run()).toEqual(new Map([['a', { changing: true }]]));
    expect(org.written).toEqual([]);
    expect(org.reads).toBe(4);
  });

  it('leaves a change dated before the read, committed after it: a long transaction of a colleague', async () => {
    const org = new DatedOrg(['a']);
    org.afterRead.set(1, () => {
      org.dates.set('a', { at: second(T0) - 60_000, by: 'a colleague' });
    });

    expect(await org.run()).toEqual(new Map([['a', { theirs: 'a colleague' }]]));
  });

  it('holds them to the second before the read when the org refuses them under the date they bear', async () => {
    const org = new DatedOrg(['a']);
    const stamped = LONG_AGO + 60_000;
    // An org that holds a record to another date of its own than the one it gives.
    const outcomes = await org.run({
      send: async (rows, condition) => {
        if (condition && condition.unmodifiedSince < stamped) {
          org.conditions.push(condition);
          return rows.map(() => ({
            success: false,
            errors: [{ ...CHANGED_SINCE_REFUSAL, fields: [] }],
          }));
        }
        return org.update(rows, condition);
      },
    });

    expect(outcomes).toEqual(new Map([['a', WRITTEN]]));
    const [first, then] = org.conditions;
    expect(first).toEqual({ unmodifiedSince: LONG_AGO });
    expect(then?.unmodifiedSince).toBeGreaterThanOrEqual(second(T0) - 1_000);
    expect(then?.unmodifiedSince).toBeLessThan(org.now() - 1_000);
  });

  it('is held to the latest of their dates alone when the org does not tell its clock', async () => {
    const org = new DatedOrg(['a', 'b']);
    org.tells = false;
    org.afterRead.set(1, () => org.change('b', 'a colleague'));

    expect(await org.run()).toEqual(
      new Map<string, unknown>([
        ['a', WRITTEN],
        ['b', { theirs: 'a colleague' }],
      ]),
    );
    expect(org.clockAsked).toBe(1);
  });

  it('starts from a read made before, when given one, and reads again only what it must', async () => {
    const org = new DatedOrg(['a']);
    const read = await readFrom(async () => org.read(['a']));

    expect(await org.run({ read })).toEqual(new Map([['a', WRITTEN]]));
    expect(org.reads).toBe(1);
  });

  it('writes a record the org gives no date of without one, and leaves why to the org', async () => {
    const org = new DatedOrg([]);

    await org.run({ rows: ['gone'], send: async (rows, held) => org.update(rows, held) });

    expect(org.conditions).toEqual([undefined]);
    expect(org.clockAsked).toBe(0);
  });

  it('reads again and writes without a date where the org fails the whole call for it', async () => {
    const org = new DatedOrg(['a']);
    const outcomes = await org.run({
      send: async (rows, condition) => {
        if (condition) {
          throw Object.assign(new Error('An unexpected error occurred.'), {
            errorCode: 'UNKNOWN_EXCEPTION',
          });
        }
        return org.update(rows, condition);
      },
    });

    expect(outcomes).toEqual(new Map([['a', WRITTEN]]));
    expect(org.reads).toBe(2);
    expect(org.conditions).toEqual([undefined]);
  });

  it('says why a call failed whole, and sends it once', async () => {
    const org = new DatedOrg(['a', 'b']);
    const failure = new Error('REQUEST_LIMIT_EXCEEDED');
    let sent = 0;

    const outcomes = await org.run({
      send: () => {
        sent++;
        return Promise.reject(failure);
      },
    });

    expect(outcomes).toEqual(
      new Map([
        ['a', { failed: failure }],
        ['b', { failed: failure }],
      ]),
    );
    expect(sent).toBe(1);
  });

  it('writes nothing it could not read again, and says why', async () => {
    const org = new DatedOrg(['a']);
    const failure = new Error('SERVER_UNAVAILABLE');

    expect(await org.run({ readAgain: () => Promise.reject(failure) })).toEqual(
      new Map([['a', { unread: failure }]]),
    );
    expect(org.written).toEqual([]);
  });

  it('names no record of a call its sender did not send', async () => {
    const org = new DatedOrg(['a']);

    expect(await org.run({ send: async () => undefined })).toEqual(new Map());
  });

  it('names none it did not reach once stopped, and those written before all the same', async () => {
    const org = new DatedOrg(['a', 'b']);
    const controller = new AbortController();
    org.afterRead.set(1, () => org.change('b', 'the writer'));

    const outcomes = await org.run({
      signal: controller.signal,
      send: async (rows, condition) => {
        const answers = org.update(rows, condition);
        controller.abort();
        return answers;
      },
    });

    expect(outcomes).toEqual(new Map([['a', WRITTEN]]));
    expect(org.reads).toBe(1);
    expect(await org.run({ signal: controller.signal })).toEqual(new Map());
  });
});

describe('updateUnlessChanged, of a record changed once its update may have gone in', () => {
  const MAY: Answer = {
    success: false,
    errors: [{ statusCode: 'MAY_BE_WRITTEN_THEN_CHANGED', message: 'answer lost', fields: [] }],
  };
  /** The first update answered so for `a`, which `who` changed meanwhile. */
  const lost =
    (org: DatedOrg, who: Who) =>
    async (rows: readonly string[], condition?: WriteCondition): Promise<Answer[]> => {
      const answers = org.update(rows, condition);
      if (org.conditions.length > 1) return answers;
      org.change('a', who);
      return rows.map((id, at) => (id === 'a' ? MAY : answers[at]));
    };

  it('reads it again where values are given back, and leaves it to who changed it', async () => {
    const org = new DatedOrg(['a', 'b']);

    const outcomes = await org.run({ givesBack: true, send: lost(org, 'a colleague') });

    expect(outcomes.get('a')).toEqual({ theirs: 'a colleague' });
    expect(outcomes.get('b')).toEqual(WRITTEN);
    expect(org.conditions).toHaveLength(1);
  });

  it('gives it its values again when the change is not someone’s', async () => {
    const org = new DatedOrg(['a', 'b']);

    const outcomes = await org.run({ givesBack: true, send: lost(org, 'the writer') });

    expect(outcomes.get('a')).toEqual(WRITTEN);
    expect(org.written).toEqual(['a', 'b', 'a']);
  });

  it('takes it for the answer where a run writes values of its own, which it accounts for', async () => {
    const org = new DatedOrg(['a', 'b']);

    const outcomes = await org.run({ send: lost(org, 'a colleague') });

    expect(outcomes.get('a')).toEqual({ answer: MAY });
    expect(org.reads).toBe(1);
  });
});

describe('updateUnlessChanged, of a record someone changed while its call waited to go again', () => {
  it.each(['CHANGED_SINCE_SENT', 'MAY_BE_WRITTEN_THEN_CHANGED'])(
    'names it to the read that follows, whoever the org says changed it, and no other: %s',
    async (statusCode) => {
      const org = new DatedOrg(['a', 'b']);
      const told: string[][] = [];

      const outcomes = await org.run({
        givesBack: true,
        readAgain: (rows, theirs) => {
          told.push([...theirs]);
          return readFrom(async () => org.read(rows));
        },
        send: async (rows, condition) => {
          const answers = org.update(rows, condition);
          if (org.conditions.length > 1) return answers;
          org.change('b', 'the writer');
          const errors = [{ statusCode, message: 'changed', fields: [] }];
          return rows.map((id, at) => (id === 'b' ? { success: false, errors } : answers[at]));
        },
      });

      expect(told[0]).toEqual([]);
      expect(told.at(-1)).toEqual(['b']);
      expect(outcomes.get('a')).toEqual(WRITTEN);
    },
  );
});

describe('conditionHeaders', () => {
  it('writes the date as an HTTP date, and nothing without one', () => {
    expect(conditionHeaders({ unmodifiedSince: Date.parse('2026-10-22T14:00:05.000Z') })).toEqual({
      'If-Unmodified-Since': 'Thu, 22 Oct 2026 14:00:05 GMT',
    });
    expect(conditionHeaders(undefined)).toEqual({});
  });
});

describe('refusedAsChanged', () => {
  it('tells the org’s refusal of a record modified since from any other', () => {
    const refusedWith = (error: unknown): unknown => ({ success: false, errors: [error] });

    expect(refusedAsChanged(refusedWith({ ...CHANGED_SINCE_REFUSAL, fields: [] }))).toBe(true);
    // Refused by the connection, someone having changed it while the call waited to go again.
    expect(refusedAsChanged(refusedWith({ statusCode: 'CHANGED_SINCE_SENT' }))).toBe(true);
    for (const answer of [
      refusedWith({ statusCode: 'ENTITY_IS_DELETED', message: 'entity is deleted', fields: [] }),
      refusedWith('UNABLE_TO_LOCK_ROW'),
      { success: true, errors: [] },
      undefined,
      null,
    ]) {
      expect(refusedAsChanged(answer)).toBe(false);
    }
  });
});
