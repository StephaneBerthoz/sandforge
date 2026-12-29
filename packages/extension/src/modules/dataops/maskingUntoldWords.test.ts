import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkpointRefusalWords,
  dataOpsRefusalWords,
  maskingUntoldWords,
  type SyncNoteWords,
} from '@sandforge/shared';
import type { MaskingCheckpointStore } from './MaskingCheckpointStore.js';
import { RunsPutBack, type RunsPutBackDeps } from './restoredRuns.js';
import type { BackupSet } from './slices/backupSet.js';

const JOURNAL = '/home/me/journals/a.jsonl';

/** Why a masking left stopped could not be told, as `maskingWriteAhead.ts` says it of its journal. */
const LEFT = {
  journalUnopened:
    `Its journal, ${JOURNAL}, could not be opened (EACCES: permission denied): close what holds ` +
    'it, or give yourself the right to read it',
  placeNotKept: 'Where it stopped could not be kept (ENOSPC): free room on the disk',
  journalUnread: 'Its journal was not read (EIO: i/o error)',
};

/** The runs of an org one masking of which stopped, its place `left` on the disk or its set not to be saved. */
function runs(left: string | undefined): RunsPutBack {
  const set = {
    setId: 'set-1',
    kind: 'masking',
    state: 'open',
    get objects(): never {
      throw new Error('ENOSPC: no space left on device, write');
    },
  } as unknown as BackupSet;
  return new RunsPutBack({
    orgId: 'org-1',
    checkpoints: {
      templatesOf: () => (left === undefined ? [] : ['tpl-1']),
    } as unknown as MaskingCheckpointStore,
    journals: {
      adopted: (_orgId: string, _templateId: string, say: (why: string) => void) => {
        if (left !== undefined) say(left);
        return undefined;
      },
    } as unknown as RunsPutBackDeps['journals'],
    sets: {
      list: () => (left === undefined ? [set] : []),
      get: () => set,
      save: () => undefined,
    } as unknown as RunsPutBackDeps['sets'],
  });
}

/** What stops an act that puts records back, as it is thrown. */
async function refusalOf(act: Promise<void>): Promise<string> {
  return act.then(
    () => 'nothing was refused',
    (err: unknown) => (err as Error).message,
  );
}

/** What each part of the panel reads it with: DataOps, Checkpoints, and the card of a removal. */
const READERS: ReadonlyArray<
  readonly [who: string, read: (text: string) => readonly SyncNoteWords[] | undefined]
> = [
  ['DataOps', dataOpsRefusalWords],
  ['Checkpoints', checkpointRefusalWords],
  ['a removal', maskingUntoldWords],
];
const KEY = 'common.stoppedMasking.refused.';

describe.each(READERS)(
  'what stops an act before a masking left stopped is told of it, read by %s',
  (_who, read) => {
    it.each(Object.entries(LEFT))('knows a place left on the disk, %s', async (key, left) => {
      const named = await refusalOf(runs(left).before('Contact', [{ id: '003000000000001' }]));
      expect(read(named)?.map((said) => said.key)).toEqual([
        `${KEY}maskingNotTold`,
        `${KEY}${key}`,
        `${KEY}startAgain`,
      ]);
      expect(read(named)?.[0]?.params).toEqual({ apiName: 'Contact' });
      const unnamed = await refusalOf(runs(left).beforeUndelete(['003000000000001']));
      expect(read(unnamed)?.map((said) => said.key)).toEqual([
        `${KEY}maskingNotToldAny`,
        `${KEY}${key}`,
        `${KEY}startAgain`,
      ]);
    });

    it('knows a set of slices whose records to mask again could not be noted', async () => {
      const said = await refusalOf(runs(undefined).before('Contact', [{ id: '003000000000001' }]));
      expect(read(said)).toEqual([
        {
          key: `${KEY}setNotTold`,
          params: { apiName: 'Contact', why: 'ENOSPC: no space left on device, write' },
        },
      ]);
    });
  },
);

describe('why the place of a stopped masking is left on the disk', () => {
  it('is said as the journals write it', () => {
    const written = readFileSync(path.join(__dirname, 'maskingWriteAhead.ts'), 'utf8').replace(
      /['"`]\s*\+\s*['"`]/g,
      '',
    );
    for (const piece of [
      ', could not be opened (',
      '): close what holds it, or give yourself the right to read it',
      'Where it stopped could not be kept (',
      '): free room on the disk',
      'Its journal was not read (',
    ]) {
      expect(written).toContain(piece);
    }
  });
});
