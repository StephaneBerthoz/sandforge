/**
 * What an act that puts records back would do to the maskings left stopped on
 * the org, read before it writes anything.
 *
 * The removal of a Sync run and the undo of an emptying said it once they had
 * written, and without a count: where a masking had stopped was forgotten by
 * then, and contacts were back in clear with their account. A preview tells
 * the maskings of the same records, through the code the act tells them
 * through (`restoredRuns.ts`), over what the store holds copied in memory:
 * what it answers is what the act would do, and nothing is kept.
 */

import type { AnonymizationTemplateRule, MaskingsAhead } from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { onOneLine } from '../../core/common/onOneLine.js';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { idKey } from '../forge/sample/sampleRank.js';
import { ComesAlong, type BinReads } from './comesAlong.js';
import { behindOf, MaskingCheckpointStore } from './MaskingCheckpointStore.js';
import type { MaskingsTold } from './maskingsTold.js';
import type { MaskingJournals } from './maskingWriteAhead.js';
import {
  MaskingUntold,
  RunsPutBack,
  type InClear,
  type RowPutBack,
  type RunsPutBackDeps,
} from './restoredRuns.js';
import { BackupSetStore } from './slices/backupSet.js';
import type { RefusedRowsFiles } from './slices/refusedRows.js';

/** What a host keeps the maskings left stopped on an org in. */
export interface MaskingsKept {
  orgId: string;
  config: ConfigStore;
  journals: Pick<MaskingJournals, 'adopted' | 'readAhead'>;
  /** The rules of a template, for a run whose checkpoint keeps none. */
  templateRules: (templateId: string) => readonly AnonymizationTemplateRule[] | undefined;
  /** The sets of slices a store holds of the org; every one under its name by default. */
  setsIn?: (config: ConfigStore) => RunsPutBackDeps['sets'];
  files?: RefusedRowsFiles;
}

/** The checkpoints a preview tells: what a masking would forget is counted, and kept. */
class CheckpointsAhead extends MaskingCheckpointStore {
  constructor(
    private readonly held: ConfigStore,
    private readonly inClear: InClear,
  ) {
    super(held);
  }

  /** Whether the act would have a run forget its place, the records it had gone past counted. */
  override forgetPutBack(...told: Parameters<MaskingCheckpointStore['forgetPutBack']>): boolean {
    const [orgId, , objectApiName, ids] = told;
    const after = new MaskingCheckpointStore(this.held.heldInMemory());
    if (!after.forgetPutBack(...told)) return false;
    const kept = after.progressOn(orgId).map((progress) => JSON.stringify(progress));
    const gonePast = this.progressOn(orgId)
      .filter((progress) => {
        const at = kept.indexOf(JSON.stringify(progress));
        if (at >= 0) kept.splice(at, 1);
        return at < 0;
      })
      .filter((progress) => progress.objectApiName.toLowerCase() === objectApiName.toLowerCase())
      .map(behindOf);
    this.inClear(
      objectApiName,
      ids.filter((id) => gonePast.some((isBehind) => isBehind(id))),
    );
    return true;
  }
}

/** The files of the backups, read as they are and never written. */
function readAlone(files: RefusedRowsFiles): RefusedRowsFiles {
  return {
    batches: (...asked) => files.batches(...asked),
    append: async () => undefined,
    delete: async () => 'left',
  };
}

/** The maskings left stopped on an org, for what puts records of it back to tell, and for its preview. */
export function runsPutBackOf(kept: MaskingsKept): RunsPutBack {
  const { orgId, templateRules, files } = kept;
  const setsIn = kept.setsIn ?? ((config: ConfigStore) => new BackupSetStore(config));
  const over = (
    config: ConfigStore,
    checkpoints: MaskingCheckpointStore,
    journals: Pick<MaskingJournals, 'adopted'>,
  ): RunsPutBackDeps => ({
    orgId,
    checkpoints,
    journals,
    rulesOf: (id) => checkpoints.keptRules(orgId, id) ?? templateRules(id),
    sets: setsIn(config),
    ...(files ? { files } : {}),
  });
  return new RunsPutBack({
    ...over(kept.config, new MaskingCheckpointStore(kept.config), kept.journals),
    rehearsal: (inClear) => {
      const held = kept.config.heldInMemory();
      const checkpoints = new CheckpointsAhead(held, inClear);
      return {
        ...over(held, checkpoints, kept.journals.readAhead(checkpoints)),
        inClear,
        ...(files ? { files: readAlone(files) } : {}),
      };
    },
  });
}

