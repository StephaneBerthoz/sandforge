import type { TFunction } from 'i18next';
import { formatNumber } from '../../utils/formatters';

/** The object of the emails, of which Salesforce lets no one change those sent or received. */
const EMAILS = 'EmailMessage';

/** An object of a masking, with those of its records no one may change. */
export interface WithNeverChanged {
  objectApiName: string;
  neverChanged?: number;
}

/**
 * What a masking says of the records Salesforce lets no one change: how many
 * of each object keep what they hold, then what can be done of them, which is
 * never a resume. Nothing where there is none.
 */
export function neverChangedLines(t: TFunction, objects: readonly WithNeverChanged[]): string[] {
  const some = objects.filter(({ neverChanged = 0 }) => neverChanged > 0);
  if (some.length === 0) return [];
  const others = some.map((of) => of.objectApiName).filter((name) => name !== EMAILS);
  const tab = t('dataops.emptying');
  return [
    t('dataops.neverChanged.counted', {
      counts: some
        .map(({ objectApiName, neverChanged = 0 }) =>
          t('dataops.tied.counted', {
            formatted: formatNumber(neverChanged),
            object: objectApiName,
          }),
        )
        .join(', '),
    }),
    ...(others.length < some.length ? [t('dataops.tied.emails', { tab })] : []),
    ...(others.length > 0
      ? [t('dataops.neverChanged.others', { objects: others.join(', '), tab })]
      : []),
  ];
}
