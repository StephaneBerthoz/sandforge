import { describe, expect, it } from 'vitest';
import type { ForgeLastModified } from '@sandforge/shared';
import {
  automationAmong,
  automationNames,
  ChangesWhileWriting,
  countsTelling,
  LastModifiedCount,
  lastChangeOf,
  lastModifiedLine,
  lastModifiedOf,
  PlaceChanges,
  redatedAlso,
  redatedMerged,
  removalCountSchema,
  type LastChange,
} from './changedWhileWriting.js';

/** A fake user id. */
const user = (n: number): string => `005${String(n).padStart(12, '0')}AAA`;
const RUNNER = user(1);
const COLLEAGUE = user(2);
const INTEGRATION = user(3);
const PLATFORM = user(4);
const key = (id: string): string => id.slice(0, 15);

/** A moment of the run, seconds after it began, as the org writes it. */
const at = (seconds: number): string =>
  new Date(Date.UTC(2026, 9, 1, 10, 0, seconds)).toISOString();
const ms = (seconds: number): number => Date.parse(at(seconds));
/** The run wrote for a minute. */
const WROTE = { start: ms(0), end: ms(60) };

/** `records` of an object, of which each user changed so many, so many soon. */
const counted = (
  objectApiName: string,
  records: number,
  ...by: Array<[userId: string, records: number, soon: number]>
): ForgeLastModified => ({
  objectApiName,
  records,
  by: by.map(([userId, changed, soon]) => ({ userId, records: changed, soon })),
});

/** A record the runner created at `created`, last modified by `modifier`. */
const changed = (modifier: string, created: number, modified: number): LastChange => ({
  modifier,
  creator: RUNNER,
  created: ms(created),
  modified: ms(modified),
});

/** An org that answers the kind of each user it is asked of, and what it was asked. */
function orgOf(kinds: Record<string, string>, refused = false) {
  const asked: string[] = [];
  return {
    asked,
    query: async <T>(soql: string) => {
      asked.push(soql);
      if (refused) throw new Error('INVALID_TYPE: sObject type User is not supported');
      const ids = [...soql.matchAll(/'(005\w+)'/g)].map(([, id]) => id);
      const records = ids
        .filter((id) => kinds[id] !== undefined)
        .map((id) => ({ Id: id, UserType: kinds[id] }));
      return { totalSize: records.length, done: true, records: records as T[] };
    },
  };
}

/** What tells whose a change is, over `counts` of the whole run, of an org that knows its users' kinds. */
function telling(
  counts: ForgeLastModified[],
  options: { whole?: boolean; org?: ReturnType<typeof orgOf>; runUser?: string } = {},
) {
  const org =
    options.org ??
    orgOf({
      [COLLEAGUE]: 'Standard',
      [INTEGRATION]: 'Standard',
      [PLATFORM]: 'AutomatedProcess',
    });
  return {
    org,
    changes: new ChangesWhileWriting(
      org as never,
      [{ records: counts, whole: options.whole ?? true }],
      { runUser: options.runUser ?? key(RUNNER), read: async () => undefined },
    ),
  };
}

