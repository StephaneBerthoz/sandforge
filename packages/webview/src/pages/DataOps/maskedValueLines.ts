import type { TFunction } from 'i18next';
import type {
  AnonymizationMethod,
  AnonymizeCoverageObject,
  DataOpsAnonymizeResponse,
} from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { ruleTypeLabel } from './ruleTypeLabel';

type AnsweredObject = DataOpsAnonymizeResponse['payload']['objects'][number];

/** Why a field holds another value than its rule writes, by what refused it. */
const WHY: Readonly<Record<string, string>> = {
  repeats: 'maskedValues.repeats',
  duplicate: 'maskedValues.duplicate',
  'too-long': 'maskedValues.tooLong',
  picklist: 'maskedValues.picklist',
  required: 'maskedValues.required',
  rule: 'maskedValues.rule',
  format: 'maskedValues.format',
};

const MAY_REPEAT = 'maskedValues.mayRepeat';

/** The Ids a line names. */
const IDS_SAID = 5;

/** What a masking left to come back to. */
export interface MaskingWayBack {
  /** Whether Resume carries it on; left out while that is not known. */
  resumable?: boolean;
  /** Whether it kept the values first, for a restore. */
  valuesKept: boolean;
}

/** Methods to choose from, in the reader's language. */
export function methodChoice(t: TFunction, methods: readonly AnonymizationMethod[]): string {
  return methods.map((each) => ruleTypeLabel(t, each)).join(', ');
}

/**
 * What a masking says, object by object, of the values the org did not take as
 * its rules write them: the field and why, what the records hold there
 * instead, and the method that field takes; then, by their Ids, the records
 * that still hold a value, those that may be masked or not, and those a
 * resume would have refused again. Resume and a restore are named only where
 * the run left them: a run that kept no value has nothing to give back, and one
 * the org refused too much of is not resumed.
 */
export function maskedValueLines(
  t: TFunction,
  objects: readonly AnsweredObject[],
  { resumable, valuesKept }: MaskingWayBack,
): string[] {
  const counted = (key: string, count: number, more: Record<string, string> = {}): string[] =>
    count > 0 ? [t(key, { count, formatted: formatNumber(count), ...more })] : [];
  const named = (ids: readonly string[] = [], records = ids.length): string =>
    ids.slice(0, IDS_SAID).join(', ') + (records > IDS_SAID ? '…' : '');
  /** What masks what a user typed in a record that may be masked. */
  const typedSince = resumable
    ? [t('maskedValues.mayBeMaskedUntilResume')]
    : [
        t('maskedValues.mayBeMaskedInClear'),
        ...(resumable === false ? [t('maskedValues.mayBeMaskedAnew')] : []),
      ];
  return objects.flatMap((of) => {
    const object = of.objectApiName;
    const values = (of.values ?? []).map(
      ({ field, method, by, said, methods, madeUp, emptied, kept, untried = 0 }) =>
        [
          t(WHY[by === 'rule' && !said ? 'format' : by] ?? WHY.format, {
            field: `${object}.${field}`,
            method: ruleTypeLabel(t, method),
            said,
          }),
          ...counted('maskedValues.madeUp', madeUp),
          ...counted('maskedValues.emptied', emptied),
          ...counted('maskedValues.kept', kept),
          ...(methods.length > 0
            ? [t('maskedValues.change', { methods: methodChoice(t, methods) })]
            : counted('maskedValues.changeOrg', kept - untried)),
          ...counted('maskedValues.untried', untried),
        ].join(' '),
    );
    // Those the org refused any change of are named apart, with what is left to do of them.
    const apart = of.notAllowed?.ids ?? [];
    // And those someone changed meanwhile: the org refused nothing of them.
    const changed = of.changedMeanwhileIds ?? [];
    const refused = (of.failedIds ?? []).filter(
      (id) => !apart.includes(id) && !changed.includes(id),
    );
    return [
      ...values,
      ...(refused.length > 0
        ? [
            t('maskedValues.refusedIds', {
              object,
              ids: named(
                refused,
                of.failed - (of.notAllowed?.records ?? 0) - (of.changedMeanwhile ?? 0),
              ),
            }),
          ]
        : []),
      ...(of.keepAValueIds && of.keepAValueIds.length > 0
        ? [
            t('maskedValues.keptIds', {
              object,
              ids: named(of.keepAValueIds, of.keepAValue),
            }),
          ]
        : []),
      ...(of.textsAlone
        ? [
            t('maskedValues.textsAlone', {
              object,
              ids: named(of.textsAlone.ids, of.textsAlone.records),
            }),
          ]
        : []),
      ...counted('maskedValues.changedMeanwhile', of.changedMeanwhile ?? 0, {
        object,
        ids: named(changed, of.changedMeanwhile),
      }),
      ...((of.mayBeMasked ?? 0) > 0
        ? [
            [
              ...counted('maskedValues.mayBeMasked', of.mayBeMasked ?? 0, {
                object,
                ids: named(of.mayBeMaskedIds, of.mayBeMasked),
              }),
              ...typedSince,
              ...(valuesKept
                ? counted('maskedValues.mayBeMaskedRestored', of.mayBeMasked ?? 0)
                : []),
            ].join(' '),
          ]
        : []),
      ...counted(
        resumable === false ? 'maskedValues.refusedAgainAnew' : 'maskedValues.refusedAgain',
        of.failedToStay ?? 0,
        { object },
      ),
    ];
  });
}

/**
 * What the page says before a run of the fields whose rule the org does not
 * take on every record, a fixed value in a field it holds unique among them:
 * why, what a run writes there instead, and the method that field takes. It
 * was learned from the records the org had refused.
 */
export function valuesAheadLines(
  t: TFunction,
  objects: readonly Pick<AnonymizeCoverageObject, 'objectApiName' | 'otherValues'>[],
): string[] {
  return objects.flatMap(({ objectApiName, otherValues = [] }) =>
    otherValues.map(({ field, method, by, methods }) =>
      [
        // A mask writes what the length of the value makes it: often, not always, the same.
        t(by === 'repeats' && method !== 'constant' ? MAY_REPEAT : WHY[by], {
          field: `${objectApiName}.${field}`,
          method: ruleTypeLabel(t, method),
        }),
        t(by === 'repeats' ? 'maskedValues.others' : 'maskedValues.each'),
        t('maskedValues.change', { methods: methodChoice(t, methods) }),
      ].join(' '),
    ),
  );
}
