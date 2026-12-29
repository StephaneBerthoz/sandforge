import { describe, expect, it } from 'vitest';

import {
  LATE_WITHIN_MS,
  MADE_KEPT_PER_OBJECT,
  MADE_WITHIN_MS,
  SAME_SAVE_MS,
  TIE_DEPTH,
  TIE_LEAD_MS,
  goneOnceThrough,
  madeKept,
  objectsMaybeTied,
  sweepTiesLeaving,
  sweepTiesOf,
  type SweepAnchor,
  type SweepCandidate,
  type SweepPointer,
  type SweepTieInput,
} from './sweepTies.js';

/** A record's key: its object's prefix, then a counter, fifteen characters. */
const key = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}`;

/** When the run created its case, and the span of its writes. */
const RUN_CASE_AT = Date.parse('2026-10-15T09:00:10.000Z');
const RUN_FIRST = Date.parse('2026-10-15T09:00:00.000Z');
const RUN_LAST = Date.parse('2026-10-15T09:02:00.000Z');

const CASE = key('500', 1);
const CONTACT = key('003', 1);
/** An account the run only linked to: in its id map, never one of its records. */
const LINKED_ACCOUNT = key('001', 9);

const created = (at = RUN_CASE_AT): SweepAnchor => ({ kind: 'created', from: at, to: at });

/** A record found, created `after` ms after the run's case unless told. */
function found(
  recordKey: string,
  after: number,
  references: SweepCandidate['references'] = [],
  automatedProcess = false,
): SweepCandidate {
  return { key: recordKey, created: RUN_CASE_AT + after, automatedProcess, references };
}

/** Everything a tie is told from, the run's case and contact its records. */
function input(
  candidates: SweepCandidate[],
  overrides: Partial<SweepTieInput> = {},
): SweepTieInput {
  return {
    anchors: new Map([
      [CASE, created()],
      [CONTACT, created()],
    ]),
    candidates,
    pointers: [],
    runSpan: { from: RUN_FIRST, to: RUN_LAST },
    // A long run's window: wide enough that time alone keeps nothing out of it.
    window: { from: RUN_FIRST - 1_000, to: RUN_CASE_AT + 2 * 60 * 60_000 },
    removalBegan: Number.POSITIVE_INFINITY,
    ...overrides,
  };
}

const under = (recordKey: string, cascade = false) => ({ key: recordKey, cascade });

describe('sweepTiesOf: what ties a record to the run', () => {
  it('ties a record whose lookup points at a record the run created: under', () => {
    const task = key('00T', 1);
    const ties = sweepTiesOf(input([found(task, 5_000, [under(CASE, true)])]));
    expect(ties.get(task)).toEqual({ class: 'made', sameSave: false, turn: 'with' });
  });

  it('ties a record a record of the run points at: pointed, and it waits for that record when the lookup restricts the delete', () => {
    const asset = key('02i', 1);
    const pointers: SweepPointer[] = [{ from: CASE, to: asset, restricted: true }];
    const ties = sweepTiesOf(input([found(asset, 1_000)], { pointers }));
    expect(ties.get(asset)).toEqual({ class: 'made', sameSave: true, turn: 'after' });

    const notRestricted = sweepTiesOf(
      input([found(asset, 1_000)], { pointers: [{ ...pointers[0], restricted: false }] }),
    );
    expect(notRestricted.get(asset)?.turn).toBe('before');
  });

  it('makes a record a record of the run hangs from wait for that one, and what takes it along in turn', () => {
    const account = key('001', 5);
    const above = key('a01', 1);
    const beside = key('00T', 5);
    const ties = sweepTiesOf(
      input(
        [
          found(account, 1_000, [under(above, true)]),
          found(above, 1_000),
          found(beside, 1_000, [under(account, true)]),
        ],
        {
          pointers: [
            { from: CONTACT, to: account, restricted: false, cascade: true },
            { from: CONTACT, to: above, restricted: false },
          ],
        },
      ),
    );
    expect(ties.get(account)?.turn).toBe('after');
    expect(ties.get(above)?.turn).toBe('after');
    expect(ties.get(beside)?.turn).toBe('before');
  });

  it('ties a record that points at a record already tied: in a chain, timed by the record of the run it ends at', () => {
    const feedItem = key('0D5', 1);
    const comment = key('0D7', 1);
    const ties = sweepTiesOf(
      input([
        found(feedItem, 1_000, [under(CASE, true)]),
        found(comment, 30_000, [under(feedItem, true)]),
      ]),
    );
    expect(ties.get(comment)).toEqual({ class: 'made', sameSave: false, turn: 'with' });
  });

  it('takes no tie from a record the run only linked to', () => {
    const task = key('00T', 1);
    const ties = sweepTiesOf(input([found(task, 5_000, [under(LINKED_ACCOUNT, true)])]));
    // In the window, tied to nothing of the run.
    expect(ties.get(task)).toEqual({ class: 'untied', sameSave: false, turn: 'before' });
  });

  it('follows a chain three links and no further', () => {
    const one = key('a01', 1);
    const two = key('a02', 1);
    const three = key('a03', 1);
    const four = key('a04', 1);
    const ties = sweepTiesOf(
      input([
        found(one, 1_000, [under(CASE)]),
        found(two, 1_000, [under(one)]),
        found(three, 1_000, [under(two)]),
        found(four, 1_000, [under(three)]),
      ]),
    );
    expect(TIE_DEPTH).toBe(3);
    expect(ties.get(three)?.class).toBe('made');
    expect(ties.get(four)?.class).toBe('untied');
  });

  it('ends a cycle, tied or not', () => {
    const a = key('a01', 1);
    const b = key('a02', 1);
    const loose = sweepTiesOf(input([found(a, 1_000, [under(b)]), found(b, 1_000, [under(a)])]));
    expect(loose.get(a)?.class).toBe('untied');
    expect(loose.get(b)?.class).toBe('untied');

    const held = sweepTiesOf(
      input([found(a, 1_000, [under(b), under(CASE)]), found(b, 1_000, [under(a)])]),
    );
    expect(held.get(a)?.class).toBe('made');
    expect(held.get(b)?.class).toBe('made');
  });
});

describe('sweepTiesOf: when a tied record came', () => {
  const task = key('00T', 1);
  const classAt = (after: number): string | undefined =>
    sweepTiesOf(input([found(task, after, [under(CASE)])])).get(task)?.class;

  it('takes a record from two seconds before to a minute after its record for made, and later for late', () => {
    expect(TIE_LEAD_MS).toBe(2_000);
    expect(MADE_WITHIN_MS).toBe(60_000);
    expect(classAt(-2_000)).toBe('made');
    expect(classAt(-3_000)).toBe('untied');
    expect(classAt(60_000)).toBe('made');
    expect(classAt(61_000)).toBe('late');
  });

  it('keeps a tie fifteen minutes and no longer: past it, a record is not told from hand work', () => {
    expect(LATE_WITHIN_MS).toBe(15 * 60_000);
    expect(classAt(LATE_WITHIN_MS)).toBe('late');
    expect(classAt(LATE_WITHIN_MS + 1_000)).toBe('untied');
  });

  it('says a record of the same save within two seconds of its record', () => {
    expect(SAME_SAVE_MS).toBe(2_000);
    const sameSave = (after: number): boolean | undefined =>
      sweepTiesOf(input([found(task, after, [under(CASE)])])).get(task)?.sameSave;
    expect(sameSave(2_000)).toBe(true);
    expect(sameSave(-2_000)).toBe(true);
    expect(sameSave(3_000)).toBe(false);
  });

  it('times a record tied to one of the run’s whose date could not be read by the run’s span', () => {
    const anchors = new Map([[CASE, { kind: 'created' as const, from: NaN, to: NaN }]]);
    // Ninety seconds after the case would be late; inside the run's span, it is made.
    const ties = sweepTiesOf(input([found(task, 90_000, [under(CASE)])], { anchors }));
    expect(ties.get(task)?.class).toBe('made');
  });

  it('takes nothing created once the removal began, late or untied', () => {
    const ties = sweepTiesOf(
      input([found(task, 120_000, [under(CASE)]), found(key('00T', 2), 120_000)], {
        removalBegan: RUN_CASE_AT + 100_000,
      }),
    );
    expect(ties.size).toBe(0);
  });

  it('names as tied to nothing what a call of the run may have written since, removal begun or not', () => {
    const late = found(key('a00', 1), 8 * 60_000);
    const cut = {
      window: { from: RUN_FIRST, to: RUN_LAST + 60_000 },
      removalBegan: RUN_CASE_AT + 100_000,
    };
    const ties = sweepTiesOf(input([{ ...late, mayBeOfCall: true }], cut));
    expect(ties.get(late.key)?.class).toBe('untied');
    expect(sweepTiesOf(input([late], cut)).size).toBe(0);
    // Tied to a record of the run, it may as well be the removal's own doing.
    const under500 = found(task, 8 * 60_000, [under(CASE)]);
    expect(
      sweepTiesOf(input([{ ...under500, mayBeOfCall: true }], cut)).get(under500.key)?.class,
    ).toBe('untied');
  });

  it('names nothing tied to nothing outside the run’s window', () => {
    const ties = sweepTiesOf(
      input([found(task, 10 * 60_000)], { window: { from: RUN_FIRST, to: RUN_LAST + 60_000 } }),
    );
    expect(ties.has(task)).toBe(false);
  });
});

describe('sweepTiesOf: the run’s records and their creators', () => {
  const task = key('00T', 1);

  it('takes what is tied only to a record the run wrote over for madeOver, and a record it created first', () => {
    const updated = key('003', 7);
    const anchors = new Map<string, SweepAnchor>([
      [CASE, created()],
      [updated, { kind: 'overwritten', from: RUN_FIRST, to: RUN_LAST }],
    ]);
    const over = sweepTiesOf(input([found(task, 5_000, [under(updated, true)])], { anchors }));
    // A record the run only wrote over is not deleted by its removal: what is
    // under it does not go along.
    expect(over.get(task)).toEqual({ class: 'madeOver', sameSave: false, turn: 'before' });

    const both = sweepTiesOf(
      input([found(task, 5_000, [under(updated), under(CASE)])], { anchors }),
    );
    expect(both.get(task)?.class).toBe('made');
  });

  it('takes a tied record of the org’s Automated Process user for late only, and one tied to nothing for none', () => {
    const ties = sweepTiesOf(
      input([found(task, 5_000, [under(CASE)], true), found(key('00T', 2), 5_000, [], true)]),
    );
    expect(ties.get(task)?.class).toBe('late');
    expect(ties.has(key('00T', 2))).toBe(false);
  });

  it('keeps for made what an earlier sweep found made, its tie since cleared by a removal', () => {
    const ties = sweepTiesOf(input([found(task, 5_000)], { madeEarlier: new Set([task]) }));
    expect(ties.get(task)?.class).toBe('made');
  });

  it('keeps for late what an earlier sweep found made late and left, its tie since cleared by a purge', () => {
    const ties = sweepTiesOf(
      input([found(task, 5_000, [], true)], { lateEarlier: new Set([task]) }),
    );
    expect(ties.get(task)?.class).toBe('late');
  });

  it('goes with a record of the run only by lookups that cascade', () => {
    const feedItem = key('0D5', 1);
    const comment = key('0D7', 1);
    const ties = sweepTiesOf(
      input([
        found(feedItem, 1_000, [under(CASE, false)]),
        found(comment, 1_000, [under(feedItem, true)]),
      ]),
    );
    expect(ties.get(feedItem)?.turn).toBe('before');
    expect(ties.get(comment)?.turn).toBe('before');
  });
});

describe('sweepTiesLeaving: what is left whatever a sweep is asked', () => {
  const byHand = key('003', 9);
  const task = key('00T', 1);
  const reply = key('0D7', 1);

  it('leaves what hangs from what is left alone, however far, and says the tie of each', () => {
    const { ties, left } = sweepTiesLeaving(
      input([
        found(byHand, 1_000, [under(CASE)]),
        found(task, 1_000, [under(byHand, true)]),
        found(reply, 1_000, [under(task, true)]),
      ]),
      new Set([byHand]),
    );

    expect([...left].sort()).toEqual([byHand, reply, task].sort());
    expect(ties.get(task)?.class).toBe('made');
  });

  it('gives what is tied another way the class and the turn of that way', () => {
    const { ties, left } = sweepTiesLeaving(
      input([
        found(byHand, 1_000, [under(CASE, true)]),
        found(task, 1_000, [under(byHand, true), under(CONTACT)]),
      ]),
      new Set([byHand]),
    );

    expect([...left]).toEqual([byHand]);
    expect(ties.get(task)).toMatchObject({ class: 'made', turn: 'before' });
  });

  it('leaves what is tied to nothing out of what hangs from it, and is the plain ties when nothing is left', () => {
    const alone = found(task, 1_000);
    const { ties, left } = sweepTiesLeaving(
      input([found(byHand, 1_000), alone]),
      new Set([byHand]),
    );
    expect([...left]).toEqual([byHand]);
    expect(ties.get(task)?.class).toBe('untied');

    const candidates = input([alone]);
    expect(sweepTiesLeaving(candidates, new Set()).ties).toEqual(sweepTiesOf(candidates));
  });
});

describe('goneOnceThrough: what the org no longer holds after a sweep and its removal', () => {
  const RUN_CASE = key('500', 1);
  const ASSET = key('02i', 1);
  const TASK = key('00T', 1);
  const POST = key('0D5', 1);
  const LOOSE = key('00T', 2);
  const links = {
    candidates: [
      found(ASSET, 0),
      found(TASK, 0, [{ key: RUN_CASE, cascade: true }]),
      found(POST, 0, [{ key: TASK, cascade: true }]),
      found(LOOSE, 0, [{ key: ASSET, cascade: false }]),
    ],
    pointers: [{ from: RUN_CASE, to: ASSET, restricted: true }],
  };

  it('takes along what hangs in cascade from what goes, link by link', () => {
    expect([...goneOnceThrough(links, new Set([ASSET]), () => true)].sort()).toEqual(
      [ASSET, TASK, POST].sort(),
    );
  });

  it('leaves what a record of the run that stays hangs from, and takes it once that one goes', () => {
    const account = key('001', 5);
    const over = {
      candidates: [found(account, 0)],
      pointers: [{ from: CONTACT, to: account, restricted: false, cascade: true as const }],
    };
    expect([...goneOnceThrough(over, new Set([account]), () => false)]).toEqual([]);
    expect([...goneOnceThrough(over, new Set([account]), () => true)]).toEqual([account]);
  });

  it('leaves what a record of the run that stays names by a lookup that holds it, and what hangs from none that goes', () => {
    expect([...goneOnceThrough(links, new Set([ASSET, POST]), () => false)]).toEqual([POST]);
    expect([...goneOnceThrough(links, new Set(), () => false)]).toEqual([]);
  });
});

describe('objectsMaybeTied: what a lookup that could not be read may tie', () => {
  const ASSET = key('02i', 1);
  const TASK = key('00T', 1);
  const POST = key('0D5', 1);
  const LEAD = key('00Q', 1);
  const objects = new Map([
    [ASSET, 'Asset'],
    [TASK, 'Task'],
    [POST, 'FeedItem'],
    [LEAD, 'Lead'],
  ]);
  const chain = [
    found(ASSET, 0),
    found(TASK, 0, [{ key: ASSET, cascade: false }]),
    found(POST, 0, [{ key: TASK, cascade: true }]),
    found(LEAD, 0),
  ];

  it('names the object it points at, and those of what hangs from it, as far as a chain goes', () => {
    expect(objectsMaybeTied(chain, objects, 'Asset')).toEqual(['Asset', 'Task', 'FeedItem']);
    expect(objectsMaybeTied(chain, objects, 'FeedItem')).toEqual(['FeedItem']);
    expect(objectsMaybeTied(chain, objects, 'Case')).toEqual([]);
  });

  it('names every object found when no lookup of the run’s object is known', () => {
    expect(objectsMaybeTied(chain, objects, undefined)).toEqual([
      'Asset',
      'Task',
      'FeedItem',
      'Lead',
    ]);
  });
});

describe('sweepTiesOf: a record a call that never answered wrote, told by its values', () => {
  const account = key('001', 1);
  const task = key('00T', 1);
  /** Eight minutes after the run's case, once a first removal was under way. */
  const CAME = 8 * 60_000;
  const cut = (overrides: Partial<SweepTieInput> = {}): Partial<SweepTieInput> => ({
    anchors: new Map<string, SweepAnchor>([
      [CASE, created()],
      [account, { ...created(RUN_CASE_AT + CAME), ofCall: true }],
    ]),
    window: { from: RUN_FIRST, to: RUN_LAST + 60_000 },
    removalBegan: RUN_CASE_AT + 100_000,
    ...overrides,
  });

  it('is made for the run whenever it came, and said to be the call’s', () => {
    const ties = sweepTiesOf(input([{ ...found(account, CAME), mayBeOfCall: true }], cut()));
    expect(ties.get(account)).toEqual({
      class: 'made',
      sameSave: false,
      ofCall: true,
      turn: 'before',
    });
  });

  it('ties what is under it, a removal begun or not, which goes on its own as the sweep deletes both', () => {
    const ties = sweepTiesOf(
      input([found(account, CAME), found(task, CAME + 1_000, [under(account, true)])], cut()),
    );
    expect(ties.get(task)).toEqual({ class: 'made', sameSave: true, turn: 'before' });
  });

  it('ties nothing that came long after it, nor what came as the removal ran under another record', () => {
    const late = found(task, CAME + 16 * 60_000, [under(account)]);
    const other = found(key('00T', 2), CAME, [under(CASE)]);
    expect(sweepTiesOf(input([found(account, CAME), late, other], cut())).size).toBe(1);
  });
});

describe('madeKept: what the sweeps of a run found made for it', () => {
  const made = (prefix: string, n: number): string => `${key(prefix, n)}AAA`;

  it('keeps those kept, then those found, each once whichever length its id is in', () => {
    expect(madeKept([made('00T', 1)], [key('00T', 1), made('00T', 2)])).toEqual([
      made('00T', 1),
      made('00T', 2),
    ]);
    expect(madeKept(undefined, new Set([made('02i', 1)]))).toEqual([made('02i', 1)]);
    expect(madeKept(undefined, [])).toEqual([]);
  });

  it('leaves out what does not read as an id: each ends up in a delete', () => {
    expect(madeKept(['not an id'], ["00T' OR Id != '", made('00T', 1)])).toEqual([made('00T', 1)]);
  });

  it('keeps no more what the sweep said gone, kept before or found now, whichever length its id is in', () => {
    // Run for real on the trap org: the items a removal said no longer in the
    // org stayed kept as made late, for a later --sweep-late to look for.
    expect(
      madeKept(
        [made('0GL', 1), made('0GL', 2)],
        [made('0GL', 3), made('0GL', 4)],
        [key('0GL', 2), made('0GL', 3)],
      ),
    ).toEqual([made('0GL', 1), made('0GL', 4)]);
  });

  it('holds each object to its bound, an object by the first three characters of its ids', () => {
    const tasks = Array.from({ length: MADE_KEPT_PER_OBJECT + 5 }, (_, n) => made('00T', n));

    const kept = madeKept(tasks, [made('00T', MADE_KEPT_PER_OBJECT + 9), made('02i', 1)]);

    expect(kept.filter((one) => one.startsWith('00T'))).toHaveLength(MADE_KEPT_PER_OBJECT);
    expect(kept).toContain(made('02i', 1));
    // The earliest stay: they are what the org no longer tells.
    expect(kept[0]).toBe(made('00T', 0));
  });
});