describe('who nearly every record of a run was last modified by', () => {
  it('is no one for a colleague who changed every record of an object that has one or two', () => {
    expect(
      automationAmong(
        [counted('Account', 2, [COLLEAGUE, 2, 2]), counted('Contact', 2, [COLLEAGUE, 0, 0])],
        true,
      ),
    ).toEqual(new Map());
  });

  it('is who changed four in five of an object right after each was created, on that object', () => {
    expect(
      automationAmong(
        [counted('Contact', 10, [INTEGRATION, 8, 8]), counted('Account', 40, [INTEGRATION, 2, 2])],
        true,
      ),
    ).toEqual(new Map([[key(INTEGRATION), new Set(['Contact'])]]));
    // One fewer, and nothing says it reacts to them all.
    expect(automationAmong([counted('Contact', 10, [INTEGRATION, 7, 7])], true)).toEqual(new Map());
  });

  it('is not who changed nearly all of one object long after, a list a person can go through', () => {
    expect(automationAmong([counted('Contact', 10, [COLLEAGUE, 10, 0])], true)).toEqual(new Map());
  });

  it('is who changed nearly all the run wrote, whenever, over however many objects, and only of a run still whole', () => {
    const everywhere = new Map([[key(INTEGRATION), 'everywhere']]);
    const counts = [
      counted('Account', 1, [INTEGRATION, 1, 0]),
      counted('Contact', 39, [INTEGRATION, 37, 0]),
    ];
    expect(automationAmong(counts, true)).toEqual(everywhere);
    expect(automationAmong([counted('Account', 20, [INTEGRATION, 19, 0])], true)).toEqual(
      everywhere,
    );
    expect(automationAmong(counts, false)).toEqual(new Map());
    // One in ten left alone, and nothing says it writes to them all.
    expect(
      automationAmong([counts[0], counted('Contact', 39, [INTEGRATION, 35, 0])], true),
    ).toEqual(new Map());
  });

  it('is who changed all of a run of a few records, whenever, over three objects alone', () => {
    const three = [
      counted('Account', 1, [INTEGRATION, 1, 0]),
      counted('Contact', 2, [INTEGRATION, 2, 0]),
      counted('Order', 2, [INTEGRATION, 2, 0]),
    ];
    expect(automationAmong(three, true)).toEqual(new Map([[key(INTEGRATION), 'everywhere']]));
    // A list a person can go through.
    expect(automationAmong([counted('Contact', 19, [COLLEAGUE, 19, 0])], true)).toEqual(new Map());
    expect(automationAmong(three.slice(1), true)).toEqual(new Map());
  });

  it('adds up what the parts of a run cut and taken up each counted of an object', () => {
    // Each part alone holds two of them: too few to tell.
    const part = counted('Task', 2, [INTEGRATION, 2, 2]);
    expect(automationAmong([part], true)).toEqual(new Map());
    expect(automationAmong([part, part], true)).toEqual(
      new Map([[key(INTEGRATION), new Set(['Task'])]]),
    );
  });
});

describe('what a run counts of its records as it ends', () => {
  const row = (creator: string, modifier: string, created: number, modified: number) => ({
    CreatedDate: at(created),
    LastModifiedDate: at(modified),
    CreatedById: creator,
    LastModifiedById: modifier,
  });

  it('keeps nothing when nobody but their own creator was the last to modify any', () => {
    const count = new LastModifiedCount();
    count.row('Account', row(RUNNER, RUNNER, 1, 2), WROTE.start);
    // Made whole by another user: an automation's own record, not one it changed.
    count.row('Task', row(INTEGRATION, INTEGRATION, 3, 3), WROTE.start);
    expect(count.kept).toEqual({});
  });

  it('keeps how many each user was the last to modify, and how many of them soon', () => {
    const count = new LastModifiedCount();
    count.row('Account', row(RUNNER, COLLEAGUE, 1, 40), WROTE.start);
    count.row('Account', row(RUNNER, INTEGRATION, 1, 4), WROTE.start);
    count.row('Account', row(RUNNER, INTEGRATION, 1, 30), WROTE.start);
    expect(count.kept).toEqual({
      lastModified: [counted('Account', 3, [INTEGRATION, 2, 1], [COLLEAGUE, 1, 0])],
    });
  });

  it('counts a record written with the dates of its source among the records, and its user of none', () => {
    const count = new LastModifiedCount();
    count.row('Case', row(RUNNER, COLLEAGUE, -9_000, -8_000), WROTE.start);
    expect(count.kept).toEqual({});
    expect(count.counted).toEqual([counted('Case', 1)]);
  });

  it('reads back from its journal line what it wrote there, and nothing from any other or one cut short', () => {
    const kept = [counted('Account', 3, [INTEGRATION, 2, 1])];
    const line = lastModifiedLine(kept);
    expect(lastModifiedOf(line)).toEqual(kept);
    expect(lastModifiedOf(line.slice(0, -4))).toBeUndefined();
    expect(lastModifiedOf('["y",[{"objectApiName":"Account"}]]')).toBeUndefined();
    expect(lastModifiedOf('["a","0.1"]')).toBeUndefined();
  });
});

