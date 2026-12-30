/**
 * The records someone changed while a call of a masking waited to go again
 * (`core/engine/changedAsItWrote.ts`), kept with the values the masking kept
 * first, and left as they are by the restore that puts those back.
 *
 * A restore writes over every change made since: that is what it is asked
 * for. These are not changes made since. The masking said, naming the record,
 * that it left what someone had just written there; the restore then wrote the
 * values from before the masking over it, and called itself complete. It
 * leaves them now, counts and names them, and puts them back when it is asked
 * to include them.
 *
 * They are kept as they are told, in the snapshot's metadata, or in the
 * manifest of a set of slices: a masking killed right after says them too, and
 * the resume that carries it on adds its own. One a later call of the masking
 * masks after all, from what it reads of the record then, holds nothing of
 * theirs in the fields a restore writes: it goes back with the rest. So does one
 * a restore that included them has put back, the next time.
 */
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { listensForChanges } from '../../core/engine/changedAsItWrote.js';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { idKey } from '../forge/sample/sampleRank.js';
import { firstNamed } from './heldBySnapshot.js';
import type { BackupSet, BackupSetStore } from './slices/backupSet.js';

/** The records a restore's message names; its answer names more of them. */
const MOST_IN_A_MESSAGE = 10;

/** What keeps the ids: a snapshot's metadata, or a set's manifest. */
interface KeepsThem {
  changedAsItWrote?: string[];
}

/** A masking that keeps the values first, and where. */
export interface MaskingKept {
  /** Of a masking in slices, its set, once there is one. */
  set(): BackupSet | undefined;
  /** Of any other, its snapshot, or that of the run it carries on. */
  snapshotId(): string | undefined;
  sets: Pick<BackupSetStore, 'save'>;
  store: Pick<ConfigStore, 'get' | 'set'>;
  log(line: string): void;
}

/** The ids `kept` keeps, each once, those of `ids` after them. */
function withThem(kept: KeepsThem | undefined, ids: readonly string[]): string[] {
  const all = new Map((kept?.changedAsItWrote ?? []).map((id) => [idKey(id), id]));
  for (const id of ids) if (!all.has(idKey(id))) all.set(idKey(id), id);
  return [...all.values()];
}

/** Where `masking` keeps them: what it keeps already, and how to keep others in its place. */
function keptBy(masking: Pick<MaskingKept, 'set' | 'snapshotId' | 'sets' | 'store'>): {
  held(): KeepsThem | undefined;
  keep(ids: string[]): void;
} {
  const metaKey = (): string | undefined => {
    const snapshotId = masking.snapshotId();
    return snapshotId === undefined ? undefined : `backup:${snapshotId}`;
  };
  return {
    held: () => {
      const key = metaKey();
      return masking.set() ?? (key === undefined ? undefined : masking.store.get<KeepsThem>(key));
    },
    keep: (ids) => {
      const set = masking.set();
      const key = metaKey();
      if (set) {
        set.changedAsItWrote = ids;
        masking.sets.save(set);
      } else if (key !== undefined) {
        const meta = masking.store.get<KeepsThem>(key);
        masking.store.set(key, { ...meta, changedAsItWrote: ids }, 'backups');
      }
    },
  };
}

/**
 * Take `ids` off those kept, which hold nothing of theirs any more; `say` is
 * told how many could not be taken off, and why.
 */
function takeOff(
  { held, keep }: ReturnType<typeof keptBy>,
  ids: readonly string[],
  say: (count: number, why: string) => void,
): void {
  const theirs = held()?.changedAsItWrote ?? [];
  if (theirs.length === 0) return;
  const now = new Set(ids.map(idKey));
  const left = theirs.filter((id) => !now.has(idKey(id)));
  if (left.length === theirs.length) return;
  try {
    keep(left);
  } catch (err: unknown) {
    say(theirs.length - left.length, extractErrorMessage(err));
  }
}

/** What a masking keeps of them as it goes. */
export interface ChangesKept {
  /**
   * To be called before each call that masks records: gives what to say of
   * those the org took. Those it kept are no longer left out, but for the ones
   * someone changed during that very call, in a field it does not carry.
   */
  aboutToMask(): (ids: readonly string[]) => void;
  /** Hear no more: the masking ended. */
  stop(): void;
}

/**
 * Keep, from now on, what someone changes while a call of `masking` waits,
 * with the values it kept first. A masking that keeps none has nothing to put
 * back, and keeps nothing here.
 */
