import { describe, expect, it, vi } from 'vitest';
import type { InsertResult } from './SeedOrchestrator.js';
import type { UpdatedRow } from './seedPlatformRoles.js';
import type { SentAgain } from './sendRefusedRowsAgain.js';
import {
  relationsNotLookedUpNote,
  relationsOfADryRun,
  SeedDirectRelations,
} from './seedDirectRelations.js';

const [ACCOUNT, OTHER] = ['001000000000001AAA', '001000000000002AAA'];
const [CONTACT, HELD] = ['003000000000001AAA', '003000000000002AAA'];
const DIRECT = '07k000000000001AAA';

const relation = (over: Record<string, unknown> = {}) => ({
  Id: DIRECT,
  AccountId: ACCOUNT,
  ContactId: CONTACT,
  IsDirect: true,
  Roles: null,
  IsActive: true,
  ...over,
});

const deps = (
  relations: Array<Record<string, unknown>>,
  over: Partial<ConstructorParameters<typeof SeedDirectRelations>[0]> = {},
) => ({
  orgId: 'org',
  readTarget: vi.fn(async () => relations),
  update: vi.fn(async (_org: string, _object: string, records: unknown[]) =>
    records.map((): UpdatedRow => ({ success: true })),
  ),
  stopped: () => false,
  ...over,
});

const generated = (over: Record<string, unknown> = {}) => ({
  AccountId: ACCOUNT,
  ContactId: CONTACT,
  Roles: 'Decision Maker',
  ...over,
});

describe('SeedDirectRelations', () => {
  it('gives the relation of a contact of the run what the seed generated of it, never an empty field', async () => {
    const target = deps([relation({ EndDate: '2026-01-01' })]);
    const relations = new SeedDirectRelations(target);
    const linked = await relations.link(
      [generated({ AccountId: OTHER }), generated({ EndDate: null, IsActive: false })],
      [CONTACT],
    );

    expect(linked).toEqual(new Map([[1, { Id: DIRECT }]]));
    expect(target.update).toHaveBeenCalledExactlyOnceWith('org', 'AccountContactRelation', [
      { Id: DIRECT, Roles: 'Decision Maker', IsActive: false },
    ]);
    expect(relations.result()).toEqual({
      linkedIds: [DIRECT],
      writtenByThePlatform: { records: 1, given: 1 },
      notes: [],
    });
  });

  it('adds up the slices of a run, and tells those of a contact it did not create', async () => {
    const target = deps([relation(), relation({ Id: 'x', ContactId: HELD, IsDirect: false })]);
    const relations = new SeedDirectRelations(target);
    await relations.link([generated()], [CONTACT]);
    await relations.link([generated({ ContactId: HELD })], [CONTACT]);

    expect(relations.result()).toEqual({
      linkedIds: [DIRECT, 'x'],
      writtenByThePlatform: { records: 2, given: 1 },
      notes: ['1 of them left as it is: the org held its contact before the run.'],
    });
  });

  it('names the field the org refused, and gives the others', async () => {
    const update = vi.fn(async (_org: string, _object: string, records: unknown[]) =>
      (records as Array<Record<string, unknown>>).map((record): UpdatedRow =>
        'Roles' in record
          ? {
              success: false,
              error: 'INVALID_FIELD: no [Roles]',
              errorDetails: [{ statusCode: 'INVALID_FIELD', message: 'no', fields: ['Roles'] }],
            }
          : { success: true },
      ),
    );
    const relations = new SeedDirectRelations(deps([relation()], { update }));
    await relations.link([generated({ IsActive: false })], [CONTACT]);

    expect(update).toHaveBeenLastCalledWith('org', 'AccountContactRelation', [
      { Id: DIRECT, IsActive: false },
    ]);
    expect(relations.result()).toMatchObject({
      writtenByThePlatform: { records: 1, given: 1 },
      notes: [
        '1 of them given without Roles, which the org refused ' +
          `(${DIRECT}: INVALID_FIELD: no [Roles]).`,
      ],
    });
  });

  it('links none it could not read, and says why', async () => {
    const readTarget = vi.fn(async () => {
      throw new Error('REQUEST_LIMIT_EXCEEDED: no more');
    });
    const relations = new SeedDirectRelations(deps([], { readTarget }));
    expect(await relations.link([generated()], [CONTACT])).toEqual(new Map());
    expect(relations.result()).toEqual({
      linkedIds: [],
      notes: [relationsNotLookedUpNote('REQUEST_LIMIT_EXCEEDED: no more')],
    });

    const blind = new SeedDirectRelations(deps([], { readTarget: undefined }));
    expect(await blind.link([generated()], [CONTACT])).toEqual(new Map());
    expect(blind.result().notes).toEqual([
      relationsNotLookedUpNote('This run cannot read the target.'),
    ]);
  });

  it('gives nothing once the run is stopped, nor without an update, the relation linked all the same', async () => {
    const stopped = deps([relation()], { stopped: () => true });
    const relations = new SeedDirectRelations(stopped);
    expect((await relations.link([generated()], [CONTACT])).size).toBe(1);
    expect(stopped.update).not.toHaveBeenCalled();
    expect(relations.result().writtenByThePlatform).toEqual({
      records: 1,
      given: 0,
      refusal: 'The run was stopped before they were given them.',
    });

    const without = new SeedDirectRelations(deps([relation()], { update: undefined }));
    await without.link([generated()], [CONTACT]);
    expect(without.result().writtenByThePlatform?.refusal).toBe(
      'This run cannot update the target.',
    );
  });
});

