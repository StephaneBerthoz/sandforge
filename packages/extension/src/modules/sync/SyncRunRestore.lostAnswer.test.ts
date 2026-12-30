import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  changedOn,
  connectionTo,
  DroppingOrg,
  LATER,
  RUN_USER,
  shortWaits,
} from '../../test/droppingOrg.js';
import { removalOrg } from '../forge/ForgeRunRemoval.js';
import { restoreOverwrites } from './SyncRunRestore.js';

/*
 * A removal gives values back over a connection that drops: the update goes
 * again, held to the date it carried, and what someone changed while the
 * connection was down is theirs, told as any change made since the run.
 */

const A = '001000000000001AAA';
const B = '001000000000002AAA';
let close: (() => void) | undefined;

beforeEach(() => vi.stubGlobal('setTimeout', shortWaits()));
afterEach(() => {
  vi.unstubAllGlobals();
  close?.();
});

/** A removal of a run that renamed two accounts, over a connection that drops as `drop` says. */
async function givenBack(drop: 'before' | 'after', meanwhile: DroppingOrg['meanwhile']) {
  const byTheRun = { Name: 'By the run', ...changedOn(-LATER, RUN_USER) };
  const org = new DroppingOrg({ Id: A, ...byTheRun }, { Id: B, ...byTheRun });
  org.drops = [drop];
  org.meanwhile = meanwhile;
  const to = await connectionTo(org);
  ({ close } = to);
  const outcome = await restoreOverwrites({
    org: {
      ...removalOrg(to.conn, 'a removal'),
      serverTime: async () => new Date().toISOString(),
    },
    plan: [{ objectApiName: 'Account', backup: 'sync-before-1', ids: [A, B] }],
    backups: {
      batches: async () =>
        (async function* () {
          yield [A, B].map((Id) => ({ Id, Name: 'From before' }));
        })(),
    },
    changedAfter: new Date().toISOString(),
    includeChanged: false,
    readAgainBut: [RUN_USER],
  });
  return { org, outcome, names: [A, B].map((id) => org.records.get(id)?.['Name']) };
}

it.each(['before', 'after'] as const)(
  'keeps what someone changes while the connection is down, the update dropped %s the org had it',
  async (drop) => {
    const { outcome, names } = await givenBack(drop, (records) =>
      records.set(B, { ...records.get(B), Name: 'By hand', ...changedOn(LATER) }),
    );

    expect(names).toEqual(['From before', 'By hand']);
    expect(outcome.objects).toEqual([
      expect.objectContaining({ planned: 2, restored: 1, keptChanged: 1, refused: 0 }),
    ]);
    expect(outcome.left).toEqual([B]);
  },
);

it.each(['before', 'after'] as const)(
  'keeps what the removal’s own user empties meanwhile, which the org dates as it does the removal’s writes, the update dropped %s the org had it',
  async (drop) => {
    const { org, outcome, names } = await givenBack(drop, (records) =>
      records.set(B, { ...records.get(B), Name: null, ...changedOn(LATER, RUN_USER) }),
    );

    expect(names).toEqual(['From before', null]);
    expect(outcome.objects).toEqual([
      expect.objectContaining({ planned: 2, restored: 1, keptChanged: 1, refused: 0 }),
    ]);
    expect(outcome.left).toEqual([B]);
    expect(org.calls.filter((call) => call === `PATCH ${B}`)).toEqual([]);
  },
);

it('gives a record back its values once, the answer to its update lost', async () => {
  const { org, outcome, names } = await givenBack('after', undefined);

  expect(names).toEqual(['From before', 'From before']);
  expect(outcome.objects[0]).toMatchObject({ restored: 2, keptChanged: 0, refused: 0 });
  expect(org.calls.filter((call) => call.startsWith('PATCH'))).toHaveLength(1);
});
