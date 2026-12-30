import { describe, expect, it, vi } from 'vitest';

import type { ForgeTargetAutomation } from '@sandforge/shared';
import { MAY_BE_WRITTEN_THEN_CHANGED as MAY_HOLD } from '../../core/common/changedSinceSent.js';
import {
  ChangedSinceSnapshot,
  changedSinceSentence,
  keptWith,
  lastChangesIn,
  lastChangesStatement,
  mayWriteOthers,
  type ChangesOfARun,
  type LastChangeOf,
  type ResumedMasking,
} from './changedSinceSnapshot.js';
import type { SinceLine } from './keptSince.js';
import { unconfirmedRowOf } from './MaskingCheckpointStore.js';
import type { MaskingTally } from './maskingTally.js';
import { ValuesSent } from './valuesSent.js';

const RUN_USER = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';
const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const STOPPED = Date.parse('2026-12-01T10:00:00.000Z');
const STARTED = Date.parse('2026-12-01T12:00:00.000Z');

function tallyOf(objectApiName = 'Contact'): MaskingTally {
  return {
    objectApiName,
    total: 0,
    masked: 0,
    nothingToMask: 0,
    refused: 0,
    unanswered: 0,
    done: false,
  };
}

/** What the run before kept, a line of it for each batch read. */
const linesOf =
  (...lines: SinceLine[]): ChangesOfARun['lines'] =>
  async () =>
    (async function* () {
      yield lines as unknown as Array<Record<string, unknown>>;
    })();

const RESUMED: ResumedMasking = {
  stoppedAt: new Date(STOPPED).toISOString(),
  rebuilt: false,
  maskedByAnother: () => undefined,
};

/** The snapshot's rows of three contacts, Phone and LastName masked. */
const SNAPSHOT = [1, 2, 3].map((n) => ({ Id: idOf(n), LastName: `Last${n}`, Phone: `+1 ${n}` }));

/** A run over {@link SNAPSHOT}, what it keeps, and what the org says of who changed a record. */
async function comparing(
  options: Partial<ChangesOfARun> & { last?: LastChangeOf; whole?: boolean; ids?: string[] } = {},
) {
  const { last, whole = true, ids = [], ...run } = options;
  const kept: SinceLine[] = [];
  const lastChanges = vi.fn(async (_object: string, asked: readonly string[]) =>
    last ? new Map(asked.map((id) => [id.slice(0, 15), last])) : undefined,
  );
  const changes = new ChangedSinceSnapshot({
    lines: async () => (async function* () {})(),
    keep: async (_snapshot, _object, lines) => void kept.push(...lines),
    automated: false,
    sent: new ValuesSent({ copied: run.automated === true }),
    lastChanges,
    runUser: async () => RUN_USER,
    startedAt: STARTED,
    aheadMs: async () => 0,
    ...run,
  });
  const read = await changes.of('s-1', 'Contact', () => ['LastName', 'Phone', 'Fax'], ids, whole);
  read(SNAPSHOT);
  return { changes, kept, lastChanges, tally: tallyOf() };
}

