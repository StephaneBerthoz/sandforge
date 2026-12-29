import { describe, expect, it, vi } from 'vitest';

import type { MaskingUnanswered } from '@sandforge/shared';

import type {
  KeptMasking,
  MaskingsWaiting,
  ToGiveUp,
} from '../../modules/dataops/maskingsWaiting.js';
import type { MaskingStopped } from '../../modules/dataops/maskingWriteAhead.js';
import type { BackupSet } from '../../modules/dataops/slices/backupSet.js';
import { ANOTHER_PID } from '../../test/otherProcesses.js';
import { giveUpMasking } from './giveUpMasking.js';

const KEPT: KeptMasking = {
  id: 'run-1',
  named: true,
  orgId: 'org-1',
  templateId: 'tpl-2',
  objects: ['Contact'],
};

/** Give up what `found` finds, the journals answering `stopped`. */
async function givesUp(
  found: ToGiveUp,
  stopped: MaskingStopped = {},
  unanswered?: MaskingUnanswered,
) {
  let kept = true;
  const giveUp = vi.fn(() => {
    kept = false;
    return stopped;
  });
  const replies = { refused: vi.fn(), ended: vi.fn() };
  const host = {
    orgName: 'UAT',
    onCommandLine: false,
    restore: (id: string) => `Restore ${id} puts its values back`,
    isKept: () => true,
    log: vi.fn(),
    giveUpSet: vi.fn(async () => undefined),
  };
  const waiting = {
    toGiveUp: () => found,
    giveUp,
    // Nothing kept of it says which call it stopped during once it is gone.
    unansweredOf: () => (kept ? unanswered : undefined),
    said: ({ id, templateId, objects }: KeptMasking) => ({ id, templateId, objects }),
  } as unknown as MaskingsWaiting;
  await giveUpMasking(waiting, { orgId: 'org-1', templateId: 'tpl-1' }, replies, host);
  return { giveUp, replies, host };
}

describe('giving up a masking that stopped', () => {
  it('ends the one found, under its own template, and says what stays masked', async () => {
    const at = '2026-12-01T10:00:00.000Z';
    const { giveUp, replies } = await givesUp({ given: KEPT }, { stopped: { runId: 'run-1', at } });

    expect(giveUp).toHaveBeenCalledExactlyOnceWith(KEPT);
    expect(replies.ended).toHaveBeenCalledWith(
      expect.objectContaining({
        templateId: 'tpl-2',
        abandoned: true,
        message: expect.stringContaining(
          `Masking run run-1 on UAT, stopped at ${at}, is given up`,
        ) as string,
      }),
    );
    expect(replies.refused).not.toHaveBeenCalled();
  });

  it('hands one in slices to its set', async () => {
    const set = { setId: 'set-1' } as BackupSet;
    const { giveUp, replies, host } = await givesUp({ given: { ...KEPT, set } });
    expect(host.giveUpSet).toHaveBeenCalledExactlyOnceWith(set, undefined);
    expect(giveUp).not.toHaveBeenCalled();
    expect(replies.ended).not.toHaveBeenCalled();
  });

  it('says which records the org may mask all the same, read before what is kept of it goes, and hands them with a set', async () => {
    const until = '2026-12-01T10:10:00Z';
    const unanswered = { records: 200, until, inBackup: true as const };
    const { replies } = await givesUp({ given: KEPT }, { stopped: { runId: 'run-1' } }, unanswered);
    expect(replies.ended).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        unanswered,
        message: expect.stringMatching(
          /until a run masks them\. But the call it stopped during got no answer: until 2026-12-01T10:10:00Z, the org may still mask the 200 record\(s\)/,
        ) as string,
      }),
    );

    const set = { setId: 'set-1' } as BackupSet;
    const { host } = await givesUp({ given: { ...KEPT, set } }, {}, unanswered);
    expect(host.giveUpSet).toHaveBeenCalledExactlyOnceWith(set, unanswered);
  });

  it('refuses one in slices another process writes, and leaves its set as it is', async () => {
    const set = { setId: 'set-1' } as BackupSet;
    const writes = { runId: 'run-2', startedAt: '2026-12-01T10:00:00.000Z', pid: ANOTHER_PID };
    const on = { ...KEPT, set, goesOn: 'run-2', elsewhere: writes };

    const { giveUp, replies, host } = await givesUp({ given: on });

    expect(replies.refused).toHaveBeenCalledExactlyOnceWith(
      new Error(
        'Masking run run-2 is still going on: stop it first, or wait for its end. Nothing was ' +
          'given up.',
      ),
      { code: 'BACKUP_BUSY' },
    );
    expect(host.giveUpSet).not.toHaveBeenCalled();
    expect(giveUp).not.toHaveBeenCalled();
    expect(replies.ended).not.toHaveBeenCalled();
  });

  it('refuses one that goes on, none found, and several with none named, each under its code', async () => {
    const codeOf = async (found: ToGiveUp, stopped?: MaskingStopped): Promise<unknown> => {
      const { replies, giveUp } = await givesUp(found, stopped);
      expect(replies.ended).not.toHaveBeenCalled();
      expect(giveUp).toHaveBeenCalledTimes('given' in found ? 1 : 0);
      const [error, { code }] = replies.refused.mock.calls[0] as [Error, { code: string }];
      return [code, error.message];
    };
    expect(await codeOf({ given: KEPT }, { goesOn: 'run-1' })).toEqual([
      'BACKUP_BUSY',
      expect.stringContaining('Masking run run-1 is still going on'),
    ]);
    expect(await codeOf({ none: true, others: [] })).toEqual([
      'NOTHING_TO_ABANDON',
      'No masking run of this template is open or stopped on UAT: there is nothing to give up.',
    ]);
    expect(await codeOf({ several: [KEPT, { ...KEPT, id: 'run-2' }] })).toEqual([
      'SEVERAL_MASKINGS_STOPPED',
      expect.stringContaining('2 maskings of this template stopped before their end on UAT'),
    ]);
  });
});
