import type { TFunction } from 'i18next';
import type { DataOpsAnonymizeResponse } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** The Ids a line names. */
const IDS_SAID = 5;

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
    t('dataops.tied.emails', { tab: t('dataops.emptying') }),
  ];
}

/**
 * What a masking says, as it ends, of the records of another object the org
 * refused any change of: the code it gave, the first of them by Id, and what
 * can be done of those records, never of every record of their object.
 */
export function notAllowedLines(
  t: TFunction,
  objects: ReadonlyArray<
    Pick<DataOpsAnonymizeResponse['payload']['objects'][number], 'objectApiName' | 'notAllowed'>
  >,
): string[] {
  return objects.flatMap(({ objectApiName: object, notAllowed }) =>
    notAllowed
      ? [
          t('dataops.neverChanged.notAllowed', {
            counted: t('dataops.tied.counted', {
              formatted: formatNumber(notAllowed.records),
              object,
            }),
            codes: notAllowed.codes.join(', '),
            ids:
              notAllowed.ids.slice(0, IDS_SAID).join(', ') +
              (notAllowed.records > IDS_SAID ? '…' : ''),
          }),
        ]
      : [],
  );
}