describe('the records of a snapshot that hold something else when they are masked', () => {
  it('have what they hold kept, the others nothing, and the org is asked nothing', async () => {
    const { changes, kept, lastChanges, tally } = await comparing();
    await changes.keep(tally, [SNAPSHOT[0], { ...SNAPSHOT[1], Phone: '+1 22', Fax: 'x' }]);
    expect(kept).toEqual([{ Id: idOf(2), now: { LastName: 'Last2', Phone: '+1 22' } }]);
    expect(tally).toMatchObject({ changedSince: 1, changedSinceIds: [idOf(2)] });
    expect(lastChanges).not.toHaveBeenCalled();
  });

  it('are kept field by field when their first values are at hand, and once', async () => {
    const { changes, kept, tally } = await comparing({ ids: [idOf(2)], whole: false });
    const now = { ...SNAPSHOT[1], Phone: null };
    await changes.keep(tally, [now, { ...SNAPSHOT[2], Phone: 'not looked for' }]);
    await changes.keep(tally, [now]);
    expect(kept).toEqual([{ Id: idOf(2), now: { Phone: null } }]);
    expect(tally.changedSince).toBe(1);
  });

  it('are not taken for changed by what the run sent them, a lost answer or a refused row', async () => {
    const sent = { Id: idOf(2), LastName: 'Hale', Phone: '***2' };
    const { changes, kept, tally } = await comparing({ ids: [idOf(2), idOf(3)] });
    await changes.keep(
      tally,
      [{ ...SNAPSHOT[1], LastName: 'Hale', Phone: '+1 22' }],
      [...unconfirmedRowOf(sent)],
    );
    expect(kept).toEqual([
      { Id: idOf(2), now: { Phone: '+1 22' }, sent: { LastName: expect.any(String) } },
    ]);

    kept.length = 0;
    await changes.mayHold([{ Id: idOf(3), LastName: 'Roy', Phone: '***3' }], [], [idOf(3)]);
    await changes.keep(tally, [{ Id: idOf(3), LastName: 'Roy', Phone: '***3' }]);
    expect(kept).toEqual([
      { Id: idOf(3), sent: { LastName: expect.any(String), Phone: expect.any(String) } },
    ]);
    expect(tally.changedSince).toBe(1);

    // A row the org refused outright holds nothing of what was sent; the one it may hold is told by its answer.
    kept.length = 0;
    const [first, second] = SNAPSHOT.map(({ Id }) => ({ Id, Phone: '***' }));
    await changes.mayHold(
      [first, second, SNAPSHOT[2]],
      [
        { success: false, errors: [{ statusCode: 'LOCKED' }] },
        { success: false, errors: [{ statusCode: MAY_HOLD }] },
        { success: true },
      ],
      [],
    );
    expect(kept).toEqual([
      { Id: first.Id, sent: {} },
      { Id: second.Id, sent: { Phone: expect.any(String) } },
    ]);
  });

  it('of a record the run before was refused, are in doubt when no line says what that one left there', async () => {
    const typed = { ...SNAPSHOT[1], Phone: '+1 22' };
    for (const [lines, as] of [
      [linesOf({ Id: idOf(1), sent: {} }), 'unsure'],
      [linesOf({ Id: idOf(2), sent: {} }), 'now'],
    ] as const) {
      const run = { resumed: RESUMED, ids: [idOf(2)], lines };
      const { changes, kept, tally } = await comparing(run);
      await changes.keep(tally, [typed, { ...SNAPSHOT[2], Phone: '+1 33' }]);
      expect(kept).toMatchObject([
        { Id: idOf(2), [as]: { Phone: '+1 22' } },
        // One it never came to holds nothing of its.
        { Id: idOf(3), now: { Phone: '+1 33' } },
      ]);
    }
  });

  it('of a lost call, are said to hold nothing of it for a run after this one, when they do', async () => {
    const { changes, kept, tally } = await comparing({ ids: [idOf(2)] });
    const sent = unconfirmedRowOf({ Id: idOf(2), Phone: '***2' });
    await changes.keep(tally, [SNAPSHOT[1]], sent, [idOf(2)]);
    expect(kept).toEqual([{ Id: idOf(2), sent: {} }]);
    expect(tally).not.toHaveProperty('changedSince');
  });

  it('are not taken for changed by a value of the run’s the org took ahead of the rest of the record', async () => {
    const { changes, kept, tally } = await comparing();
    await changes.keep(tally, [SNAPSHOT[0], SNAPSHOT[1]]);
    changes.tookAlone(SNAPSHOT.map(({ Id }) => ({ Id, LastName: 'Hale' })));
    await changes.keep(tally, [{ ...SNAPSHOT[0], LastName: 'Hale' }]);
    expect(kept).toEqual([]);

    // Changed once more before the rest of it goes, it is someone's.
    await changes.keep(tally, [{ ...SNAPSHOT[1], LastName: 'Typed' }]);
    expect(kept).toEqual([{ Id: idOf(2), now: { LastName: 'Typed' } }]);
  });

  it('are kept of the rows read back that do not hold what was sent, and of none other', async () => {
    const { changes, kept, tally } = await comparing();
    const rows = SNAPSHOT.map((row) => ({ ...row, Phone: 'typed' }));
    await changes.keep(tally, rows, [], [idOf(3)]);
    expect(kept).toMatchObject([{ Id: idOf(3), now: { Phone: 'typed' } }]);
    expect(tally.changedSince).toBe(1);
  });

  it('are in doubt when an earlier version kept nothing of what a lost call sent', async () => {
    const { changes, kept, tally } = await comparing({ ids: [idOf(2)] });
    const [of] = unconfirmedRowOf({ Id: idOf(2), Phone: '***2' });
    const earlier = { ...of, each: undefined };
    await changes.keep(tally, [{ ...SNAPSHOT[1], Phone: '***2' }], [earlier]);
    expect(kept).toEqual([{ Id: idOf(2), unsure: { Phone: '***2' } }]);
    expect(tally).toMatchObject({ changedUnsure: 1 });
    expect(tally).not.toHaveProperty('changedSince');
  });

  const at = (time: string): number => Date.parse(time);
  it.each([
    ['someone else', { by: COLLEAGUE, at: STOPPED + 1_000 }, 'now'],
    ['the run’s user, while no run wrote', { by: RUN_USER, at: at('2026-12-01T11:00:00Z') }, 'now'],
    ['the run’s user, as the run stopped', { by: RUN_USER, at: STOPPED + 30_000 }, 'unsure'],
    ['the run’s user, as the resume writes', { by: RUN_USER, at: STARTED + 5_000 }, 'unsure'],
    ['the platform', { by: COLLEAGUE, platform: true, at: STOPPED + 1_000 }, 'unsure'],
  ] as const)('where the org runs something as records change, by %s', async (_who, last, as) => {
    const { changes, kept, tally } = await comparing({ automated: true, resumed: RESUMED, last });
    await changes.keep(tally, [{ ...SNAPSHOT[1], Phone: '+1 22' }]);
    // The field that changed alone, though a digest is all that is held of the others.
    expect(kept).toEqual([{ Id: idOf(2), [as]: { Phone: '+1 22' } }]);
  });

  it('where the org runs something, are told field by field from what a masking makes up', async () => {
    const last = { by: COLLEAGUE, at: STARTED + 5_000 };
    const { changes, kept, lastChanges, tally } = await comparing({ automated: true, last });
    await changes.sends([{ Id: idOf(1), LastName: 'Riverside' }]);
    expect(kept).toEqual([{ Id: '', made: expect.any(String), whole: true }]);

    kept.length = 0;
    await changes.keep(tally, [
      { ...SNAPSHOT[1], LastName: 'Typed', Phone: '*******02' },
      { ...SNAPSHOT[2], LastName: 'RIVERSIDE' },
    ]);
    expect(kept).toEqual([
      { Id: idOf(2), now: { LastName: 'Typed' }, unsure: { Phone: '*******02' } },
      { Id: idOf(3), unsure: { LastName: 'RIVERSIDE' } },
    ]);
    expect(tally).toMatchObject({ changedSince: 1, changedUnsure: 2, changedSinceIds: [idOf(2)] });
    // Of the record that holds one of its own values alone, there is nothing to ask.
    expect(lastChanges).toHaveBeenCalledWith('Contact', [idOf(2)]);

    // Typed over since, the phone is no longer in doubt.
    await changes.keep(tally, [{ ...SNAPSHOT[1], LastName: 'Typed', Phone: '+1 22' }]);
    expect(tally).toMatchObject({ changedSince: 1, changedUnsure: 1 });
  });

  it('where the org runs something, are all in doubt when a run before noted nothing of what it sent', async () => {
    const last = { by: COLLEAGUE, at: STOPPED + 1_000 };
    const sent = new ValuesSent({ copied: true, before: async function* () {} });
    const run = { automated: true, resumed: RESUMED, sent, last };
    const { changes, kept, tally } = await comparing(run);
    await changes.keep(tally, [{ ...SNAPSHOT[1], LastName: 'Typed' }]);
    expect(kept).toEqual([{ Id: idOf(2), unsure: { LastName: 'Typed' } }]);
  });

  it('are not to be written when what goes could not be noted', async () => {
    const { changes } = await comparing({
      automated: true,
      keep: async () => {
        throw new Error('ENOSPC');
      },
    });
    await expect(changes.sends([{ Id: idOf(2), Phone: '***' }])).rejects.toThrow(
      'What this masking writes on 1 Contact record(s) could not be noted beside snapshot s-1 (ENOSPC)',
    );
  });

  it.each([
    ['by its user before it wrote', { by: RUN_USER, at: STARTED - 60_000 }, 'now'],
    ['by its user as it writes', { by: RUN_USER, at: STARTED + 5_000 }, 'unsure'],
    ['by someone else as it writes', { by: COLLEAGUE, at: STARTED + 5_000 }, 'now'],
    ['by whom the org does not say', undefined, 'unsure'],
  ] as const)('in a run that carries none on, changed %s', async (_who, last, as) => {
    const { changes, kept, tally } = await comparing({ automated: true, ...(last && { last }) });
    await changes.keep(tally, [{ ...SNAPSHOT[1], Phone: '+1 22' }]);
    expect(kept).toEqual([{ Id: idOf(2), [as]: { Phone: '+1 22' } }]);
    expect(tally).toMatchObject({ [as === 'now' ? 'changedSince' : 'changedUnsure']: 1 });
  });

  it('are in doubt when another masking of them ran since, or when the run reads what it masked again', async () => {
    const last = { by: COLLEAGUE, at: at('2026-12-01T11:00:00Z') };
    const changed = { ...SNAPSHOT[1], LastName: 'Typed', Phone: '***2' };
    const phones = new Set(['phone']);
    for (const [fields, kept] of [
      ['every', { unsure: { LastName: 'Typed', Phone: '***2' } }],
      // It masks the phones alone: the name is of whoever typed it.
      [phones, { now: { LastName: 'Typed' }, unsure: { Phone: '***2' } }],
    ] as const) {
      const other = await comparing({
        ...{ resumed: { ...RESUMED, maskedByAnother: () => fields }, last, ids: [idOf(2)] },
        lines: linesOf({ Id: idOf(2), sent: {} }),
      });
      await other.changes.keep(other.tally, [changed]);
      expect(other.kept).toEqual([{ Id: idOf(2), ...kept }]);
      expect(other.lastChanges).not.toHaveBeenCalled();
    }

    const again = await comparing({ resumed: { ...RESUMED, rebuilt: true }, last });
    await again.changes.keep(again.tally, [{ ...SNAPSHOT[1], Phone: '***2' }]);
    expect(again.kept).toMatchObject([{ unsure: { Phone: '***2' } }]);
    expect(again.lastChanges).not.toHaveBeenCalled();
  });

  it('are not to be written over when their values could not be kept', async () => {
    const { changes, tally } = await comparing({
      keep: async () => {
        throw new Error('ENOSPC');
      },
    });
    await expect(changes.keep(tally, [{ ...SNAPSHOT[1], Phone: '+1 22' }])).rejects.toThrow(
      'What 1 Contact record(s) hold since snapshot s-1 read them could not be kept (ENOSPC)',
    );
    expect(tally).not.toHaveProperty('changedSince');
  });

  it('of a slice masked from its file, are read as the org holds them now', async () => {
    const { changes, kept, tally } = await comparing({ whole: false });
    const now = { ...SNAPSHOT[1], Phone: '+1 22' };
    const held = new Map([[idOf(2).slice(0, 15), now]]);
    expect(changes.latest(SNAPSHOT[0], held)).toBe(SNAPSHOT[0]);
    expect(changes.latest(SNAPSHOT[1], held)).toBe(now);
    await changes.keep(tally, [SNAPSHOT[0], now]);
    expect(kept).toEqual([{ Id: idOf(2), now: { Phone: '+1 22' } }]);
  });
});