/** What an act is about to put back, as its preview tells it. */
export interface PutBackAhead {
  /** What the org's recycle bin is read through, for what comes back with the records brought back. */
  org: BinReads;
  /** When the act being taken back began: what it puts back was held, or deleted, after. */
  heldAt: string;
  /** How far the org's clock was ahead of this machine's then, in milliseconds, the drift allowed for. */
  aheadMs: () => Promise<number>;
  /** The records it brings back from the recycle bin, a list at a time. */
  bringsBack: () => Iterable<readonly string[]> | AsyncIterable<readonly string[]>;
  /**
   * The records it gives their values back, a list at a time, of the objects
   * `through` says a masking may have gone through alone.
   */
  givesBack?: (
    through: (objectApiName: string) => boolean,
  ) => AsyncIterable<{ objectApiName: string; rows: readonly RowPutBack[] }>;
}

/** Per object, the records counted once each, by their first fifteen characters. */
class CountedOnce {
  private readonly objects = new Map<
    string,
    { objectApiName: string; ids: Set<string>; along: Set<string> }
  >();
  /** Set while what is told comes back with others. */
  alongside = false;

  add(objectApiName: string, ids: readonly string[]): void {
    const key = objectApiName.toLowerCase();
    const of = this.objects.get(key) ?? { objectApiName, ids: new Set(), along: new Set() };
    this.objects.set(key, of);
    for (const id of ids) {
      of.ids.add(idKey(id));
      if (this.alongside) of.along.add(idKey(id));
    }
  }

  counts(): MaskingsAhead['inClear'] {
    return [...this.objects.values()]
      .filter(({ ids }) => ids.size > 0)
      .map(({ objectApiName, ids, along }) => ({
        objectApiName,
        records: ids.size,
        ...(along.size > 0 ? { along: along.size } : {}),
      }));
  }
}

/**
 * What an act would do to the maskings left stopped on the org; undefined when
 * nothing. The org is asked nothing when none has gone through an object, and
 * what could not be read is said, never thrown: a preview goes on without it.
 */
export async function maskingsAhead(
  maskings: Pick<MaskingsTold, 'rehearsed'> | undefined,
  act: PutBackAhead,
): Promise<MaskingsAhead | undefined> {
  if (!maskings) return undefined;
  const { heldAt } = act;
  const counted = new CountedOnce();
  const runs = maskings.rehearsed((objectApiName, ids) => counted.add(objectApiName, ids));
  let bin: ComesAlong | undefined;
  let stopped: Pick<MaskingsAhead, 'stops' | 'failed'> = {};
  try {
    const objects = [...new Set(runs.flatMap((run) => run.goneThrough(heldAt)))];
    // The act stops at a journal it cannot read: what its run went through is not known.
    const unread = runs.some((run) => run.counts().unread);
    if (objects.length === 0 && !unread) return undefined;
    const tell = async (
      objectApiName: string,
      rows: readonly RowPutBack[],
      undeleted: boolean,
    ): Promise<void> => {
      for (const run of runs) await run.before(objectApiName, rows, undeleted, heldAt);
    };
    const along = new ComesAlong(
      act.org,
      objects,
      async () => new Date(Date.parse(heldAt) + (await act.aheadMs())),
    );
    bin = along;
    for await (const ids of act.bringsBack()) {
      counted.alongside = true;
      for (const { objectApiName, ids: with_ } of await along.along(ids)) {
        await tell(
          objectApiName,
          with_.map((id) => ({ id })),
          true,
        );
      }
      counted.alongside = false;
      for (const run of runs) await run.beforeUndelete(ids, undefined, heldAt);
    }
    const named = new Set(objects.map((name) => name.toLowerCase()));
    const through = (name: string): boolean => unread || named.has(name.toLowerCase());
    for await (const { objectApiName, rows } of act.givesBack?.(through) ?? []) {
      await tell(objectApiName, rows, false);
    }
  } catch (err: unknown) {
    stopped =
      err instanceof MaskingUntold
        ? { stops: err.left }
        : { failed: onOneLine(extractErrorMessage(err)) };
  }
  return reportOf(runs, counted, bin, stopped);
}

