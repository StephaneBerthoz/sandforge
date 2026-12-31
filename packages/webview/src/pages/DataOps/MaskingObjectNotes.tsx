import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../utils/formatters';
import { textsCutNamed } from '../../utils/textsCutNamed';
import { maskedValueLines } from './maskedValueLines';
import { neverChangedLines, notAllowedLines } from './neverChangedLines';
import type { MaskingObjectNotesSaid } from './readMaskingObjectNotes';

/**
 * The phones and emails the org refused as the template masks them: how many
 * records hold a number or an address of no one there instead, and how many
 * nothing; the texts cut to the length of their field; any other field whose
 * value it did not take, and the method that field takes; the emails no one may change, and the records the org refused
 * any change of. Then the copies of events it left to Salesforce, with those
 * that kept what they held, the records of the backup the run no longer found,
 * those changed since it read them, and the objects whose people it was refused, whose names may stay in the
 * texts; and those whose names other records, or their own history of
 * activities, may keep, or whose feed the org follows no more, which no masking
 * reads.
 */
export const MaskingObjectNotes: React.FC<{
  said: MaskingObjectNotesSaid;
  /** Whether Resume carries on the run; left out while that is not known. */
  resumable?: boolean;
}> = ({ said, resumable }) => {
  const { t } = useTranslation();
  const contactPoints = said.contactPoints.flatMap(({ field, kind, otherForm, emptied }) => {
    const of = (written: number) => ({ count: written, formatted: formatNumber(written), field });
    return [
      ...(otherForm > 0
        ? [
            t(
              kind === 'phone' ? 'dataops.snapshot.otherPhone' : 'dataops.snapshot.otherEmail',
              of(otherForm),
            ),
          ]
        : []),
      ...(emptied > 0 ? [t('dataops.snapshot.pointEmptied', of(emptied))] : []),
    ];
  });
  const counted = ({ object, records }: { object: string; records: number }) => ({
    count: records,
    formatted: formatNumber(records),
    object,
  });
  const cut = textsCutNamed(
    Object.fromEntries(
      said.objects.map(({ objectApiName, textsCut = {} }) => [objectApiName, textsCut]),
    ),
  );
  const leftSince = said.leftSince.map((of) => t('dataops.snapshot.leftSince', counted(of)));
  const changedSince = [
    ...said.changedSince.map((of) => t('dataops.snapshot.changedSince', counted(of))),
    ...said.changedUnsure.map((of) => t('dataops.snapshot.changedUnsure', counted(of))),
  ];
  const some = (figure: number) => ({ count: figure, formatted: formatNumber(figure) });
  const copies = [
    ...(said.copies > 0 ? [t('eventCopies.notWritten', some(said.copies))] : []),
    ...(said.copiesLeft > 0 ? [t('eventCopies.left', some(said.copiesLeft))] : []),
    ...(said.copiesUnread > 0 ? [t('eventCopies.unread', some(said.copiesUnread))] : []),
  ];
  const namesNotRead =
    said.namesNotRead.length > 0
      ? [t('dataops.snapshot.namesNotRead', { objects: said.namesNotRead.join(', ') })]
      : [];
  const namesElsewhere =
    said.namesElsewhere.length > 0
      ? [t('dataops.snapshot.namesElsewhere', { objects: said.namesElsewhere.join(', ') })]
      : [];
  const activitiesElsewhere =
    said.activitiesElsewhere.length > 0
      ? [t('dataops.history.activities', { objects: said.activitiesElsewhere.join(', ') })]
      : [];
  const feedsNotFollowed =
    said.feedsNotFollowed.length > 0
      ? [t('dataops.history.feed.notFollowed', { objects: said.feedsNotFollowed.join(', ') })]
      : [];
  const lines = [
    ...contactPoints,
    ...(cut === '' ? [] : [t('dataops.snapshot.textsCut', { fields: cut })]),
    ...maskedValueLines(t, said.objects, { resumable, valuesKept: said.valuesKept }),
    ...neverChangedLines(t, said.objects),
    ...notAllowedLines(t, said.objects),
    ...copies,
    ...leftSince,
    ...changedSince,
    ...namesNotRead,
    ...namesElsewhere,
    ...activitiesElsewhere,
    ...feedsNotFollowed,
  ];
  if (lines.length === 0) return null;
  return (
    <div role="status" data-testid="anonymize-object-notes">
      {lines.map((line) => (
        <p key={line} className="text-xs text-text-primary">
          {line}
        </p>
      ))}
    </div>
  );
};