describe('what a removal counts of the records it reads once the run had ended', () => {
  /** What `changes` of ten contacts, each created at its second, prove of `userId`. */
  const proven = (changes: LastChange[], userId: string) => {
    const count = new LastModifiedCount();
    count.records('Contact', changes.length);
    for (const change of changes) count.since('Contact', change, WROTE);
    return automationAmong(count.counted, true).get(key(userId));
  };
  const several = (n: number, change: LastChange) => Array.from({ length: n }, () => change);

  it('is no proof against someone who had reacted to nothing as it wrote, however soon they changed them all', () => {
    expect(proven(several(30, changed(COLLEAGUE, 58, 63)), COLLEAGUE)).toBeUndefined();
    // A change they had made as it wrote, long after the creation, is no reaction either.
    expect(
      proven([changed(COLLEAGUE, 1, 40), ...several(30, changed(COLLEAGUE, 58, 63))], COLLEAGUE),
    ).toBeUndefined();
  });

  it('adds to what someone had reacted to as it wrote the records they changed as soon after', () => {
    const reacted = [
      ...several(3, changed(INTEGRATION, 1, 4)),
      ...several(17, changed(INTEGRATION, 58, 61)),
    ];
    expect(proven(reacted, INTEGRATION)).toBe('everywhere');
  });

  it('is neither for nor against who wrote to every record, the last ones once it had ended', () => {
    const slow = [
      ...several(20, changed(INTEGRATION, 1, 31)),
      ...several(20, changed(INTEGRATION, 58, 88)),
    ];
    expect(proven(slow, INTEGRATION)).toBe('everywhere');
    // Another left ten of the first alone: they do not write to them all.
    expect(proven([...slow, ...several(10, changed(RUNNER, 1, 1))], INTEGRATION)).toBeUndefined();
  });

  it('is no proof against who changed a few records as it wrote and the others long after, too few left to tell', () => {
    // Five of the five they had not come to since: every record still telling.
    const day = (soon: number, late: number) => [
      ...several(soon, changed(COLLEAGUE, 1, 40)),
      ...several(late, changed(COLLEAGUE, 1, 1_200)),
    ];
    expect(proven(day(5, 18), COLLEAGUE)).toBeUndefined();
    expect(proven(day(20, 21), COLLEAGUE)).toBeUndefined();
    // Half of the run tells: they wrote to them all.
    expect(proven(day(20, 20), COLLEAGUE)).toBe('everywhere');
  });
});

describe('what a removal counts of a run that paused, or wrote on after its last creation', () => {
  const several = (n: number, change: LastChange) => Array.from({ length: n }, () => change);
  const counting = (changes: LastChange[], wrote: Parameters<LastModifiedCount['since']>[2]) => {
    const count = new LastModifiedCount();
    count.records('Contact', changes.length);
    for (const change of changes) count.since('Contact', change, wrote);
    return count.counted[0].by;
  };

  it('leaves out what was changed while it wrote nothing, which no reaction to its writes is', () => {
    const paused = { ...WROTE, pauses: [{ from: ms(20), to: ms(40) }] };
    const changes = [
      ...several(25, changed(COLLEAGUE, 1, 30)),
      ...several(5, changed(COLLEAGUE, 1, 45)),
    ];
    expect(counting(changes, paused)).toEqual([
      { userId: COLLEAGUE, records: 5, soon: 0, late: 25 },
    ]);
  });

  it('leaves out what was changed once it created nothing more, and keeps the reactions to its creations', () => {
    const wroteOn = { ...WROTE, createdUntil: ms(20) };
    const changes = [
      ...several(4, changed(INTEGRATION, 1, 4)),
      ...several(6, changed(INTEGRATION, 1, 50)),
    ];
    expect(counting(changes, wroteOn)).toEqual([
      { userId: INTEGRATION, records: 4, soon: 4, late: 6 },
    ]);
  });
});