describe('who last changed records', () => {
  it('is asked by Id, or between the first and the last of a page', () => {
    expect(lastChangesStatement('Contact', [idOf(1), idOf(2)], '2026-12-01T10:00:00Z')).toBe(
      'SELECT Id, LastModifiedById, LastModifiedDate, LastModifiedBy.UserType FROM Contact ' +
        `WHERE Id IN ('${idOf(1)}', '${idOf(2)}')`,
    );
    const many = Array.from({ length: 401 }, (_, i) => idOf(i + 1));
    expect(lastChangesStatement('Contact', many, '2026-12-01T10:00:00Z')).toContain(
      `WHERE Id >= '${idOf(1)}' AND Id <= '${idOf(401)}' AND LastModifiedDate >= 2026-12-01T10:00:00Z`,
    );
    expect(lastChangesStatement('Contact', many, undefined)).not.toContain('LastModifiedDate >=');
  });

  it('says a user of the platform as one', () => {
    const read = lastChangesIn([
      {
        Id: idOf(1),
        LastModifiedById: COLLEAGUE,
        LastModifiedDate: '2026-12-01T10:00:00.000+0000',
        LastModifiedBy: { UserType: 'AutomatedProcess' },
      },
      { Id: idOf(2), LastModifiedDate: '2026-12-01T10:00:00.000+0000', LastModifiedBy: null },
    ]);
    expect(read.get(idOf(1).slice(0, 15))).toEqual({
      ...{ by: COLLEAGUE, platform: true, at: STOPPED },
    });
    expect(read.get(idOf(2).slice(0, 15))).toEqual({ platform: false, at: STOPPED });
  });

  it('can be the org itself where a flow or a trigger runs, or could not be read', () => {
    const none: ForgeTargetAutomation = {
      ...{ objectsRead: ['Contact'], objects: [], unread: [], requests: 0 },
      ...{ conditionsNotRead: 0, conditionsBound: 0 },
    };
    const trigger = { name: 'ContactTrigger', events: ['afterUpdate' as const] };
    const ran = [{ objectApiName: 'Contact', flows: [], triggers: [trigger] }];
    expect(mayWriteOthers(none)).toBe(false);
    expect(mayWriteOthers({ ...none, objects: ran })).toBe(true);
    const part = { part: 'triggers', reason: 'INSUFFICIENT_ACCESS' } as const;
    expect(mayWriteOthers({ ...none, unread: [part] })).toBe(true);
  });
});

describe('what a masking says of them', () => {
  it('counts those kept and those in doubt, by object, and names what they are kept with', () => {
    const tallies = [
      { ...tallyOf(), changedSince: 2 },
      { ...tallyOf('Lead'), changedSince: 1, changedUnsure: 3 },
    ];
    const said = changedSinceSentence(tallies, keptWith({ snapshotId: 's-1' }, undefined));
    expect(said).toMatch(
      /^ 3 record\(s\) had changed since snapshot s-1 read them \(Contact 2, Lead 1\)/,
    );
    expect(said).toContain(
      ' 3 record(s) hold, in some fields, other values than snapshot s-1 read (Lead 3)',
    );
    expect(changedSinceSentence([tallyOf()], 'snapshot s-1')).toBe('');
    expect(keptWith(undefined, { setId: 'set-1' })).toBe('the snapshots of set set-1');
  });
});
