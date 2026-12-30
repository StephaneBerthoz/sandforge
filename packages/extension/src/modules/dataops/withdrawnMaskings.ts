/**
 * The maskings that stopped and that a store keeps no more, each noted as it
 * went: its run, when, and why.
 *
 * A resume refused because its snapshot was deleted takes the run off the
 * store, as none will ever carry it on. Asked to give that run up, SandForge
 * then answered that the store kept no such run, as of an id typed wrong.
 */

import * as z from 'zod';

import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { readEachKept, type EachKept } from '../../core/storage/unreadKept.js';

/** Key prefix, before the org. */
const WITHDRAWN_PREFIX = 'anonymization:withdrawn:';

const WITHDRAWN_CATEGORY = 'anonymizationCheckpoints';

/** The most of an org noted: the last ones. */
const MOST_NOTED = 100;

const withdrawnSchema = z.object({
  id: z.string(),
  at: z.string(),
  /**
   * `snapshotGone`: the snapshot its resume reads was no longer kept;
   * `covered`: a later run masked what it had left; `givenUp`: someone asked.
   */
  why: z.enum(['snapshotGone', 'covered', 'givenUp']),
});

/** A masking a store keeps no more. */
export type WithdrawnMasking = z.infer<typeof withdrawnSchema>;

/** Why it went. */
export type WithdrawnBecause = WithdrawnMasking['why'];

/** What a store notes of them. Never throws: a note that cannot be kept, or read, costs its sentence alone. */
export class WithdrawnMaskings {
  /** @param store - The one the maskings themselves are kept in. */
  constructor(private readonly store: Pick<ConfigStore, 'get' | 'set'>) {}

  /** Note one that goes, in place of what was noted of it before. */
  note(orgId: string, id: string, why: WithdrawnBecause, at = new Date()): void {
    try {
      const { read, unread } = this.notedOn(orgId);
      const others = read.filter((one) => one.id !== id);
      const noted: WithdrawnMasking[] = [...others, { id, at: at.toISOString(), why }];
      this.store.set(
        `${WITHDRAWN_PREFIX}${orgId}`,
        [...unread, ...noted.slice(-MOST_NOTED)],
        WITHDRAWN_CATEGORY,
      );
    } catch {
      // The masking goes all the same.
    }
  }

  /** What was noted of one, by its run. */
  of(orgId: string, id: string): WithdrawnMasking | undefined {
    try {
      return this.notedOn(orgId).read.find((one) => one.id === id);
    } catch {
      return undefined;
    }
  }

  private notedOn(orgId: string): EachKept<WithdrawnMasking> {
    return readEachKept(
      withdrawnSchema,
      this.store.get<unknown>(`${WITHDRAWN_PREFIX}${orgId}`),
      `The note of the maskings of ${orgId} given up`,
    );
  }
}

const SAID: Readonly<Record<WithdrawnBecause, (when: string) => string>> = {
  snapshotGone: (when) =>
    `was withdrawn on ${when}: no resume could carry it on, as the snapshot it reads back is no ` +
    'longer kept',
  covered: (when) =>
    `was given up on ${when} by a run that masked every record it had left, with the same rules`,
  givenUp: (when) => `was given up on ${when}`,
};

/** What a giving up answers of a masking that went before: when, and why. */
export function withdrawnSentence({ id, at, why }: WithdrawnMasking): string {
  return `Masking run ${id} ${SAID[why](at)}. There is nothing to give up.`;
}
