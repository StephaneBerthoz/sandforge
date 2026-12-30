import type { ForgeLastModified } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';
import { ChangedBefore } from '../../modules/forge/changedBefore.js';
import { COLLEAGUE, EIGHT, idOf, manager, RUN, SharedOrg } from '../../test/sharedOrg.js';
import { asThePlatformLeft, notSaidWhy, type RowToFill } from './fillWhereLeft.js';
import { HELD_AT_MOST, OwnRecords, takenOf } from './ownRecords.js';
import type { WriteCondition } from './updateUnlessChanged.js';

const owing = (count: number): RowToFill[] =>
  Array.from({ length: count }, (_, at) => ({ Id: idOf(at + 1), ReportsToId: manager(at + 1) }));

const ownOf = (org: SharedOrg) => new OwnRecords(org.query, org.clock, org.user);
const sendTo = (org: SharedOrg) => async (rows: RowToFill[], held: WriteCondition | undefined) =>
  (await org.send(rows, held)).map((answer, at) => ({ ...answer, id: String(rows[at]['Id']) }));

describe('the updates of a run to its own records', () => {
  it('leave what someone set since, answered in their order and told, no row changed', async () => {
    const org = new SharedOrg(450);
    org.edit(idOf(2), { ReportsToId: manager(9) });
    const rows = owing(450);
    const own = ownOf(org);

    const answers = await own.update('Contact', rows, sendTo(org));

    expect(answers.map(({ id }) => id)).toEqual(rows.map(({ Id }) => Id));
    expect(answers.every(({ success }) => success)).toBe(true);
    expect(org.records.get(idOf(2))).toMatchObject({ ReportsToId: manager(9) });
    expect(own.said()).toEqual({
      valuesSetSince: [
        { objectApiName: 'Contact', field: 'ReportsToId', count: 1, recordIds: [idOf(2)] },
      ],
    });
    expect(answers.filter((answer) => answer.nothingLeft || answer.kept)).toEqual([
      { id: idOf(2), success: true, errors: [], nothingLeft: true, kept: ['ReportsToId'] },
    ]);
    expect(rows).toEqual(owing(450));
    expect(org.asked).toHaveLength(3);
    expect(org.conditions).toHaveLength(3);
    expect(org.conditions).not.toContain(undefined);
  });

  it('go in one write past what is held a call at a time, looked at right before it', async () => {
    const org = new SharedOrg(HELD_AT_MOST + 1);
    org.edit(idOf(2), { ReportsToId: manager(9) });
    const own = ownOf(org);

    const answers = await own.update('Contact', owing(HELD_AT_MOST + 1), sendTo(org));

    expect(answers).toHaveLength(HELD_AT_MOST + 1);
    expect(org.conditions).toEqual([undefined]);
    expect(org.sent).toHaveLength(HELD_AT_MOST);
    expect(org.records.get(idOf(2))).toMatchObject({ ReportsToId: manager(9) });
    expect(own.said().valuesSetSince).toHaveLength(1);
  });

  it('go over what the platform left in a record it made itself, and nothing else', async () => {
    const org = new SharedOrg(2, 'OpportunityContactRole');
    org.edit(idOf(1), { IsPrimary: false });
    org.edit(idOf(2), { IsPrimary: true, Role: 'Buyer' });
    const own = ownOf(org);
    const roles = [1, 2].map((n) => ({ Id: idOf(n), IsPrimary: true, Role: 'Decision Maker' }));

    const answers = await own.update('OpportunityContactRole', roles, sendTo(org), {
      asLeft: asThePlatformLeft,
    });

    expect(org.sent).toEqual([roles[0]]);
    expect(answers.map(({ kept }) => kept)).toEqual([undefined, ['Role']]);
    expect(own.said().valuesSetSince).toEqual([
      { objectApiName: 'OpportunityContactRole', field: 'Role', count: 1, recordIds: [idOf(2)] },
    ]);
  });

  it('are told apart, before they go, of the records someone had changed, the org’s own only where the run gives them back', async () => {
    const changed = async (withMatched: boolean): Promise<Array<string | undefined>> => {
      const org = new SharedOrg(4);
      // The second the run wrote over is of the org's own: made long before, by its colleague.
      for (const n of [2, 3])
        Object.assign(org.records.get(idOf(n)) ?? {}, { CreatedById: COLLEAGUE });
      for (const n of [1, 2]) org.edit(idOf(n), { Phone: '0102030405' });
      const keep = vi.fn((_: ForgeLastModified) => undefined);
      const before = new ChangedBefore(new Date(EIGHT), keep, 0, withMatched);
      const own = new OwnRecords(org.query, org.clock, org.user, before);

      await own.update('Contact', owing(4), sendTo(org), {
        matched: ({ Id }) => Id === idOf(2) || Id === idOf(3),
      });

      expect(org.sent).toHaveLength(4);
      const found = keep.mock.calls.flatMap(([{ before: records = [] }]) => records);
      expect(new Set(found.map(({ by }) => by))).toEqual(new Set([COLLEAGUE]));
      return [...new Set(found.map(({ id }) => id))];
    };

    expect(await changed(true)).toEqual([idOf(1), idOf(2)]);
    expect(await changed(false)).toEqual([idOf(1)]);
  });

  it('are answered apart where nothing says whose value a record of the org’s own holds', async () => {
    const org = new SharedOrg(2);
    for (const n of [1, 2]) org.edit(idOf(n), { ReportsToId: manager(9) }, RUN);
    const own = ownOf(org);

    const answers = await own.update('Contact', owing(2), sendTo(org), {
      matched: () => true,
      heldThen: ({ Id }) => (Id === idOf(1) ? manager(9) : undefined),
    });

    expect(answers.map(({ success, kept, unsure }) => ({ success, kept, unsure }))).toEqual([
      { success: true, kept: undefined, unsure: undefined },
      { success: true, kept: undefined, unsure: ['ReportsToId'] },
    ]);
    expect(org.sent).toEqual([owing(2)[0]]);
    expect(own.said()).toEqual({});
  });

  it('say of a record the org would not say of that it was not set', async () => {
    const org = new SharedOrg(1);
    org.refuses = new Error('socket hang up');
    const own = ownOf(org);
    expect(await own.update('Contact', owing(1), sendTo(org))).toEqual([
      { id: idOf(1), success: false, errors: [notSaidWhy('socket hang up')] },
    ]);
    expect(org.sent).toEqual([]);
    expect(own.said()).toEqual({});
  });

  it('throw what a call threw, and answer for none past the last one answered', async () => {
    const org = new SharedOrg(400);
    const own = ownOf(org);
    await expect(
      own.update('Contact', owing(1), () => Promise.reject(new Error('ECONNRESET'))),
    ).rejects.toThrow('ECONNRESET');

    // The writer stopped by a cancel during its second call.
    let calls = 0;
    const answers = await own.update('Contact', owing(400), async (rows, held) =>
      ++calls === 1 ? sendTo(org)(rows, held) : [],
    );
    expect(answers).toHaveLength(200);
  });

  it('ask nothing of the org when there is nothing to update', async () => {
    const org = new SharedOrg(0);
    expect(await ownOf(org).update('Contact', [], sendTo(org))).toEqual([]);
    expect(org.asked).toEqual([]);
  });
});

it('says what the org took of a row: all of it, what nobody had set, or nothing', () => {
  const row = { Id: idOf(1), Role: 'Buyer', IsPrimary: true };
  expect(takenOf(row, { success: true })).toBe(row);
  expect(takenOf(row, { success: true, kept: ['Role'] })).toEqual({ Id: idOf(1), IsPrimary: true });
  expect(takenOf(row, { success: true, nothingLeft: true, kept: ['Role', 'IsPrimary'] })).toBe(
    undefined,
  );
  expect(takenOf(row, { success: true, unsure: ['Role'] })).toEqual({
    Id: idOf(1),
    IsPrimary: true,
  });
  expect([takenOf(row, { success: false }), takenOf(row, undefined)]).toEqual([
    undefined,
    undefined,
  ]);
});
