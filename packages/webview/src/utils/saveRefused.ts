import type { SaveRefused, SaveRefusedWhy } from '@sandforge/shared';

/** The words of each reason a disk refuses a file for: what happened, and what to do. */
const KEY: Readonly<Record<SaveRefusedWhy, string>> = {
  denied: 'common.saveRefused.denied',
  full: 'common.saveRefused.full',
  missing: 'common.saveRefused.missing',
  inUse: 'common.saveRefused.inUse',
  notOnDisk: 'common.saveRefused.notOnDisk',
  other: 'common.saveRefused.other',
  tooLong: 'common.saveRefused.tooLong',
};

/**
 * Why a file was not written, in the interface language, with what to do
 * about it. The disk said it in English, a code and a path, and every export
 * showed it so. What no disk refused keeps the words it came with.
 */
export function saveRefusedWords(
  refused: Pick<SaveRefused, 'message' | 'path'> & { why?: unknown },
  t: (key: string, vars: Record<string, string>) => string,
): string {
  const { message, why, path } = refused;
  if (typeof why !== 'string' || path === undefined) return message;
  return t(why in KEY ? KEY[why as SaveRefusedWhy] : KEY.other, { path, reason: message });
}
