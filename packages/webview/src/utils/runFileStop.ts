import { withRunFileStops, type RunFileStopWhy } from '@sandforge/shared';
import { runFailureText } from './runFailure';

/** The words of each reason a disk took no line of a run's file for. */
const WHY: Readonly<Record<RunFileStopWhy, string>> = {
  full: 'common.runFileStop.full',
  denied: 'common.runFileStop.denied',
  tooBig: 'common.runFileStop.tooBig',
  other: 'common.runFileStop.other',
};

/**
 * `text` with what it says of a run its own file stopped put in the interface
 * language: which call was not sent, why the disk took no more, and what to do.
 * The extension says it in English, and the pages showed that sentence as it
 * came beside their own words. A line that says why a run failed is said so
 * too (`runFailure.ts`). Anything else in the text stays as it is.
 */
export function runFileStopWords(
  t: (key: string, vars?: Record<string, string | number>) => string,
  text: string,
): string {
  const failure = runFailureText(t, text);
  if (failure !== undefined) return failure;
  return withRunFileStops(text, (said) => {
    if (said.kind === 'wayOut') return t('common.runFileStop.wayOut');
    const { objectApiName, why, reason, path } = said;
    return [
      objectApiName === undefined
        ? t('common.runFileStop.call')
        : t('common.runFileStop.callOf', { object: objectApiName }),
      t(WHY[why], { reason }),
      ...(path === undefined ? [] : [t('common.runFileStop.file', { path })]),
    ].join(' ');
  });
}