describe('what the removals of a run counted of its parts', () => {
  const first = { parts: ['0'], lastModified: [counted('Case', 82, [COLLEAGUE, 3, 0])] };
  const last = { parts: ['1'], lastModified: [counted('Case', 6, [COLLEAGUE, 6, 0])] };

  it('tells of the whole of the parts each counted, and of them all as one, and never of a part left out', () => {
    expect(countsTelling([first, last], ['1'])).toEqual([
      { records: first.lastModified, whole: false },
      { records: last.lastModified, whole: true },
      { records: [...first.lastModified, ...last.lastModified], whole: true },
    ]);
    expect(countsTelling([last], ['0', '1']).map(({ whole }) => whole)).toEqual([false, false]);
    expect(countsTelling([first, last], ['0', '1']).map(({ whole }) => whole)).toEqual([
      false,
      false,
      true,
    ]);
    // Nothing named, nothing told.
    expect(countsTelling([first], []).some(({ whole }) => whole)).toBe(false);
  });

  it('reads back what a removal kept, the records left out of a user with it, and nothing that names no part', () => {
    const [cases] = first.lastModified;
    const late = { ...first, lastModified: [{ ...cases, by: [{ ...cases.by[0], late: 4 }] }] };
    expect(removalCountSchema.parse(JSON.parse(JSON.stringify(late)))).toEqual(late);
    expect(removalCountSchema.safeParse({ ...late, parts: [] }).success).toBe(false);
  });
});

