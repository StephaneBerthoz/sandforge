/**
 * The fields a Sync run wrote otherwise than it read them, by its own doing:
 * those it anonymized, the short texts it read for the personal data they
 * hold, and those the target refused, its rows written again without them.
 * Named in the run's file (`SyncCreationRecorder.notAsRead`), so that its
 * verification leaves them out of the fields the target rewrote.
 *
 * Its summary and its history entry alone named them: verified from its
 * file, or once its entry had left the history, a run was told that the
 * target had rewritten every field it had anonymized itself. Field names
 * alone, never a value.
 */

import type { SyncRunKept } from './SyncRunCreations.js';
import type { SyncRunToVerify } from './SyncRunVerifier.js';

/** Of one object, the fields a run wrote otherwise than it read them, and those it left as read for a reason of its own. */
export interface FieldsNotAsRead {
  /** The fields it anonymized. */
  anonymized?: readonly string[];
  /** The short texts it read for the personal data they hold, most of them written as read. */
  shortTexts?: readonly string[];
  /** The fields it wrote rows again without, the target having refused them. */
  without?: readonly string[];
  /**
   * The fields it wrote no row with, filled from encrypted ones the source's
   * user read masked. No verification compares them, nor says them refused:
   * the next upsert on one is told that the copies hold nothing in it
   * (`earlierKeys`).
   */
  readMasked?: readonly string[];
  /**
   * The fields it left as the source holds them though they are personal, or
   * hold personal data, since a write finds records by them (`keysAsRead`):
   * what its verification says, a comparison finding them the same.
   */
  asRead?: readonly string[];
}

/** What a verification of a run is told of those fields, from the run's file. */
export interface ToldByTheRunFile extends Pick<
  SyncRunToVerify,
  'writtenWithout' | 'anonymized' | 'anonymizationUnknown'
> {
  /** Per object, the short texts among `anonymized`, said apart from the fields. */
  shortTexts?: Record<string, string[]>;
  /** Per object, the fields it left as read that are personal or hold personal data. */
  leftAsRead?: Record<string, string[]>;
}

/**
 * What the run's file says of the fields the run wrote otherwise than it read
 * them, as its verification takes it. A file kept before files named them
 * says nothing of them: whether the run anonymized any is then not known,
 * but of a run whose configuration says it anonymizes nothing.
 *
 * @param anonymizes - The configuration's own choice, when it is known and makes one.
 */
export function toldByTheRunFile(
  run: Pick<SyncRunKept, 'notAsRead'>,
  anonymizes?: boolean,
): ToldByTheRunFile {
  if (!run.notAsRead) return anonymizes === false ? {} : { anonymizationUnknown: true };
  const writtenWithout: Record<string, Record<string, 'some'>> = {};
  const anonymized: Record<string, string[]> = {};
  const shortTexts: Record<string, string[]> = {};
  const leftAsRead: Record<string, string[]> = {};
  for (const [object, fields] of Object.entries(run.notAsRead)) {
    const texts = (fields.shortTexts ?? []).filter((name) => !fields.anonymized?.includes(name));
    const own = [...(fields.anonymized ?? []), ...texts];
    if (own.length > 0) anonymized[object] = own;
    if (texts.length > 0) shortTexts[object] = texts;
    if (fields.asRead && fields.asRead.length > 0) leftAsRead[object] = [...fields.asRead];
    // Its file names the fields, never on how many rows.
    if (fields.without && fields.without.length > 0) {
      writtenWithout[object] = Object.fromEntries(fields.without.map((name) => [name, 'some']));
    }
  }
  return {
    ...(Object.keys(writtenWithout).length > 0 ? { writtenWithout } : {}),
    ...(Object.keys(anonymized).length > 0 ? { anonymized } : {}),
    ...(Object.keys(shortTexts).length > 0 ? { shortTexts } : {}),
    ...(Object.keys(leftAsRead).length > 0 ? { leftAsRead } : {}),
  };
}
