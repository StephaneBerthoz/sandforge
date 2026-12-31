import type { RestoreEndedShort, RestoreShortObject, ValueLeftOut } from '@sandforge/shared';
import { semicolon } from '../i18n/typography';
import { formatNumber } from './formatters';

/** Translates a key in the interface language. */
type Translate = (key: string, options?: Record<string, unknown>) => string;

/** `1, 2, 3`, as the page writes numbers. */
const numbersOf = (indexes: readonly number[]): string =>
  indexes.map((index) => formatNumber(index)).join(', ');

type Short = NonNullable<RestoreShortObject['why']> | 'unsaid';

/** How each reason a backup had only part of an object is said, of how many records it had. */
const SHORT_KEYS: Readonly<Record<Short, string>> = {
  not_found: 'common.restoreEnded.shortNotFound',
  not_reached: 'common.restoreEnded.shortNotReached',
  cap: 'common.restoreEnded.shortCap',
  failure: 'common.restoreEnded.shortFailure',
  unsaid: 'common.restoreEnded.shortUnsaid',
};
/** The same where nothing counted how many there were. */
const UNCOUNTED_KEYS: Readonly<Record<Short, string>> = {
  ...SHORT_KEYS,
  cap: 'common.restoreEnded.shortCapUncounted',
  failure: 'common.restoreEnded.shortFailureUncounted',
  unsaid: 'common.restoreEnded.shortUnsaidUncounted',
};

/** Why the restore did not write a value, of a field it sends for no record. */
const LEFT_OUT_KEYS: Readonly<Record<ValueLeftOut, string>> = {
  notWritable: 'common.restoreEnded.notWritable',
  notInOrg: 'common.restoreEnded.notInOrg',
  notCompared: 'common.restoreEnded.notRead',
  standardPrice: 'common.restoreEnded.standardPrice',
};

type ValuesKept = NonNullable<RestoreEndedShort['valuesRefused']>;

/** On how many records a field keeps what the org holds, of which fields, and why. */
function valuesKeptWords({ total, fields }: ValuesKept, t: Translate): string {
  const each = fields.map(({ objectApiName, field, count, reason, leftOut }) => {
    const why = leftOut ? t(LEFT_OUT_KEYS[leftOut]) : reason;
    return `${objectApiName}.${field}, ${formatNumber(count)}${why && ` (${why})`}`;
  });
  // The org was not asked to take those the restore leaves out: it refused none of them.
  const said = fields.some(({ leftOut }) => leftOut) ? 'valuesKept' : 'valuesRefused';
  return t(`common.restoreEnded.${said}`, {
    count: total,
    formatted: formatNumber(total),
    fields: each.join(semicolon()),
  });
}

/**
 * What the backup of a restore had only part of, object by object, and why:
 * its other records stay as they are, masked after a masking.
 */
export function restoreShortfallWords(
  shortfall: readonly RestoreShortObject[],
  t: Translate,
): string {
  const objects = shortfall.map(({ objectApiName, held, of, why }) => {
    const keys = of === undefined ? UNCOUNTED_KEYS : SHORT_KEYS;
    return t(keys[why ?? 'unsaid'], {
      object: objectApiName,
      held: formatNumber(held),
      ...(of !== undefined ? { of: formatNumber(of) } : {}),
    });
  });
  return t('common.restoreEnded.short', { objects: objects.join(semicolon()) });
}

/**
 * What a restore did, in the words of its notification: what it wrote, what
 * the org refused and why, what its backup had not, the values the org no
 * longer takes, what stays masked, and where the rest is said.
 *
 * @param told - Its `notices`, in the words of the notifications that say each alone.
 */
export function restoreEndedWords(
  ended: RestoreEndedShort,
  t: Translate,
  told: readonly string[] = [],
): string {
  const { org, written, unchanged, failed, refusal, shortfall, leftMasked } = ended;
  const { valuesRefused, changedMeanwhile = 0 } = ended;
  const byObject = (of: RestoreEndedShort['landedLate']) =>
    of?.map(({ objectApiName, count }) => `${objectApiName} (${formatNumber(count)})`).join(', ');
  const landedLate = byObject(ended.landedLate);
  const keptLate = byObject(ended.keptLate);
  const counted = (count: number) => ({ count, formatted: formatNumber(count) });
  return [
    t(ended.cancelled ? 'common.restoreEnded.cancelled' : 'common.restoreEnded.ended', { org }),
    t('common.restoreEnded.written', counted(written)),
    ...(unchanged > 0 ? [t('common.restoreEnded.unchanged', counted(unchanged))] : []),
    ...(failed > 0 ? [t('common.restoreEnded.refused', counted(failed))] : []),
    ...(changedMeanwhile > 0
      ? [t('common.restoreEnded.changedMeanwhile', counted(changedMeanwhile))]
      : []),
    ...(refusal
      ? [
          t('common.masking.refusal', {
            object: refusal.objectApiName,
            said: refusal.said.trim().replace(/[.。]$/u, ''),
          }),
        ]
      : []),
    ...(shortfall ? [restoreShortfallWords(shortfall, t)] : []),
    ...(valuesRefused ? [valuesKeptWords(valuesRefused, t)] : []),
    ...(ended.maskingCounts ? [t('common.restoreEnded.maskingCounts')] : []),
    ...(ended.listed ? [t('common.restoreEnded.more')] : []),
    ...(leftMasked
      ? [
          t('common.restoreEnded.leftMasked', {
            second: leftMasked.objectApiName,
            slices: numbersOf(leftMasked.slices),
            first: leftMasked.after.objectApiName,
            missing: numbersOf(leftMasked.after.slices),
          }),
        ]
      : []),
    ...(landedLate ? [t('common.restoreEnded.landedLate', { objects: landedLate })] : []),
    ...(keptLate ? [t('common.restoreEnded.keptLate', { objects: keptLate })] : []),
    ...told,
  ].join(' ');
}