describe('whose the last change of a record was, as the run wrote', () => {
  const whose = async (
    change: LastChange,
    counts: ForgeLastModified[] = [],
    options: Parameters<typeof telling>[1] = {},
    object = 'Contact',
  ) => {
    const { changes, org } = telling(counts, options);
    await changes.learn([[change, object, WROTE]]);
    return { said: changes.whose(change, object, WROTE), asked: org.asked.length };
  };

  it('is the run its own, which asks the org nothing', async () => {
    expect(await whose(changed(RUNNER, 1, 30))).toEqual({ said: 'run', asked: 0 });
    // In the save that made it, before anyone can have opened it.
    expect(await whose(changed(COLLEAGUE, 1, 2))).toEqual({ said: 'run', asked: 0 });
    // Once the run had ended: read as changed since, not here.
    expect(await whose(changed(COLLEAGUE, 1, 61))).toEqual({ said: 'run', asked: 0 });
  });

  it('is of someone who is not the run, nor who the platform works as', async () => {
    expect(await whose(changed(COLLEAGUE, 1, 30))).toEqual({ said: 'someone', asked: 1 });
    expect(await whose(changed(PLATFORM, 1, 30))).toEqual({ said: 'run', asked: 1 });
  });

  it('is of the user that made the record when another took the run up as them', async () => {
    const change = { ...changed(COLLEAGUE, 1, 30), creator: COLLEAGUE };
    expect((await whose(change)).said).toBe('run');
  });

  it('is of someone for a record written with the dates of its source, and changed since', async () => {
    expect((await whose(changed(COLLEAGUE, -9_000, 30))).said).toBe('someone');
    // Not touched since it was written: its last change is its source's.
    expect((await whose(changed(COLLEAGUE, -9_000, -8_000))).said).toBe('run');
  });

  it('is of someone when the org does not say what kind of user they are', async () => {
    expect((await whose(changed(COLLEAGUE, 1, 30), [], { org: orgOf({}, true) })).said).toBe(
      'someone',
    );
  });

  it("is the target's automation for who reacts to nearly every record, soon on any object, whenever on that one", async () => {
    const reacts = [counted('Contact', 10, [INTEGRATION, 10, 9]), counted('Order', 10)];
    expect(await whose(changed(INTEGRATION, 1, 30), reacts)).toEqual({
      said: 'automation',
      asked: 0,
    });
    expect((await whose(changed(INTEGRATION, 1, 9), reacts, {}, 'Order')).said).toBe('automation');
    // Long after, on an object it does not write to all of: someone's, for all that shows.
    expect((await whose(changed(INTEGRATION, 1, 30), reacts, {}, 'Order')).said).toBe('someone');
    // A colleague beside it stays one.
    expect((await whose(changed(COLLEAGUE, 1, 9), reacts)).said).toBe('someone');
  });

  it('is of someone while the run wrote nothing, whatever they changed, unless the platform works as them', async () => {
    const wrote = { ...WROTE, pauses: [{ from: ms(20), to: ms(40) }] };
    const all = (userId: string, soon = 0) => [counted('Contact', 30, [userId, 30, soon])];
    const told = async (change: LastChange, counts: ForgeLastModified[]) => {
      const { changes, org } = telling(counts);
      await changes.learn([[change, 'Contact', wrote]]);
      return { said: changes.whose(change, 'Contact', wrote), asked: org.asked.length };
    };

    const paused = { said: 'someone', asked: 1 };
    expect(await told(changed(COLLEAGUE, 1, 30), all(COLLEAGUE))).toEqual(paused);
    expect(await told(changed(INTEGRATION, 1, 30), all(INTEGRATION, 30))).toEqual(paused);
    expect((await told(changed(PLATFORM, 1, 30), all(PLATFORM))).said).toBe('run');
    // As it wrote, before the pause and after it, the count tells.
    expect((await told(changed(COLLEAGUE, 1, 15), all(COLLEAGUE))).said).toBe('automation');
    expect((await told(changed(COLLEAGUE, 1, 45), all(COLLEAGUE))).said).toBe('automation');
  });

  it('is of someone once the run created nothing more, unless they react to what it creates', async () => {
    const wrote = { ...WROTE, createdUntil: ms(20) };
    const told = async (change: LastChange, counts: ForgeLastModified[]) => {
      const { changes } = telling(counts);
      await changes.learn([[change, 'Contact', wrote]]);
      return changes.whose(change, 'Contact', wrote);
    };
    const every = [counted('Contact', 30, [COLLEAGUE, 30, 0])];
    expect(await told(changed(COLLEAGUE, 1, 30), every)).toBe('someone');
    expect(await told(changed(COLLEAGUE, 1, 15), every)).toBe('automation');
    // It dates again, each time the run writes one again, what it had reacted to.
    const reacts = [counted('Contact', 30, [INTEGRATION, 30, 28])];
    expect(await told(changed(INTEGRATION, 1, 30), reacts)).toBe('automation');
    // Three opened as they came, and the rest gone through later, are no reaction to each.
    const by = [{ userId: COLLEAGUE, records: 3, soon: 3, late: 27 }];
    const quick = [{ objectApiName: 'Contact', records: 30, by }];
    expect(await told(changed(COLLEAGUE, 1, 30), quick)).toBe('someone');
    expect(await told(changed(PLATFORM, 1, 30), [])).toBe('run');
  });

  it('is never the automation of the user the run wrote as, whose records are all their own', async () => {
    const own = [counted('Contact', 10, [RUNNER, 10, 10])];
    const { changes } = telling(own);
    expect(changes.reacted(changed(RUNNER, 1, 3), 'Contact')).toBe(false);
  });

  it('is no reaction of the user who created the record, the run not having kept that it is them', () => {
    const own = [counted('Contact', 10, [RUNNER, 10, 10])];
    const changes = new ChangesWhileWriting(orgOf({}) as never, [{ records: own, whole: true }], {
      read: async () => undefined,
    });
    expect(changes.reactedSoon(changed(RUNNER, 58, 63), 'Contact')).toBe(false);
    // Of a record another created, the same user reacts as any other.
    const theirs = { ...changed(RUNNER, 58, 63), creator: COLLEAGUE };
    expect(changes.reactedSoon(theirs, 'Contact')).toBe(true);
  });

  it('asks who the run wrote as, where the run kept none, only once someone else shows', async () => {
    let read = 0;
    const org = orgOf({ [COLLEAGUE]: 'Standard' });
    const changes = new ChangesWhileWriting(org as never, [], {
      read: async () => {
        read++;
        return key(RUNNER);
      },
    });
    await changes.learn([[{ ...changed(RUNNER, 1, 1) }, 'Contact', WROTE]]);
    expect(read).toBe(0);
    const theirs = changed(COLLEAGUE, 1, 30);
    await changes.learn([
      [changed(RUNNER, 1, 30), 'Contact', WROTE],
      [theirs, 'Contact', WROTE],
    ]);
    expect(read).toBe(1);
    expect(changes.whose(changed(RUNNER, 1, 30), 'Contact', WROTE)).toBe('run');
    expect(changes.whose(theirs, 'Contact', WROTE)).toBe('someone');
    // Asked of the one user that is not the run's.
    expect(org.asked).toHaveLength(1);
    expect(org.asked[0]).not.toContain(RUNNER);
  });

  it('reads as a reaction a change dated once the run had ended only right after the record was created', () => {
    const { changes } = telling([counted('Contact', 10, [INTEGRATION, 10, 9])]);
    expect(changes.reactedSoon(changed(INTEGRATION, 58, 63), 'Contact')).toBe(true);
    expect(changes.reactedSoon(changed(INTEGRATION, 40, 63), 'Contact')).toBe(false);
    expect(changes.reactedSoon(changed(COLLEAGUE, 58, 63), 'Contact')).toBe(false);
  });
});

