import type { RestoreEndedShort } from '@sandforge/shared';
import { formatNumber } from './formatters';

/** Translates a key in the interface language. */
type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * What a restore did, in the words of its notification: what it wrote, what
 * it brought back, what the org refused and why, and where the rest is said.
 * What only the extension says of it follows, in its own words.
 */
export function restoreEndedWords(ended: RestoreEndedShort, t: Translate): string {
  const { org, written, broughtBack, unchanged, failed, refusal, maskingCounts, rest } = ended;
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
    ...(maskingCounts ? [t('common.restoreEnded.maskingCounts')] : []),
    t('common.restoreEnded.more'),
    ...rest,
  ].join(' ');
}
