import type { ConfigStore } from '../../core/storage/ConfigStore.js';

/**
 * Key prefix of the stored resume points: one entry per source org and what
 * it is read for, `realtime:replay:<source>:<target>`. Before, one per source
 * org, `realtime:replay:<source>`, which is still read as a fallback.
 */
const REPLAY_KEY_PREFIX = 'realtime:replay:';

/** Config store category of the stored resume points. */
const REPLAY_CATEGORY = 'realtime';

/**
 * Prefix, beside a channel's position, of until when the channel is known to
 * have had no change past it. A channel name starts with `/`, never with it.
 */
const SINCE_PREFIX = 'since:';

/**
 * Where each change event channel of a source org was last read to.
 *
 * A session stores the replay id of the last event it finished with — written,
 * refused, held or skipped — so the next session on the same org resumes right
 * after it, and the changes made while nothing was listening are replayed
 * instead of lost. The org keeps them three days.
 *
 * The points are kept per target org, and apart for the channels a session
 * only watches: shared by every session of the source org, a session that
 * only watched an object, or wrote it to another org, moved them on past
 * changes the first target never got.
 */
export class ReplayStore {
  /**
   * @param configStore - Persistence that outlives the editor session.
   * @param sourceOrgId - The registered org the channels belong to.
   */
  constructor(
    private readonly configStore: Pick<ConfigStore, 'get' | 'set' | 'delete' | 'getByCategory'>,
    private readonly sourceOrgId: string,
    /**
     * The target org a channel's changes are written to, or `watch` for one
     * only watched; a function of the channel for a session that writes some
     * of its objects and watches others.
     */
    private readonly readFor?: string | ((channel: string) => string),
  ) {}

  /** The key of the whole source org, as earlier versions kept it. */
  private get orgKey(): string {
    return `${REPLAY_KEY_PREFIX}${this.sourceOrgId}`;
  }

  /** The key `channel`'s points are kept under. */
  private keyOf(channel: string): string {
    const readFor = typeof this.readFor === 'function' ? this.readFor(channel) : this.readFor;
    return readFor === undefined ? this.orgKey : `${this.orgKey}:${readFor}`;
  }

  private read(key: string): Record<string, number> {
    const stored = this.configStore.get<Record<string, unknown>>(key);
    const positions: Record<string, number> = {};
    if (!stored || typeof stored !== 'object') return positions;
    for (const [channel, replayId] of Object.entries(stored)) {
      if (typeof replayId === 'number' && Number.isFinite(replayId)) positions[channel] = replayId;
    }
    return positions;
  }

  /**
   * The replay id `channel` was last read to, or `undefined` when it never was.
   * Never read for this target, the point an earlier version kept for the
   * whole source org.
   */
  get(channel: string): number | undefined {
    const key = this.keyOf(channel);
    const own = this.read(key)[channel];
    if (own !== undefined || key === this.orgKey) return own;
    return this.read(this.orgKey)[channel];
  }

  /**
   * Until when `channel` is known to have had no change but those done with:
   * when it was first listened to, or last ({@link quietUntil}), epoch
   * milliseconds; `undefined` when it never was.
   */
  since(channel: string): number | undefined {
    return this.read(this.keyOf(channel))[`${SINCE_PREFIX}${channel}`];
  }

  /**
   * Note that `channel` was listened to from its next change at `at`: until a
   * change of it comes and its position is stored, the next session replays
   * what the org holds from then. The first time is kept.
   */
  markSince(channel: string, at: number): void {
    if (this.since(channel) !== undefined) return;
    this.write(this.keyOf(channel), { [`${SINCE_PREFIX}${channel}`]: at });
  }

  /**
   * Note that `channel` was listened to up to `at`, each change of it done
   * with: what comes next is looked for from then. Looked for from its first
   * listening, or from a change more than three days old, a quiet channel was
   * said to have lost changes it had been there to receive.
   */
  quietUntil(channel: string, at: number): void {
    if (at <= (this.since(channel) ?? 0)) return;
    this.write(this.keyOf(channel), { [`${SINCE_PREFIX}${channel}`]: at });
  }

  /** Record how far each channel has been read, keeping the other channels as they were. */
  save(positions: ReadonlyMap<string, number>): void {
    const byKey = new Map<string, Record<string, number>>();
    for (const [channel, replayId] of positions) {
      const key = this.keyOf(channel);
      byKey.set(key, { ...byKey.get(key), [channel]: replayId });
    }
    for (const [key, entries] of byKey) this.write(key, entries);
  }

  private write(key: string, entries: Record<string, number>): void {
    this.configStore.set(key, { ...this.read(key), ...entries }, REPLAY_CATEGORY);
  }

  /**
   * Forget every resume point of the org, whatever it was read for, as after
   * a sandbox refresh made it another org.
   */
  forget(): void {
    for (const key of Object.keys(this.configStore.getByCategory(REPLAY_CATEGORY))) {
      if (key === this.orgKey || key.startsWith(`${this.orgKey}:`)) this.configStore.delete(key);
    }
    this.configStore.delete(this.orgKey);
  }
}
