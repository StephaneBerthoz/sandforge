import type { RestoreEndedShort, RestoreShortObject } from '@sandforge/shared';
import { formatNumber } from './formatters';

/** Translates a key in the interface language. */
type Translate = (key: string, options?: Record<string, unknown>) => string;

/** How each reason a backup had only part of an object is said, with what it had it of and without. */
const SHORT_KEYS: Readonly<Record<NonNullable<RestoreShortObject['why']> | 'unsaid', string>> = {
  not_found: 'common.restoreEnded.shortNotFound',
  not_reached: 'common.restoreEnded.shortNotReached',
  cap: 'common.restoreEnded.shortCap',
  failure: 'common.restoreEnded.shortFailure',
  unsaid: 'common.restoreEnded.shortUnsaid',
};

/**
 * What the backup of a restore had only part of, object by object, and why:
 * its other records stay as they are, masked after a masking.
 */
export function restoreShortfallWords(
  shortfall: readonly RestoreShortObject[],
  t: Translate,
): string {
  const objects = shortfall.map(({ objectApiName, held, of, why }) => {
    const key = SHORT_KEYS[why ?? 'unsaid'];
    const counted = of !== undefined || why === 'not_reached' || why === 'not_found';
    return t(counted ? key : `${key}Uncounted`, {
      object: objectApiName,
      held: formatNumber(held),
      ...(of !== undefined ? { of: formatNumber(of) } : {}),
    });
  });
  return t('common.restoreEnded.short', { objects: objects.join('; ') });
}

/**
 * What a restore did, in the words of its notification: what it wrote, what
 * it brought back, what the org refused and why, what its backup had not, and
 * where the rest is said. What only the extension says of it follows, in its
 * own words.
 */
export function restoreEndedWords(ended: RestoreEndedShort, t: Translate): string {
  const { org, written, broughtBack, unchanged, failed, refusal, shortfall, rest } = ended;
  const counted = (count: number) => ({ count, formatted: formatNumber(count) });
  return [
    t(ended.cancelled ? 'common.restoreEnded.cancelled' : 'common.restoreEnded.ended', { org }),
    t('common.restoreEnded.written', counted(written)),
    ...(broughtBack > 0 ? [t('common.restoreEnded.broughtBack', counted(broughtBack))] : []),
    ...(unchanged > 0 ? [t('common.restoreEnded.unchanged', counted(unchanged))] : []),
    ...(failed > 0 ? [t('common.restoreEnded.refused', counted(failed))] : []),
    ...(refusal
      ? [
          t('common.masking.refusal', {
            object: refusal.objectApiName,
            said: refusal.said.trim().replace(/[.。]$/u, ''),
          }),
        ]
      : []),
    ...(shortfall ? [restoreShortfallWords(shortfall, t)] : []),
    ...(ended.maskingCounts ? [t('common.restoreEnded.maskingCounts')] : []),
    ...(ended.listed ? [t('common.restoreEnded.more')] : []),
    ...rest,
  ].join(' ');
}
