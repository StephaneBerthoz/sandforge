import { describe, expect, it, vi } from 'vitest';
import type { UpdatedRow } from './seedPlatformRoles.js';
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