export function keepsChangesWith(masking: MaskingKept): ChangesKept {
  const kept = keptBy(masking);
  /** When each was told, in their order. */
  const toldAt = new Map<string, number>();
  let told = 0;
  const stop = listensForChanges((objectApiName, ids) => {
    told += 1;
    for (const id of ids) toldAt.set(idKey(id), told);
    try {
      const now = kept.held();
      if (now) kept.keep(withThem(now, ids));
    } catch (err: unknown) {
      const set = masking.set();
      masking.log(
        `[WARN] dataops:anonymize: that someone changed ${ids.length} ${objectApiName} record(s) ` +
          `as the masking wrote (${ids.slice(0, MOST_IN_A_MESSAGE).join(', ')}) could not be kept ` +
          `with ${set ? `set ${set.setId}` : `snapshot ${masking.snapshotId()}`}, whose restore ` +
          `would write over the change: ${extractErrorMessage(err)}`,
      );
    }
  });
  return {
    stop,
    aboutToMask: () => {
      const before = told;
      return (ids) =>
        takeOff(
          kept,
          ids.filter((id) => (toldAt.get(idKey(id)) ?? 0) <= before),
          (count, why) =>
            masking.log(
              `[WARN] dataops:anonymize: a restore still leaves ${count} record(s) the masking ` +
                `has masked since someone changed them, unless it includes them: ${why}`,
            ),
        );
    },
  };
}

/**
 * What a restore of `masking` says of the rows it went through: those of them
 * someone changed, which it was asked to include, hold what the backup does
 * now, but for the ones in `butFor`. The next restore has nothing of theirs to
 * leave.
 */
export function putBackFrom(
  masking: MaskingKept,
): (rows: ReadonlyArray<{ Id?: unknown }>, butFor?: readonly unknown[]) => void {
  const kept = keptBy(masking);
  return (rows, butFor = []) => {
    const left = new Set(butFor.map((id) => idKey(String(id))));
    const back = rows.map(({ Id }) => String(Id)).filter((id) => !left.has(idKey(id)));
    takeOff(kept, back, (count, why) =>
      masking.log(
        `[WARN] dataops:rollback: ${count} record(s) someone changed while the masking was ` +
          'writing were put back, and the next restore still leaves them unless it includes ' +
          `them: ${why}`,
      ),
    );
  };
}

/** How many records `kept` says someone changed as the masking wrote: nothing when none was. */
export function changedAsMaskedListed(kept: KeepsThem): { changedAsItWrote?: number } {
  const records = withThem(kept, []).length;
  return records > 0 ? { changedAsItWrote: records } : {};
}

/** Those a restore leaves as they are. */
export class LeftAsChanged {
  /** The ones it met in what it puts back, in their order. */
  private readonly left: string[] = [];

  private constructor(private readonly theirs: ReadonlySet<string>) {}

  /** Those `kept` says, unless the restore was asked to include them, or there is none. */
  static of(kept: KeepsThem, includeChanged: boolean): LeftAsChanged | undefined {
    const ids = includeChanged ? [] : withThem(kept, []);
    return ids.length > 0 ? new LeftAsChanged(new Set(ids.map(idKey))) : undefined;
  }

  /** The records among `ids` it leaves, by the first 15 characters of their ids. */
  readonly among = async (ids: readonly string[]): Promise<ReadonlySet<string>> => {
    const left = ids.filter((id) => this.theirs.has(idKey(id)));
    this.left.push(...left);
    return new Set(left.map(idKey));
  };

  /** What the restore's answer says of them, beside their count. */
  get answer(): { whileMasking: true; recordIds: string[] } {
    return { whileMasking: true, recordIds: firstNamed(this.left) };
  }

  /** What its message says of them, after what it put back. */
  sentence(onCommandLine: boolean): string {
    const { length } = this.left;
    if (length === 0) return '';
    const named = this.left.slice(0, MOST_IN_A_MESSAGE);
    const others = length > named.length ? ` and ${length - named.length} more` : '';
    return (
      `; ${length} that someone changed while the masking was writing ` +
      `${length === 1 ? 'was left as it is' : 'were left as they are'} ` +
      `(${named.join(', ')}${others}) unless the restore includes the records changed since` +
      (onCommandLine ? ' (--include-changed)' : '')
    );
  }
}