describe('who changed each of the records of an object, by its place', () => {
  it('gives back what a read said of a place, and no user for one never read', () => {
    const places = new PlaceChanges();
    const far = 200;
    places.set(far, changed(COLLEAGUE, 1, 30));
    places.set(0, lastChangeOf({ LastModifiedDate: at(5) }));

    expect(places.at(far, ms(30))).toEqual(changed(COLLEAGUE, 1, 30));
    expect(places.at(0, ms(5))).toEqual({ created: Number.NaN, modified: ms(5) });
    expect(places.at(1, ms(5))).toEqual({ created: Number.NaN, modified: ms(5) });
    expect(places.at(far * 10, ms(5))).toEqual({ created: Number.NaN, modified: ms(5) });
  });
});

describe('what a removal says of the records it takes for the target’s automation', () => {
  it('counts them, and apart those changed once the run had ended, each user once', () => {
    const one = redatedAlso(undefined, INTEGRATION, false);
    expect(one).toEqual({ count: 1, users: [INTEGRATION] });
    const two = redatedAlso(one, INTEGRATION, true);
    expect(two).toEqual({ count: 2, users: [INTEGRATION], afterRun: 1 });
    expect(redatedAlso(two, PLATFORM, false)).toEqual({
      count: 3,
      users: [INTEGRATION, PLATFORM],
      afterRun: 1,
    });
  });

  it('adds what two calls told of an object, each user once', () => {
    const one = { count: 3, users: [INTEGRATION], afterRun: 1 };
    expect(redatedMerged(undefined, one)).toEqual(one);
    expect(redatedMerged(one, { count: 2, users: [PLATFORM, INTEGRATION] })).toEqual({
      count: 5,
      users: [INTEGRATION, PLATFORM],
      afterRun: 1,
    });
    expect(redatedMerged({ count: 1, users: [PLATFORM] }, one)).toMatchObject({ afterRun: 1 });
  });

  it('names those users, of the objects and of the sweep, and asks the org nothing where there is none', async () => {
    const asked: string[] = [];
    const org = {
      query: async (soql: string) => {
        asked.push(soql);
        return {
          records: [{ Id: INTEGRATION, Name: 'Data Integration' }],
          totalSize: 1,
          done: true,
        };
      },
    };
    const by = (id: string) => ({ redatedByAutomation: { count: 1, users: [id] } });

    expect(await automationNames(org as never, [{}, { redatedByAutomation: undefined }])).toEqual(
      {},
    );
    expect(asked).toEqual([]);
    // A user the org did not name is left out: said by Id.
    expect(await automationNames(org as never, [by(INTEGRATION), {}, by(PLATFORM)])).toEqual({
      userNames: { [INTEGRATION]: 'Data Integration' },
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(PLATFORM);
    // The names a removal read are given back with those of its sweep, and not asked again.
    const known = { [COLLEAGUE]: 'Order Sync' };
    expect(await automationNames(org as never, [by(COLLEAGUE)], known)).toEqual({
      userNames: known,
    });
    expect(asked).toHaveLength(1);
    expect(await automationNames(org as never, [by(COLLEAGUE), by(INTEGRATION)], known)).toEqual({
      userNames: { ...known, [INTEGRATION]: 'Data Integration' },
    });
    expect(asked).toHaveLength(2);
    expect(asked[1]).not.toContain(COLLEAGUE);
  });
});
