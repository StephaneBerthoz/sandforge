import type { TFunction } from 'i18next';
import type { AnonymizationMethod, DataOpsAnonymizeResponse } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { ruleTypeLabel } from './AnonymizationTemplateEditor';

type AnsweredObject = DataOpsAnonymizeResponse['payload']['objects'][number];

/** Why a field holds another value than its rule writes, by what refused it. */
const WHY: Readonly<Record<string, string>> = {
  repeats: 'dataops.maskedValues.repeats',
  duplicate: 'dataops.maskedValues.duplicate',
  'too-long': 'dataops.maskedValues.tooLong',
  picklist: 'dataops.maskedValues.picklist',
  required: 'dataops.maskedValues.required',
  rule: 'dataops.maskedValues.rule',
  format: 'dataops.maskedValues.format',
};

/** The Ids a line names. */
const IDS_SAID = 5;

/** The methods to give a field in place of the one the org took no value of. */
export function methodsInstead(
  method: string,
  by: string,
  kept: boolean,
): readonly AnonymizationMethod[] {
  const but = (...methods: AnonymizationMethod[]): AnonymizationMethod[] =>
    methods.filter((each) => each !== method);
  if (by === 'repeats' || by === 'duplicate') return but('nullify', 'hash', 'fake');
  if (by === 'required') return but('fake', 'hash');
  if (kept) return ['constant'];
  return method === 'nullify' ? ['fake', 'hash'] : but('nullify', 'constant');
}

/** Methods to choose from, in the reader's language. */
export function methodChoice(t: TFunction, methods: readonly AnonymizationMethod[]): string {
  return methods.map((each) => ruleTypeLabel(t, each)).join(', ');
}

/**
 * What a masking says, object by object, of the values the org did not take as
 * its rules write them: the field and why, what the records hold there
 * instead, and the method that field takes; then, by their Ids, the records
 * that still hold a value, and those a resume would have refused again.
 */
export function maskedValueLines(t: TFunction, objects: readonly AnsweredObject[]): string[] {
  const counted = (key: string, count: number, more: Record<string, string> = {}): string[] =>
    count > 0 ? [t(key, { count, formatted: formatNumber(count), ...more })] : [];
  const named = (ids: readonly string[] = [], records = ids.length): string =>
    ids.slice(0, IDS_SAID).join(', ') + (records > IDS_SAID ? '…' : '');
  return objects.flatMap((of) => {
    const object = of.objectApiName;
    const values = (of.values ?? []).map(({ field, method, by, said, madeUp, emptied, kept }) =>
      [
        t(WHY[by === 'rule' && !said ? 'format' : by] ?? WHY.format, {
          field: `${object}.${field}`,
          method: ruleTypeLabel(t, method),
          said,
        }),
        ...counted('dataops.maskedValues.madeUp', madeUp),
        ...counted('dataops.maskedValues.emptied', emptied),
        ...counted('dataops.maskedValues.kept', kept),
        t('dataops.maskedValues.change', {
          methods: methodChoice(t, methodsInstead(method, by, kept > 0)),
        }),
      ].join(' '),
    );
    return [
      ...values,
      ...(of.failedIds && of.failedIds.length > 0
        ? [t('dataops.maskedValues.refusedIds', { object, ids: named(of.failedIds, of.failed) })]
        : []),
      ...(of.keepAValueIds && of.keepAValueIds.length > 0
        ? [
            t('dataops.maskedValues.keptIds', {
              object,
              ids: named(of.keepAValueIds, of.keepAValue),
            }),
          ]
        : []),
      ...counted('dataops.maskedValues.refusedAgain', of.failedToStay ?? 0, { object }),
    ];
  });
}
