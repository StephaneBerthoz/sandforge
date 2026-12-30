import type { MaskingCounts, MaskingEndedShort, MaskingStopped } from '@sandforge/shared';
import { formatNumber } from './formatters';
import { listWords } from './listWords';
import { maskedInPartWords } from './maskedInPartWords';

/** Translates a key in the interface language. */
type Translate = (key: string, options?: Record<string, unknown>) => string;

/** What the org or the network said, less its own full stop: the sentence around it has one. */
const quoted = (said: string | undefined): string => (said ?? '').trim().replace(/[.。]$/u, '');

/** What a masking did and left, records masked and records with nothing to mask counted apart. */
function countsWords(counts: MaskingCounts, t: Translate): string[] {
  const { masked, nothingToMask, inPart = [], textsAlone = 0, mayBeMasked = 0 } = counts;
  // Those masked in part are said with the fields they keep, and not as left.
  const inPartOf = (name: string): number =>
    inPart.find(({ objectApiName }) => objectApiName === name)?.records ?? 0;
  const left = counts.left
    .map(({ objectApiName, records }) => ({
      objectApiName,
      records: records - inPartOf(objectApiName),
    }))
    .filter(({ records }) => records > 0);
  const { changedMeanwhile = 0 } = counts;
  const kept = left.reduce((sum, o) => sum + o.records, 0);
  const inPartSaid = maskedInPartWords(inPart, t);
  return [
    ...(masked > 0 || inPartSaid === ''
      ? [t('common.masking.masked', { count: masked, formatted: formatNumber(masked) })]
      : []),
    ...(inPartSaid === '' ? [] : [inPartSaid]),
    ...(nothingToMask > 0
      ? [
          t('common.masking.nothingToMask', {
            count: nothingToMask,
            formatted: formatNumber(nothingToMask),
          }),
        ]
      : []),
    ...(kept > 0
      ? [
          t('common.masking.left', {
            count: kept,
            formatted: formatNumber(kept),
            objects: listWords(
              left.map((o) => `${o.objectApiName} ${formatNumber(o.records)}`),
              t,
            ),
          }),
        ]
      : []),
    ...(textsAlone > 0
      ? [
          t('common.masking.textsAlone', {
            count: textsAlone,
            formatted: formatNumber(textsAlone),
          }),
        ]
      : []),
    ...(mayBeMasked > 0
      ? [
          t('common.masking.mayBeMasked', {
            count: mayBeMasked,
            formatted: formatNumber(mayBeMasked),
          }),
        ]
      : []),
    ...(changedMeanwhile > 0
      ? [
          t('common.masking.changedMeanwhile', {
            count: changedMeanwhile,
            formatted: formatNumber(changedMeanwhile),
          }),
        ]
      : []),
    ...(counts.duplicatesUnread ? [t('common.masking.duplicatesUnread')] : []),
  ];
}

/** Whether what the extension sent as a masking's counts reads as such. */
function readsAsCounts(value: unknown): value is MaskingCounts {
  if (typeof value !== 'object' || value === null) return false;
  const { org, masked, nothingToMask, left } = value as Record<string, unknown>;
  return (
    typeof org === 'string' &&
    typeof masked === 'number' &&
    typeof nothingToMask === 'number' &&
    Array.isArray(left)
  );
}

const STOPPED_KEYS: Readonly<Record<MaskingStopped['cause'], string>> = {
  network: 'common.masking.stopped.network',
  proxy: 'common.masking.stopped.proxy',
  session: 'common.masking.stopped.session',
  refused: 'common.masking.stopped.refused',
};

/** What a masking an error stopped did, as the extension's error carries it; undefined for any other error. */
export function readMaskingStopped(
  payload: Record<string, unknown> | null | undefined,
): MaskingStopped | undefined {
  const stopped = payload?.maskingStopped;
  return readsAsCounts(stopped) && (stopped as MaskingStopped).cause in STOPPED_KEYS
    ? (stopped as MaskingStopped)
    : undefined;
}

/**
 * What a masking an error stopped did, in the interface language: why it
 * stopped, what it wrote, what is left and what carries it on, or `undefined`
 * for any other error. The page and its notification showed the sentence
 * written for the command line, Salesforce's JSON in it.
 */
export function maskingStoppedWords(
  payload: Record<string, unknown>,
  t: Translate,
): string | undefined {
  const stopped = readMaskingStopped(payload);
  if (stopped === undefined) return undefined;
  const { org, cause, said, resume } = stopped;
  return [
    t(STOPPED_KEYS[cause], { org, said: quoted(said) }),
    ...countsWords(stopped, t),
    ...(resume
      ? [t(cause === 'session' ? 'common.masking.reconnectThenResume' : 'common.masking.resume')]
      : []),
  ].join(' ');
}

/** How a masking that ended by itself is said to have ended: the page and its notification alike. */
export const MASKING_ENDED_KEYS: Readonly<Record<MaskingEndedShort['why'], string>> = {
  cancelled: 'common.masking.ended.cancelled',
  apiLimit: 'common.masking.ended.apiLimit',
  ended: 'common.masking.ended.ended',
};

/** What a masking that ended by itself left, in the words of its notification. */
export function maskingEndedShortWords(ended: MaskingEndedShort, t: Translate): string {
  const { org, why, refusal, duplicateSets = 0, duplicateItems = 0 } = ended;
  const written = duplicateSets > 0 ? duplicateSets : duplicateItems;
  return [
    t(MASKING_ENDED_KEYS[why], { org }),
    ...countsWords(ended, t),
    ...(written > 0
      ? [
          t(duplicateSets > 0 ? 'common.masking.duplicateSets' : 'common.masking.duplicateItems', {
            count: written,
            formatted: formatNumber(written),
          }),
        ]
      : []),
    ...(refusal
      ? [
          t('common.masking.refusal', {
            object: refusal.objectApiName,
            said: quoted(refusal.said),
          }),
        ]
      : []),
  ].join(' ');
}
