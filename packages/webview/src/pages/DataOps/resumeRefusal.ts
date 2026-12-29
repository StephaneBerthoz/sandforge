import { resumeRefusalWords } from '@sandforge/shared';
import { formatNumber, localInstant } from '../../utils/formatters';
import { maskingGapWords, type MaskingGaps } from '../../utils/maskingRefusal';

/** Translates a key in the interface language. */
type Translate = (key: string, options?: Record<string, unknown>) => string;

/** What a sentence holds, its counts and its dates as the language writes them. */
const written = (name: string, value: string | number): string => {
  if (typeof value === 'number') return formatNumber(value);
  // When a run began writing is kept in UTC, and read at the clock of this machine.
  return name === 'startedAt' ? localInstant(value) : value;
};

/**
 * Why no resume carries a masking run on, in the interface language, or
 * `undefined` for a text that is not one of its reasons.
 */
export function resumeReasonWords(said: string, t: Translate): string | undefined {
  return resumeRefusalWords(said)
    ?.map(({ key, params }) =>
      t(
        key,
        Object.fromEntries(
          Object.entries(params).map(([name, value]) => [name, written(name, value)]),
        ),
      ),
    )
    .join(' ');
}

/** The codes a resume that was asked for is refused with before it reads the org. */
const REFUSED_CODES: ReadonlySet<string> = new Set([
  'NOTHING_TO_RESUME',
  'SLICE_KEY_LOST',
  'SNAPSHOT_DAMAGED',
]);

/**
 * A resume refused once it was asked for, in the interface language, or
 * `undefined` for any other error: the host's own words are then kept.
 */
export function resumeRefusedWords(
  code: string | null | undefined,
  message: string | null,
  t: Translate,
): string | undefined {
  if (!code || !REFUSED_CODES.has(code) || message === null) return undefined;
  const reason = resumeReasonWords(message, t);
  return reason === undefined ? undefined : t('dataops.resumeRefused', { reason });
}

/**
 * Why a resume is not offered, or is refused as it is asked for, in the
 * interface language: the reason was shown as the host writes it for the
 * command line, in English. One that nothing recognizes still is.
 *
 * @param said - The reason as the host writes it.
 * @param gaps - Of a resume refused for its fields, what it could not mask.
 */
export function resumeReasonShown(said: string, t: Translate, gaps?: MaskingGaps): string {
  const unmasked = gaps ? maskingGapWords(gaps, t) : '';
  return unmasked !== '' ? unmasked : (resumeReasonWords(said, t) ?? said);
}

/** Why no Resume stands beside Apply, its reason as {@link resumeReasonShown} says it. */
export function resumeNotOfferedWords(said: string, t: Translate, gaps?: MaskingGaps): string {
  return t('dataops.resumeRefused', { reason: resumeReasonShown(said, t, gaps) });
}
