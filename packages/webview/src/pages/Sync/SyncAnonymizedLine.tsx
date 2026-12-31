import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SyncAnonymizationReport } from '@sandforge/shared';
import { NamesInTextsLines } from '../../components/ui/NamesInTextsResult';
import { ValuesLeftPart } from '../../components/ui/ValuesLeftPart';
import { useSayRefusal } from '../../hooks/useRefusalText';
import { formatNumber } from '../../utils/formatters';
import { textsCutNamed } from '../../utils/textsCutNamed';
import { PersonObjectsLine } from '../shared/PersonObjectsLine';
import { PicklistChangeLine, picklistChangeKey } from '../shared/PicklistChangeLine';

/** Props for {@link SyncAnonymizedLine}. */
export interface SyncAnonymizedLineProps {
  /** What the run anonymized, or a simulation finds a run would. */
  report: SyncAnonymizationReport;
  /** A simulation's line: what a run would anonymize. */
  simulated?: boolean;
  /** Test id of the line. */
  testId: string;
}

/**
 * What a Sync run anonymized before it wrote, as the results step, the
 * history detail and a simulation say it: how many personal fields of which
 * objects, the values replaced, the objects that had no row to write, the
 * salt the pseudonyms are keyed by — said when it was drawn for the run
 * alone —, the fields written as read since a write finds records by them, one
 * that is personal or a text that holds personal data, the texts cut to the
 * length of their field, the External IDs
 * anonymized, which a later write may match on, the opt-outs written as read,
 * the objects whose Name it replaces as a person's,
 * the picklists the target requires that it emptied, with the value given there,
 * how many people and companies
 * of the source its texts were read for, what a delta run's next one does of
 * the texts not written for a name that could not be read, the objects whose
 * classification was not read, and what the field history and the feed of the
 * records it wrote over still hold of the fields it replaced. Names of fields
 * and counts alone: no value read.
 *
 * An object no row of which reached the anonymization — a delta read that
 * found nothing changed — had none of its fields looked at: said as such,
 * never as "no field holds personal data".
 */
export const SyncAnonymizedLine: React.FC<SyncAnonymizedLineProps> = ({
  report,
  simulated,
  testId,
}) => {
  const { t } = useTranslation();
  const answerSaid = useSayRefusal((report.classificationUnread?.length ?? 0) > 0);
  const objects = Object.entries(report.fields).sort(
    ([a, x], [b, y]) => y.length - x.length || a.localeCompare(b),
  );
  const count = objects.reduce((sum, [, fields]) => sum + fields.length, 0);
  const listed = objects.map(([object, fields]) => `${object} ${fields.length}`).join(', ');
  const fingerprint = report.saltFingerprint;
  /** The fields named per object, each under its object's name. */
  const namedIn = (fields: Record<string, string[]> | undefined): string[] =>
    Object.entries(fields ?? {}).flatMap(([object, names]) =>
      names.map((name) => `${object}.${name}`),
    );
  const externalIds = namedIn(report.externalIds);
  const optOuts = namedIn(report.optOuts);
  /** The texts cut to the length their field takes, each with its records. */
  const textsCut = textsCutNamed(report.textsCut);
  /** Why each field left as read is: personal by its name, or by what its records hold. */
  const whyAsRead = (matched: boolean, object: string, field: string): string => {
    const count = report.heldInKeys?.[object]?.[field];
    if (count === undefined) {
      return matched
        ? t('sync.anonymize.matchedAsRead', { object, field })
        : t('sync.anonymize.keysAsRead', { object, field });
    }
    const held = { count, formatted: formatNumber(count), object, field };
    if (matched) return t('sync.anonymize.heldMatched', held);
    return report.matchedBefore?.[object]?.includes(field)
      ? t('sync.anonymize.heldMatchedBefore', held)
      : t('sync.anonymize.heldKey', held);
  };
  const asRead = [report.matchedAsRead, report.keysAsRead].flatMap((kept, at) =>
    Object.entries(kept ?? {}).flatMap(([object, names]) =>
      [names].flat().map((field) => whyAsRead(at === 0, object, field)),
    ),
  );
  /** The objects whose names a delta run could not read, by what its next run does of their texts. */
  const unreadUntil = (next: 'again' | 'changed'): string =>
    (report.namesInTexts?.unread ?? [])
      .filter((each) => each.next === next)
      .map(({ objectApiName }) => objectApiName)
      .join(', ');
  const noRows = report.noRows ?? [];
  const noRowsLine =
    noRows.length > 0 ? (
      <p className={count === 0 ? 'text-text-primary' : 'text-text-secondary'}>
        {t('sync.anonymize.noRows', { count: noRows.length, objects: noRows.join(', ') })}
      </p>
    ) : null;
  return (
    <div className="flex flex-col gap-0.5 text-xs" data-testid={testId}>
      {count === 0 && noRowsLine ? (
        noRowsLine
      ) : (
        <p className="text-text-primary">
          {count === 0
            ? t('sync.anonymize.none')
            : simulated
              ? t('sync.anonymize.wouldFields', { count, objects: listed })
              : t('sync.anonymize.fields', { count, objects: listed })}
          {report.values !== undefined &&
            ` ${t('sync.anonymize.values', { count: report.values })}`}
        </p>
      )}
      {count > 0 && noRowsLine}
      <p className="text-text-secondary">
        {report.saltSource === 'run'
          ? t('sync.anonymize.runSalt', { fingerprint })
          : t('sync.anonymize.salt', { fingerprint })}
      </p>
      {/* One field, or the fields of a key of fields, each named; then the other keys. */}
      {asRead.map((line) => (
        <p key={line} className="text-text-secondary">
          {line}
        </p>
      ))}
      {textsCut !== '' && (
        <p className="text-text-secondary">{t('sync.anonymize.textsCut', { fields: textsCut })}</p>
      )}
      {externalIds.length > 0 && (
        <p className="text-text-secondary">
          {t('sync.anonymize.externalIds', { fields: externalIds.join(', ') })}
        </p>
      )}
      {optOuts.length > 0 && (
        <p className="text-text-secondary">
          {t('sync.anonymize.optOuts', { fields: optOuts.join(', ') })}
        </p>
      )}
      <PersonObjectsLine
        objects={report.personObjects}
        testId="sync-person-objects"
        className="text-text-secondary"
      />
      {report.picklistValuesChanged?.map((change) => (
        <p key={picklistChangeKey(change)} className="text-text-secondary">
          <PicklistChangeLine change={change} />
        </p>
      ))}
      {report.namesInTexts && (
        <div className="flex flex-col gap-0.5 text-text-secondary">
          <NamesInTextsLines report={report.namesInTexts} simulation={simulated} />
          {unreadUntil('again') && (
            <p>{t('sync.anonymize.namesAgain', { objects: unreadUntil('again') })}</p>
          )}
          {report.namesInTexts.textsLeft !== 0 && unreadUntil('changed') && (
            <p className="text-status-warning">
              {t('sync.anonymize.namesRefused', { objects: unreadUntil('changed') })}
            </p>
          )}
        </div>
      )}
      {report.classificationUnread && report.classificationUnread.length > 0 && (
        <p className="text-status-warning">
          {t('sync.anonymize.classificationUnread', {
            objects: report.classificationUnread
              .map((name) => {
                const answer = report.classificationAnswers?.[name];
                return answer === undefined ? name : `${name} (${answerSaid(answer)})`;
              })
              .join(', '),
          })}
        </p>
      )}
      <ValuesLeftPart left={report.historyLeft} testId={`${testId}-left`} />
    </div>
  );
};