/** What was counted, less what is empty; undefined when all of it is. */
function reportOf(
  runs: readonly RunsPutBack[],
  counted: CountedOnce,
  bin: ComesAlong | undefined,
  stopped: Pick<MaskingsAhead, 'stops' | 'failed'>,
): MaskingsAhead | undefined {
  const counts = runs.map((run) => run.counts());
  const slices = new Map<string, NonNullable<MaskingsAhead['slices']>[number]>();
  for (const { maskAgain, readAgain } of counts) {
    for (const [setId, records] of maskAgain) {
      slices.set(setId, { ...slices.get(setId), setId, maskAgain: records });
    }
    for (const [setId, records] of readAgain) {
      slices.set(setId, { ...slices.get(setId), setId, readAgain: records });
    }
  }
  const neverRead = counts.flatMap((count) => count.neverRead);
  const unread = [...(bin?.unread ?? [])].map(([objectApiName, reason]) => ({
    objectApiName,
    reason,
  }));
  const forgotten = counts.some((count) => count.forgotten);
  const inClear = counted.counts();
  const nothing =
    inClear.length + slices.size + neverRead.length + unread.length === 0 &&
    !forgotten &&
    stopped.stops === undefined &&
    stopped.failed === undefined;
  if (nothing) return undefined;
  return {
    inClear,
    ...(forgotten ? { forgotten } : {}),
    ...(slices.size > 0 ? { slices: [...slices.values()] } : {}),
    ...(neverRead.length > 0 ? { neverRead } : {}),
    ...(unread.length > 0 ? { unread } : {}),
    ...stopped,
  };
}

/** `count` records, as a line says them. */
function recordsWords(count: number): string {
  return `${count} record${count === 1 ? '' : 's'}`;
}

/**
 * What a preview, or an act before its first write, says of what it would do
 * to the maskings left stopped, on the command line: a line each.
 *
 * @param target - The org, as the command names it.
 */
export function maskingsAheadLines(ahead: MaskingsAhead | undefined, target: string): string[] {
  if (!ahead) return [];
  const { inClear, slices = [], neverRead = [], unread = [], stops, failed } = ahead;
  return [
    ...inClear.map(
      ({ objectApiName, records, along }) =>
        `  ${objectApiName}: up to ${recordsWords(records)} back in clear, which a masking left ` +
        `stopped on ${target} had gone past` +
        (along === undefined ? '' : `, ${along} of them with the record they hang from`),
    ),
    ...(ahead.forgotten
      ? ['  where that masking stopped is forgotten then: run it again, and it masks every record']
      : []),
    ...slices.flatMap(({ setId, maskAgain, readAgain }) => [
      ...(maskAgain === undefined
        ? []
        : [
            `  the masking in slices ${setId} takes ${maskAgain} of them again: sandforge dataops ` +
              'anonymize, run again as it was with --resume, masks them, and with --abandon ' +
              'leaves them in clear',
          ]),
      ...(readAgain === undefined
        ? []
        : [
            `  the masking in slices ${setId}, held to a filter, reads ${readAgain} of them again: ` +
              'its resume masks those the filter still chooses, and leaves the others in clear',
          ]),
    ]),
    ...neverRead.map(
      ({ setId, objectApiName, records }) =>
        `  ${objectApiName}: up to ${recordsWords(records)} back that the masking in slices ` +
        `${setId}, held to a filter, never read: its resume leaves them as they are, and once it ` +
        'is done, a new run with the same filter masks those the filter keeps',
    ),
    ...unread.map(
      ({ objectApiName, reason }) =>
        `  ${objectApiName}: which records come back with the others could not be read ` +
        `(${reason}): more may come back in clear than said here`,
    ),
    ...(stops === undefined
      ? []
      : [
          `  it would stop before it puts these records back: a masking left stopped on ${target} ` +
            `could not be told of them. ${stops}. Then start this again`,
        ]),
    ...(failed === undefined
      ? []
      : [
          `  what it does to a masking left stopped on ${target} was not read whole (${failed}): ` +
            'more records may come back in clear than said here; run this preview again',
        ]),
  ];
}
