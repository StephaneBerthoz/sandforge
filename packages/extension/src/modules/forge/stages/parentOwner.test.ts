import { describe, expect, it, vi } from 'vitest';
import type { FieldInfo } from '../ForgeExecutor.js';
import { IdRemapper } from '../IdRemapper.js';
import { isNeverCopied } from '../excludedObjects.js';
import type { SameOwner } from '../ownersInTarget.js';
import { ownerOfAParent, type ParentOwnerRun } from './parentOwner.js';

const OWNER = '005SRC000000001AAA';
const QUEUE = '00GSRC000000001AAA';
const HELD = '005TGT000000001AAA';
const ACCOUNT = '001SRC000000001AAA';
const OWNER_FIELD: FieldInfo = {
  name: 'OwnerId',
  queryable: true,
  createable: true,
  isReference: true,
  referenceTo: ['Group', 'User'],
};

/** A run that answers `same` of each user and queue, and tells what it was asked. */
function runWith(
  config: Partial<ParentOwnerRun['config']>,
  same?: SameOwner,
  held: { lacks?: string[]; inactive?: string[] } = {},
) {
  const learn = vi.fn(async (_ids: Iterable<string>, _options?: { absentById?: boolean }) => {});
  const run: ParentOwnerRun = {
    config: { ownerMappings: {}, owners: 'same', referenceFallback: 'nullify', ...config },
    remapper: new IdRemapper(),
    ...(same ? { sameOwners: { learn, owner: () => same } } : {}),
    neverCopied: isNeverCopied,
    lacking: vi.fn(async () => new Set(held.lacks)),
    inactive: vi.fn(async () => (held.inactive ? new Set(held.inactive) : undefined)),
  };
  const of = (owner: unknown) =>
    ownerOfAParent('Account', { Id: ACCOUNT, OwnerId: owner }, OWNER_FIELD, run);
  return { run, learn, of };
}

describe('ownerOfAParent', () => {
  it('gives the user the owner mapping names, asked of no org', async () => {
    const { of, learn } = runWith({ ownerMappings: { [OWNER]: HELD } }, { why: 'notInTarget' });
    expect(await of(OWNER)).toEqual({ id: HELD, mapped: true, owner: 'kept' });
    expect([...learn.mock.calls[0][0]]).toEqual([]);
  });

  it('gives the same user or queue the target holds, learnt first', async () => {
    const { of, learn } = runWith({}, { id: HELD, byUsername: true });
    expect(await of(OWNER)).toEqual({ id: HELD, mapped: false, owner: 'byUsername' });
    expect([...learn.mock.calls[0][0]]).toEqual([OWNER]);
    await of(QUEUE);
    expect([...learn.mock.calls[1][0]]).toEqual([QUEUE]);
  });

  it.each([
    [OWNER, 'notInTarget'],
    [OWNER, 'inactive'],
    [QUEUE, 'queueMissing'],
  ] as const)(
    'gives none for %s when the target holds none that stands for it: %s',
    async (id, why) => {
      expect(await runWith({}, { why }).of(id)).toEqual({ mapped: false, owner: why });
    },
  );

  it('gives none to a run that gives its records the user it writes as, and to a parent read without one', async () => {
    const { of } = runWith({ owners: 'me' });
    expect(await of(OWNER)).toEqual({ mapped: false, owner: 'toRunningUser' });
    expect(await of(null)).toEqual({ mapped: false });
  });

  it('carries the owner as read under a run that carries ids, unless the target lacks it or holds it inactive', async () => {
    const carries = { referenceFallback: 'keep' } as const;
    const as = { id: HELD, byUsername: true };
    const held = runWith(carries, as);
    expect(await held.of(OWNER)).toEqual({ id: OWNER, mapped: false, owner: 'kept' });
    expect([...held.learn.mock.calls[0][0]]).toEqual([]);

    const lacked = runWith(carries, as, { lacks: [OWNER] });
    expect(await lacked.of(OWNER)).toEqual({ id: HELD, mapped: false, owner: 'byUsername' });
    expect(lacked.learn.mock.calls[0]).toEqual([[OWNER], { absentById: true }]);

    const inactive = runWith(carries, as, { inactive: [OWNER] });
    expect(await inactive.of(OWNER)).toEqual({
      mapped: false,
      owner: 'inactive',
      ownerInactive: OWNER,
    });
  });
});