describe('SeedDirectRelations.writeEachOnce', () => {
  type Rows = Array<Record<string, unknown>>;
  /** A write that answers what `answers` says, call by call. */
  const writes = (...answers: InsertResult[]) => {
    const calls: Rows[] = [];
    return {
      calls,
      write: async (rows: Rows): Promise<SentAgain> => {
        calls.push(rows);
        return { result: answers[calls.length - 1], unsent: [] };
      },
    };
  };
  const taken = (...ids: string[]): InsertResult => ({
    successIds: ids,
    errors: [],
    rows: ids.map((id) => ({ id })),
  });
  const twice = [generated(), generated({ AccountId: OTHER }), generated({ Roles: 'Evaluator' })];

  it('answers each record at its place, one for two another joins with that one’s id', async () => {
    const relations = new SeedDirectRelations(deps([]));
    const first = writes(taken('a', 'b'));
    const { result } = await relations.writeEachOnce(twice, first.write);

    expect(first.calls).toEqual([[twice[0], twice[1]]]);
    expect(result).toEqual({
      successIds: ['a', 'b'],
      errors: [],
      rows: [{ id: 'a' }, { id: 'b' }, { id: 'a' }],
    });

    const next = writes();
    const later = await relations.writeEachOnce([generated({ Roles: 'Influencer' })], next.write);
    expect(next.calls).toEqual([]);
    expect(later.result).toEqual({ successIds: [], errors: [], rows: [{ id: 'a' }] });
    expect(relations.result()).toEqual({
      linkedIds: [],
      writtenByThePlatform: { records: 2, given: 0 },
      notes: [expect.stringContaining('2 of them generated for a contact and an account')],
    });
  });

  it('sends a slice of no record, and one whose contact is not known, as they are', async () => {
    const relations = new SeedDirectRelations(deps([]));
    const none = writes(taken());
    await relations.writeEachOnce([], none.write);
    expect(none.calls).toEqual([[]]);

    const unknown = [{ AccountId: ACCOUNT }, { AccountId: ACCOUNT }];
    const sent = writes(taken('a', 'b'));
    await relations.writeEachOnce(unknown, sent.write);
    expect(sent.calls).toEqual([unknown]);
    expect(relations.result().writtenByThePlatform).toBeUndefined();
  });

  it('counts as joined two an insert took without saying which id is whose, and names none', async () => {
    const relations = new SeedDirectRelations(deps([]));
    const { calls, write } = writes({ successIds: ['a', 'b'], errors: [] });
    const { result } = await relations.writeEachOnce(twice, write);

    expect(calls).toHaveLength(1);
    expect(result).toEqual({ successIds: ['a', 'b'], errors: [] });
    expect(relations.result().writtenByThePlatform).toEqual({ records: 1, given: 0 });
  });

  it('sends the second when an insert refused one without saying which', async () => {
    const relations = new SeedDirectRelations(deps([]));
    const { calls, write } = writes(
      { successIds: ['b'], errors: ['Refused.'] },
      { successIds: [], errors: ['Refused again.'] },
    );
    const { result } = await relations.writeEachOnce(twice, write);

    expect(calls).toEqual([[twice[0], twice[1]], [twice[2]]]);
    expect(result).toEqual({ successIds: ['b'], errors: ['Refused.', 'Refused again.'] });
    expect(relations.result().writtenByThePlatform).toBeUndefined();
  });

  it('sends nothing more once the run is stopped, and says it stopped', async () => {
    const relations = new SeedDirectRelations(deps([], { stopped: () => true }));
    const { calls, write } = writes({
      successIds: ['b'],
      errors: ['Refused.'],
      rows: [{ error: 'Refused.' }, { id: 'b' }],
    });
    const { result } = await relations.writeEachOnce(twice, write);

    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({ successIds: ['b'], errors: ['Refused.'], stopped: true });
    expect(result.rows?.[2]).toBeUndefined();
  });
});

describe('relationsOfADryRun', () => {
  it('answers with the relation the platform makes of each planned contact with its account, and the target’s of the others', async () => {
    const target = vi.fn(async () => [relation({ Id: 'held', ContactId: HELD, IsDirect: false })]);
    const dry = relationsOfADryRun(target);
    dry.inserted([{ AccountId: 'dry-0' }, { LastName: 'Alone' }], ['dry-1', 'dry-2']);
    const relations = new SeedDirectRelations(deps([], { readTarget: (soql) => dry.read(soql)! }));

    const linked = await relations.link(
      [
        generated({ AccountId: 'dry-0', ContactId: 'dry-1' }),
        generated({ AccountId: 'dry-9', ContactId: 'dry-1' }),
        generated({ ContactId: 'dry-2' }),
        generated({ ContactId: HELD }),
      ],
      ['dry-1', 'dry-2'],
    );

    expect(linked).toEqual(
      new Map([
        [3, { Id: 'held' }],
        [0, { Id: 'dry-relation-0' }],
      ]),
    );
    expect(target).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(`WHERE ContactId IN ('${HELD}')`),
    );
    expect(relations.result().writtenByThePlatform).toEqual({ records: 2, given: 1 });
    expect(dry.read('SELECT Id FROM Account')).toBeUndefined();
  });
});
