import { describe, expect, it, vi } from 'vitest';
import { leavesOfLoads, type RemovalAsked, type RemovalPreviewed } from './loadLeaves.js';

const LOADED_AT = '2026-09-24T10:05:00.000Z';

/** A preview object of a removal: nothing left but what is given. */
const previewed = (objectApiName: string, more: Record<string, unknown> = {}) => ({
  objectApiName,
  keptChanged: 0,
  undeletable: 0,
  notVisible: 0,
  unread: 0,
  ...more,
});

/**
 * The previews of a removal, each answered by what is asked: `opened` with
 * nothing, `changed` with what changed since, `swept` with the sweep and
 * `both` with the two.
 */
function previews(answers: {
  opened: RemovalPreviewed;
  changed?: RemovalPreviewed;
  swept?: RemovalPreviewed;
  both?: RemovalPreviewed;
}) {
  return vi.fn(async ({ includeChanged, sweptFirst }: RemovalAsked): Promise<RemovalPreviewed> => {
    const { opened, changed, swept, both } = answers;
    const answer = sweptFirst ? (includeChanged ? both : swept) : includeChanged ? changed : opened;
    if (!answer) throw new Error('not a preview this load needs');
    return answer;
  });
}

const none = { objects: [previewed('Contact'), previewed('Account')] };

/** What the removal of one load leaves, its previews answered by `read`. */
async function leavesOf(
  read: (asked: RemovalAsked) => Promise<RemovalPreviewed>,
  opened: RemovalPreviewed[] = [],
) {
  const [load] =
    (await leavesOfLoads([{ endedAt: LOADED_AT }], (_load, asked) => read(asked), opened)) ?? [];
  return load?.objects;
}

describe('leavesOfLoads', () => {
  it('says what stays once what changed since is included, as the removal that includes it reads it', async () => {
    const read = previews({
      opened: {
        objects: [
          previewed('Contact', { keptChanged: 2 }),
          previewed('Account', { keptDependents: 1, heldBy: ['Contact'] }),
        ],
      },
      // One of the two has a case of the load under it, which the user may not delete.
      changed: {
        objects: [previewed('Contact', { keptDependents: 1, heldBy: ['Case'] }), ...none.objects],
      },
    });

    expect(await leavesOf(read)).toEqual([
      { objectApiName: 'Contact', count: 2, withSweep: 2, withChanged: 1, withBoth: 1 },
      { objectApiName: 'Account', count: 1, withSweep: 1, withChanged: 0, withBoth: 0 },
    ]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('reads nothing more when no tick can take what stays: what the user may not delete, cannot see or could not read', async () => {
    const stays = {
      objects: [
        previewed('Contact', { undeletable: 2 }),
        previewed('Case', { notVisible: 1, unread: 1 }),
        previewed('Account', { keptDependents: 3, heldBy: [], heldUnread: 3 }),
      ],
    };
    const read = previews({ opened: stays });

    expect(await leavesOf(read)).toEqual(
      [
        ['Contact', 2],
        ['Case', 2],
        ['Account', 3],
      ].map(([objectApiName, count]) => ({
        objectApiName,
        count,
        withSweep: count,
        withChanged: count,
        withBoth: count,
      })),
    );
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('says what stays once the sweep took what the automation made, and what that one frees in turn', async () => {
    // The task the automation made holds the contact, which holds its account;
    // and a second task of the automation holds the account itself.
    const held = { keptDependents: 1, heldByAutomation: 1, heldBy: ['Task'] };
    const asked: Array<string[] | undefined> = [];
    const read = vi.fn(async ({ includeChanged, sweptFirst }: RemovalAsked) => {
      if (includeChanged) return none;
      asked.push(sweptFirst && [...sweptFirst]);
      if (!sweptFirst) {
        return {
          objects: [
            previewed('Contact', held),
            previewed('Account', { keptDependents: 1, heldBy: ['Contact', 'Task'] }),
          ],
          madeByAutomation: new Set(['T1']),
        };
      }
      return sweptFirst.has('T2')
        ? none
        : {
            objects: [previewed('Contact'), previewed('Account', held)],
            madeByAutomation: new Set(['T2']),
          };
    });

    expect(await leavesOf(read)).toEqual([
      { objectApiName: 'Contact', count: 1, withSweep: 0, withChanged: 0, withBoth: 0 },
      { objectApiName: 'Account', count: 1, withSweep: 0, withChanged: 0, withBoth: 0 },
    ]);
    expect(asked).toEqual([undefined, ['T1'], ['T1', 'T2']]);
  });

  it('takes the preview already read for what the question opens on', async () => {
    const read = previews({ opened: none, changed: none });
    const opened = { objects: [previewed('Account', { keptChanged: 1 })] };

    expect(await leavesOf(read, [opened])).toEqual([
      { objectApiName: 'Account', count: 1, withSweep: 1, withChanged: 0, withBoth: 0 },
    ]);
    expect(read).toHaveBeenCalledExactlyOnceWith({ includeChanged: true });
  });

  it('tells the loads apart, and says nothing of any once one cannot be read', async () => {
    const loads = [{ endedAt: LOADED_AT }, { endedAt: '2026-09-25T10:05:00.000Z' }];
    const undeletable = { objects: [previewed('Contact', { undeletable: 1 })] };
    const ofEach = await leavesOfLoads(loads, async (load) =>
      load === loads[0] ? none : undeletable,
    );

    expect(ofEach?.map(({ loadedAt, objects }) => [loadedAt, objects.length])).toEqual([
      [LOADED_AT, 0],
      ['2026-09-25T10:05:00.000Z', 1],
    ]);
    expect(
      await leavesOfLoads(loads, async (load) => {
        if (load === loads[1]) throw new Error('REQUEST_LIMIT_EXCEEDED');
        return none;
      }),
    ).toBeUndefined();
  });
});
