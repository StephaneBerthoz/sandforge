import React from 'react';
import { useTranslation } from 'react-i18next';
import type { DataOpsAnonymizeResponse } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { maskedValueLines } from './maskedValueLines';
import { neverChangedLines, notAllowedLines } from './neverChangedLines';

/** Of a masking, a phone or email field the org refused as the template writes it. */
interface ContactPointWritten {
  /** The object and its field: `Contact.Phone`. */
  field: string;
  kind: 'email' | 'phone';
  otherForm: number;
  emptied: number;
}

/** What the last masking says of its objects, beside what it masked and left. */
export interface MaskingObjectNotesSaid {
  contactPoints: readonly ContactPointWritten[];
  /** Per object, the records of its backup that had left the org, or the filter, when it read them. */
  leftSince: ReadonlyArray<{ object: string; records: number }>;
  /** The objects the org refused to give whom the masked texts are about in. */
  namesNotRead: readonly string[];
  /** The objects whose names it masked, which records that pointed at them may keep. */
  namesElsewhere: readonly string[];
  /** The activities it masked, whose history the org keeps apart. */
  activitiesElsewhere: readonly string[];
  /** Those it masked that the org does not follow in the feed now, whose posts of before were not read. */
  feedsNotFollowed: readonly string[];
  /** Per object, the values the org did not take as the rules write them, and the records left for it. */
  objects: DataOpsAnonymizeResponse['payload']['objects'];
}

const count = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0);

const records = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> => typeof item === 'object' && item !== null,
      )
    : [];

const names = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [];

/** Those of a masking's answer. */
export function readMaskingObjectNotes(
  answer: Record<string, unknown> | null,
): MaskingObjectNotesSaid {
  const objects = records(answer?.objects);
  return {
    contactPoints: objects.flatMap(({ objectApiName, contactPoints }) =>
      records(contactPoints).map((point) => ({
        field: `${String(objectApiName)}.${String(point.field)}`,
        kind: point.kind === 'email' ? 'email' : 'phone',
        otherForm: count(point.otherForm),
        emptied: count(point.emptied),
      })),
    ),
    leftSince: objects
      .map((of) => ({ object: String(of.objectApiName), records: count(of.leftSince) }))
      .filter((of) => of.records > 0),
    namesNotRead: names(answer?.namesNotRead),
    namesElsewhere: names(answer?.namesElsewhere),
    activitiesElsewhere: names(answer?.activitiesElsewhere),
    feedsNotFollowed: names(answer?.feedsNotFollowed),
    objects: objects as unknown as MaskingObjectNotesSaid['objects'],
  };
}

/**
 * The phones and emails the org refused as the template masks them: how many
 * records hold a number or an address of no one there instead, and how many
 * nothing; any other field whose value it did not take, and the method that
 * field takes; the emails no one may change, and the records the org refused
 * any change of. Then the records of the backup the run no longer found, and
 * the objects whose people it was refused, whose names may stay in the texts;
 * and those whose names other records, or their own history of activities, may
 * keep, or whose feed the org follows no more, which no masking reads.
 */
export const MaskingObjectNotes: React.FC<{ said: MaskingObjectNotesSaid }> = ({ said }) => {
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
  const leftSince = said.leftSince.map(({ object, records: left }) =>
    t('dataops.snapshot.leftSince', { count: left, formatted: formatNumber(left), object }),
  );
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
    ...maskedValueLines(t, said.objects),
    ...neverChangedLines(t, said.objects),
    ...notAllowedLines(t, said.objects),
    ...leftSince,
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
